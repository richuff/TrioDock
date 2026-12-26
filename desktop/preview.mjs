import { protocol } from 'electron';
import { createPreviewStore } from '../server/preview-builder.mjs';

protocol.registerSchemesAsPrivileged([{ scheme: 'triodock-artifact', privileges: { standard: true, secure: true } }]);

const store = createPreviewStore({
  scheme: 'triodock-artifact',
  distDir: new URL('../dist/', import.meta.url),
});

export function installPreviews() {
  protocol.handle('triodock-artifact', request => {
    const url = new URL(request.url);
    const html = store.get(url.hostname);
    if (!html || url.pathname !== '/') return new Response(null, { status: 404 });
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': store.csp,
      },
    });
  });
}

export const createPreview = (kind, value) => store.build(kind, value);
export const releasePreview = url => store.release(url);
