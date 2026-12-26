import React,{useEffect,useRef} from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { api } from '../client/api';
import { recalled, remember, useWorkbench } from '../state/workbench';

export default function TerminalPanel({job,blocks,perform}){
  const key='pty/'+job.id+'/'+(job.attempt||0);
  const id=useWorkbench(s=>s.byContext[key]?.id);
  const live=['running','approval'].includes(job.state);
  const record=blocks.find(b=>b.kind==='terminal'&&b.terminalId===id);
  const exit=blocks.find(b=>id&&b.id.endsWith('/'+id+':exit'));
  const host=useRef<HTMLDivElement>(null), instance=useRef<Terminal|null>(null), previous=useRef('');
  const busy=useRef(false);
  const writable=!!id&&live&&!exit;
  const writableRef=useRef(writable);
  writableRef.current=writable;
  useEffect(()=>{
    if(!host.current||!id)return;
    const terminal=new Terminal({cursorBlink:writableRef.current,disableStdin:!writableRef.current,convertEol:false,scrollback:3000,fontSize:12,theme:{background:'#191b26',foreground:'#e8e9f1'}});
    const fit=new FitAddon();terminal.loadAddon(fit);terminal.open(host.current);instance.current=terminal;previous.current='';
    const onInput=terminal.onData(text=>{if(writableRef.current)void perform(()=>api.terminal(job.id,{kind:'write',processId:id,text}))});
    let lastSize='';
    const observer=new ResizeObserver(()=>{
      if(!host.current?.clientWidth||!host.current?.clientHeight)return;
      try { fit.fit(); } catch { return; }
      const rows=Math.max(1,terminal.rows),cols=Math.max(1,terminal.cols);
      if(writableRef.current&&lastSize!==rows+'x'+cols){lastSize=rows+'x'+cols;void perform(()=>api.terminal(job.id,{kind:'resize',processId:id,size:{rows,cols}}))}
    });
    observer.observe(host.current);
    return ()=>{onInput.dispose();observer.disconnect();terminal.dispose();instance.current=null};
  },[id,job.id,perform]);
  useEffect(()=>{
    if(!instance.current)return;
    instance.current.options.disableStdin=!writable;
    instance.current.options.cursorBlink=writable;
  },[writable]);
  useEffect(()=>{
    const text=record?.content.text||'';
    if(!instance.current)return;
    if(!text.startsWith(previous.current)){instance.current.reset();previous.current=''}
    instance.current.write(text.slice(previous.current.length));previous.current=text;
  },[record?.content.text,id,writable]);
  async function open(){
    if(busy.current)return;
    busy.current=true;
    try {
      const started=await perform(()=>api.terminal(job.id,{kind:'open',argv:['powershell.exe','-NoLogo','-NoProfile'],size:{rows:12,cols:80}}));
      if(started)remember(key,{id:started.processId});
    } finally {busy.current=false}
  }
  return <section className="terminal-panel"><header><b>PowerShell</b>{writable?<button onClick={()=>perform(()=>api.terminal(job.id,{kind:'stop',processId:id}))}>结束终端</button>:
    <button disabled={!live} onClick={open}>{job.policy?.access === 'full-access' ? '打开终端' : '打开沙箱终端'}</button>}</header>
    {id?<div className="terminal-host" ref={host}/>:<p>{live?'在此工作树中启动交互终端。':'执行中的 Codex 任务可以打开终端。'}</p>}
    {exit&&<small>{exit.content.text}</small>}
  </section>;
}
