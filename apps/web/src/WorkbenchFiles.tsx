import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { api,downloadWorkbenchFile,uploadWorkbenchFile } from '@harnessrc/client-sdk';
import { mediaKind, type SessionView } from '@harnessrc/protocol';
import { terminalContext, terminalContextKey } from '../../../packages/protocol/src/terminal-context.ts';
import { FileActions } from './NativeMedia.tsx';
import { useGallery } from './ImageGallery.tsx';
import { Folder,File as FileIcon,Download,ArrowUp,ArrowDown,RefreshCw,MoreHorizontal } from 'lucide-react';
import { arrangeFiles,defaultFileSort,fileSize,type FileEntry,type FileSort } from './workbench-file-list.ts';

const SORT_KEY='relay-files-sort';
function savedSort():FileSort{
  try{
    const v=JSON.parse(localStorage.getItem(SORT_KEY)??'null');
    if(['name','type','modified','size'].includes(v?.by))return{by:v.by,descending:!!v.descending};
  }catch{/* storage is optional */}
  return defaultFileSort;
}

export function WorkbenchFiles({session}:{session:SessionView}){
  const context=terminalContext(session);
  const key=context?terminalContextKey(context):'';
  const open=useGallery();
  const [relative,setRelative]=useState('');
  const [notice,setNotice]=useState('');
  const [selected,setSelected]=useState<File>();
  const [downloading,setDownloading]=useState('');
  const [sort,setSort]=useState(savedSort);
  const [filter,setFilter]=useState('');
  const [expanded,setExpanded]=useState('');
  const changeSort=(next:FileSort)=>{setSort(next);try{localStorage.setItem(SORT_KEY,JSON.stringify(next));}catch{/* optional */}};
  const go=(path:string)=>{setRelative(path);setFilter('');setExpanded('');};
  const list=useQuery<{cwd:string;relative:string;entries:FileEntry[]}>({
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
  const shown=arrangeFiles(list.data?.entries??[],sort,filter);
  return <section className="workbench-files">
    <h3>Project files</h3><code>{session.hostId} · {session.cwd}</code>
    <nav className="workbench-files-crumbs" aria-label="Folder path">
      {[session.cwd?.split('/').filter(Boolean).at(-1)||'Project',...relative.split('/').filter(Boolean)].map((part,i,all)=><span key={i}>
        {i>0&&<span aria-hidden="true">/</span>}
        {i===all.length-1?<strong aria-current="page">{part}</strong>:<button type="button" disabled={upload.isPending} onClick={()=>go(relative.split('/').slice(0,i).join('/'))}>{part}</button>}
      </span>)}
    </nav>
    <div className="workbench-files-tools">
      <button type="button" disabled={!relative||upload.isPending} onClick={()=>go(relative.split('/').slice(0,-1).join('/'))}><ArrowUp size={14} aria-hidden="true"/>Up</button>
      <button type="button" onClick={()=>void list.refetch()}><RefreshCw size={14} aria-hidden="true"/>Refresh</button>
      <label>Sort<select aria-label="Sort files by" value={sort.by} onChange={e=>changeSort({...sort,by:e.target.value as FileSort['by']})}><option value="name">Name</option><option value="type">Type</option><option value="modified">Modified</option><option value="size">Size</option></select></label>
      <button type="button" onClick={()=>changeSort({...sort,descending:!sort.descending})}>{sort.descending?<ArrowDown size={14} aria-hidden="true"/>:<ArrowUp size={14} aria-hidden="true"/>}{sort.descending?'Descending':'Ascending'}</button>
      <input type="search" aria-label="Filter files" placeholder="Filter this folder" value={filter} onChange={e=>setFilter(e.target.value)}/>
    </div>
    {list.isPending&&<p role="status">Loading files…</p>}{list.error&&<p role="alert">{list.error.message}</p>}
    {list.data&&<>
      {!shown.length&&<p role="status">{filter?'No files here match “'+filter+'”.':'This folder is empty.'}</p>}
      <ul className="workbench-file-list" aria-label="Files">
      {shown.map(entry=><li className="workbench-file-row" key={entry.name}>
        {entry.kind==='directory'?<button type="button" className="workbench-file-name" disabled={upload.isPending} onClick={()=>go(pathFor(entry.name))}><Folder size={15} aria-hidden="true"/><span>{entry.name}</span></button>:
          <span className="workbench-file-name"><FileIcon size={15} aria-hidden="true"/><span>{entry.name}{entry.kind==='unsupported'&&' (not a regular file)'}</span></span>}
        <small>{entry.kind==='file'&&entry.size!=null&&fileSize(entry.size)}{entry.mtime&&<time dateTime={entry.mtime} title={new Date(entry.mtime).toLocaleString()}>{new Date(entry.mtime).toLocaleDateString()}</time>}</small>
        {entry.kind==='file'&&<div className="workbench-file-buttons"><button type="button" aria-label={'Download '+entry.name} title="Download" disabled={!!downloading} onClick={()=>void download(entry.name)}><Download size={15} aria-hidden="true"/></button><button type="button" aria-label={'More actions for '+entry.name} title="Preview or share" aria-expanded={expanded===entry.name} onClick={()=>setExpanded(expanded===entry.name?'':entry.name)}><MoreHorizontal size={15} aria-hidden="true"/></button></div>}
        {entry.kind==='file'&&expanded===entry.name&&<FileActions name={entry.name} load={()=>downloadWorkbenchFile(session.id,pathFor(entry.name),key)} onPreviewImage={mediaKind(entry.name)==='image'?()=>previewImage(entry.name):undefined}/>}
      </li>)}
      </ul>
      <label>Upload new file into /{relative}<input type="file" disabled={upload.isPending} onChange={e=>{setSelected(e.target.files?.[0]);e.currentTarget.value='';}}/></label>
      {selected&&<><p>{selected.name} · {Math.ceil(selected.size/1024)} KB. Existing files cannot be overwritten.</p><button className="primary" disabled={upload.isPending||selected.size>20*1024*1024} onClick={()=>upload.mutate(selected)}>Upload file</button></>}
    </>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
