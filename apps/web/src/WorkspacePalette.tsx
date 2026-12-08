import { useEffect,useRef,useState } from 'react';
import type { SessionView } from '@harnessrc/protocol';
import { sessionLabel } from './SessionActions.tsx';
import { X } from 'lucide-react';
export function WorkspacePalette({sessions,actions,choose,close}:{sessions:SessionView[];actions:{label:string;run:()=>void}[];choose:(id:string)=>void;close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [search,setSearch]=useState('');
  const [active,setActive]=useState(0);
  const words=search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches=(label:string)=>words.every(word=>label.toLowerCase().includes(word));
  const items=[...actions.filter(a=>matches(a.label)).map(a=>({id:'action:'+a.label,label:a.label,detail:'Command',run:a.run})),
    ...sessions.filter(s=>matches([sessionLabel(s),s.hostId,s.cwd,s.harness,s.model].join(' '))).slice(0,80).map(s=>({id:s.id,label:sessionLabel(s),detail:s.hostId+' · '+s.cwd,run:()=>choose(s.id)}))];
  const invoke=(run:()=>void)=>{close();run();};
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    const element=dialog.current;
    if(element&&!element.open)element.showModal();
    return()=>{element?.close();previous?.focus({preventScroll:true});};
  },[]);
  return <dialog ref={dialog} className="workbench-palette" aria-label="Command palette" onCancel={e=>{e.preventDefault();close();}}>
    <header><strong>Command palette</strong><button aria-label="Close command palette" onClick={close}><X size={18}/></button></header>
    <input autoFocus aria-label="Find a command or conversation" placeholder="Find a command, session, repository or host…" value={search} onChange={e=>{setSearch(e.target.value);setActive(0);}} onKeyDown={e=>{
      if(e.key==='ArrowDown'){e.preventDefault();setActive(i=>Math.min(Math.max(0,items.length-1),i+1));}
      if(e.key==='ArrowUp'){e.preventDefault();setActive(i=>Math.max(0,i-1));}
      if(e.key==='Enter'&&items[active]){e.preventDefault();invoke(items[active].run);}
    }}/>
    <div className="workbench-palette-results">
      {!items.length&&<p>No matching commands or conversations.</p>}
      {items.map((item,i)=><button key={item.id} type="button" data-active={i===active} onMouseEnter={()=>setActive(i)} onClick={()=>invoke(item.run)}><strong>{item.label}</strong><small>{item.detail}</small></button>)}
    </div>
  </dialog>;
}
