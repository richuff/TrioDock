import { create } from 'zustand';

type Values = Record<string,any>;
type State = { byContext:Record<string,Values>; patch:(key:string,values:Values)=>void };
export const useWorkbench = create<State>((set)=>({ byContext:{},
  patch:(key,values)=>set(s=>{
    const prev = s.byContext[key];
    let changed = !prev;
    if (prev) {
      for (const [k, v] of Object.entries(values)) {
        if (!Object.is(prev[k], v)) { changed = true; break; }
      }
    }
    if (!changed) return s;
    return { byContext: { ...s.byContext, [key]: { ...prev, ...values } } };
  })
}));
export const remember = (key:string, values:Values) => useWorkbench.getState().patch(key,values);
export const recalled = (key:string) => useWorkbench.getState().byContext[key] || {};
