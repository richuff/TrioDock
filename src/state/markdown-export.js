const LANG_EXTENSION_MAP = {
  js: 'js',
  javascript: 'js',
  mjs: 'mjs',
  cjs: 'cjs',
  jsx: 'jsx',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  py: 'py',
  python: 'py',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  shell: 'sh',
  shellscript: 'sh',
  ps1: 'ps1',
  powershell: 'ps1',
  pwsh: 'ps1',
  bat: 'bat',
  cmd: 'cmd',
  json: 'json',
  jsonc: 'jsonc',
  yaml: 'yml',
  yml: 'yml',
  toml: 'toml',
  xml: 'xml',
  html: 'html',
  htm: 'html',
  svg: 'svg',
  css: 'css',
  scss: 'scss',
  less: 'less',
  sql: 'sql',
  md: 'md',
  markdown: 'md',
  go: 'go',
  golang: 'go',
  rs: 'rs',
  rust: 'rs',
  java: 'java',
  kt: 'kt',
  kotlin: 'kt',
  cs: 'cs',
  csharp: 'cs',
  c: 'c',
  cpp: 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  h: 'h',
  hpp: 'hpp',
  rb: 'rb',
  ruby: 'rb',
  php: 'php',
  swift: 'swift',
  dart: 'dart',
  lua: 'lua',
  vue: 'vue',
  diff: 'diff',
  patch: 'patch',
  ini: 'ini',
  env: 'env',
  dockerfile: 'Dockerfile',
  txt: 'txt',
  text: 'txt',
};

export function inferSnippetExtension(lang) {
  const key = String(lang || '').trim().toLowerCase();
  if (!key) return 'txt';
  if (LANG_EXTENSION_MAP[key]) return LANG_EXTENSION_MAP[key];
  const safe = key.replace(/[^a-z0-9]/g, '').slice(0, 12);
  return safe || 'txt';
}

export function extractTableRows(tableEl) {
  if (!tableEl || typeof tableEl.querySelectorAll !== 'function') return [];
  const trs = [...tableEl.querySelectorAll('tr')];
  return trs.map(tr =>
    [...tr.querySelectorAll('th, td')].map(cell =>
      String(cell.textContent ?? '').replace(/\s+/g, ' ').trim(),
    ),
  ).filter(row => row.length > 0);
}

export function escapeCsvCell(value) {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function formatTableTsv(rows) {
  if (!Array.isArray(rows) || !rows.length) return '';
  return rows
    .map(row => row.map(cell => String(cell ?? '').replace(/[\t\r\n]+/g, ' ').trim()).join('\t'))
    .join('\n');
}

export function formatTableCsv(rows) {
  if (!Array.isArray(rows) || !rows.length) return '';
  const body = rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n');
  return `\uFEFF${body}`;
}
