import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { api,downloadWorkbenchFile,uploadWorkbenchFile } from '@harnessrc/client-sdk';
import { mediaKind, type SessionView } from '@harnessrc/protocol';
import { terminalContext, terminalContextKey } from '../../../packages/protocol/src/terminal-context.ts';
import { FileActions } from './NativeMedia.tsx';
import { useGallery } from './ImageGallery.tsx';
import { Folder,File as FileIcon,Download,ArrowUp,RefreshCw } from 'lucide-react';

export function WorkbenchFiles({session}:{session:SessionView}){
  const context=terminalContext(session);
  const key=context?terminalContextKey(context):'';
  const open=useGallery();
  const [relative,setRelative]=useState('');
  const [notice,setNotice]=useState('');
  const [selected,setSelected]=useState<File>();
  const [downloading,setDownloading]=useState('');
  const list=useQuery<{cwd:string;relative:string;entries:{name:string;kind:'directory'|'file'|'unsupported'}[]}>({
    queryKey:['workbench-files',session.id,session.generation,session.cwd,relative],
    queryFn:()=>api('/api/sessions/'+session.id+'/workbench-files?'+new URLSearchParams({relative,context:key})),
    retry:false,
  });
  const pathFor=(name:string)=>[relative,name].filter(Boolean).join('/');
  const upload=useMutation({mutationFn:(file:File)=>uploadWorkbenchFile(session.id,pathFor(file.name),key,file),
    onSuccess:()=>{setSelected(undefined);setNotice('Uploaded new file.');void list.refetch();},
    onError:e=>setNotice(e.message+' — refresh the directory before retrying. Existing files are never overwritten.'),
  });
  async function download(name:string){
    if(downloading)return;
    setDownloading(name);setNotice('');
    try{
      const blob=await downloadWorkbenchFile(session.id,pathFor(name),key);const url=URL.createObjectURL(blob);
      const link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){setNotice((e as Error).message);}finally{setDownloading('');}
  }
  /** Workspace images open in the gallery through the fallback path (one-item gallery). */
  function previewImage(name:string){
    const rel=pathFor(name);const workspaceKey=`workspace:${key}:${rel}`;
    open(workspaceKey,{kind:'workspace',key:workspaceKey,sessionId:session.id,relative:rel,context:key,name,title:name});
  }
  return <section className="workbench-files">
    <h3>Project files</h3><code>{session.hostId} · {session.cwd}</code>
    <div className="workbench-files-path"><button type="button" disabled={!relative||upload.isPending} aria-label="Parent directory" onClick={()=>setRelative(relative.split('/').slice(0,-1).join('/'))}><ArrowUp size={16}/></button><strong>/{relative}</strong><button type="button" aria-label="Refresh files" onClick={()=>void list.refetch()}><RefreshCw size={16}/></button></div>
    {list.isPending&&<p role="status">Loading files…</p>}{list.error&&<p role="alert">{list.error.message}</p>}
    {list.data&&<>
      {list.data.entries.map(entry=><div className="workbench-file-row" key={entry.name}>
        {entry.kind==='directory'?<button type="button" disabled={upload.isPending} onClick={()=>setRelative(pathFor(entry.name))}><Folder size={16}/>{entry.name}</button>:
          <><span><FileIcon size={16}/>{entry.name}{entry.kind==='unsupported'&&' (not a regular file)'}</span>{entry.kind==='file'&&<div><FileActions name={entry.name} load={()=>downloadWorkbenchFile(session.id,pathFor(entry.name),key)} onPreviewImage={mediaKind(entry.name)==='image'?()=>previewImage(entry.name):undefined}/><button type="button" aria-label={'Download '+entry.name} disabled={!!downloading} onClick={()=>void download(entry.name)}><Download size={16}/></button></div>}</>}
      </div>)}
      <label>Upload new file into /{relative}<input type="file" disabled={upload.isPending} onChange={e=>{setSelected(e.target.files?.[0]);e.currentTarget.value='';}}/></label>
      {selected&&<><p>{selected.name} · {Math.ceil(selected.size/1024)} KB. Existing files cannot be overwritten.</p><button className="primary" disabled={upload.isPending||selected.size>20*1024*1024} onClick={()=>upload.mutate(selected)}>Upload file</button></>}
    </>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
