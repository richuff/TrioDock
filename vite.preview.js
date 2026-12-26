import { defineConfig } from 'vite';
export default defineConfig({ define: { 'process.env.NODE_ENV': '"production"' }, build: {
  emptyOutDir:false, lib:{entry:'src/preview-runtime.tsx', name:'TrioDockArtifact', formats:['iife'], fileName:()=>'preview-runtime.js'}
} });
