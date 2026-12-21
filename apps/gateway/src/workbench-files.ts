import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Store } from '@harnessrc/storage';
import type { Runtime } from './runtime.ts';
import type { Config } from './config.ts';
import { terminalContext, terminalContextKey } from '../../../packages/protocol/src/terminal-context.ts';
const maxBytes = 20 * 1024 * 1024;
const fail = (message:string,statusCode=409)=>Object.assign(new Error(message),{statusCode});
export function relativeParts(input:string) {
  if (!input) return [];
  const parts=input.split('/');
  if (input.length>4096 || parts.some(p=>!p || p==='.' || p==='..' || p.includes('\\') || p.includes('\0') || p.length>255))
    throw fail('Invalid project-relative path',400);
  return parts;
}
// Linux descriptor-relative traversal prevents intermediate symlink swaps from
// escaping the opened root. Never follow a project symlink, even if internal.
function withDirectory<T>(root:string,parts:string[],run:(fd:number)=>T):T {
  const flags=fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW;
  let fd=fs.openSync(fs.realpathSync(root),flags);
  try {
    for (const part of parts) {
      const next=fs.openSync('/proc/self/fd/'+fd+'/'+part,flags);
      fs.closeSync(fd);fd=next;
    }
    return run(fd);
  } finally {fs.closeSync(fd);}
}
function child(fd:number,name:string){return '/proc/self/fd/'+fd+'/'+name;}
// Downloads stream from the open descriptor, so large files (videos, builds) never sit in memory.
const maxDownloadBytes = 4 * 1024 * 1024 * 1024;
export function sendWorkbenchFile(req:FastifyRequest,reply:FastifyReply,fd:number,name:string){
  let owned=true;
  try{
    const stat=fs.fstatSync(fd);
    if(!stat.isFile())throw fail('Only regular files can be opened',413);
    if(stat.size>maxDownloadBytes)throw fail('Files over 4 GiB cannot be downloaded through Relay',413);
    const size=stat.size;
    reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff')
      .header('Content-Security-Policy',"sandbox; default-src 'none'").header('Accept-Ranges','bytes')
      .header('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
      .type('application/octet-stream');
    let start=0,end=size-1;
    const range=req.headers.range;
    if(range){
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);
      start=match?.[1]?Number(match[1]):match?.[2]?Math.max(0,size-Number(match[2])):NaN;
      end=match?.[1]&&match[2]?Math.min(Number(match[2]),size-1):size-1;
      if(!Number.isSafeInteger(start)||start<0||start>=size||end<start)
        return reply.code(416).header('Content-Range',`bytes */${size}`).send();
      reply.code(206).header('Content-Range',`bytes ${start}-${end}/${size}`);
    }
    reply.header('Content-Length',size?end-start+1:0);
    if(!size)return reply.send(Buffer.alloc(0));
    const stream=fs.createReadStream('',{fd,start,end,autoClose:true});
    owned=false;
    return reply.send(stream);
  }finally{if(owned)fs.closeSync(fd);}
}
export function listEntries(fd:number){
  const entries=fs.readdirSync('/proc/self/fd/'+fd,{withFileTypes:true});
  if(entries.length>10000)throw fail('Directory exceeds 10,000 entries');
  return entries.map(e=>{
    let size:number|null=null,mtime:string|null=null;
    try{const st=fs.lstatSync(child(fd,e.name));size=e.isFile()?st.size:null;mtime=st.mtime.toISOString();}catch{/* vanished between readdir and stat */}
    return {name:e.name,kind:e.isDirectory()?'directory':e.isFile()?'file':'unsupported',size,mtime};
  }).sort((a,b)=>Number(b.kind==='directory')-Number(a.kind==='directory')||a.name.localeCompare(b.name));
}
export function registerWorkbenchFiles(app:FastifyInstance,store:Store,runtime:Runtime,config:Config){
  const target=async(req:FastifyRequest,id:string)=>{
    if(!req.device.admin)throw fail('Administrator required for project filesystem access',403);
    const session=store.session(id);
    const client=runtime.clients.get(session.hostId);
    const context=terminalContext(session);
    const expected=z.object({context:z.string().max(16384)}).parse(req.query).context;
    if(!context||terminalContextKey(context)!==expected)throw fail('Selected project context changed; reload');
    if(process.platform!=='linux'||!config.workbenchFileHosts?.includes(session.hostId)||
      !config.hosts.some(h=>h.id===session.hostId&&h.localFiles)||!client?.host.connected||
      !session.connected||!path.isAbsolute(session.cwd)||runtime.dshHosts.has(session.hostId)||runtime.zcodeHosts.has(session.hostId)||runtime.piStudioHosts.has(session.hostId))
      throw fail('Project filesystem is unavailable on this host');
    await runtime.assertBinding(session);
    const native=await client.assertBinding(session);
    const current=store.session(id);
    if(current.generation!==session.generation||current.cwd!==session.cwd||
      (native.foreground_cwd??native.cwd)!==session.cwd)throw fail('Session CWD changed; reload');
    return session;
  };
  app.get('/api/sessions/:id/workbench-files',async req=>{
    const {id}=z.object({id:z.string()}).parse(req.params);
    const {relative}=z.object({relative:z.string().max(4096).default('')}).parse(req.query);
    const session=await target(req,id);
    return withDirectory(session.cwd,relativeParts(relative),fd=>({cwd:session.cwd,relative,entries:listEntries(fd)}));
  });
  app.get('/api/sessions/:id/workbench-file',async(req,reply)=>{
    const {id}=z.object({id:z.string()}).parse(req.params);
    const {relative}=z.object({relative:z.string().min(1).max(4096)}).parse(req.query);
    const session=await target(req,id);
    const parts=relativeParts(relative);const name=parts.pop()!;
    const fd=withDirectory(session.cwd,parts,dir=>fs.openSync(child(dir,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK));
    return sendWorkbenchFile(req,reply,fd,name);
  });
  app.post('/api/sessions/:id/workbench-file',{bodyLimit:maxBytes},async req=>{
    const {id}=z.object({id:z.string()}).parse(req.params);
    const {relative}=z.object({relative:z.string().min(1).max(4096)}).parse(req.query);
    const session=await target(req,id);
    if(!Buffer.isBuffer(req.body)||req.body.length>maxBytes)throw fail('Expected bounded binary upload',400);
    const bytes=req.body;
    const parts=relativeParts(relative);const name=parts.pop()!;
    // New files only. A retry cannot overwrite a previous successful upload.
    withDirectory(session.cwd,parts,dir=>{
      const fd=fs.openSync(child(dir,name),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
      try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    });
    store.audit(req.device.id,'workbench.file.upload',id,{relative,bytes:bytes.length});
    return {uploaded:true,relative};
  });
}
