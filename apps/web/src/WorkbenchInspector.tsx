import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@harnessrc/client-sdk';
import { type SessionView, type Event } from '@harnessrc/protocol';
import { WorkbenchFiles } from './WorkbenchFiles.tsx';
import { GalleryProvider } from './ImageGallery.tsx';
import { X, ExternalLink, RefreshCw, PanelRight, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { loadLayout, updateLayout } from './workbench-layout.ts';
import './panels-dock.css';

export type WorkbenchTab = 'preview' | 'artifacts' | 'files' | 'plan' | 'queue' | 'agents' | 'assistant';
const TABS: WorkbenchTab[] = ['preview', 'artifacts', 'files', 'plan', 'queue', 'agents', 'assistant'];
export function WorkbenchInspector({ session, tab, setTab, mode, setMode, close, renderEvent, plan, queue, agents, assistant }: {
  session: SessionView; tab: WorkbenchTab; setTab: (tab: WorkbenchTab) => void;
  mode: 'dock' | 'overlay'; setMode: (mode: 'dock' | 'overlay') => void;
  close: () => void; renderEvent: (event: Event) => ReactNode; plan: ReactNode; queue: ReactNode; agents: ReactNode; assistant: ReactNode;
}) {
  const [width, setWidth] = useState<number>();
  const [desktop, setDesktop] = useState(() => matchMedia('(min-width: 850px)').matches);
  const [collapsed, setCollapsed] = useState(() => loadLayout().dockCollapsed);
  const [before, setBefore] = useState(Number.MAX_SAFE_INTEGER);
  const [previous, setPrevious] = useState<Event[]>([]);
  useEffect(() => {
    const media = matchMedia('(min-width: 850px)');
    const changed = () => setDesktop(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  const toggleCollapsed = (next: boolean) => {
    setCollapsed(next);
    updateLayout({ dockCollapsed: next });
  };
  const artifacts = useQuery<{events: Event[]; hasMore: boolean}>({
    queryKey:['workbench-artifacts',session.id,before],
    queryFn: () => api(`/api/sessions/${session.id}/workbench-artifacts?before=${before}`),
    enabled:tab==='artifacts', refetchInterval:before===Number.MAX_SAFE_INTEGER?5000:false,
  });
  const items = [...new Map([...previous,...(artifacts.data?.events ?? [])].map(e=>[e.id,e])).values()];
  const current = width ?? 444;
  const strip = collapsed && mode === 'dock' && desktop;
  return <aside className="wb-dock" aria-label="Right workbench" data-mode={mode} data-collapsed={strip ? 'true' : undefined} style={width && !strip ? {'--dock': `${width}px`} as CSSProperties : undefined}>
    {strip ? <button type="button" className="wb-dock-expand" aria-label="Expand workbench" onClick={() => toggleCollapsed(false)}><PanelRightOpen size={16}/></button>
    : <>
    <div className="wb-dock-resize" role="separator" tabIndex={0} aria-label="Resize workbench" aria-orientation="vertical" aria-valuemin={300} aria-valuemax={850} aria-valuenow={current}
      onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setWidth(Math.max(300,Math.min(850,current+(e.key==='ArrowLeft'?20:-20))));}}}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))setWidth(Math.max(300,Math.min(850,window.innerWidth-e.clientX)));}}
      onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} />
    <header className="wb-dockhead">
      <PanelRight size={14} aria-hidden="true"/><strong>WORKBENCH</strong><span className="wb-spacer"/>
      <select aria-label="Workbench mode" value={mode} onChange={e=>setMode(e.target.value as 'dock'|'overlay')}><option value="dock">Docked</option><option value="overlay">Overlay</option></select>
      {mode==='dock' && desktop && <button type="button" className="wb-icon" aria-label="Collapse workbench" onClick={()=>toggleCollapsed(true)}><PanelRightClose size={15}/></button>}
      <button type="button" className="wb-icon" aria-label="Close workbench" onClick={close}><X size={15}/></button>
    </header>
    <nav aria-label="Workbench views" className="wb-docktabs">
      {TABS.map(t=><button type="button" key={t} className={t===tab?'active':undefined} aria-current={t===tab?'page':undefined} onClick={()=>setTab(t)}>{t[0].toUpperCase()+t.slice(1)}</button>)}
    </nav>
    <div className="wb-dockbody">
      <GalleryProvider events={items}>
      {tab==='preview'?<LivePreview sessionId={session.id}/>:tab==='artifacts'?<div className="wb-panelpad">
        {artifacts.isPending && <p role="status">Loading artifacts…</p>}
        {artifacts.error && <p role="alert">{artifacts.error.message}</p>}
        {!items.length && artifacts.isSuccess && <p>No published artifacts or native files yet.</p>}
        {items.map(event=><div className="workbench-artifact-entry" key={event.id}>{renderEvent(event)}</div>)}
        {artifacts.data?.hasMore && <button className="secondary" onClick={()=>{setPrevious(items);setBefore(artifacts.data!.events.at(-1)!.sequence);}}>Earlier artifacts</button>}
      </div>:tab==='files'?<div className="wb-panelpad"><WorkbenchFiles key={session.generation+':'+session.cwd} session={session}/></div>:<div className="wb-panelpad">{tab==='plan'?plan:tab==='queue'?queue:tab==='agents'?agents:assistant}</div>}
      </GalleryProvider>
    </div>
    <footer className="wb-dockfooter"><span>{session.hostId} · {session.cwd?.split('/').filter(Boolean).at(-1) || session.project}</span><span className="wb-spacer"/><span>{mode==='dock'?'Docked':'Overlay'}</span></footer>
    </>}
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
  return <div className="wb-preview">
    <form className="wb-browserbar" onSubmit={e=>{e.preventDefault();navigate();}}>
      <button type="button" className="wb-icon" aria-label="Reload preview" disabled={!url} onClick={()=>setNonce(n=>n+1)}><RefreshCw size={14}/></button>
      <label className="wb-address"><span className="sr-only">Development server URL</span><input type="url" placeholder="https://preview.example.com" value={draft} onChange={e=>setDraft(e.target.value)}/></label>
      <button className="wb-primary" disabled={!origins.data?.origins.length}>Open</button>
      <select aria-label="Preview viewport" value={size} onChange={e=>setSize(e.target.value)}><option value="full">Fit</option><option value="phone">Phone</option><option value="tablet">Tablet</option></select>
      <button type="button" className="wb-icon" aria-label="Detach preview into browser window" disabled={!url} onClick={()=>window.open(url,'_blank','noopener,noreferrer') }><ExternalLink size={14}/></button>
    </form>
    <div className="wb-panelpad">
    {origins.error && <p role="alert">{origins.error.message}</p>}
    {origins.isSuccess && !origins.data.origins.length && <p>No approved preview origins. Configure a separate HTTPS development-server origin in the gateway.</p>}
    {error && <p role="alert">{error}</p>}
    </div>
    {url && origins.data?.origins.includes(new URL(url).origin) && <><p className="wb-muted wb-panelpad">Sandboxed preview. Sites that prohibit embedding must be opened in a separate window.</p><div className="wb-previewframe"><iframe key={nonce} title="Live development preview" src={url} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" style={{width:size==='phone'?'390px':size==='tablet'?'768px':'100%'}} /></div></>}
  </div>;
}
