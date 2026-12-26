import React from 'react';
import {BookOpen,FileText,Plus,X} from 'lucide-react';
import { api } from '../client/api';
export function Knowledge({workspace,perform}){
  if(!workspace)return null;
  return <section className="knowledge"><div className="workspace-header"><span><BookOpen size={14}/> 项目知识</span><button className="icon-button tiny" aria-label="添加项目知识文件" onClick={()=>perform(()=>api.knowledge(workspace.id))}><Plus size={14}/></button></div>
  {(workspace.knowledge||[]).map(file=><div className="knowledge-file" key={file}><FileText size={13}/><span title={file}>{file}</span><button aria-label={'移除参考文件 '+file} onClick={()=>perform(()=>api.knowledge(workspace.id,file))}><X size={12}/></button></div>)}</section>;
}
