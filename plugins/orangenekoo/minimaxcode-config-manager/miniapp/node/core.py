"""Strict local profile reader and versioned, authenticated transport."""
import base64
import copy
import hashlib
import json
import os
import re
import stat
from urllib.parse import urlsplit
import yaml
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

FILES = ('config.yaml', 'mcp.json', 'AGENTS.md')
MAX = 4 * 1024 * 1024
AAD = b'OrangeNekoo/config-manager/1/AES-256-GCM'
MODEL = {'name','enabled','limit','modalities','attachment','reasoning','thinking',
         'contextWindowOptions','options','contextWindowOptionHints','contextWindowOptionBadges'}
PREFS = {'defaultModel':'默认模型','defaultModelThinking':'思考强度','defaultModelVariant':'默认变体'}
SERVICE = {'command','type','args','enabled','env','headers','url','description','timeout'}


class Invalid(Exception):
    pass


def require(ok, msg='配置不符合允许的格式，请检查文件。'):
    if not ok:
        raise Invalid(msg)


def unique(pairs):
    result = {}
    for k, v in pairs:
        require(type(k) is str and k not in result and k not in ('__proto__','prototype','constructor','<<'))
        result[k] = v
    return result


class Strict(yaml.SafeLoader):
    def compose_node(self, parent, index):
        require(not self.check_event(yaml.AliasEvent))
        return super().compose_node(parent,index)

    def construct_mapping(self, node, deep=False):
        return unique(self.construct_pairs(node, deep=deep))


def parse(raw, kind):
    text = raw.decode('utf-8-sig')
    if kind == FILES[2]:
        return text
    if kind == FILES[0]:
        val = yaml.load(text, Loader=Strict)
    else:
        val = json.loads(text, object_pairs_hook=unique, parse_constant=lambda _:require(False))
    require(isinstance(val,dict))
    json.dumps(val, allow_nan=False)
    return val


def readfile(path, limit=MAX):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_size <= limit and
            not (getattr(st,'st_file_attributes',0) & 1024))
    with path.open('rb') as f:
        require(os.path.samestat(st,os.fstat(f.fileno())))
        raw = f.read(limit+1)
    require(len(raw)<=limit)
    return raw


def short(s, n=240):
    return isinstance(s,str) and 0<len(s)<=n and not re.search(r'[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]',s)


def ident(s):
    return short(s) and not re.search(r'[:?&#@\\=]',s) and not re.search(r'(?i)(?:sk-|bearer |token=)',s)


def endpoint(s):
    require(short(s,2048))
    u=urlsplit(s)
    require(u.scheme in ('http','https') and u.hostname and not u.username and not u.password and not u.fragment and not u.query and '\\' not in s)
    return u


def safe_url(s):
    u=endpoint(s)
    return bool(re.fullmatch(r'/(?:v[0-9]+(?:beta)?|api|openai|compatible-mode|anthropic|api/v[0-9]+|openai/v[0-9]+)/?|/?',u.path))


def subset(d, fields):
    require(isinstance(d,dict))
    return {k:v for k,v in d.items() if k in fields}


def model_info(m):
    out=subset(m,MODEL)
    for k,v in list(out.items()):
        if k=='name': require(short(v))
        elif k in ('enabled','attachment','reasoning'): require(type(v) is bool)
        elif k=='limit':
            out[k]=subset(v,{'context','output'})
            require(all(type(i) is int and 0<i<=100000000 for i in out[k].values()))
        elif k=='modalities':
            out[k]=subset(v,{'input','output'})
            require(all(isinstance(a,list) and all(ident(x) for x in a) for a in out[k].values()))
        elif k=='thinking':
            out[k]=subset(v,{'effortOptions','defaultEffort','mode','default_value'})
        elif k=='options': out[k]=subset(v,{'reasoningSummary'})
        elif k=='contextWindowOptions':
            if not isinstance(v,list) or not all(type(x) is int for x in v): out.pop(k)
        else: out.pop(k)
    for k in ('thinking','options'):
        if k not in out: continue
        for field,v in list(out[k].items()):
            if field=='effortOptions':
                if not isinstance(v,list) or not all(ident(i) for i in v): out[k].pop(field)
            elif not (ident(v) or type(v) is bool):out[k].pop(field)
    return out


def provider(p):
    out=subset(p,{'kind','name','enabled','api','models','options'})
    require(short(out.get('api')) and isinstance(out.get('models'),dict) and out['models'])
    for k in ('kind','name'):
        if k in out: require(short(out[k]))
    if 'enabled' in out: require(type(out['enabled']) is bool)
    opt=subset(out.get('options'),{'apiKey','baseURL','authMode'})
    endpoint(opt.get('baseURL'))
    if 'apiKey' in opt and not short(opt['apiKey'],16384):opt.pop('apiKey')
    if 'authMode' in opt:require(ident(opt['authMode']))
    out['options']=opt
    require(all(ident(k) for k in out['models']))
    out['models']={k:model_info(v) for k,v in out['models'].items()}
    return out


def service(p):
    require(isinstance(p,dict) and not p.get('builtin'))
    out=subset(p,SERVICE)
    if out.get('type')=='stdio':
        require(short(out.get('command'),4096) and not {'url','headers'}.intersection(out))
        require(isinstance(out.get('args',[]),list) and all(isinstance(x,str) and len(x)<65536 for x in out.get('args',[])))
    else:
        require(out.get('type') in ('sse','http','streamable-http') and not {'command','args','env'}.intersection(out))
        endpoint(out.get('url'))
    for k in ('headers','env'):
        obj=out.get(k,{})
        require(isinstance(obj,dict) and all(short(n) and isinstance(v,str) and len(v)<65536 for n,v in obj.items()))
        require(not any(re.search('cookie|oauth|refresh.?token|session.?token',n,re.I) for n in obj))
    if 'enabled' in out:require(type(out['enabled']) is bool)
    if 'description' in out: require(isinstance(out['description'],str))
    if 'timeout' in out:require(type(out['timeout']) is int and out['timeout']>0)
    return out


def pref(k,v):
    require(k in PREFS)
    if k=='defaultModelThinking':
        require(isinstance(v,dict) and ident(v.get('effort')))
        return {'effort':v['effort']}
    if k=='defaultModel':
        require(short(v) and '://' not in v and all(ident(i) for i in v.split(':')))
    else: require(ident(v))
    return v


def scan(root):
    require(root.is_dir() and root.resolve()==root.absolute(), '无法确认当前配置档案。')
    s={'raw':{},'docs':{},'bad':set(),'notices':[],'data':{}}
    digest=hashlib.sha256()
    for name in FILES:
        digest.update(name.encode())
        try:
            raw=readfile(root/name)
            digest.update(hashlib.sha256(raw).digest())
            doc=parse(raw,name)
            if name==FILES[1]: require(isinstance(doc.get('mcpServers'),dict))
            if name==FILES[0]: require(isinstance(doc.get('custom_provider',{}),dict))
            s['raw'][name]=raw
            s['docs'][name]=doc
        except FileNotFoundError:
            s['notices'].append(name+' 未找到。')
        except Exception:
            digest.update(b'!')
            s['bad'].add(name)
            s['notices'].append(name+' 不可读、超限或格式不受支持。')
    s['revision']=digest.hexdigest()
    cfg=s['docs'].get(FILES[0],{})
    for group,source,fn in [('providers',cfg.get('custom_provider',{}),provider),('servers',s['docs'].get(FILES[1],{}).get('mcpServers',{}),service)]:
        count=0
        for k,v in source.items():
            try:
                require(ident(k))
                value=fn(v)
                s['data'].setdefault(group,{})[k]=value
            except Exception:count+=1
        if count:s['notices'].append(('模型供应商' if group=='providers' else 'MCP 服务')+'：'+str(count)+' 项非用户配置或格式不支持，未纳入。')
    for k in PREFS:
        if k not in cfg: continue
        try: value=pref(k,cfg[k])
        except Invalid:
            s['notices'].append(PREFS[k]+' 格式不支持。');continue
        s['data'].setdefault('prefs',{})[k]=value
    rules=s['docs'].get(FILES[2],'')
    if rules.strip():s['data']['rules']=rules
    elif FILES[2] in s['docs']: s['notices'].append('个人规则为空。')
    return s


def secrets_in(data):
    vals=[p['options'].get('apiKey','') for p in data.get('providers',{}).values()]
    for srv in data.get('servers',{}).values():
        for field in ['headers','env']:
            for name,value in srv.get(field,{}).items():
                if re.search('token|auth|key|password|secret',name,re.I):
                    vals.extend([value,value.split(' ')[-1]])
    return {v for v in vals if v}


def contains(value,hidden):
    if isinstance(value,dict):return any(contains(k,hidden) or contains(v,hidden) for k,v in value.items())
    if isinstance(value,list):return any(contains(x,hidden) for x in value)
    return isinstance(value,str) and any(secret in value for secret in hidden)


def rows(data):
    out=[];hidden=secrets_in(data)
    def add(pair,group,label,detail,secret=False,parent=None):
        ident_=hashlib.sha256(dump(pair)).hexdigest()[:24]
        if contains(label,hidden):label='已隐藏敏感名称'
        if contains(detail,hidden):detail='已隐藏敏感信息'
        meta=dict(id=ident_,group=group,label=label,detail=detail,sensitive=secret)
        if parent:meta['requires']=parent
        out.append((meta,pair))
        return ident_
    for k,p in data.get('providers',{}).items():
        opt=p['options']; public=copy.deepcopy(p);public['options'].pop('apiKey',None)
        private=not safe_url(opt['baseURL']) or contains([k,public],hidden)
        parent=add(('providers',k),'模型与供应商',k,str(len(p['models']))+' 个模型 · 不含密钥',private)
        for mid in p['models']:
            add(('models',(k,mid)),'模型选择',mid,k,private,parent)
        if opt.get('apiKey'):add(('keys',k),'模型密钥',k,'仅随对应供应商加密迁移',True,parent)
    for k,v in data.get('prefs',{}).items():add(('prefs',k),'默认模型偏好',PREFS[k],'用户级设置',contains(v,hidden))
    for k,v in data.get('servers',{}).items():add(('servers',k),'用户 MCP',k,v['type']+' · 恢复后默认禁用',True)
    if 'rules' in data:add(('rules',None),'个人规则','AGENTS.md','用户级指令 · 不含项目规则',True)
    return out


def items(snapshot):return [m for m,_ in rows(snapshot['data'])]


def choose(data,ids):
    table=rows(data)
    require(isinstance(ids,list) and ids and all(type(i) is str for i in ids) and len(set(ids))==len(ids),'请选择有效的配置项。')
    chosen={p for m,p in table if m['id'] in ids}
    require(len(chosen)==len(ids),'选择已失效，请刷新。')
    return chosen


def select(snapshot,ids):
    data=snapshot['data']; chosen=choose(data,ids); out={}
    for m,(group,k) in rows(data):
        if (group,k) not in chosen:continue
        if group in ('keys','models'):
            require(('providers',k if group=='keys' else k[0]) in chosen,'请同时勾选对应的供应商。');continue
        if group=='rules': out[group]=data[group];continue
        obj=copy.deepcopy(data[group][k])
        if group=='providers':
            obj['models']={mid:v for mid,v in obj['models'].items() if ('models',(k,mid)) in chosen}
            require(obj['models'],'每个选中的供应商至少需要一个模型。')
            if ('keys',k) not in chosen:obj['options'].pop('apiKey',None)
        out.setdefault(group,{})[k]=obj
    return out


def validate(data, encrypted):
    require(type(data) is dict and data and set(data)<={'providers','prefs','servers','rules'})
    for g,v in data.items():
        if g=='rules':
            require(isinstance(v,str) and v.strip() and '\0' not in v and len(v.encode())<=MAX);continue
        require(type(v) is dict and 0<len(v)<=2048)
        for k,obj in v.items():
            require(ident(k))
            result=pref(k,obj) if g=='prefs' else provider(obj) if g=='providers' else service(obj)
            require(obj==result)
    require(encrypted or not any(m['sensitive'] for m,_ in rows(data)), '请开启加密，或取消勾选需要加密的项目。')


def encode(b):return base64.urlsafe_b64encode(b).decode('ascii').rstrip('=')


def decode(text):
    require(isinstance(text,str))
    b=base64.urlsafe_b64decode(text+'='*(-len(text)%4))
    require(encode(b)==text)
    return b


def dump(x):return json.dumps(x,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode()


def pack(data, encrypted):
    require(type(encrypted) is bool)
    validate(data,encrypted)
    raw=dump(data);require(len(raw)<=MAX*3,'所选内容过大。')
    envelope={'format':'mcode-config','v':1,'mode':'AES-256-GCM' if encrypted else 'plain'}
    if not encrypted:return dump(dict(envelope,data=data)),None
    key=AESGCM.generate_key(bit_length=256);nonce=os.urandom(12)
    sealed=AESGCM(key).encrypt(nonce,raw,AAD)
    return dump(dict(envelope,nonce=encode(nonce),ciphertext=encode(sealed[:-16]),tag=encode(sealed[-16:]))),encode(key)


def envelope(blob):
    require(0<len(blob)<=MAX*5)
    x=parse(blob,'json')
    require(x.get('format')=='mcode-config' and type(x.get('v')) is int and x['v']==1 and x.get('mode') in ('plain','AES-256-GCM'))
    require(set(x)=={'format','v','mode'}|({'data'} if x['mode']=='plain' else {'nonce','ciphertext','tag'}))
    return x


def unpack(blob, key):
    try:
        x=envelope(blob); encrypted=x['mode']!='plain'
        if encrypted:
            k,nonce,tag=map(decode,(key,x['nonce'],x['tag']))
            require(len(k)==32 and len(nonce)==12 and len(tag)==16)
            data=parse(AESGCM(k).decrypt(nonce,decode(x['ciphertext'])+tag,AAD),'json')
        else: data=x['data']
        validate(data,encrypted)
        return data
    except Exception:
        raise Invalid('密钥错误、备份损坏或格式不受支持。') from None
