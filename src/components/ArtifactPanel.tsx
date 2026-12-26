import React,{useEffect,useState} from 'react';
import { api } from '../client/api';
import { RenderedMarkdown } from './RenderedMarkdown';
import { Code2, X, Eye } from 'lucide-react';

export function ArtifactPanel({items,selected,select,close,width,setWidth}){
  const block=items.find(b=>b.id===selected) || items.at(-1);
  const [source,setSource]=useState(false);
  const [preview,setPreview]=useState({url:'',error:''});
  const text=block?.content.text||'';
  useEffect(()=>{
    let active=true,url='';
    setPreview({url:'',error:''});
    async function load(){
      if(source||!['html','react'].includes(block?.format))return;
      let code=text;
      if(block.format==='react'){
        const {transform}=await import('sucrase');
        code=transform(text,{transforms:['typescript','jsx','imports'],production:true,jsxRuntime:'classic'}).code;
      }
      if(!active)return;
      url=await api.preview(block.format,code);
      if(active)setPreview({url,error:''});
      else await api.releasePreview(url);
    }
    load().catch(e=>{if(active)setPreview({url:'',error:e.message})});
    return ()=>{active=false;if(url)void api.releasePreview(url)};
  },[text,block?.format,source]);
  if(!block)return null;
  return <aside className="artifact-panel" aria-label="Artifacts" style={{width}}>
    <div className="panel-heading"><strong>Artifacts</strong><button onClick={close} aria-label="关闭产物面板"><X size={16}/></button></div>
    <select aria-label="产物与版本" value={block.id} onChange={e=>select(e.target.value)}>{items.map((b,i)=><option key={b.id} value={b.id}>{b.format.toUpperCase()} · {i+1} · v{b.version}</option>)}</select>
    <div className="artifact-tools"><button aria-pressed={!source} onClick={()=>setSource(false)}><Eye size={14}/>预览</button><button aria-pressed={source} onClick={()=>setSource(true)}><Code2 size={14}/>源码</button></div>
    {preview.error && !source && <p role="alert">{preview.error}</p>}
    {source||block.format==='code'?<pre>{text}</pre>:block.format==='markdown'?<article className="prose"><RenderedMarkdown>{text}</RenderedMarkdown></article>:preview.url?<iframe title="隔离的产物预览" sandbox="allow-scripts" referrerPolicy="no-referrer" src={preview.url}/>:null}
    <label className="panel-size">面板宽度<input type="range" min="240" max="540" step="10" value={width} onChange={e=>setWidth(+e.target.value)}/></label>
  </aside>;
}
