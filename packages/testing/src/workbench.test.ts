import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './helpers.ts';
import { relativeParts } from '../../../apps/gateway/src/workbench-files.ts';
import { terminalContext,terminalContextKey } from '../../protocol/src/terminal-context.ts';

test('project paths reject traversal, absolute paths, empty segments and backslashes',()=>{
  assert.deepEqual(relativeParts('src/components/App.tsx'),['src','components','App.tsx']);
  assert.deepEqual(relativeParts(''),[]);
  for(const input of ['../secret','src/../secret','/etc/passwd','src//file','src/./file','src\\file','bad\0name'])
    assert.throws(()=>relativeParts(input));
});
test('shell and project filesystem are disabled unless the host explicitly opts in',async()=>{
  const f=await fixture({startRuntime:false});
  try{
    const context=terminalContext(f.session);
    const key=context?terminalContextKey(context):'';
    const base='/api/sessions/'+f.session.id;
    const status=await f.gateway.app.inject({url:base+'/workbench-terminal',headers:f.headers});
    assert.equal(status.json().available,false);
    assert.notEqual((await f.gateway.app.inject({method:'POST',url:base+'/workbench-terminal',headers:f.headers,payload:{key}})).statusCode,200);
    assert.notEqual((await f.gateway.app.inject({url:base+'/workbench-files?'+new URLSearchParams({relative:'',context:key}),headers:f.headers})).statusCode,200);
    assert.equal(f.gateway.store.db.prepare('SELECT count(*) AS n FROM workbench_shells').get()?.n,0);
  }finally{await f.close();}
});
test('published HTML preview requires session access and returns an opaque, network-denied sandbox',async()=>{
  const f=await fixture({startRuntime:false});
  try{
    const {app,store}=f.gateway;
    const base='/api/sessions/'+f.session.id;
    const query=new URLSearchParams({requestId:randomUUID(),generation:f.session.generation,name:'demo.html',mime:'text/html',title:'Demo'});
    const html='<html><body><button onclick="this.textContent=1">test</button></body></html>';
    const publish=await app.inject({method:'POST',url:base+'/artifacts?'+query,headers:{...f.headers,'content-type':'application/octet-stream'},payload:Buffer.from(html)});
    assert.equal(publish.statusCode,200,publish.body);
    const file=publish.json().event.data.attachments[0].id;
    const route=base+'/workbench-html/'+file;
    const denied=await app.inject(route);
    assert.equal(denied.statusCode,401);
    const result=await app.inject({url:route,headers:f.headers});
    assert.equal(result.statusCode,200,result.body);
    assert.match(String(result.headers['content-security-policy']),/sandbox allow-scripts;/);
    assert.match(String(result.headers['content-security-policy']),/connect-src 'none'/);
    assert.doesNotMatch(String(result.headers['content-security-policy']),/allow-same-origin/);
    assert.match(result.body,/onclick/);
    const attachments=await app.inject({url:base+'/workbench-artifacts',headers:f.headers});
    assert.equal(attachments.statusCode,200);
    assert.ok(attachments.json().events.some((e:{kind:string})=>e.kind==='artifact.created'));
    const other=randomUUID();
    store.saveSession({...f.session,id:other,nativeSessionId:'other'});
    assert.equal((await app.inject({url:'/api/sessions/'+other+'/workbench-html/'+file,headers:f.headers})).statusCode,404);
  }finally{await f.close();}
});
test('workspace cleanup archives only reviewed ended sessions and protects open or shell-bound work',async()=>{
  const f=await fixture({startRuntime:false});
  try{
    const {store,app}=f.gateway;
    const stale=(id:string)=>({...f.session,id,nativeSessionId:id,status:'ended' as const,connected:false,lastActivity:new Date(Date.now()-40*86400000).toISOString()});
    const eligible='stale-eligible',open='stale-open',shell='stale-shell';
    for(const id of [eligible,open,shell])store.saveSession(stale(id));
    const context=terminalContext(stale(shell));
    assert.ok(context);
    store.db.prepare("INSERT INTO workbench_shells(key,label,state) VALUES(?,?,'ready')").run(terminalContextKey(context),'test');
    const response=await app.inject({method:'POST',url:'/api/workbench/archive',headers:f.headers,payload:{ids:[eligible,open,shell,f.session.id],protectedIds:[open]}});
    assert.equal(response.statusCode,200,response.body);
    assert.deepEqual(response.json().results.map((r:{archived:boolean})=>r.archived),[true,false,false,false]);
    assert.equal(store.db.prepare('SELECT archived FROM session_preferences WHERE session_id=?').get(eligible)?.archived,1);
    assert.ok(store.session(eligible));
    const restore=await app.inject({method:'PATCH',url:'/api/sessions/'+eligible+'/preferences',headers:f.headers,payload:{archived:false}});
    assert.equal(restore.statusCode,200);
  }finally{await f.close();}
});

test('herdr CLI resolves RC_HERDR_BINARY, then ~/.local/bin/herdr, then PATH', async () => {
  const { herdrBinary } = await import('../../../apps/gateway/src/workbench-terminal.ts');
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'herdr-home-'));
  assert.equal(herdrBinary({ RC_HERDR_BINARY: '/opt/herdr' }, home), '/opt/herdr');
  assert.equal(herdrBinary({}, home), 'herdr');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'herdr'), '');
  assert.equal(herdrBinary({}, home), join(home, '.local', 'bin', 'herdr'));
});

test('agent pane keys: opted-in host, admin, exact pane, allow-listed keys, audited',async()=>{
  const closed=await fixture({startRuntime:false});
  try{
    const key=terminalContextKey(terminalContext(closed.session)!);
    const denied=await closed.gateway.app.inject({method:'POST',url:'/api/sessions/'+closed.session.id+'/agent-pane/keys',headers:closed.headers,payload:{key,keys:['enter']}});
    assert.notEqual(denied.statusCode,200);
    assert.equal(closed.mock.keys.length,0);
  }finally{await closed.close();}
  const f=await fixture({startRuntime:false,workbenchTerminalHosts:['test']});
  try{
    const url='/api/sessions/'+f.session.id+'/agent-pane/keys';
    const key=terminalContextKey(terminalContext(f.session)!);
    const sent=await f.gateway.app.inject({method:'POST',url,headers:f.headers,payload:{key,keys:['down','enter']}});
    assert.equal(sent.statusCode,200,sent.body);
    assert.deepEqual(f.mock.keys,[['down','enter']]);
    const audit=f.gateway.store.db.prepare("SELECT count(*) AS n FROM audit WHERE action='workbench.agent_pane.keys'").get() as {n:number};
    assert.equal(audit.n,1);
    // Ctrl chords are keys; raw text, odd chords and stale contexts are refused without sending anything.
    assert.equal((await f.gateway.app.inject({method:'POST',url,headers:f.headers,payload:{key,keys:['ctrl+a']}})).statusCode,200);
    assert.deepEqual(f.mock.keys.at(-1),['ctrl+a']);
    for(const payload of [{key,keys:['ctrl+alt+x']},{key,keys:['y']},{key,keys:['hello']},{key:key+'x',keys:['enter']},{key,keys:[]}])
      assert.notEqual((await f.gateway.app.inject({method:'POST',url,headers:f.headers,payload})).statusCode,200,JSON.stringify(payload));
    assert.equal(f.mock.keys.length,2);
  }finally{await f.close();}
});
test('workbench downloads stream files past the old 20 MiB cap, honor ranges, and listings carry size and mtime',async()=>{
  const fs=await import('node:fs');const os=await import('node:os');const path=await import('node:path');
  const Fastify=(await import('fastify')).default;
  const {sendWorkbenchFile,listEntries}=await import('../../../apps/gateway/src/workbench-files.ts');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wb-dl-'));
  const big=path.join(dir,'flood-55s.mp4');
  const bytes=Buffer.alloc(21*1024*1024+7,1);bytes.write('END',bytes.length-3);
  fs.writeFileSync(big,bytes);fs.writeFileSync(path.join(dir,'a.png'),'png');fs.mkdirSync(path.join(dir,'sub'));
  const app=Fastify();
  app.get('/f',(req,reply)=>sendWorkbenchFile(req,reply,fs.openSync(big,'r'),'flood-55s.mp4'));
  try{
    const whole=await app.inject('/f');
    assert.equal(whole.statusCode,200);
    assert.equal(Number(whole.headers['content-length']),bytes.length);
    assert.equal(whole.rawPayload.length,bytes.length);
    assert.match(String(whole.headers['content-disposition']),/attachment; filename\*=UTF-8''flood-55s\.mp4/);
    const tail=await app.inject({url:'/f',headers:{range:'bytes=-3'}});
    assert.equal(tail.statusCode,206);assert.equal(tail.body,'END');
    assert.equal((await app.inject({url:'/f',headers:{range:'bytes=999999999-'}})).statusCode,416);
    const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY);
    try{
      const entries=listEntries(fd);
      assert.deepEqual(entries.map(e=>[e.name,e.kind,e.size]),[['sub','directory',null],['a.png','file',3],['flood-55s.mp4','file',bytes.length]]);
      assert.ok(entries.every(e=>e.mtime&&!Number.isNaN(Date.parse(e.mtime))));
    }finally{fs.closeSync(fd);}
  }finally{await app.close();fs.rmSync(dir,{recursive:true,force:true});}
});
