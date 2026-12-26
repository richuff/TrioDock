import { create } from 'zustand';

type Values = Record<string,any>;
type State = { byContext:Record<string,Values>; patch:(key:string,values:Values)=>void };
export const useWorkbench = create<State>((set)=>({ byContext:{},
  patch:(key,values)=>set(s=>({byContext:{...s.byContext,[key]:{...s.byContext[key],...values}}}))
}));
export const remember = (key:string, values:Values) => useWorkbench.getState().patch(key,values);
export const recalled = (key:string) => useWorkbench.getState().byContext[key] || {};
