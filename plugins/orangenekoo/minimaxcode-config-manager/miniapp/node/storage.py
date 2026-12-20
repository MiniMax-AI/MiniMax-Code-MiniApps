"""Offline diff, merge and transactional writes to the three user files."""
import os
import sys
import json
import stat
import secrets
import copy
import tempfile
import ctypes
import hashlib
import yaml
from core import (FILES, MAX, Invalid, require, rows, choose, scan, readfile, parse,
                  encode, decode, dump, pack, unpack, AESGCM, validate)


def target(group):
    return FILES[2] if group=='rules' else FILES[1] if group=='servers' else FILES[0]


def route(p):
    return (p.get('api'),p.get('kind'),p.get('options',{}).get('baseURL'),p.get('options',{}).get('authMode'))


def portable(server):
    import re
    return not any(re.search(r'(?:^|[=;\s])(?:[a-zA-Z]:[\\/]|/|\\\\|~[/\\])',value)
                   for value in [server.get('command',''),*server.get('args',[]),*server.get('env',{}).values()])


def preview(s,data):
    result=[];local=s['data']; providers=local.get('providers',{})
    for meta,(group,k) in rows(data):
        name=target(group);before=None; blocked=name in s['bad']
        if group=='rules':before=local.get('rules');after=data['rules']
        elif group=='models':
            owner,mid=k
            before=providers.get(owner,{}).get('models',{}).get(mid)
            after=data['providers'][owner]['models'][mid]
            if owner not in providers and owner in s['docs'].get(name,{}).get('custom_provider',{}):blocked=True
        elif group=='keys':
            old=providers.get(k,{})
            before=old.get('options',{}).get('apiKey');after=data['providers'][k]['options']['apiKey']
            if before and route(old)!=route(data['providers'][k]):before=True
        else:
            before=local.get(group,{}).get(k);after=data[group][k]
            if group=='providers':
                before=copy.deepcopy(before);after=copy.deepcopy(after)
                after['options'].pop('apiKey',None);after.pop('models')
                if before:
                    before['options'].pop('apiKey',None);before.pop('models')
                    if route(before)!=route(after):meta['detail']='服务地址或协议改变 · 旧凭据不会沿用'
            elif group=='servers':
                after=dict(after,enabled=False)
                if not portable(after):blocked=True;meta['detail']='包含本机绝对路径，请在目标设备手动配置。'
        state='新增' if before is None else '不变' if before==after else '冲突'
        if before is None and group in ('providers','servers'):
            parent='custom_provider' if group=='providers' else 'mcpServers'
            if k in s['docs'].get(name,{}).get(parent,{}):blocked=True
        meta['status']='不可用' if blocked else state
        result.append(meta)
    return result


def line_end(raw,text):
    style='\r\n' if b'\r\n' in raw else '\n'
    return (b'\xef\xbb\xbf' if raw.startswith(b'\xef\xbb\xbf') else b'')+text.replace('\r\n','\n').replace('\n',style).encode()


def overlay(old,new):
    if not isinstance(old,dict) or not isinstance(new,dict):return copy.deepcopy(new)
    return {**old,**{k:overlay(old.get(k),v) for k,v in new.items()}}


def merge(s,data,ids):
    validate(data,True)
    choices=choose(data,ids) if ids is not None else {p for _,p in rows(data)}
    docs=copy.deepcopy(s['docs']); dirty=set()
    cfg=docs.setdefault(FILES[0],{})
    available=cfg.get('custom_provider',{})
    for k,p in data.get('providers',{}).items():
        meta=('providers',k) in choices; key=('keys',k) in choices
        chosen=[mid for mid in p['models'] if ('models',(k,mid)) in choices]
        if not (chosen or meta or key):continue
        require(FILES[0] not in s['bad'] and (k not in available or k in s['data'].get('providers',{})))
        old=available.get(k,{})
        same=route(old)==route(p)
        require(meta or same,'请同时选择对应供应商。')
        if old and not same:
            require(set(old.get('models',{}))<=set(p['models']), '地址变化会影响本机独有模型，请先手动处理供应商冲突。')
        next_provider=copy.deepcopy(old)
        if meta:
            settings={field:copy.deepcopy(val) for field,val in p.items() if field!='models'}
            settings['options'].pop('apiKey',None)
            if not same:next_provider.pop('options',None)
            next_provider=overlay(next_provider,settings)
        models=next_provider.setdefault('models',{})
        for mid in chosen:models[mid]=overlay(models.get(mid),p['models'][mid])
        require(models,'新增供应商时请至少选择一个模型。')
        if key:next_provider['options']['apiKey']=p['options']['apiKey']
        cfg.setdefault('custom_provider',{})[k]=next_provider
        available=cfg['custom_provider'];dirty.add(FILES[0])
    for group,k in choices:
        if group in ('keys','models','providers'):continue
        name=target(group)
        require(name not in s['bad'],'本地目标不可读，不能覆盖。')
        dirty.add(name)
        if group=='rules': docs[name]=data[group]
        elif group=='servers':
            servers=docs.setdefault(name,{'mcpServers':{}})['mcpServers']
            require(k not in servers or k in s['data'].get('servers',{}))
            require(portable(data[group][k]),'服务路径需要在本机重新设置。')
            servers[k]=dict(data[group][k],enabled=False)
        elif group=='prefs':
            value=data['prefs'][k]
            if k=='defaultModel' and value!=cfg.get(k):
                provider,sep,model=value.partition('/')
                resolved=provider.split(':')[-1]
                require(sep and any(model in available.get(n,{}).get('models',{}) for n in (provider,resolved)),
                        '默认模型在本机不存在，请同时选择对应的供应商和模型，或取消该偏好。')
            if k=='defaultModelThinking':value={**cfg.get(k,{}),**value}
            cfg[k]=value
    changes={}
    for name in FILES:
        if name not in dirty:continue
        old=s['raw'].get(name,b''); val=docs[name]
        if name==FILES[0]:text=yaml.safe_dump(val,sort_keys=False,allow_unicode=True,width=1000)
        elif name==FILES[1]:text=json.dumps(val,indent=2,ensure_ascii=False,allow_nan=False)+'\n'
        else:text=val
        raw=line_end(old,text)
        require(len(raw)<=MAX and (name==FILES[2] or parse(raw,name)==val),'写回校验未通过，已停止。')
        changes[name]=raw
    return changes


def atomic(path,raw):
    if path.exists() or path.is_symlink():
        st=path.lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_nlink==1 and not (getattr(st,'st_file_attributes',0)&1024))
    else:st=None
    fd,temp=tempfile.mkstemp(prefix='.cm-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            if st and os.name!='nt':os.fchmod(f.fileno(),stat.S_IMODE(st.st_mode)&0o600)
            f.write(raw);f.flush();os.fsync(f.fileno())
        if st and os.name=='nt':
            replace=ctypes.WinDLL('kernel32',use_last_error=True).ReplaceFileW
            if not replace(str(path),str(temp),None,0,None,None):raise OSError('replace')
        else:os.replace(temp,path)
    finally:
        if os.path.exists(temp):os.unlink(temp)


def dpapi(data,decrypt=False):
    from ctypes import wintypes as w
    class Blob(ctypes.Structure):
        _fields_=[('cbData',w.DWORD),('pbData',ctypes.c_void_p)]
    buf=ctypes.create_string_buffer(data);src=Blob(len(data),ctypes.addressof(buf));dst=Blob()
    dll=ctypes.windll.crypt32
    fn=dll.CryptUnprotectData if decrypt else dll.CryptProtectData
    require(fn(ctypes.byref(src),None,None,None,None,1,ctypes.byref(dst)), 'Windows 用户数据保护不可用。')
    try:return ctypes.string_at(dst.pbData,dst.cbData)
    finally:ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(dst.pbData))


class WritePreference:
    def __init__(self,folder):
        self.folder=folder
        self.file=folder/'config-manager-preferences.json'

    def enabled(self):
        try:
            value=parse(readfile(self.file,4096),'json')
            return set(value)=={'allow_config_writes'} and value['allow_config_writes'] is True
        except Exception:
            return False

    def set(self,enabled):
        require(type(enabled) is bool,'写入设置无效。')
        self.folder.mkdir(parents=True,exist_ok=True,mode=0o700)
        atomic(self.file,dump({'allow_config_writes':enabled}))
        return self.enabled()


class Vault:
    def __init__(self,folder):
        self.folder=folder
        self.file=folder/'pending.cmrollback'
        self.service='org.orangenekoo.minimaxcode-config-manager'
        self.account=hashlib.sha256(str(folder).encode()).hexdigest()

    def pending(self):return self.file.exists()

    def ring(self):
        try:
            if sys.platform=='darwin':from keyring.backends.macOS import Keyring
            elif sys.platform.startswith('linux'):from keyring.backends.SecretService import Keyring
            else:raise Invalid()
            return Keyring()
        except Exception:raise Invalid('需要可用的系统密钥服务与 Python keyring，未写入配置。') from None

    def save(self,root,s,new):
        self.folder.mkdir(parents=True,exist_ok=True,mode=0o700)
        require(not self.pending() and self.folder.resolve()==self.folder.absolute(),'存在尚未完成的回滚，请先恢复。')
        payload={'root':str(root),'old':{n:encode(s['raw'][n]) if n in s['raw'] else None for n in new},
                 'after':{n:hashlib.sha256(v).hexdigest() for n,v in new.items()}}
        key=AESGCM.generate_key(256);nonce=os.urandom(12)
        blob={'n':encode(nonce),'c':encode(AESGCM(key).encrypt(nonce,dump(payload),b'rollback-v1'))}
        if os.name=='nt':blob['k']=encode(dpapi(key))
        else:self.ring().set_password(self.service,self.account,encode(key))
        atomic(self.file,dump(blob))
        require(self.load(root)==payload,'无法验证本机恢复副本。')

    def load(self,root):
        blob=parse(readfile(self.file,MAX*8),'json')
        key=dpapi(decode(blob['k']),True) if os.name=='nt' else decode(self.ring().get_password(self.service,self.account))
        payload=parse(AESGCM(key).decrypt(decode(blob['n']),decode(blob['c']),b'rollback-v1'),'json')
        require(payload['root']==str(root) and set(payload['old'])<=set(FILES))
        return payload

    def clear(self):
        self.file.unlink()
        if os.name!='nt':
            try:self.ring().delete_password(self.service,self.account)
            except Exception:pass

    def restore(self,root,*,enabled=False):
        require(enabled,'写入本机配置当前处于关闭状态，拒绝回滚。')
        payload=self.load(root)
        for n,prior in payload['old'].items():
            path=root/n
            try:current=readfile(path)
            except FileNotFoundError:current=None
            orig=decode(prior) if prior is not None else None
            if current==orig:continue
            require(current is not None and hashlib.sha256(current).hexdigest()==payload['after'][n],
                    '回滚目标已被其他程序更改，已保留加密副本。')
            if orig is None:path.unlink()
            else:atomic(path,orig)
        self.clear()


def commit(root,s,changes,vault,*,writes_enabled=False):
    require(writes_enabled,'写入本机配置当前处于关闭状态，拒绝应用。')
    require(changes and set(changes)<=set(FILES) and not set(changes)&s['bad'])
    require(scan(root)['revision']==s['revision'],'配置已变更，请重新预览。')
    try:vault.save(root,s,changes)
    except Invalid:raise
    except Exception:raise Invalid('本机加密回滚服务不可用，未修改配置。') from None
    try:
        for n,raw in changes.items():
            path=root/n
            try:current=readfile(path)
            except FileNotFoundError:current=None
            require(current==s['raw'].get(n),'目标已被更改。')
            atomic(path,raw)
            require(readfile(path)==raw)
        vault.clear()
    except Exception:
        try:vault.restore(root,enabled=writes_enabled)
        except Exception:raise Invalid('未能完成回滚，已保留加密恢复材料，请检查目标后重试。') from None
        raise Invalid('写入失败，本次更改已回滚。') from None
