"""One private worker per Mini App runtime. Only redacted results leave this process."""
import json
import os
import sys
import secrets
import time
import threading
import logging
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent))
from core import (FILES, MAX, Invalid, require, parse, scan, readfile, pack, unpack,
                  envelope, items, select, rows, encode, dump)
from storage import atomic, Vault, WritePreference, preview, merge, commit


class Cancelled(Exception):pass


class Native:
    def __init__(self):
        import tkinter as tk
        from tkinter import messagebox, simpledialog, filedialog, ttk
        self.tk=tk; self.ttk=ttk; self.box=messagebox; self.simple=simpledialog;self.files=filedialog
        self.root=tk.Tk()
        self.root.withdraw();self.root.attributes('-topmost',True);self.root.update()

    def __enter__(self):return self
    def __exit__(self,*args):self.root.destroy()

    def path(self,saving):
        options=dict(parent=self.root,filetypes=[('MiniMax Code 备份','*.mcodebackup')],defaultextension='.mcodebackup')
        if saving:
            name=self.files.asksaveasfilename(title='保存配置备份',initialfile=time.strftime('MCode-%Y%m%d-%H%M%S.mcodebackup'),**options)
        else:name=self.files.askopenfilename(title='选择配置备份',**options)
        if not name:raise Cancelled()
        p=Path(name)
        require(p.is_absolute() and p.suffix.lower()=='.mcodebackup' and not p.is_symlink() and p.resolve()==p.absolute(), '请使用本机普通 .mcodebackup 文件，不支持链接。')
        return p

    def request_key(self):
        k=self.simple.askstring('解密配置备份','请输入导出时单独保存的恢复密钥：',show='*',parent=self.root)
        if not k:raise Cancelled()
        return k.strip()

    def show_key(self,key):
        win=self.tk.Toplevel(self.root);win.title('保存恢复密钥 · 配置管理器');win.attributes('-topmost',True)
        frame=self.ttk.Frame(win,padding=22);frame.pack()
        self.ttk.Label(frame,text='请单独保管恢复密钥',font=('TkDefaultFont',13,'bold')).pack(anchor='w')
        self.ttk.Label(frame,text='可选中并复制到密码管理器。丢失后无法解密，切勿与备份放在一起。',wraplength=450).pack(anchor='w',pady=10)
        entry=self.ttk.Entry(frame,width=49,show='*',exportselection=False,font='TkFixedFont')
        entry.insert(0,key);entry.config(state='readonly');entry.pack(fill='x',ipady=5)
        visible=self.tk.BooleanVar(win); saved=self.tk.BooleanVar(win)
        self.ttk.Checkbutton(frame,text='显示密钥',variable=visible,command=lambda:entry.config(show='' if visible.get() else '*')).pack(anchor='w',pady=8)
        def accept():saved.set(True);win.destroy()
        self.ttk.Button(frame,text='我已保存密钥，继续导出',command=accept).pack(side='right',pady=6)
        self.ttk.Button(frame,text='取消',command=win.destroy).pack(side='right',padx=8)
        win.bind('<Escape>',lambda e:win.destroy());win.update_idletasks()
        win.geometry('+%d+%d'%(max(0,(win.winfo_screenwidth()-win.winfo_width())//2),max(0,(win.winfo_screenheight()-win.winfo_height())//2)))
        win.lift();win.focus_force();win.grab_set();self.root.wait_window(win)
        if not saved.get():raise Cancelled()

    def confirm(self,title,text):
        if not self.box.askyesno(title,text,parent=self.root,default='no'):raise Cancelled()


def unchanged(root,s):
    require(scan(root)['revision']==s['revision'],'配置已变更，请刷新后重新选择。')


def export_file(root,s,ids,encrypted,ui):
    require(encrypted or not any(m['sensitive'] and m['id'] in ids for m in items(s)),'请开启加密，或取消勾选敏感项。')
    data=select(s,ids)
    blob,key=pack(data,encrypted)
    target=ui.path(True)
    require(root not in target.parents,'备份必须保存在配置档案目录之外。')
    previous=readfile(target,MAX*5) if target.exists() else None
    if previous is not None:ui.confirm('确认覆盖','所选备份已经存在，是否替换？')
    if key:ui.show_key(key)
    require(unpack(blob,key)==data)
    unchanged(root,s)
    require((readfile(target,MAX*5) if target.exists() else None)==previous,'保存位置已变化，请重新选择。')
    atomic(target,blob)


def preview_file(root,s,ui):
    source=ui.path(False)
    raw=readfile(source,MAX*5)
    try:locked=envelope(raw)['mode']!='plain'
    except Exception:raise Invalid('不是受支持的备份文件，或文件已损坏。') from None
    data=unpack(raw,ui.request_key() if locked else None)
    unchanged(root,s)
    return data


class Service:
    def __init__(self,root,folder):
        self.root=root;self.vault=Vault(folder);self.preferences=WritePreference(folder);self.sessions={};self.lock=threading.Lock()

    def writes_enabled(self):return self.preferences.enabled()

    def keep(self,session,state):
        token=secrets.token_hex(16)
        with self.lock:
            require(len(self.sessions)<12,'打开的预览过多，请关闭不使用的页面。')
            self.sessions[session]=(token,time.monotonic(),state)
        return token

    def expire(self):
        with self.lock:
            for k,(_,tick,_) in list(self.sessions.items()):
                if time.monotonic()-tick>=600:self.sessions.pop(k)

    def run(self,req):
        session=req['session'];action=req['action']
        with self.lock: prev=self.sessions.pop(session,None)
        if action=='cancel':return {'message':'已取消。'}
        if action=='write_preference':
            enabled=req.get('enabled')
            require(type(enabled) is bool,'写入设置无效。')
            if enabled:
                with Native() as ui:ui.confirm('允许修改本机配置','启用后，只有点击「应用配置」并确认时，才会写入 config.yaml、mcp.json 或 AGENTS.md。关闭此开关会同时阻止恢复上次未完成的回滚。继续启用？')
            self.preferences.set(enabled)
            return {'writes_enabled':self.writes_enabled(),'message':'本机配置写入已'+('启用' if enabled else '关闭')+'。'}
        require(action in ('scan','preview','export','apply'),'不支持的操作。')
        if action in ('scan','preview'):
            s=scan(self.root)
            notices=list(s['notices'])
            if self.vault.pending():notices.append('检测到未完成的恢复。'+('可选择回滚。' if self.writes_enabled() else '当前写入已关闭，回滚操作不可用。'))
            data=None
            if action=='preview':
                with Native() as ui:
                    if self.vault.pending() and self.writes_enabled():
                        try:
                            ui.confirm('恢复上一次操作','上次写入未完成。是否先用本机加密副本回滚？选“否”仅预览，不写入。')
                            self.vault.restore(self.root,enabled=True);s=scan(self.root);notices=list(s['notices'])
                        except Cancelled:pass
                        except Exception:notices.append('回滚未完成，已保留恢复材料。本次仅供预览。')
                    elif self.vault.pending():notices.append('检测到未完成的恢复。写入本机配置当前关闭，本次仅供预览，不会执行回滚。')
                    data=preview_file(self.root,s,ui)
                listing=preview(s,data)
                if self.vault.pending():
                    for item in listing:item['status']='不可用'
                notices.append('仅从可信备份恢复。导入的 MCP 默认禁用；更换服务地址时不沿用旧凭据。')
            else:listing=items(s)
            token=self.keep(session,(s['revision'],data))
            return {'revision':token,'items':listing,'notices':notices,'writes_enabled':self.writes_enabled()}
        require(prev and prev[0]==req.get('revision') and time.monotonic()-prev[1]<600,'预览已失效，请刷新后重试。')
        revision,data=prev[2];s=scan(self.root)
        require(s['revision']==revision,'配置已变更，请刷新后重新选择。')
        ids=req.get('ids');require(type(ids) is list and ids and all(type(i) is str for i in ids))
        if action=='export' and data is None:
            with self.lock:self.sessions[session]=prev
            with Native() as ui:export_file(self.root,s,ids,req['encrypted'],ui)
            return {'message':'备份已保存。'}
        require(action=='apply' and data is not None)
        require(self.writes_enabled(),'写入本机配置当前处于关闭状态，请先在导入页启用开关。')
        with self.lock:self.sessions[session]=prev
        choices=preview(s,data);mapping={i['id']:i for i in choices}
        for i in ids:
            require(i in mapping and mapping[i]['status'] in ('新增','冲突'))
            parent=mapping[i].get('requires')
            require(not parent or parent in ids or mapping[parent]['status']=='不变','请同时选择密钥对应的供应商。')
        changes=merge(s,data,ids)
        with Native() as ui:
            warnings=['将更新以下用户级文件：',', '.join(changes),'未选择的配置将保留。']
            if FILES[0] in changes:warnings.append('YAML 将重新排版，注释不会保留。接口地址变化时原凭据将移除。')
            if FILES[1] in changes:warnings.append('恢复的 MCP 保持禁用，请在设置中检查后启用。')
            if FILES[2] in changes:warnings.append('个人规则将被替换，可能改变后续对话行为。')
            ui.confirm('确认写入本机配置','\n\n'.join(warnings+['确认应用这些更改？']))
        require(self.writes_enabled(),'写入本机配置当前处于关闭状态，拒绝应用。')
        commit(self.root,s,changes,self.vault,writes_enabled=True)
        with self.lock:self.sessions.clear()
        return {'message':'已恢复，请在新对话中确认效果。'}


def main():
    logging.disable(logging.CRITICAL)
    service=None
    def cleanup():
        while True:
            time.sleep(30)
            if service:service.expire()
    threading.Thread(target=cleanup,daemon=True).start()
    for line in sys.stdin.buffer:
        try:
            req=json.loads(line)
            if service is None:
                service=Service(Path(req['profile']),Path(req['storage']))
            result=dict(ok=True,**service.run(req))
        except Cancelled:result=dict(ok=False,cancelled=True,error='操作已取消。')
        except Invalid as e:result=dict(ok=False,error=str(e) or '配置校验失败。')
        except Exception as e:
            result=dict(ok=False,error='本机窗口不可用，请检查 Tk 和图形环境。' if type(e).__name__ in ('TclError','ImportError','ModuleNotFoundError') else '文件不可访问、内容无效或操作失败，请检查后重试。')
        sys.stdout.buffer.write(dump(result)+b'\n');sys.stdout.buffer.flush()
        del line,result


if __name__=='__main__':main()
