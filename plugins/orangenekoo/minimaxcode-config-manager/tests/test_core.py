import sys, json, os, unittest, tempfile, secrets
from pathlib import Path
from unittest.mock import patch
import yaml
BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE.parent / 'miniapp/node'))


class Core(unittest.TestCase):
    def setUp(self):
        self.assertTrue((BASE.parent / 'miniapp/node/core.py').exists(), '尚未实现配置编解码')
        import core
        self.c = core
        self.temp = tempfile.TemporaryDirectory(dir=BASE)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.secret = secrets.token_urlsafe(30)
        self.cfg = {'custom_provider': {'demo': {'name':'Demo', 'api':'openai','options':{'baseURL':'https://example.org/v1','apiKey':self.secret}, 'models':{'m':{'name':'M','enabled':True}}}},'defaultModel':'demo/m','defaultModelThinking':{'effort':'low'},'defaultModelVariant':'standard','unrelated':17}
        self.mcp = {'mcpServers':{'one':{'type':'stdio','command':'node','args':['example.js'],'env':{'KEY':self.secret},'enabled':True}}}
        self.write()
        (self.root/'AGENTS.md').write_bytes('规则'.encode())
        self.s = core.scan(self.root)
        self.items = core.items(self.s)
        self.ids = [i['id'] for i in self.items]
        self.data = core.select(self.s,self.ids)

    def write(self):
        (self.root/'config.yaml').write_bytes(yaml.safe_dump(self.cfg).encode())
        (self.root/'mcp.json').write_bytes(json.dumps(self.mcp).encode())

    def test_selection_and_privacy(self):
        self.assertNotIn(self.secret,json.dumps(self.items))
        self.assertNotIn('unrelated',str(self.data))
        self.assertEqual(set(self.data),{'providers','prefs','servers','rules'})
        self.assertEqual(self.data['rules'],'规则')
        self.assertEqual(self.data['providers']['demo']['options']['apiKey'],self.secret)
        self.assertEqual(self.data['servers']['one']['env']['KEY'],self.secret)
        self.assertRaises(self.c.Invalid,self.c.select,self.s,[])
        self.assertRaises(self.c.Invalid,self.c.select,self.s,['bogus'])

    def test_plain(self):
        c=self.c
        self.assertRaises(c.Invalid,c.pack,self.data,False)
        safe=c.select(self.s,[i['id'] for i in self.items if not i['sensitive']])
        blob,key=c.pack(safe,False)
        self.assertFalse(key)
        self.assertNotIn(self.secret.encode(),blob)
        self.assertEqual(c.unpack(blob,None),safe)
        self.assertRaises(c.Invalid,c.pack,{'plugins':[]},True)
        self.assertRaises(c.Invalid,c.pack,{'rules':'hello'},False)
        self.assertRaises(c.Invalid,c.pack,{'prefs':{'defaultModel':'a','apiKey':'bad'}},False)

    def test_auth(self):
        c=self.c
        blob,key=c.pack(self.data,True)
        other,k=c.pack(self.data,True)
        self.assertNotEqual(k,key)
        self.assertNotEqual(blob,other)
        self.assertNotIn(key.encode(),blob)
        self.assertEqual(c.unpack(blob,key),self.data)
        for broken,secret in [(blob,k),(blob,None),(blob[:-2],key),(b'{"v":1,"v":2}',key)]:
            self.assertRaises(c.Invalid,c.unpack,broken,secret)
        for part in ['nonce','ciphertext','tag']:
            x=json.loads(blob); x[part]=('A' if x[part][0]!='A' else 'B')+x[part][1:]
            self.assertRaises(c.Invalid,c.unpack,json.dumps(x).encode(),key)

    def test_malformed_source(self):
        (self.root/'config.yaml').write_bytes(b'defaultModel: a\ndefaultModel: b')
        (self.root/'mcp.json').write_bytes(b'{"mcpServers":{},"mcpServers":{}}')
        s=self.c.scan(self.root)
        self.assertEqual(len(self.c.items(s)),1)
        self.assertTrue(s['notices'])
        self.assertNotEqual(s['revision'],self.s['revision'])

    def test_default_id(self):
        self.assertEqual(self.c.pref('defaultModel','custom:demo/m'),'custom:demo/m')
        self.assertRaises(self.c.Invalid,self.c.pref,'defaultModel','https://example.org/path')

    def test_preserve_existing_key_and_disable_service(self):
        from storage import merge, preview
        self.data['providers']['demo']['options'].pop('apiKey')
        self.data['providers']['demo']['name']='Changed'
        result=merge(self.s,self.data,None)
        self.assertEqual(yaml.safe_load(result['config.yaml'])['custom_provider']['demo']['options']['apiKey'],self.secret)
        self.assertTrue(any(i['status']=='冲突' for i in preview(self.s,self.data)))
        self.assertNotIn(self.secret,str(preview(self.s,self.data)))

    def test_write_preference_defaults_off_and_persists(self):
        import bridge
        from contextlib import nullcontext
        from unittest.mock import Mock
        service=bridge.Service(self.root,self.root/'vault')
        ui=Mock()
        with patch.object(bridge,'Native',lambda:nullcontext(ui)):
            result=service.run(dict(action='scan',session='1'))
            self.assertFalse(result['writes_enabled'])
            enabled=service.run(dict(action='write_preference',session='1',enabled=True))
            self.assertTrue(enabled['writes_enabled'])
            ui.confirm.assert_called_once()
            disabled=service.run(dict(action='write_preference',session='1',enabled=False))
            self.assertFalse(disabled['writes_enabled'])
            enabled=service.run(dict(action='write_preference',session='1',enabled=True))
            self.assertTrue(enabled['writes_enabled'])
        restarted=bridge.Service(self.root,self.root/'vault')
        self.assertTrue(restarted.writes_enabled())
        self.assertTrue(restarted.run(dict(action='scan',session='2'))['writes_enabled'])

    def test_default_off_blocks_apply_and_vault_rollback(self):
        import bridge, storage
        from unittest.mock import Mock
        service=bridge.Service(self.root,self.root/'vault')
        source=self.root/'AGENTS.md'
        original=source.read_bytes()
        vault=service.vault
        vault.save(self.root,self.s,{'AGENTS.md':b'changed'})
        self.assertRaises(self.c.Invalid,vault.restore,self.root)
        self.assertRaises(self.c.Invalid,storage.commit,self.root,self.s,{'AGENTS.md':b'forbidden'},vault)
        self.assertEqual(source.read_bytes(),original)
        with patch.object(bridge,'preview_file',return_value=self.data), patch.object(bridge,'Native') as native:
            result=service.run(dict(action='preview',session='1'))
        self.assertTrue(vault.pending())
        self.assertIn('仅供预览',str(result['notices']))
        self.assertFalse(any(x['status']!='不可用' for x in result['items']))
        self.assertRaises(self.c.Invalid,service.run,dict(action='apply',session='1',revision=result['revision'],ids=[x['id'] for x in result['items']]))
        self.assertEqual(source.read_bytes(),original)
        vault.restore(self.root,enabled=True)
        self.assertEqual(source.read_bytes(),original)

    def test_lifecycle(self):
        import bridge
        from contextlib import nullcontext
        from unittest.mock import Mock
        ui=Mock()
        root=self.root/'source'
        root.mkdir()
        for name in self.c.FILES:(self.root/name).rename(root/name)
        path=self.root/'sample.mcodebackup'
        ui.path.return_value=path
        service=bridge.Service(root,self.root/'vault')
        def call(action, **args):return service.run(dict(action=action,session='1',**args))
        with patch.object(bridge,'Native',lambda:nullcontext(ui)):
            scan=call('scan')
            call('export',revision=scan['revision'],encrypted=True,ids=self.ids)
            self.assertNotIn(self.secret.encode(),path.read_bytes())
            ui.request_key.return_value=ui.show_key.call_args.args[0]
            (root/'AGENTS.md').write_bytes(b'changed')
            draft=call('preview')
            self.assertNotIn(self.secret,str(draft))
            ids=[m['id'] for m in draft['items'] if m['label']=='AGENTS.md']
            call('cancel')
            self.assertRaises(self.c.Invalid,call,'apply',revision=draft['revision'],ids=ids)
            self.assertEqual((root/'AGENTS.md').read_bytes(),b'changed')
            draft=call('preview')
            self.assertFalse(draft['writes_enabled'])
            self.assertRaises(self.c.Invalid,call,'apply',revision=draft['revision'],ids=ids)
            call('write_preference',enabled=True)
            draft=call('preview')
            call('apply',revision=draft['revision'],ids=ids)
            self.assertEqual((root/'AGENTS.md').read_text('utf-8'),'规则')
            self.assertEqual(json.loads((root/'mcp.json').read_bytes()),self.mcp)

    def test_stale_export(self):
        import bridge
        from unittest.mock import Mock
        ui=Mock(); ui.path.return_value=self.root/'never.mcodebackup'
        root=self.root/'profile';root.mkdir()
        for name in self.c.FILES:(self.root/name).rename(root/name)
        ui.show_key.side_effect=lambda key:(root/'AGENTS.md').write_bytes(b'changed')
        self.assertRaises(self.c.Invalid,bridge.export_file,root,self.s,self.ids,True,ui)
        self.assertFalse(ui.path.return_value.exists())

    def test_untrusted_sections(self):
        invalid=[{'plugins':[]},{'tasks':{}},{'rules':'x'},{'servers':self.data['servers']},self.data]
        for data in invalid:
            raw=json.dumps({'v':1,'mode':'plain','format':'mcode-config','data':data}).encode()
            self.assertRaises(self.c.Invalid,self.c.unpack,raw,None)

    def test_stable_ids(self):
        import copy
        original={i['label']+i['group']:i['id'] for i in self.items}
        source=self.cfg['custom_provider']
        self.cfg['custom_provider']={'alpha':copy.deepcopy(source['demo']),**source}
        self.write()
        for m in self.c.items(self.c.scan(self.root)):
            if m['label']=='demo':self.assertEqual(m['id'],original['demo'+m['group']])

    def test_duplicate_secret(self):
        self.cfg['custom_provider']['demo']['name']=self.secret
        self.write(); snap=self.c.scan(self.root)
        allowed=[x['id'] for x in self.c.items(snap) if not x['sensitive']]
        self.assertNotIn(self.secret,str(self.c.select(snap,allowed)))
        self.cfg['custom_provider']={self.secret:self.cfg['custom_provider']['demo']}
        self.write(); self.assertNotIn(self.secret,str(self.c.items(self.c.scan(self.root))))

    def test_keep_model_fields(self):
        import storage
        self.cfg['custom_provider']['demo']['models']['m']['other']=19
        self.write();s=self.c.scan(self.root)
        self.data['providers']['demo']['models']['m']['name']='Updated'
        after=yaml.safe_load(storage.merge(s,self.data,None)['config.yaml'])
        self.assertEqual(after['custom_provider']['demo']['models']['m']['other'],19)
        self.assertTrue(any(m['label']=='m' and m['status']=='冲突' for m in storage.preview(s,self.data)))

    def test_model_selection(self):
        self.cfg['custom_provider']['demo']['models']['second']={'name':'Second'}
        self.write();s=self.c.scan(self.root)
        chosen=[i['id'] for i in self.c.items(s) if i['label']!='second']
        self.assertEqual(list(self.c.select(s,chosen)['providers']['demo']['models']),['m'])

    def test_mcp_absolute_path(self):
        import storage
        self.data['servers']['one']['command']='C:/external/tool.exe'
        row=next(m for m in storage.preview(self.s,self.data) if m['label']=='one')
        self.assertEqual(row['status'],'不可用')
        self.assertRaises(self.c.Invalid,storage.merge,self.s,self.data,None)

    def test_pending_preview(self):
        import bridge
        from contextlib import nullcontext
        from unittest.mock import Mock
        service=bridge.Service(self.root,self.root/'vault')
        service.vault.save(self.root,self.s,{'AGENTS.md':b'x'})
        ui=Mock();ui.confirm.side_effect=bridge.Cancelled()
        with patch.object(bridge,'Native',lambda:nullcontext(ui)), patch.object(bridge,'preview_file',return_value=self.data):
            result=service.run(dict(action='preview',session='1'))
            self.assertTrue(result['items']);self.assertTrue(service.vault.pending())
        service.vault.clear()

    def test_merge(self):
        from storage import merge
        self.data['providers']['demo']['options']={'baseURL':'https://different.example.org'}
        changes=merge(self.s,self.data,None)
        cfg=yaml.safe_load(changes['config.yaml'])
        self.assertEqual(cfg['unrelated'],17)
        self.assertNotIn('apiKey',cfg['custom_provider']['demo']['options'])
        self.assertFalse(json.loads(changes['mcp.json'])['mcpServers']['one']['enabled'])

    def test_rollback_and_race(self):
        import storage
        new={'AGENTS.md':b'new','mcp.json':b'{"mcpServers":{}}'}
        before={n:(self.root/n).read_bytes() for n in new}
        vault=storage.Vault(self.root/'vault')
        original=storage.atomic
        def fail(path,raw):
            if path.name=='mcp.json' and raw==new['mcp.json']: raise OSError('simulated')
            original(path,raw)
        with patch.object(storage,'atomic',fail):
            self.assertRaises(self.c.Invalid,storage.commit,self.root,self.s,new,vault,writes_enabled=True)
        self.assertEqual(before,{n:(self.root/n).read_bytes() for n in new})
        self.assertFalse(vault.pending())
        storage.commit(self.root,self.s,new,vault,writes_enabled=True)
        self.assertEqual((self.root/'AGENTS.md').read_bytes(),b'new')
        self.assertRaises(self.c.Invalid,storage.commit,self.root,self.s,before,vault,writes_enabled=True)


if __name__=='__main__': unittest.main()
