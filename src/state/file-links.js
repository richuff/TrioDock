const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|data):/i;
const ALLOWED_SCHEME_RE = /^(?:https?|mailto|file):/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const ANY_SCHEME_BEFORE_PATH_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export function safeMarkdownUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (raw.startsWith('#')) return raw;
  if (DANGEROUS_SCHEME_RE.test(raw)) return '';
  if (ALLOWED_SCHEME_RE.test(raw)) return raw;
  if (WINDOWS_DRIVE_RE.test(raw)) return raw;
  if (raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../')) return raw;
  if (!ANY_SCHEME_BEFORE_PATH_RE.test(raw.split(/[/?#]/, 1)[0] ? raw : '')) return raw;
  const firstSegment = raw.split(/[/?#]/, 1)[0];
  if (!firstSegment.includes(':')) return raw;
  return '';
}

export function parseMarkdownFileHref(rawHref) {
  const href = String(rawHref || '').trim();
  if (!href || href.startsWith('#') || href.startsWith('//')) return null;
  if (/^(?:https?|mailto|javascript|data|vbscript):/i.test(href)) return null;

  const hasFileScheme = /^file:\/\//i.test(href);
  let working = href;
  if (hasFileScheme) {
    working = working.replace(/^file:\/\/(?:localhost)?/i, '');
    // Strip extra slashes before Windows drive letters like file:///D:/...
    if (/^\/+[a-zA-Z]:[\\/]/.test(working)) {
      working = working.replace(/^\/+/, '');
    }
    try { working = decodeURIComponent(working); } catch {}
  } else {
    try { working = decodeURIComponent(working); } catch {}
  }

  let line = null;
  const hashIdx = working.indexOf('#');
  if (hashIdx >= 0) {
    const hash = working.slice(hashIdx + 1);
    const lMatch = /^L(\d+)(?:-L?\d+)?$/i.exec(hash);
    if (lMatch) line = Number(lMatch[1]);
    working = working.slice(0, hashIdx);
  }

  // Extract trailing :line or :line:col without touching a Windows drive colon (e.g. D:\... or /D:/...)
  const lineColMatch = /^(\/?[a-zA-Z]:[\\/].*?|[^:]+):(\d+)(?::\d+)?$/.exec(working);
  if (lineColMatch && !/^\/?[a-zA-Z]$/.test(lineColMatch[1])) {
    if (line === null) line = Number(lineColMatch[2]);
    working = lineColMatch[1];
  }

  const cleanPath = working.trim();
  if (!cleanPath) return null;

  const isWinAbs = WINDOWS_DRIVE_RE.test(cleanPath);
  const isUnixAbs = /^\/[^/]/.test(cleanPath);
  const hasFileExt = /\.[a-z0-9]{1,10}$/i.test(cleanPath);
  if (!hasFileScheme && !isWinAbs && !isUnixAbs && !hasFileExt) return null;

  return { path: cleanPath, line: Number.isFinite(line) && line > 0 ? line : null };
}
