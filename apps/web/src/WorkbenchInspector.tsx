import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@harnessrc/client-sdk';
import { type SessionView, type Event } from '@harnessrc/protocol';
import { WorkbenchFiles } from './WorkbenchFiles.tsx';
import { X, ExternalLink, RefreshCw } from 'lucide-react';

export type WorkbenchTab = 'preview' | 'artifacts' | 'files' | 'plan' | 'queue' | 'agents';
export function WorkbenchInspector({ session, tab, setTab, mode, setMode, close, renderEvent, plan, queue, agents }: {
  session: SessionView; tab: WorkbenchTab; setTab: (tab: WorkbenchTab) => void;
  mode: 'dock' | 'overlay'; setMode: (mode: 'dock' | 'overlay') => void;
  close: () => void; renderEvent: (event: Event) => ReactNode; plan: ReactNode; queue: ReactNode; agents: ReactNode;
}) {
  const [width, setWidth] = useState(440);
  const [before, setBefore] = useState(Number.MAX_SAFE_INTEGER);
  const [previous, setPrevious] = useState<Event[]>([]);
  const artifacts = useQuery<{events: Event[]; hasMore: boolean}>({
    queryKey:['workbench-artifacts',session.id,before],
    queryFn: () => api(`/api/sessions/${session.id}/workbench-artifacts?before=${before}`),
    enabled:tab==='artifacts', refetchInterval:before===Number.MAX_SAFE_INTEGER?5000:false,
  });
  const items = [...new Map([...previous,...(artifacts.data?.events ?? [])].map(e=>[e.id,e])).values()];
  return <aside className="workbench-inspector" aria-label="Right workbench" data-mode={mode} style={{width:`${width}px`}}>
    <div className="workbench-resize" role="separator" tabIndex={0} aria-label="Resize workbench" aria-orientation="vertical" aria-valuemin={300} aria-valuemax={850} aria-valuenow={width}
      onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setWidth(w=>Math.max(300,Math.min(850,w+(e.key==='ArrowLeft'?20:-20))));}}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))setWidth(Math.max(300,Math.min(850,window.innerWidth-e.clientX)));}}
      onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} />
    <header className="workbench-inspector-header"><strong>Workbench</strong><button aria-pressed={mode==='dock'} onClick={()=>setMode('dock')}>Dock</button><button aria-pressed={mode==='overlay'} onClick={()=>setMode('overlay')}>Overlay</button><button aria-label="Close workbench" onClick={close}><X size={17}/></button></header>
    <nav aria-label="Workbench views" className="workbench-inspector-tabs">
      {(['preview','artifacts','files','plan','queue','agents'] as const).map(t=><button type="button" key={t} aria-current={t===tab?'page':undefined} onClick={()=>setTab(t)}>{t[0].toUpperCase()+t.slice(1)}</button>)}
    </nav>
    <div className="workbench-inspector-body">
      {tab==='preview'?<LivePreview sessionId={session.id}/>:tab==='artifacts'?<>
        {artifacts.isPending && <p role="status">Loading artifacts…</p>}
        {artifacts.error && <p role="alert">{artifacts.error.message}</p>}
        {!items.length && artifacts.isSuccess && <p>No published artifacts or native files yet.</p>}
        {items.map(event=><div className="workbench-artifact-entry" key={event.id}>{renderEvent(event)}</div>)}
        {artifacts.data?.hasMore && <button className="secondary" onClick={()=>{setPrevious(items);setBefore(artifacts.data!.events.at(-1)!.sequence);}}>Earlier artifacts</button>}
      </>:tab==='files'?<WorkbenchFiles key={session.generation+':'+session.cwd} session={session}/>:tab==='plan'?plan:tab==='queue'?queue:agents}
    </div>
  </aside>;
}

function LivePreview({sessionId}: {sessionId: string}) {
  const origins = useQuery<{origins:string[]}>({queryKey:['workbench-preview-origins'],queryFn:()=>api('/api/workbench/preview-origins')});
  const [draft,setDraft]=useState(()=>{try{return sessionStorage.getItem('relay-preview:'+sessionId)??'';}catch{return '';}});
  const [url,setUrl]=useState('');
  const [error,setError]=useState('');
  const [nonce,setNonce]=useState(0);
  const [size,setSize]=useState('full');
  useEffect(()=>{try{sessionStorage.setItem('relay-preview:'+sessionId,draft);}catch{/* optional */}},[draft,sessionId]);
  const navigate=()=>{
    try{
      const parsed=new URL(draft);
      if(parsed.protocol!=='https:'||parsed.username||parsed.password||!origins.data?.origins.includes(parsed.origin)||parsed.origin===location.origin) throw new Error('Preview must use an explicitly configured, separate HTTPS origin.');
      setUrl(parsed.href);setError('');setNonce(n=>n+1);
    }catch(e){setError((e as Error).message);}
  };
  return <div className="workbench-live-preview">
    <form onSubmit={e=>{e.preventDefault();navigate();}}>
      <label>Development server URL<input type="url" placeholder="https://preview.example.com" value={draft} onChange={e=>setDraft(e.target.value)}/></label>
      <div className="workbench-preview-tools"><button className="primary" disabled={!origins.data?.origins.length}>Open</button><button type="button" aria-label="Reload preview" disabled={!url} onClick={()=>setNonce(n=>n+1)}><RefreshCw size={16}/></button><button type="button" aria-label="Detach preview into browser window" disabled={!url} onClick={()=>window.open(url,'_blank','noopener,noreferrer') }><ExternalLink size={16}/></button><select aria-label="Preview viewport" value={size} onChange={e=>setSize(e.target.value)}><option value="full">Fit</option><option value="phone">Phone</option><option value="tablet">Tablet</option></select></div>
    </form>
    {origins.error && <p role="alert">{origins.error.message}</p>}
    {origins.isSuccess && !origins.data.origins.length && <p>No approved preview origins. Configure a separate HTTPS development-server origin in the gateway.</p>}
    {error && <p role="alert">{error}</p>}
    {url && origins.data?.origins.includes(new URL(url).origin) && <><p className="muted">Sandboxed preview. Sites that prohibit embedding must be opened in a separate window.</p><div className="workbench-preview-frame"><iframe key={nonce} title="Live development preview" src={url} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" style={{width:size==='phone'?'390px':size==='tablet'?'768px':'100%'}} /></div></>}
  </div>;
}
