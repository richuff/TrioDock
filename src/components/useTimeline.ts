import { useEffect, useState } from 'react';
import { api } from '../client/api';
export function useTimeline(sessionId?:string, turnId?:string) {
  const [data,set]=useState<{key:string; blocks:any[]; error:string}>({key:'',blocks:[],error:''});
  const key = (sessionId || '')+'/'+(turnId || '');
  useEffect(()=>{
    if (!sessionId) return;
    let disposed=false, busy=false, dirty=false, seq=0;
    const byId=new Map<string,any>();
    async function read(){
      dirty=true;
      if(busy) return;
      busy=true;
      try {
        while(dirty&&!disposed){
          dirty=false;
          const page=await api.replay(sessionId,seq,180);
          if(disposed) return;
          for(const e of page.items){
            seq=e.seq;
            if(turnId&&e.turnId!==turnId) continue;
            const op=e.data;
            if(op.op==='put') byId.set(op.blockId,{...op.block,id:op.blockId,turnId:e.turnId});
            if(op.op==='append'){
              const block=byId.get(op.blockId);
              if(block) byId.set(op.blockId,{...block,content:{text:(block.content?.text||'')+op.text}});
            }
          }
          if(page.items.length) set({key,blocks:[...byId.values()],error:''});
          if(page.next) dirty=true;
        }
      } catch(error){if(!disposed)set({key,blocks:[...byId.values()],error:String(error)})}
      finally{busy=false}
    }
    const off=api.subscribe(read);
    read();
    return ()=>{disposed=true;off()};
  },[key,sessionId,turnId]);
  return data.key===key?data:{blocks:[],error:''};
}
