import React,{useEffect,useState} from 'react';
import {ArrowDown,ArrowUp,GitBranch,Plus,Trash2} from 'lucide-react';
import { api } from '../client/api';
import { PipelineMap } from './PipelineMap';
const names={claude:'Claude',codex:'Codex',antigravity:'Antigravity',opencode:'OpenCode',codebuddy:'CodeBuddy',deepseek:'DeepSeek',approval:'人工审批'};
function agentNode(engine,id=crypto.randomUUID()){
  return engine==='approval'?{id,kind:'approval',label:'确认上游结果'}:{id,kind:'agent',engine,instruction:'',
    policy:{access:'read-only',commands:engine==='codex'?'sandboxed':'deny',review:'request-review',network:'deny'}};
}
const blank=()=>({id:'',version:1,nodes:[agentNode('claude')],edges:[]});
export function PipelineEditor({snapshot,workspace,perform}){
  const [list,setList]=useState([]),[graph,setGraph]=useState(blank),[saved,setSaved]=useState(null);
  const [selected,setSelected]=useState(''),[ws,setWs]=useState(workspace||snapshot.workspaces[0]?.id||''),[prompt,setPrompt]=useState(''),[busy,setBusy]=useState(false);
  const [request,setRequest]=useState(()=>crypto.randomUUID());
  useEffect(()=>{let active=true;api.pipelines().then(items=>{if(active)setList(items)}).catch(e=>perform(()=>Promise.reject(e)));return ()=>{active=false}},[perform]);
  const change=next=>{setGraph(next);setSaved(null);setRequest(crypto.randomUUID())};
  const update=(id,patch)=>change({...graph,nodes:graph.nodes.map(n=>n.id===id?{...n,...patch}:n)});
  function load(key){
    setSelected(key);const item=list.find(g=>JSON.stringify([g.id,g.version])===key);
    setGraph(item?structuredClone(item):blank());setSaved(item||null);setRequest(crypto.randomUUID());
  }
  async function save(){
    const version=Math.max(0,...list.filter(g=>g.id===graph.id.trim()).map(g=>g.version))+1;
    const next=await perform(()=>api.savePipeline({...graph,id:graph.id.trim(),version}),'已保存模板版本');
    if(next){setGraph(next);setList(prev=>[...prev,next]);setSelected(JSON.stringify([next.id,next.version]));setSaved(next)}
  }
  function move(index,offset){
    const nodes=[...graph.nodes];[nodes[index],nodes[index+offset]]=[nodes[index+offset],nodes[index]];change({...graph,nodes});
  }
  return <section className="pipeline-editor">
    <header><select aria-label="已保存的模板" value={selected} onChange={e=>load(e.target.value)}><option value="">新建模板</option>{list.map(g=><option key={JSON.stringify([g.id,g.version])} value={JSON.stringify([g.id,g.version])}>{g.id} · v{g.version}</option>)}</select>
      <label>模板名称<input maxLength={100} value={graph.id} onChange={e=>change({...graph,id:e.target.value})}/></label></header>
    <PipelineMap nodes={graph.nodes} edges={graph.edges} onSelect={id=>document.getElementById("edit-node-"+id)?.focus()}/>
    <ol className="graph-nodes">{graph.nodes.map((n,i)=><li key={n.id}>
      <div className="node-line"><GitBranch size={16}/><select aria-label={'节点 '+(i+1)+' 类型'} value={n.engine||'approval'} onChange={e=>change({...graph,nodes:graph.nodes.map(v=>v.id===n.id?agentNode(e.target.value,n.id):v)})}>
        {Object.entries(names).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
        <button disabled={!i} aria-label="上移" onClick={()=>move(i,-1)}><ArrowUp size={13}/></button><button disabled={i===graph.nodes.length-1} aria-label="下移" onClick={()=>move(i,1)}><ArrowDown size={13}/></button>
        <button aria-label="删除节点" onClick={()=>change({...graph,nodes:graph.nodes.filter(v=>v!==n),edges:graph.edges.filter(e=>e.from!==n.id&&e.to!==n.id)})}><Trash2 size={13}/></button></div>
      <textarea id={"edit-node-"+n.id} aria-label={n.kind==='approval'?'审批说明':'节点指令'} placeholder={n.kind==='approval'?'审批说明':'此节点需要完成什么？'} value={n.label??n.instruction} onChange={e=>update(n.id,{[n.kind==='approval'?'label':'instruction']:e.target.value})}/>
      {n.kind==='agent'&&n.engine!=='claude'&&<label><input type="checkbox" checked={n.policy.access==='workspace-write'} onChange={e=>update(n.id,{policy:{...n.policy,access:e.target.checked?'workspace-write':'read-only',commands:n.engine==='codex'||e.target.checked?'sandboxed':'deny'}})}/>允许在独立工作树修改</label>}
      {graph.nodes.length>1&&<details><summary>上游节点 · {graph.edges.filter(e=>e.to===n.id).length}</summary><div className="edge-options">{graph.nodes.map((v,j)=>v.id!==n.id&&<label key={v.id}><input type="checkbox" checked={graph.edges.some(e=>e.from===v.id&&e.to===n.id)} onChange={e=>change({...graph,edges:e.target.checked?[...graph.edges,{from:v.id,to:n.id}]:graph.edges.filter(edge=>edge.from!==v.id||edge.to!==n.id)})}/>{j+1} · {names[v.engine||'approval']}</label>)}</div></details>}
    </li>)}</ol>
    <div className="actions"><button onClick={()=>{const n=agentNode('codex');const prev=graph.nodes.at(-1);change({...graph,nodes:[...graph.nodes,n],edges:prev?[...graph.edges,{from:prev.id,to:n.id}]:graph.edges})}}><Plus size={14}/>添加节点</button><button disabled={busy||!graph.id.trim()||!graph.nodes.length||graph.nodes.some(n=>!(n.instruction??n.label)?.trim())} onClick={async()=>{setBusy(true);try{await save()}finally{setBusy(false)}}}>保存新版本</button></div>
    <footer><select aria-label="流水线工程" value={ws} onChange={e=>{setWs(e.target.value);setRequest(crypto.randomUUID())}}><option value="">选择工程</option>{snapshot.workspaces.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select>
    <textarea aria-label="流水线需求" value={prompt} maxLength={8000} placeholder="本次运行的需求" onChange={e=>{setPrompt(e.target.value);setRequest(crypto.randomUUID())}}/>
    <button disabled={!saved||!ws||!prompt.trim()||busy} onClick={async()=>{setBusy(true);try{const run=await perform(()=>api.startPipeline({template:{id:saved.id,version:saved.version},workspaceId:ws,prompt,requestId:request}),'流水线已启动');if(run){setPrompt('');setRequest(crypto.randomUUID())}}finally{setBusy(false)}}}>运行此版本</button></footer>
  </section>;
}
