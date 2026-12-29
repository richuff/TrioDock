import React from 'react';
const names={claude:'Claude',codex:'Codex',antigravity:'Antigravity',opencode:'OpenCode',codebuddy:'CodeBuddy',deepseek:'DeepSeek',approval:'人工确认'};
export function PipelineMap({nodes,edges,onSelect}){
  const pending=new Set(nodes.map(n=>n.id)),placed=new Map(),levels=[];
  while(pending.size){
    const layer=nodes.filter(n=>pending.has(n.id)&&edges.every(e=>e.to!==n.id||!pending.has(e.from)));
    if(!layer.length)return <p className="inline-notice">连线形成了循环，请调整上游节点。</p>;
    layer.forEach((n,row)=>{placed.set(n.id,{x:12+levels.length*166,y:12+row*64});pending.delete(n.id)});
    levels.push(layer);
  }
  if(!levels.length)return null;
  const w=levels.length*166+4,h=Math.max(...levels.map(l=>l.length))*64+8;
  return <div className="map-scroll" aria-label="工作流依赖图"><div className="pipeline-map" style={{width:w,height:h}}>
    <svg aria-hidden="true" width={w} height={h}>{edges.map((e,i)=>{
      const a=placed.get(e.from),b=placed.get(e.to);
      if(!a||!b)return null;
      const x=a.x+134,y=a.y+21,end=b.y+21,m=(x+b.x)/2;
      return <path key={i} d={`M${x},${y} C${m},${y} ${m},${end} ${b.x},${end}`}/>;
    })}</svg>
    {nodes.map((n,i)=>{const p=placed.get(n.id);return <button key={n.id} style={{left:p.x,top:p.y}} title={n.instruction||n.label} onClick={()=>onSelect(n.id)}><b>{i+1} · {names[n.engine||'approval']}</b><span>{n.status||n.instruction||n.label||'待填写指令'}</span></button>})}
  </div></div>;
}
