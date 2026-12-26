import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const escapeScript = text => text.replace(/<\/script/gi, '<\\/script');

export const PREVIEW_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";

export function createPreviewStore({ scheme = 'http', baseUrl = '', distDir } = {}) {
  const docs = new Map();
  let runtime;
  let diagramRuntime;
  const resolvedDist = distDir || new URL('../dist/', import.meta.url);

  async function build(kind, value) {
    z.enum(['html', 'react', 'mermaid']).parse(kind);
    const source = z.string().max(kind === 'mermaid' ? 24_000 : 2_000_000).parse(value);
    let body = source;
    if (kind === 'react') {
      runtime ??= await readFile(new URL('preview-runtime.js', resolvedDist), 'utf8');
      body = '<div id="artifact"></div><script>' + escapeScript(runtime) + '</script><script>TrioDockArtifact.render(function(React,require,exports){\n' + escapeScript(source) + '\nreturn exports.default || (typeof App === "function" ? App : undefined);\n})</script>';
    }
    if (kind === 'mermaid') {
      diagramRuntime ??= readFile(new URL('mermaid-runtime.js', resolvedDist), 'utf8').then(escapeScript);
      const data = JSON.stringify(source).replaceAll('<', '\\u003c');
      body = '<style>html,body{margin:0;background:transparent;color-scheme:light dark}#mermaid-diagram{width:100%}#mermaid-diagram>svg{display:block;max-width:100%;height:auto;margin:auto}</style>'
        + '<div id="mermaid-diagram"></div><script type="application/json" id="mermaid-source">' + data + '</script>'
        + '<script>' + await diagramRuntime + '</script>';
    }
    const token = randomUUID();
    if (docs.size >= 32) docs.delete(docs.keys().next().value);
    docs.set(token, '<!doctype html><meta charset="utf-8"><style>body{font:15px system-ui;color:#222;background:#fff;margin:16px}</style>' + body);
    if (scheme === 'triodock-artifact') return `triodock-artifact://${token}/`;
    return `${baseUrl}/preview/${token}`;
  }

  function get(token) {
    return docs.get(token) || null;
  }

  function release(url) {
    if (!url || typeof url !== 'string') return;
    try {
      const parsed = new URL(url, 'http://127.0.0.1');
      if (parsed.protocol === 'triodock-artifact:') {
        docs.delete(parsed.hostname);
      } else if (parsed.pathname.startsWith('/preview/')) {
        docs.delete(parsed.pathname.slice('/preview/'.length).replace(/\/$/, ''));
      }
    } catch {
      docs.delete(url);
    }
  }

  return { build, get, release, csp: PREVIEW_CSP };
}
