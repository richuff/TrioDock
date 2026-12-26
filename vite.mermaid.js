import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    emptyOutDir: false,
    lib: { entry: 'src/mermaid-runtime.js', name: 'TrioDockMermaid', formats: ['iife'], fileName: () => 'mermaid-runtime.js' },
  },
});
