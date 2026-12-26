import { defineConfig } from 'vite';
import tailwind from '@tailwindcss/vite';

const backendTarget = process.env.TRIODOCK_API_URL || 'http://127.0.0.1:3777';

export default defineConfig({
  base: './',
  plugins: [tailwind()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: backendTarget, changeOrigin: true },
      '/preview': { target: backendTarget, changeOrigin: true },
    },
  },
});
