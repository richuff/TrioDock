import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { resolveDshHome } from './deepseek-providers.mjs';

const HOME = homedir();
const DEFAULT_PRICE = {
  input: Number(process.env.AGY_PRICE_IN) || 1.5,
  output: Number(process.env.AGY_PRICE_OUT) || 7.5,
  cache: Number(process.env.AGY_PRICE_CACHE) || 0.075,
};

const MODEL_PRICES = [
  // Google Gemini 4
  { re: /^gemini-(?:\d+(?:\.\d+)?-)?(?:carbon|argon)\b/i, input: 4.0, output: 20.0, cache: 0.2 },
  { re: /^gemini-(?:\d+(?:\.\d+)?-)?neon\b/i, input: 3.0, output: 15.0, cache: 0.15 },
  { re: /^gemini-(?:\d+(?:\.\d+)?-)?(?:hydrogen|helium)\b/i, input: 1.5, output: 7.5, cache: 0.075 },
  // Google Gemini 3 / 2.5
  { re: /^gemini-3\.8-flash\b/i, input: 0.75, output: 3.75, cache: 0.075 },
  { re: /^gemini-3\.5-flash-lite\b/i, input: 0.3, output: 2.5, cache: 0.03 },
  { re: /^gemini-3\.1-flash-lite\b/i, input: 0.25, output: 1.5, cache: 0.025 },
  { re: /^gemini-3\.1-pro\b/i, input: 2.0, output: 12.0, cache: 0.2, over: 200000, hiInput: 4.0, hiOutput: 18.0, hiCache: 0.4 },
  { re: /^gemini-2\.5-pro\b/i, input: 1.25, output: 10.0, cache: 0.125 },
  { re: /^gemini-2\.5-flash\b/i, input: 0.3, output: 2.5, cache: 0.03 },
  // Anthropic Claude
  { re: /^claude-opus-5(?:[.-][56])?\b/i, input: 4.0, output: 20.0, cache: 0.2 },
  { re: /^claude-sonnet-5(?:[.-][56])?\b/i, input: 2.0, output: 10.0, cache: 0.1 },
  { re: /^claude-haiku-5[.-]5\b/i, input: 0.1, output: 0.5, cache: 0.01, over: 100000, hiInput: 0.5, hiOutput: 2.5, hiCache: 0.05 },
  { re: /^claude-opus-4[.-][678]\b/i, input: 5.0, output: 25.0, cache: 0.5 },
  { re: /^claude-sonnet-4[.-]6\b/i, input: 3.0, output: 15.0, cache: 0.3 },
  { re: /^claude-sonnet-4\b/i, input: 3.0, output: 15.0, cache: 0.3 },
  { re: /^claude-3[.-][57]-sonnet\b/i, input: 3.0, output: 15.0, cache: 0.3 },
  // OpenAI GPT
  { re: /^gpt-6[.-][23]-astra\b/i, input: 8.0, output: 40.0, cache: 0.4 },
  { re: /^gpt-6-astra\b/i, input: 10.0, output: 50.0, cache: 1.0 },
  { re: /^gpt-6[.-][12]-sol\b/i, input: 2.0, output: 10.0, cache: 0.1 },
  { re: /^gpt-6[.-]1-terra\b/i, input: 1.0, output: 5.0, cache: 0.05 },
  { re: /^gpt-6-luna\b/i, input: 0.1, output: 0.5, cache: 0.01 },
  { re: /^gpt-5[.-]4\b/i, input: 2.5, output: 15.0, cache: 0.25 },
  { re: /^gpt-5(?:[.-]1)?\b/i, input: 1.25, output: 10.0, cache: 0.125 },
  { re: /^gpt-4o\b/i, input: 2.5, output: 10.0, cache: 1.25 },
  // DeepSeek / GLM / Hunyuan Free
  { re: /deepseek.*free/i, input: 0, output: 0, cache: 0 },
  { re: /hy\d.*free\b|hunyuan.*free\b/i, input: 0, output: 0, cache: 0 },
  { re: /deepseek/i, input: 0.55, output: 2.2, cache: 0.14 },
  { re: /glm-/i, input: 0.5, output: 2.0, cache: 0.1 },
];

const EXT_GROUP = {
  ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JS/TS', cjs: 'JS/TS',
  py: 'Python', go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin',
  c: 'C/C++', h: 'C/C++', cpp: 'C/C++', hpp: 'C/C++', cc: 'C/C++', hh: 'C/C++',
  cs: 'C#', php: 'PHP', rb: 'Ruby', swift: 'Swift', dart: 'Dart',
  html: 'Web', css: 'Web', scss: 'Web', vue: 'Web', svelte: 'Web',
  json: '配置', yaml: '配置', yml: '配置', toml: '配置', ini: '配置', env: '配置',
  md: '文档', mdx: '文档', txt: '文档', rst: '文档',
  sql: 'SQL', sh: 'Shell', ps1: 'Shell', bat: 'Shell', cmd: 'Shell',
};

const CTX_PART_NAMES = {
  sysPrompt: '系统提示词',
  toolDef: '工具定义',
  userMsg: '用户消息',
  injected: '注入内容',
  skillInject: '技能注入',
  assistantMsg: '助手消息',
  modelThink: '模型思考',
  toolResult: '工具结果',
};

const INJECTED_RE = /<(?:CONTEXT_SUMMARY|cb_summary|user_rules|ADDITIONAL_METADATA|environment_context|system-reminder|permissions|skills)\b/i;
const SKILL_RE = /[\\/]skills[\\/]([a-zA-Z0-9_-]+)/i;

export function getModelPrice(model, ctxTokens = 0) {
  const m = String(model || '').trim().toLowerCase().replace(/-tiered(?=-|$)/g, '');
  for (const row of MODEL_PRICES) {
    if (row.re.test(m)) {
      if (row.over && ctxTokens > row.over) {
        return { input: row.hiInput, output: row.hiOutput, cache: row.hiCache };
      }
      return { input: row.input, output: row.output, cache: row.cache };
    }
  }
  return DEFAULT_PRICE;
}

export function calcTokenCost(inT, cacheT, outT, model = '', ctxTokens = 0) {
  const p = getModelPrice(model, ctxTokens || (inT + cacheT));
  return (inT / 1e6) * p.input + (outT / 1e6) * p.output + (cacheT / 1e6) * p.cache;
}

export function redactPath(raw, homeDir = HOME) {
  const str = String(raw || '');
  if (!str) return '';
  const normHome = String(homeDir || '').replaceAll('\\', '/').replace(/\/+$/, '');
  if (!normHome) return str;
  const escaped = normHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return str.replaceAll('\\', '/').replace(new RegExp(escaped, 'gi'), '~');
}

function redactContextText(text, homeDir = HOME) {
  if (typeof text !== 'string' || !text) return '';
  let s = redactPath(text, homeDir);
  s = s.replace(/(^|[^A-Za-z0-9])([A-Za-z]):[\\/](?!\/)([^\s"'<>|]+)/g, (_m, prefix, _drive, tail) => {
    const clean = tail.replace(/[),.;!?]+$/, '');
    const parts = clean.split(/[\\/]+/).filter(Boolean);
    const suffix = parts.length > 2 ? parts.slice(-2).join('/') : parts.join('/');
    return `${prefix}…/${suffix}${tail.slice(clean.length)}`;
  });
  return s;
}

function normalizeCapturedCode(text, partial = false) {
  let source = String(text || '');
  const candidate = source.trim();
  if (candidate.startsWith('"')) {
    try {
      const decoded = JSON.parse(candidate);
      if (typeof decoded === 'string') source = decoded;
    } catch {
      if (partial) {
        const m = /^"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*/.exec(candidate);
        if (m) {
          try { source = JSON.parse(m[0] + '"'); } catch { /* ignore */ }
        }
      }
    }
  }
  return source.replace(/\r\n?/g, '\n');
}

export function captureChangedLines(text, homeDir = HOME) {
  const raw = String(text || '');
  const marker = /(?:^|\r?\n)<truncated (\d+) bytes>[ \t]*$/.exec(raw);
  const missingBytes = marker ? Number(marker[1]) : 0;
  const source = marker ? raw.slice(0, marker.index) : raw;
  const clean = redactContextText(normalizeCapturedCode(source, Boolean(marker)), homeDir);
  if (!clean) return { lines: [], truncated: false, missingBytes };
  const truncatedByChars = clean.length > 12000;
  const limited = truncatedByChars ? clean.slice(0, 12000) : clean;
  const allLines = limited.split(/\r?\n/);
  return {
    lines: allLines.slice(0, 120),
    truncated: truncatedByChars || allLines.length > 120,
    missingBytes,
  };
}

export function formatShortModel(m, type = '') {
  if (type === 'CHECKPOINT' || m === 'Compact') return 'Compact';
  if (typeof m !== 'string' || !m.trim() || m === '—') return '—';
  const s = m.trim().toLowerCase()
    .replace(/\s*\((thinking|xhigh|extra[- ]?high|high|medium|low)\)\s*$/i, '')
    .replace(/-tiered(?=-|$)/g, '')
    .replace(/-(xhigh|extra[- ]?high|high|medium|low|thinking|n)$/i, '');
  const cm = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:[-.](\d+))?/.exec(s);
  if (cm) return `${cm[1]} ${cm[2]}${cm[3] ? '.' + cm[3] : ''}`;
  const gm = /^gpt-(\d+(?:[a-z]+)?)(?:[-.](\d+))?/.exec(s);
  if (gm) return `gpt ${gm[1]}${gm[2] ? '.' + gm[2] : ''}`;
  const EL_SHORT = {
    hydrogen: 'h', helium: 'he', lithium: 'li', beryllium: 'be',
    boron: 'b', carbon: 'c', nitrogen: 'n', oxygen: 'o',
    fluorine: 'f', neon: 'ne', argon: 'ar',
  };
  const em = /^gemini-(?:\d+(?:\.\d+)?-)?(hydrogen|helium|lithium|beryllium|boron|carbon|nitrogen|oxygen|fluorine|neon|argon|h|he|li|be|b|c|n|o|f|ne|ar)$/i.exec(s);
  if (em) return `gemini ${EL_SHORT[em[1]] || em[1]}`;
  const fm = /^gemini-(\d+(?:\.\d+)?)-(flash|pro)(-lite)?/.exec(s);
  if (fm) return `gemini ${fm[1]}${fm[2][0]}${fm[3] ? 'l' : ''}`;
  return s.slice(0, 22);
}

export function localDateHour(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  const pad = n => String(n).padStart(2, '0');
  return {
    day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    hour: pad(date.getHours()),
  };
}

function readFileSafe(filePath, maxBytes = 6 * 1024 * 1024) {
  let fd;
  try {
    const st = statSync(filePath);
    if (st.size <= 0) return '';
    if (st.size <= maxBytes) return readFileSync(filePath, 'utf8');
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, st.size - maxBytes);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

function parseWorkspaceUris(uri, homeDir = HOME) {
  const raw = String(uri || '').trim();
  if (!raw) return [];
  let list = [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) list = parsed.map(x => String(x || '')).filter(Boolean);
    else if (typeof parsed === 'string' && parsed) list = [parsed];
  } catch {
    list = [raw];
  }
  return list
    .map(item => {
      let clean = item.replace(/^file:\/\/\/?/i, '');
      try { clean = decodeURIComponent(clean); } catch { /* ignore */ }
      clean = clean.replace(/^\/([a-z]):/i, '$1:');
      return redactPath(clean, homeDir);
    })
    .filter(Boolean);
}

function emptyTimeCats() {
  return { toolExec: 0, modelThink: 0, modelReply: 0, systemOverhead: 0, userWait: 0 };
}

function addTimeCats(target, src) {
  if (!src) return;
  for (const k of ['toolExec', 'modelThink', 'modelReply', 'systemOverhead', 'userWait']) {
    target[k] = (target[k] || 0) + (Number(src[k]) || 0);
  }
}

function normalizeModel(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s
    .replace(/^models\//i, '')
    .replace(/-n$/, '')
    .replace(/-tiered(?=-|$)/g, '')
    .replace(/-thinking$/, ' (thinking)')
    .slice(0, 80);
}

function buildContextSummary(ctxUsed, chars, items, requests = 0) {
  const totalChars = Object.values(chars || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  const parts = {};
  if (ctxUsed > 0 && totalChars > 0) {
    for (const [k, v] of Object.entries(chars)) {
      if (!v) continue;
      const name = CTX_PART_NAMES[k] || k;
      parts[name] = {
        tokens: Math.round(ctxUsed * (v / totalChars)),
        chars: v,
        items: (items && items[k]) || 0,
      };
    }
  }
  return { used: ctxUsed || 0, parts, requests: requests || 0 };
}

function computeActiveTimeFromSeq(timeSeq) {
  if (!timeSeq.length) return { activeSeconds: 0, wallSeconds: 0, timeCats: emptyTimeCats() };
  const sorted = [...timeSeq].sort((a, b) => a.at - b.at);
  const wallSeconds = Math.max(0, Math.round((sorted.at(-1).at - sorted[0].at) / 1000));
  const timeCats = emptyTimeCats();
  let activeSeconds = 0;
  for (let i = 1; i < sorted.length; i++) {
    const dt = (sorted[i].at - sorted[i - 1].at) / 1000;
    if (dt <= 0 || dt > 300) continue;
    activeSeconds += dt;
    const cur = sorted[i];
    if (cur.cat === 'tool') timeCats.toolExec += dt;
    else if (cur.cat === 'think') timeCats.modelThink += dt;
    else if (cur.cat === 'reply') timeCats.modelReply += dt;
    else if (cur.cat === 'sys') timeCats.systemOverhead += dt;
    else if (cur.cat === 'user') timeCats.userWait += dt;
  }
  for (const k of Object.keys(timeCats)) timeCats[k] = Math.round(timeCats[k]);
  return { activeSeconds: Math.round(activeSeconds), wallSeconds, timeCats };
}

function fileTypeGroup(filePath) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(filePath || ''));
  const ext = m && m[1] ? m[1].toLowerCase() : 'other';
  return EXT_GROUP[ext] || '其他';
}

function extractProgName(cmd, homeDir = HOME) {
  let prog = (String(cmd || '').trim().split(/[\s;&|]+/).filter(Boolean)[0] || '').replace(/^["']|["']$/g, '');
  if (/^[A-Za-z]:[\\/]/.test(prog) || /^[~/]/.test(prog)) {
    prog = prog.split(/[\\/]+/).filter(Boolean).pop() || '程序';
  }
  prog = redactPath(prog, homeDir);
  if (!prog || prog.length >= 40 || /^created$/i.test(prog)) return '';
  return prog;
}

function sortObj(o) {
  return Object.fromEntries(Object.entries(o || {}).sort((a, b) => b[1] - a[1]));
}

const skillsCache = new Map();
const SKILLS_TTL_MS = 180_000;

export function scanInstalledSkills(homeDir = HOME) {
  const cached = skillsCache.get(homeDir);
  if (cached && Date.now() - cached.at < SKILLS_TTL_MS) return cached.list;
  const list = [];
  const seen = new Set();
  const scanDir = (dir, source, pluginName = '') => {
    if (!dir || !existsSync(dir)) return;
    try {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const skillName = ent.name;
        const skillMd = path.join(dir, skillName, 'SKILL.md');
        if (existsSync(skillMd) && !seen.has(skillName)) {
          seen.add(skillName);
          list.push({ name: skillName, source, plugin: pluginName });
        }
      }
    } catch { /* ignore */ }
  };

  for (const appSub of ['antigravity', 'antigravity-cli', 'antigravity-ide']) {
    scanDir(path.join(homeDir, '.gemini', appSub, 'builtin', 'skills'), 'builtin');
  }
  scanDir(path.join(homeDir, '.gemini', 'config', 'skills'), 'global');
  const pluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  if (existsSync(pluginsDir)) {
    try {
      for (const p of readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!p.isDirectory()) continue;
        scanDir(path.join(pluginsDir, p.name, 'skills'), 'plugin', p.name);
      }
    } catch { /* ignore */ }
  }
  scanDir(path.join(homeDir, '.claude', 'skills'), 'claude', 'Claude');
  scanDir(path.join(homeDir, '.codex', 'skills'), 'codex', 'Codex');
  scanDir(path.join(homeDir, '.agents', 'skills'), 'global', 'Agents');
  scanDir(path.join(homeDir, '.config', 'opencode', 'skills'), 'opencode', 'OpenCode');
  scanDir(path.join(homeDir, '.codebuddy', 'skills'), 'codebuddy', 'CodeBuddy');
  try {
    const dshHome = resolveDshHome({ home: homeDir });
    if (dshHome) scanDir(path.join(dshHome, 'skills'), 'deepseek', 'DeepSeek');
  } catch { /* ignore */ }
  const sorted = list.sort((a, b) => a.name.localeCompare(b.name));
  skillsCache.set(homeDir, { at: Date.now(), list: sorted });
  return sorted;
}

/* ── Caches ── */
const sessionCache = new Map();
const MAX_CACHE = 800;
function cacheSet(key, val) {
  if (sessionCache.size > MAX_CACHE) {
    const first = sessionCache.keys().next().value;
    sessionCache.delete(first);
  }
  sessionCache.set(key, val);
}

function fileMeta(filePath) {
  try {
    const st = statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'none';
  }
}

function detectSkillName(toolName, pathArg, cmdArg, args) {
  if (typeof pathArg === 'string' && pathArg) {
    const m = SKILL_RE.exec(pathArg);
    if (m && m[1]) return m[1];
  }
  if (typeof cmdArg === 'string' && cmdArg) {
    const m = SKILL_RE.exec(cmdArg);
    if (m && m[1]) return m[1];
  }
  const explicit = args?.skill || args?.skill_name || args?.skillName;
  if (typeof explicit === 'string' && explicit) return explicit;
  if (typeof toolName === 'string' && /skill/i.test(toolName)) return toolName;
  return null;
}

function recordFileChangeOp(targetList, { op, rawPath, beforeText, afterText, lineStart, step, at, homeDir, captureDetail }) {
  if (!rawPath) return;
  const cleanRaw = String(rawPath).replace(/^"|"$/g, '');
  const content = String(afterText || beforeText || '');
  const entry = {
    step: step ?? null,
    op,
    path: redactPath(cleanRaw, homeDir),
    rawPath: cleanRaw,
    chars: content.length,
    at: at || null,
  };
  if (captureDetail && op !== 'read') {
    const removed = op === 'write' ? { lines: [], truncated: false, missingBytes: 0 } : captureChangedLines(beforeText, homeDir);
    const added = captureChangedLines(afterText, homeDir);
    entry.changes = {
      removed: removed.lines,
      added: added.lines,
      removedTruncated: removed.truncated,
      addedTruncated: added.truncated,
      removedMissingBytes: removed.missingBytes || 0,
      addedMissingBytes: added.missingBytes || 0,
    };
    const ln = Number(lineStart);
    if (Number.isInteger(ln) && ln > 0) entry.lineStart = ln;
  }
  targetList.push(entry);
  if (targetList.length > 140) targetList.shift();
}

/* ── 1. Antigravity parser ── */
function parseAgyTranscript(trPath, homeDir, captureDetail = false) {
  const meta = fileMeta(trPath);
  const cacheKey = `agy:${trPath}:${captureDetail ? 'd' : 's'}`;
  const hit = sessionCache.get(cacheKey);
  if (hit && hit.meta === meta) return hit.data;

  const out = {
    requests: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, estCost: 0,
    models: {}, modelLastAt: {}, toolCalls: {}, skills: {}, programCounts: {},
    fileOps: [], execRecords: [], events: [], stepRecords: [],
    ctxParts: {}, ctxItems: {}, lastInputTokens: 0, lastCacheTokens: 0,
    contextEvents: [], contextEventCount: 0, firstAt: null, lastAt: null,
    activeSeconds: 0, wallSeconds: 0, timeCats: emptyTimeCats(),
    failedCount: 0, bgCount: 0,
  };
  const text = readFileSafe(trPath, captureDetail ? 14 * 1024 * 1024 : 6 * 1024 * 1024);
  if (!text) return out;

  const timeSeq = [];
  let prevStepMs = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const at = d.created_at || d.createdAt || null;
    const ms = at ? Date.parse(at) : NaN;
    if (at) {
      if (!out.firstAt || at < out.firstAt) out.firstAt = at;
      if (!out.lastAt || at > out.lastAt) out.lastAt = at;
    }

    if (Number.isFinite(ms) && d.type) {
      let cat = 'sys';
      if (d.type === 'GENERIC') cat = 'tool';
      else if (d.type === 'PLANNER_RESPONSE') cat = d.thinking ? 'think' : 'reply';
      else if (d.type === 'USER_INPUT') cat = 'user';
      timeSeq.push({ at: ms, cat });
    }

    const c = String(d.content || '');
    const th = String(d.thinking || '');
    if (d.type === 'USER_INPUT' && c) {
      const bucket = INJECTED_RE.test(c) ? 'injected' : 'userMsg';
      out.ctxParts[bucket] = (out.ctxParts[bucket] || 0) + c.length;
      out.ctxItems[bucket] = (out.ctxItems[bucket] || 0) + 1;
    } else if (d.type === 'SYSTEM_MESSAGE' && c) {
      const bucket = /SKILL\.md|<skills>/i.test(c) ? 'skillInject' : 'sysPrompt';
      out.ctxParts[bucket] = (out.ctxParts[bucket] || 0) + c.length;
      out.ctxItems[bucket] = (out.ctxItems[bucket] || 0) + 1;
    } else if (d.type === 'GENERIC' && c) {
      const bucket = /SKILL\.md/i.test(c.slice(0, 260)) ? 'skillInject' : 'toolResult';
      out.ctxParts[bucket] = (out.ctxParts[bucket] || 0) + c.length;
      out.ctxItems[bucket] = (out.ctxItems[bucket] || 0) + 1;
    } else if (d.type === 'PLANNER_RESPONSE') {
      if (th) { out.ctxParts.modelThink = (out.ctxParts.modelThink || 0) + th.length; out.ctxItems.modelThink = (out.ctxItems.modelThink || 0) + 1; }
      if (c) { out.ctxParts.assistantMsg = (out.ctxParts.assistantMsg || 0) + c.length; out.ctxItems.assistantMsg = (out.ctxItems.assistantMsg || 0) + 1; }
    }

    if (Array.isArray(d.tool_calls)) {
      const tcLen = JSON.stringify(d.tool_calls).length;
      out.ctxParts.toolDef = (out.ctxParts.toolDef || 0) + tcLen;
      out.ctxItems.toolDef = (out.ctxItems.toolDef || 0) + d.tool_calls.length;
      for (const tc of d.tool_calls) {
        const nm = String(tc?.name || '');
        if (!nm) continue;
        out.toolCalls[nm] = (out.toolCalls[nm] || 0) + 1;
        let args = tc?.args || {};
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
        const pathArg = String(args.Path || args.path || args.TargetFile || args.file_path || '');
        const cmdArg = String(args.CommandLine || args.command || '');

        const skName = detectSkillName(nm, pathArg, cmdArg, args);
        if (skName) out.skills[skName] = (out.skills[skName] || 0) + 1;

        if (nm === 'write_file' || nm === 'edit_file' || nm === 'read_file') {
          const argText = (...keys) => {
            for (const key of keys) if (typeof args[key] === 'string') return args[key];
            return '';
          };
          if (nm === 'edit_file' && Array.isArray(args.Edits) && args.Edits.length) {
            for (const ed of args.Edits) {
              recordFileChangeOp(out.fileOps, {
                op: 'edit', rawPath: pathArg, beforeText: ed.Target || '', afterText: ed.Replacement || '',
                lineStart: args.StartLine, step: d.step_index, at, homeDir, captureDetail,
              });
            }
          } else {
            const beforeText = argText('TargetContent', 'targetContent', 'Target', 'target', 'old_string', 'oldString');
            const afterText = nm === 'write_file'
              ? argText('Content', 'content', 'FileContent', 'file_content')
              : argText('ReplacementContent', 'replacementContent', 'Replacement', 'replacement', 'new_string', 'newString', 'Content', 'content');
            recordFileChangeOp(out.fileOps, {
              op: nm.replace('_file', ''), rawPath: pathArg, beforeText, afterText,
              lineStart: args.StartLine ?? args.startLine, step: d.step_index, at, homeDir, captureDetail,
            });
          }
        } else if (nm === 'mcp_agy-fast_fast_apply_edits' && Array.isArray(args.edits)) {
          const cwdPrefix = typeof args.cwd === 'string' ? args.cwd : '';
          for (const ed of args.edits) {
            const fp = ed.path ? (cwdPrefix && !path.isAbsolute(ed.path) ? path.join(cwdPrefix, ed.path) : ed.path) : '';
            if (!fp) continue;
            if (typeof ed.create === 'string') {
              recordFileChangeOp(out.fileOps, {
                op: 'write', rawPath: fp, beforeText: '', afterText: ed.create,
                step: d.step_index, at, homeDir, captureDetail,
              });
            } else if (Array.isArray(ed.hunks)) {
              for (const hk of ed.hunks) {
                recordFileChangeOp(out.fileOps, {
                  op: 'edit', rawPath: fp, beforeText: hk.target || '', afterText: hk.replacement || '',
                  lineStart: hk.startLine, step: d.step_index, at, homeDir, captureDetail,
                });
              }
            }
          }
        } else if (nm === 'run_command' && cmdArg) {
          const prog = extractProgName(cmdArg, homeDir);
          if (prog) out.programCounts[prog] = (out.programCounts[prog] || 0) + 1;
        }

        if (captureDetail) {
          let inputStr = '';
          try { inputStr = JSON.stringify(args || {}); } catch { inputStr = ''; }
          if (inputStr) {
            const safe = redactContextText(inputStr, homeDir);
            out.contextEvents.push({
              step: d.step_index ?? null,
              at,
              type: 'TOOL_CALL_INPUT',
              status: '',
              tool: nm,
              text: safe.slice(0, 6000),
              truncated: safe.length > 6000,
              fields: [],
            });
            if (out.contextEvents.length > 150) out.contextEvents.shift();
          }
        }
      }
    }

    if (d.type === 'GENERIC' && c) {
      const m1 = /Created At:\s*(\S+)/.exec(c);
      const m2 = /Completed At:\s*(\S+)/.exec(c);
      const descM = /Task Description:\s*([\s\S]{1,400}?)(?:\n|$)/.exec(c);
      const isBg = /background task/i.test(c);
      const exitM = /Command exited with code\s+(\d+)/i.exec(c);
      const exitCode = exitM ? Number(exitM[1]) : null;
      const failed = d.status === 'ERROR' || (exitCode !== null && exitCode !== 0) || /Encountered error/i.test(c);
      let durSec = null;
      if (m1 && m2) {
        const t1 = Date.parse(m1[1]);
        const t2 = Date.parse(m2[1]);
        if (Number.isFinite(t1) && Number.isFinite(t2) && t2 >= t1) {
          durSec = Math.round((t2 - t1) / 100) / 10;
        }
      }
      let output = '';
      if (descM) {
        const after = c.slice(c.indexOf(descM[1]) + descM[1].length);
        output = after.replace(/Task logs are available at:[^\n]*/i, '').trim();
      } else {
        output = c.split('\n').filter(l => !/^Created At:/i.test(l.trim()) && !/^Completed At:/i.test(l.trim())).join('\n').trim();
      }
      const lineCount = output ? output.split('\n').length : 0;
      const outLen = output.length;
      if (descM) {
        const rawCmd = descM[1].trim().replace(/^["']|["']$/g, '');
        const prog = extractProgName(rawCmd, homeDir);
        out.execRecords.push({
          engine: 'antigravity',
          step: d.step_index ?? null,
          at: at || m1?.[1] || null,
          prog,
          text: redactContextText(rawCmd, homeDir).slice(0, 600),
          command: redactContextText(rawCmd, homeDir).slice(0, 220),
          durSec,
          durationSec: durSec ?? 0,
          bg: isBg,
          failed,
          exitCode,
          status: d.status || '',
          output: redactContextText(output, homeDir).slice(0, 1500),
          lineCount,
          outLen,
        });
        if (out.execRecords.length > 100) out.execRecords.shift();
        if (failed) out.failedCount++;
        if (isBg) out.bgCount++;
      } else if (durSec != null || failed) {
        const lines = c.split('\n').map(x => x.trim()).filter(Boolean);
        const meaningful = lines.find(l => !/^Created At:/i.test(l) && !/^Completed At:/i.test(l) && l.length > 3);
        const txt = redactContextText(meaningful || lines[0] || '', homeDir).slice(0, 240);
        out.execRecords.push({
          engine: 'antigravity',
          step: d.step_index ?? null,
          at: at || m1?.[1] || null,
          prog: '',
          text: txt,
          command: txt,
          durSec,
          durationSec: durSec ?? 0,
          bg: isBg,
          failed,
          exitCode,
          status: d.status || '',
          tool: true,
          output: redactContextText(output, homeDir).slice(0, 1500),
          lineCount,
          outLen,
        });
        if (out.execRecords.length > 100) out.execRecords.shift();
        if (failed) out.failedCount++;
      }
    }

    const eventFields = Array.isArray(d.truncated_fields) ? d.truncated_fields.slice(0, 5) : [];
    if (d.type && (c.trim() || th.trim() || eventFields.length)) {
      out.contextEventCount += 1;
      if (captureDetail) {
        const txt = [c, th].filter(Boolean).join('\n\n');
        const safe = redactContextText(txt, homeDir);
        out.contextEvents.push({
          step: d.step_index ?? null,
          at,
          type: d.type,
          status: typeof d.status === 'string' ? d.status : '',
          text: safe.slice(0, 6000),
          truncated: safe.length > 6000,
          fields: eventFields,
        });
        if (out.contextEvents.length > 150) out.contextEvents.shift();
      }
    }

    const isCheckpoint = d.type === 'CHECKPOINT';
    if (d.source === 'MODEL' || d.input_tokens != null || d.output_tokens != null || d.cache_read_tokens != null || isCheckpoint) {
      const inT = Number(d.input_tokens) || 0;
      const cacheT = Number(d.cache_read_tokens) || 0;
      const outT = Number(d.output_tokens) || 0;
      if (inT || cacheT || outT || isCheckpoint) {
        const rawModel = String(d.model || d.model_name || d.modelName || '');
        const model = normalizeModel(rawModel);
        const ctxT = inT + cacheT;
        const cost = calcTokenCost(inT, cacheT, outT, model, ctxT);
        if (inT || cacheT || outT) {
          out.requests += 1;
          out.inputTokens += inT;
          out.cacheReadTokens += cacheT;
          out.outputTokens += outT;
          out.estCost += cost;
          out.lastInputTokens = inT;
          out.lastCacheTokens = cacheT;
          if (model) {
            out.models[model] = (out.models[model] || 0) + 1;
            if (at && (!out.modelLastAt[model] || at > out.modelLastAt[model])) out.modelLastAt[model] = at;
          }
          out.events.push({ at, in: inT, cache: cacheT, out: outT, cost, model });
        }

        let durSec = null;
        if (Number.isFinite(ms)) {
          if (prevStepMs != null) {
            const gap = (ms - prevStepMs) / 1000;
            if (gap > 0 && gap <= 300) durSec = Math.round(gap * 10) / 10;
          }
          prevStepMs = ms;
        }
        const ttft = d.ttft_ms != null ? Math.round((Number(d.ttft_ms) / 1000) * 10) / 10 : durSec;
        const speed = outT > 0 && durSec > 0 ? Math.round((outT / durSec) * 10) / 10 : null;
        const thT = Number(d.thinking_tokens) || (th ? Math.round(th.length / 4) : 0);
        const cachePct = ctxT > 0 ? Math.round((cacheT / ctxT) * 1000) / 10 : 0;

        out.stepRecords.push({
          step: d.step_index ?? out.stepRecords.length + 1,
          type: d.type || '',
          model: isCheckpoint ? 'Compact' : (model ? formatShortModel(model, d.type) : '—'),
          modelFull: isCheckpoint ? 'Compact (CHECKPOINT)' : (model || ''),
          speed,
          durSec,
          ttft,
          ctxT,
          inT,
          cacheT,
          thT,
          outT,
          cachePct,
          cost,
        });
        if (out.stepRecords.length > 300) out.stepRecords.shift();
      }
    } else if (Number.isFinite(ms)) {
      prevStepMs = ms;
    }
  }

  const timing = computeActiveTimeFromSeq(timeSeq);
  out.activeSeconds = timing.activeSeconds;
  out.wallSeconds = timing.wallSeconds;
  out.timeCats = timing.timeCats;
  cacheSet(cacheKey, { meta, data: out });
  return out;
}

function collectAntigravity(homeDir, targetSessionId, cutoffMs = 0) {
  const sessions = [];
  const roots = [
    path.join(homeDir, '.gemini', 'antigravity'),
    path.join(homeDir, '.gemini', 'antigravity-cli'),
    path.join(homeDir, '.gemini', 'antigravity-ide'),
  ];
  const seen = new Set();

  for (const root of roots) {
    if (!existsSync(root)) continue;
    const sumDb = path.join(root, 'conversation_summaries.db');
    const brainDir = path.join(root, 'brain');
    let rows = [];
    if (existsSync(sumDb)) {
      try {
        const db = new DatabaseSync(sumDb, { readOnly: true });
        try {
          rows = db.prepare(`SELECT conversation_id, title, step_count, last_modified_time, workspace_uris, parent_conversation_id, preview FROM conversation_summaries`).all();
        } finally { db.close(); }
      } catch { rows = []; }
    }
    const rowById = new Map(rows.map(r => [r.conversation_id, r]));
    const ids = new Set(rows.map(r => r.conversation_id));
    if (existsSync(brainDir)) {
      try {
        for (const ent of readdirSync(brainDir, { withFileTypes: true })) {
          if (ent.isDirectory()) ids.add(ent.name);
        }
      } catch { /* ignore */ }
    }

    for (const id of ids) {
      if (seen.has(id)) continue;
      if (targetSessionId && id !== targetSessionId && !id.startsWith(targetSessionId) && !id.endsWith(targetSessionId)) continue;
      const meta = rowById.get(id) || {};
      const fullLog = path.join(brainDir, id, '.system_generated', 'logs', 'transcript_full.jsonl');
      const compactLog = path.join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
      const captureDetail = Boolean(targetSessionId);
      const trPath = captureDetail
        ? (existsSync(fullLog) ? fullLog : (existsSync(compactLog) ? compactLog : ''))
        : (existsSync(compactLog) ? compactLog : (existsSync(fullLog) ? fullLog : ''));
      if (!trPath && !meta.conversation_id) continue;

      if (!targetSessionId && cutoffMs > 0) {
        let estMs = meta.last_modified_time ? Date.parse(String(meta.last_modified_time).replace(' ', 'T')) : NaN;
        if (!Number.isFinite(estMs) && trPath) {
          try { estMs = statSync(trPath).mtimeMs; } catch { estMs = NaN; }
        }
        if (Number.isFinite(estMs) && estMs < cutoffMs) continue;
      }
      seen.add(id);

      const t = trPath ? parseAgyTranscript(trPath, homeDir, captureDetail) : null;
      const lastMod = meta.last_modified_time
        ? String(meta.last_modified_time).replace(' ', 'T')
        : (t?.lastAt || null);
      const total = t ? t.inputTokens + t.outputTokens : 0;
      const days = {};
      for (const ev of t?.events || []) {
        if (!ev.at) continue;
        const lh = localDateHour(ev.at);
        if (lh) days[lh.day] = (days[lh.day] || 0) + (ev.in || 0) + (ev.out || 0);
      }
      const toolTotal = Object.values(t?.toolCalls || {}).reduce((a, b) => a + b, 0);
      const fileOps = t?.fileOps || [];
      const fileChanges = captureDetail ? fileOps.filter(op => op.op === 'write' || op.op === 'edit') : [];

      sessions.push({
        id,
        shortId: id.slice(0, 8),
        engine: 'antigravity',
        title: String(meta.title || meta.preview || '(未命名)').slice(0, 120),
        workspace: parseWorkspaceUris(meta.workspace_uris, homeDir),
        steps: Number(meta.step_count) || (t?.requests || 0),
        isSubagent: Boolean(meta.parent_conversation_id),
        parent: meta.parent_conversation_id || null,
        startAt: t?.firstAt || null,
        endAt: t?.lastAt || lastMod,
        lastModified: lastMod,
        tokens: {
          requests: t?.requests || 0,
          input: t?.inputTokens || 0,
          cache: t?.cacheReadTokens || 0,
          output: t?.outputTokens || 0,
          total,
          costUSD: t?.estCost || 0,
        },
        models: t?.models || {},
        modelLastAt: t?.modelLastAt || {},
        toolCalls: t?.toolCalls || {},
        toolTotal,
        skills: t?.skills || {},
        programCounts: t?.programCounts || {},
        days,
        fileOps,
        fileChanges,
        stepRecords: t?.stepRecords || [],
        execRecords: (t?.execRecords || []).map(r => ({ ...r, session: id.slice(0, 8), title: String(meta.title || meta.preview || '(未命名)').slice(0, 80) })),
        events: t?.events || [],
        contextEvents: t?.contextEvents || [],
        contextEventCount: t?.contextEventCount || 0,
        timeCats: t?.timeCats || emptyTimeCats(),
        activeSeconds: t?.activeSeconds || 0,
        wallSeconds: t?.wallSeconds || 0,
        context: buildContextSummary((t?.lastInputTokens || 0) + (t?.lastCacheTokens || 0), t?.ctxParts, t?.ctxItems, t?.requests || 0),
      });
    }
  }
  return sessions;
}

/* ── 2. Claude Code JSONL parser ── */
function collectJsonlPaths(dir, maxDepth = 4, limit = 160) {
  const found = [];
  const walk = (cur, depth) => {
    if (depth > maxDepth || !existsSync(cur)) return;
    let ents;
    try { ents = readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.name.endsWith('.jsonl')) {
        try { found.push({ path: full, mtimeMs: statSync(full).mtimeMs }); } catch { /* ignore */ }
      }
    }
  };
  walk(dir, 0);
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

function parseClaudeSession(filePath, homeDir, captureDetail = false) {
  const meta = fileMeta(filePath);
  const cacheKey = `claude:${filePath}:${captureDetail ? 'd' : 's'}`;
  const hit = sessionCache.get(cacheKey);
  if (hit && hit.meta === meta) return hit.data;

  const byMsg = new Map();
  const toolCalls = {};
  const skills = {};
  const programCounts = {};
  const fileOps = [];
  const execRecords = [];
  const pendingBash = new Map();
  const ctxParts = {};
  const ctxItems = {};
  const contextEvents = [];
  const timeSeq = [];
  let title = '';
  let workspace = '';
  let firstAt = null;
  let lastAt = null;
  let lastInput = 0;
  let lastCache = 0;
  let steps = 0;
  let eventCount = 0;
  let isSubagent = /[\\/]subagents[\\/]/i.test(filePath);

  const text = readFileSafe(filePath, captureDetail ? 14 * 1024 * 1024 : 6 * 1024 * 1024);
  if (!text) return null;

  for (const raw of text.split(/\r?\n/)) {
    if (!raw) continue;
    let j;
    try { j = JSON.parse(raw); } catch { continue; }
    const at = j.timestamp || null;
    const ms = at ? Date.parse(at) : NaN;
    if (at) {
      if (!firstAt || at < firstAt) firstAt = at;
      if (!lastAt || at > lastAt) lastAt = at;
    }
    if (!workspace && j.cwd) workspace = redactPath(j.cwd, homeDir);
    if (j.isSidechain) isSubagent = true;
    if (j.type === 'user' || j.type === 'assistant') steps += 1;

    const msg = j.message;
    const hasThinking = Array.isArray(msg?.content) && msg.content.some(b => b?.type === 'thinking');
    const hasToolResult = Array.isArray(msg?.content) && msg.content.some(b => b?.type === 'tool_result');
    if (Number.isFinite(ms) && j.type) {
      let cat = 'sys';
      if (hasToolResult) cat = 'tool';
      else if (j.type === 'user') cat = 'user';
      else if (j.type === 'assistant') cat = hasThinking ? 'think' : 'reply';
      timeSeq.push({ at: ms, cat });
    }

    if (j.type === 'user') {
      const content = msg?.content;
      const txt = typeof content === 'string'
        ? content
        : Array.isArray(content) ? content.filter(b => b?.type === 'text').map(b => b?.text || '').join(' ') : '';
      const clean = txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!title && clean) title = clean.slice(0, 90);
      if (clean) {
        eventCount += 1;
        const bucket = INJECTED_RE.test(txt) ? 'injected' : 'userMsg';
        ctxParts[bucket] = (ctxParts[bucket] || 0) + clean.length;
        ctxItems[bucket] = (ctxItems[bucket] || 0) + 1;
        if (captureDetail) {
          const safe = redactContextText(clean, homeDir);
          contextEvents.push({
            step: steps, at, type: 'USER_INPUT', status: '', text: safe.slice(0, 6000),
            truncated: safe.length > 6000, fields: [],
          });
          if (contextEvents.length > 150) contextEvents.shift();
        }
      }
    }

    let msgThinkingChars = 0;
    if (Array.isArray(msg?.content)) {
      for (const blk of msg.content) {
        if (blk?.type === 'tool_use' && blk.name) {
          toolCalls[blk.name] = (toolCalls[blk.name] || 0) + 1;
          const inp = blk.input || {};
          const fp = String(inp.file_path || inp.path || '');
          const cmd = String(inp.command || '');
          const skName = detectSkillName(blk.name, fp, cmd, inp);
          if (skName) skills[skName] = (skills[skName] || 0) + 1;

          if (['Read', 'Write', 'Edit', 'MultiEdit'].includes(blk.name) && fp) {
            if (blk.name === 'MultiEdit' && Array.isArray(inp.edits)) {
              for (const ed of inp.edits) {
                recordFileChangeOp(fileOps, {
                  op: 'edit', rawPath: fp, beforeText: ed.old_string || '', afterText: ed.new_string || '',
                  step: steps, at, homeDir, captureDetail,
                });
              }
            } else {
              recordFileChangeOp(fileOps, {
                op: blk.name === 'Read' ? 'read' : blk.name === 'Write' ? 'write' : 'edit',
                rawPath: fp,
                beforeText: inp.old_string || '',
                afterText: blk.name === 'Write' ? (inp.content || '') : (inp.new_string || ''),
                step: steps, at, homeDir, captureDetail,
              });
            }
          } else if (blk.name === 'Bash' && cmd) {
            const prog = extractProgName(cmd, homeDir);
            if (prog) programCounts[prog] = (programCounts[prog] || 0) + 1;
            const rec = {
              engine: 'claude',
              step: steps,
              at,
              ms: Number.isFinite(ms) ? ms : null,
              prog,
              text: redactContextText(cmd, homeDir).slice(0, 600),
              command: redactContextText(cmd, homeDir).slice(0, 220),
              durSec: null,
              durationSec: 0,
              bg: Boolean(inp.run_in_background),
              failed: false,
              exitCode: null,
              status: '',
              output: '',
              lineCount: 0,
              outLen: 0,
            };
            execRecords.push(rec);
            if (execRecords.length > 100) execRecords.shift();
            if (blk.id) pendingBash.set(blk.id, rec);
          }

          ctxParts.toolDef = (ctxParts.toolDef || 0) + JSON.stringify(inp).length;
          ctxItems.toolDef = (ctxItems.toolDef || 0) + 1;

          if (captureDetail) {
            const safe = redactContextText(JSON.stringify(inp), homeDir);
            contextEvents.push({
              step: steps, at, type: 'TOOL_CALL_INPUT', status: '', tool: blk.name,
              text: safe.slice(0, 6000), truncated: safe.length > 6000, fields: [],
            });
            if (contextEvents.length > 150) contextEvents.shift();
          }
        } else if (blk?.type === 'tool_result') {
          const outStr = typeof blk.content === 'string'
            ? blk.content
            : Array.isArray(blk.content) ? blk.content.map(c => c?.text || '').join('\n') : JSON.stringify(blk.content || '');
          const bucket = /SKILL\.md/i.test(outStr.slice(0, 260)) ? 'skillInject' : 'toolResult';
          ctxParts[bucket] = (ctxParts[bucket] || 0) + outStr.length;
          ctxItems[bucket] = (ctxItems[bucket] || 0) + 1;
          eventCount += 1;

          const matched = blk.tool_use_id ? pendingBash.get(blk.tool_use_id) : null;
          if (matched) {
            pendingBash.delete(blk.tool_use_id);
            if (Number.isFinite(ms) && matched.ms != null && ms >= matched.ms) {
              matched.durSec = Math.round((ms - matched.ms) / 100) / 10;
              matched.durationSec = matched.durSec;
            }
            matched.failed = Boolean(blk.is_error) || /exit(?:ed)? with code [1-9]/i.test(outStr.slice(0, 300));
            const exitM = /exit(?:ed)? with code (\d+)/i.exec(outStr);
            if (exitM) matched.exitCode = Number(exitM[1]);
            else if (!matched.failed) matched.exitCode = 0;
            const safeOut = redactContextText(outStr, homeDir);
            matched.output = safeOut.slice(0, 1500);
            matched.lineCount = safeOut ? safeOut.split('\n').length : 0;
            matched.outLen = safeOut.length;
          }

          if (captureDetail && outStr.trim()) {
            const safe = redactContextText(outStr, homeDir);
            contextEvents.push({
              step: steps, at, type: blk.is_error ? 'ERROR_MESSAGE' : 'GENERIC', status: blk.is_error ? 'ERROR' : 'OK',
              text: safe.slice(0, 6000), truncated: safe.length > 6000, fields: [],
            });
            if (contextEvents.length > 150) contextEvents.shift();
          }
        } else if (blk?.type === 'thinking' && blk.thinking) {
          msgThinkingChars += blk.thinking.length;
          ctxParts.modelThink = (ctxParts.modelThink || 0) + blk.thinking.length;
          ctxItems.modelThink = (ctxItems.modelThink || 0) + 1;
        } else if (blk?.type === 'text' && blk.text && j.type === 'assistant') {
          eventCount += 1;
          ctxParts.assistantMsg = (ctxParts.assistantMsg || 0) + blk.text.length;
          ctxItems.assistantMsg = (ctxItems.assistantMsg || 0) + 1;
          if (captureDetail) {
            const safe = redactContextText(blk.text, homeDir);
            contextEvents.push({
              step: steps, at, type: 'PLANNER_RESPONSE', status: '', text: safe.slice(0, 6000),
              truncated: safe.length > 6000, fields: [],
            });
            if (contextEvents.length > 150) contextEvents.shift();
          }
        }
      }
    }

    const u = msg?.usage;
    if (u && (u.input_tokens || u.output_tokens || u.cache_read_input_tokens)) {
      const id = msg.id || `${at}:${steps}`;
      const prev = byMsg.get(id) || { in: 0, out: 0, cache: 0, thChars: 0, model: '', at, step: steps };
      prev.in = Math.max(prev.in, (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0));
      prev.cache = Math.max(prev.cache, Number(u.cache_read_input_tokens) || 0);
      prev.out = Math.max(prev.out, Number(u.output_tokens) || 0);
      prev.thChars = Math.max(prev.thChars, msgThinkingChars);
      if (msg.model) prev.model = normalizeModel(msg.model);
      prev.at = at || prev.at;
      byMsg.set(id, prev);
      lastInput = prev.in;
      lastCache = prev.cache;
    }
  }

  let inputTokens = 0; let cacheReadTokens = 0; let outputTokens = 0; let estCost = 0;
  const models = {};
  const modelLastAt = {};
  const events = [];
  const stepRecords = [];
  const days = {};
  let prevMs = null;
  let stepIdx = 0;

  for (const m of byMsg.values()) {
    stepIdx += 1;
    inputTokens += m.in; cacheReadTokens += m.cache; outputTokens += m.out;
    const ctxT = m.in + m.cache;
    const cost = calcTokenCost(m.in, m.cache, m.out, m.model, ctxT);
    estCost += cost;
    if (m.model) {
      models[m.model] = (models[m.model] || 0) + 1;
      if (m.at && (!modelLastAt[m.model] || m.at > modelLastAt[m.model])) modelLastAt[m.model] = m.at;
    }
    events.push({ at: m.at, in: m.in, cache: m.cache, out: m.out, cost, model: m.model });
    if (m.at) {
      const lh = localDateHour(m.at);
      if (lh) days[lh.day] = (days[lh.day] || 0) + m.in + m.out;
    }
    const curMs = m.at ? Date.parse(m.at) : NaN;
    let durSec = null;
    if (Number.isFinite(curMs)) {
      if (prevMs != null) {
        const gap = (curMs - prevMs) / 1000;
        if (gap > 0 && gap <= 300) durSec = Math.round(gap * 10) / 10;
      }
      prevMs = curMs;
    }
    const speed = m.out > 0 && durSec > 0 ? Math.round((m.out / durSec) * 10) / 10 : null;
    stepRecords.push({
      step: stepIdx,
      type: 'PLANNER_RESPONSE',
      model: formatShortModel(m.model),
      modelFull: m.model || '',
      speed,
      durSec,
      ttft: durSec,
      ctxT,
      inT: m.in,
      cacheT: m.cache,
      thT: Math.round(m.thChars / 4),
      outT: m.out,
      cachePct: ctxT > 0 ? Math.round((m.cache / ctxT) * 1000) / 10 : 0,
      cost,
    });
    if (stepRecords.length > 300) stepRecords.shift();
  }

  const timing = computeActiveTimeFromSeq(timeSeq);
  const id = path.basename(filePath, '.jsonl');
  const shortId = id.slice(0, 8);
  const displayTitle = title || id.slice(0, 12);
  const toolTotal = Object.values(toolCalls).reduce((a, b) => a + b, 0);
  const fileChanges = captureDetail ? fileOps.filter(op => op.op === 'write' || op.op === 'edit') : [];

  const session = {
    id,
    shortId,
    engine: 'claude',
    title: displayTitle,
    workspace: workspace ? [workspace] : [],
    steps,
    isSubagent,
    parent: null,
    startAt: firstAt,
    endAt: lastAt,
    lastModified: lastAt,
    tokens: {
      requests: byMsg.size,
      input: inputTokens,
      cache: cacheReadTokens,
      output: outputTokens,
      total: inputTokens + outputTokens,
      costUSD: estCost,
    },
    models,
    modelLastAt,
    toolCalls,
    toolTotal,
    skills,
    programCounts,
    days,
    fileOps,
    fileChanges,
    stepRecords,
    execRecords: execRecords.map(({ ms: _ms, ...r }) => ({ ...r, session: shortId, title: displayTitle.slice(0, 80) })),
    events,
    contextEvents,
    contextEventCount: eventCount || steps,
    timeCats: timing.timeCats,
    activeSeconds: timing.activeSeconds,
    wallSeconds: timing.wallSeconds,
    context: buildContextSummary(lastInput + lastCache, ctxParts, ctxItems, byMsg.size),
  };
  cacheSet(cacheKey, { meta, data: session });
  return session;
}

function collectClaude(homeDir, targetSessionId, cutoffMs = 0) {
  const root = path.join(homeDir, '.claude', 'projects');
  if (!existsSync(root)) return [];
  const files = collectJsonlPaths(root, 4, 140);
  const sessions = [];
  for (const f of files) {
    const id = path.basename(f.path, '.jsonl');
    if (targetSessionId && id !== targetSessionId && !id.startsWith(targetSessionId) && !id.endsWith(targetSessionId)) continue;
    if (!targetSessionId && cutoffMs > 0 && f.mtimeMs < cutoffMs) continue;
    const s = parseClaudeSession(f.path, homeDir, Boolean(targetSessionId));
    if (s && (s.tokens.requests > 0 || s.steps > 0)) sessions.push(s);
  }
  return sessions;
}

/* ── 3. Codex JSONL parser ── */
function collectCodex(homeDir, targetSessionId, cutoffMs = 0, extraCodexDirs = []) {
  const roots = [...new Set([
    path.join(homeDir, '.codex', 'sessions'),
    ...(Array.isArray(extraCodexDirs) ? extraCodexDirs : []),
  ].filter(Boolean))];
  const files = [];
  const seenPaths = new Set();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const f of collectJsonlPaths(root, 5, 120)) {
      const key = path.resolve(f.path).toLowerCase();
      if (seenPaths.has(key)) continue;
      seenPaths.add(key);
      files.push(f);
    }
  }
  if (!files.length) return [];
  const sessions = [];
  for (const f of files) {
    const meta = fileMeta(f.path);
    const id = path.basename(f.path, '.jsonl');
    if (targetSessionId && id !== targetSessionId && !id.startsWith(targetSessionId) && !id.endsWith(targetSessionId)) continue;
    if (!targetSessionId && cutoffMs > 0 && f.mtimeMs < cutoffMs) continue;
    const captureDetail = Boolean(targetSessionId);
    const cacheKey = `codex3:${f.path}:${captureDetail ? 'd' : 's'}`;
    const hit = sessionCache.get(cacheKey);
    if (hit && hit.meta === meta) { sessions.push(hit.data); continue; }

    const text = readFileSafe(f.path, captureDetail ? 14 * 1024 * 1024 : 6 * 1024 * 1024);
    if (!text) continue;
    let title = '';
    let workspace = '';
    let model = '';
    let totalIn = 0; let totalCached = 0; let totalOut = 0; let totalReason = 0; let requests = 0; let lastCtxT = 0;
    let firstAt = null;
    let lastAt = null;
    let prevMs = null;
    const toolCalls = {};
    const skills = {};
    const programCounts = {};
    const fileOps = [];
    const execRecords = [];
    const pendingCalls = new Map();
    const timeSeq = [];
    const events = [];
    const stepRecords = [];
    const contextEvents = [];
    const ctxParts = {};
    const ctxItems = {};
    const days = {};
    let steps = 0;
    let isCodexSubagent = false;
    let codexParent = null;

    for (const raw of text.split(/\r?\n/)) {
      if (!raw) continue;
      let j;
      try { j = JSON.parse(raw); } catch { continue; }
      const at = j.timestamp || null;
      const ms = at ? Date.parse(at) : NaN;
      if (at) {
        if (!firstAt || at < firstAt) firstAt = at;
        if (!lastAt || at > lastAt) lastAt = at;
      }
      if (Number.isFinite(ms)) {
        timeSeq.push({ at: ms, cat: j.type === 'event_msg' ? 'reply' : 'tool' });
      }
      const p = j.payload || {};
      if (!workspace && p.cwd) workspace = redactPath(p.cwd, homeDir);
      if (j.type === 'turn_context' && p.model) model = normalizeModel(p.model);
      else if (!model && p.model) model = normalizeModel(p.model);
      if (j.type === 'session_meta' && (p.source?.subagent || p.parent_thread_id)) {
        isCodexSubagent = true;
        if (p.parent_thread_id) codexParent = String(p.parent_thread_id);
      }

      if (j.type === 'response_item' && p.type === 'additional_tools' && Array.isArray(p.tools)) {
        const toolsLen = JSON.stringify(p.tools).length;
        if (toolsLen > 0) {
          ctxParts.toolDef = (ctxParts.toolDef || 0) + toolsLen;
          ctxItems.toolDef = (ctxItems.toolDef || 0) + (p.tools.length || 1);
        }
      }

      if (j.type === 'response_item' && p.type === 'message' && Array.isArray(p.content)) {
        const txt = p.content.map(c => c?.text || '').join(' ').trim();
        if (txt) {
          let evType = 'PLANNER_RESPONSE';
          if (p.role === 'user') {
            const isInjected = INJECTED_RE.test(txt);
            if (!title && !isInjected) title = txt.replace(/\s+/g, ' ').slice(0, 90);
            const bucket = isInjected ? 'injected' : 'userMsg';
            ctxParts[bucket] = (ctxParts[bucket] || 0) + txt.length;
            ctxItems[bucket] = (ctxItems[bucket] || 0) + 1;
            evType = 'USER_INPUT';
          } else if (p.role === 'developer' || p.role === 'system') {
            let bucket = 'sysPrompt';
            if (/<skills_instructions\b/i.test(txt)) bucket = 'skillInject';
            else if (/<(?:multi_agent_[a-z_]*|command_sessions|environment_context|user_rules|permissions)\b/i.test(txt)) bucket = 'injected';
            ctxParts[bucket] = (ctxParts[bucket] || 0) + txt.length;
            ctxItems[bucket] = (ctxItems[bucket] || 0) + 1;
            evType = 'SYSTEM_PROMPT';
          } else if (p.role === 'assistant') {
            ctxParts.assistantMsg = (ctxParts.assistantMsg || 0) + txt.length;
            ctxItems.assistantMsg = (ctxItems.assistantMsg || 0) + 1;
          }
          if (captureDetail) {
            const safe = redactContextText(txt, homeDir);
            contextEvents.push({
              step: steps, at, type: evType,
              status: '', text: safe.slice(0, 6000), truncated: safe.length > 6000, fields: [],
            });
            if (contextEvents.length > 150) contextEvents.shift();
          }
        }
      }

      if (j.type === 'response_item' && p.type === 'reasoning') {
        const sumTxt = Array.isArray(p.summary)
          ? p.summary.map(s => s?.text || '').join('\n').trim()
          : '';
        if (sumTxt) {
          ctxParts.modelThink = (ctxParts.modelThink || 0) + sumTxt.length;
          ctxItems.modelThink = (ctxItems.modelThink || 0) + 1;
        }
      }

      if (j.type === 'response_item' && p.type === 'custom_tool_call' && p.name) {
        toolCalls[p.name] = (toolCalls[p.name] || 0) + 1;
        steps += 1;
        const rawInput = typeof p.input === 'string' ? p.input : JSON.stringify(p.input || '');
        if (rawInput) {
          ctxParts.toolDef = (ctxParts.toolDef || 0) + rawInput.length;
          ctxItems.toolDef = (ctxItems.toolDef || 0) + 1;
        }
        if (captureDetail) {
          const safe = redactContextText(rawInput, homeDir);
          contextEvents.push({
            step: steps, at, type: 'TOOL_CALL_INPUT', status: '', tool: p.name,
            text: safe.slice(0, 6000), truncated: safe.length > 6000, fields: [],
          });
          if (contextEvents.length > 150) contextEvents.shift();
        }
      }

      if (j.type === 'response_item' && p.type === 'function_call' && p.name) {
        toolCalls[p.name] = (toolCalls[p.name] || 0) + 1;
        steps += 1;
        let args = {};
        try { args = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : (p.arguments || {}); } catch { args = {}; }
        ctxParts.toolDef = (ctxParts.toolDef || 0) + JSON.stringify(args).length;
        ctxItems.toolDef = (ctxItems.toolDef || 0) + 1;

        const cmd = Array.isArray(args.command) ? args.command.join(' ') : String(args.cmd || args.command || '');
        const fp = String(args.path || args.file_path || '');
        const skName = detectSkillName(p.name, fp, cmd, args);
        if (skName) skills[skName] = (skills[skName] || 0) + 1;

        if (p.name === 'apply_patch') {
          const patchText = typeof args.input === 'string' ? args.input : (typeof args.patch === 'string' ? args.patch : (typeof p.arguments === 'string' ? p.arguments : ''));
          if (patchText) {
            const chunks = patchText.split(/\*\*\* (?:Update|Add|Delete) File:\s*/);
            for (let ci = 1; ci < chunks.length; ci++) {
              const block = chunks[ci];
              const firstNl = block.indexOf('\n');
              const targetPath = (firstNl >= 0 ? block.slice(0, firstNl) : block).trim();
              if (!targetPath) continue;
              const bodyLines = firstNl >= 0 ? block.slice(firstNl + 1).split(/\r?\n/) : [];
              const removed = [];
              const added = [];
              for (const bl of bodyLines) {
                if (bl.startsWith('*** ')) break;
                if (bl.startsWith('-') && !bl.startsWith('---')) removed.push(bl.slice(1));
                else if (bl.startsWith('+') && !bl.startsWith('+++')) added.push(bl.slice(1));
              }
              recordFileChangeOp(fileOps, {
                op: removed.length ? 'edit' : 'write',
                rawPath: targetPath,
                beforeText: removed.join('\n'),
                afterText: added.join('\n'),
                step: steps, at, homeDir, captureDetail,
              });
            }
          }
        } else if (fp && /^(?:read|write|edit)_file$/i.test(p.name)) {
          recordFileChangeOp(fileOps, {
            op: p.name.toLowerCase().replace('_file', ''),
            rawPath: fp,
            beforeText: args.target || args.old_string || '',
            afterText: args.replacement || args.new_string || args.content || '',
            step: steps, at, homeDir, captureDetail,
          });
        }

        if (cmd && /shell|exec|bash|command/i.test(p.name)) {
          const prog = extractProgName(cmd, homeDir);
          if (prog) programCounts[prog] = (programCounts[prog] || 0) + 1;
          const rec = {
            engine: 'codex', step: steps, at, ms: Number.isFinite(ms) ? ms : null,
            prog, text: redactContextText(cmd, homeDir).slice(0, 600),
            command: redactContextText(cmd, homeDir).slice(0, 220),
            durSec: null, durationSec: 0, bg: false, failed: false, exitCode: null,
            status: '', output: '', lineCount: 0, outLen: 0,
          };
          execRecords.push(rec);
          if (execRecords.length > 100) execRecords.shift();
          if (p.call_id) pendingCalls.set(p.call_id, rec);
        }

        if (captureDetail) {
          const safe = redactContextText(JSON.stringify(args), homeDir);
          contextEvents.push({
            step: steps, at, type: 'TOOL_CALL_INPUT', status: '', tool: p.name,
            text: safe.slice(0, 6000), truncated: safe.length > 6000, fields: [],
          });
          if (contextEvents.length > 150) contextEvents.shift();
        }
      }

      if (j.type === 'response_item' && (p.type === 'function_call_output' || p.type === 'custom_tool_call_output')) {
        const outStr = typeof p.output === 'string'
          ? p.output
          : (Array.isArray(p.output)
            ? p.output.map(x => (typeof x === 'string' ? x : (x?.text || JSON.stringify(x || '')))).join('\n')
            : JSON.stringify(p.output || ''));
        ctxParts.toolResult = (ctxParts.toolResult || 0) + outStr.length;
        ctxItems.toolResult = (ctxItems.toolResult || 0) + 1;
        const matched = p.call_id ? pendingCalls.get(p.call_id) : null;
        if (matched) {
          pendingCalls.delete(p.call_id);
          if (Number.isFinite(ms) && matched.ms != null && ms >= matched.ms) {
            matched.durSec = Math.round((ms - matched.ms) / 100) / 10;
            matched.durationSec = matched.durSec;
          }
          const exitM = /exit(?:_code|ed with code)[\s:=]+(\d+)/i.exec(outStr);
          if (exitM) matched.exitCode = Number(exitM[1]);
          matched.failed = (matched.exitCode != null && matched.exitCode !== 0) || /error:|failed/i.test(outStr.slice(0, 200));
          const safeOut = redactContextText(outStr, homeDir);
          matched.output = safeOut.slice(0, 1500);
          matched.lineCount = safeOut ? safeOut.split('\n').length : 0;
          matched.outLen = safeOut.length;
        }
      }

      if (j.type === 'event_msg' && p.type === 'token_count' && (p.info?.last_token_usage || p.info?.total_token_usage)) {
        const u = p.info.total_token_usage || {};
        const lu = p.info.last_token_usage;
        const nextIn = Number(u.input_tokens) || 0;
        const nextCached = Number(u.cached_input_tokens) || 0;
        const nextReason = Number(u.reasoning_output_tokens) || 0;
        const nextOut = (Number(u.output_tokens) || 0) + nextReason;
        const dCache = lu ? (Number(lu.cached_input_tokens) || 0) : Math.max(0, nextCached - totalCached);
        const dIn = lu ? Math.max(0, (Number(lu.input_tokens) || 0) - dCache) : Math.max(0, nextIn - totalIn - (nextCached - totalCached));
        const dReason = lu ? (Number(lu.reasoning_output_tokens) || 0) : Math.max(0, nextReason - totalReason);
        const dOut = lu ? ((Number(lu.output_tokens) || 0) + dReason) : Math.max(0, nextOut - totalOut);
        if (dIn || dCache || dOut) {
          requests += 1;
          const ctxT = dIn + dCache;
          if (ctxT > 0) lastCtxT = ctxT;
          const cost = calcTokenCost(dIn, dCache, dOut, model, ctxT || dIn);
          events.push({ at, in: dIn, cache: dCache, out: dOut, cost, model });
          if (at) {
            const lh = localDateHour(at);
            if (lh) days[lh.day] = (days[lh.day] || 0) + dIn + dOut;
          }
          let durSec = null;
          if (Number.isFinite(ms)) {
            if (prevMs != null) {
              const gap = (ms - prevMs) / 1000;
              if (gap > 0 && gap <= 300) durSec = Math.round(gap * 10) / 10;
            }
            prevMs = ms;
          }
          stepRecords.push({
            step: requests,
            type: 'PLANNER_RESPONSE',
            model: formatShortModel(model || 'gpt'),
            modelFull: model || '',
            speed: dOut > 0 && durSec > 0 ? Math.round((dOut / durSec) * 10) / 10 : null,
            durSec,
            ttft: durSec,
            ctxT: ctxT || nextIn,
            inT: dIn,
            cacheT: dCache,
            thT: dReason,
            outT: dOut,
            cachePct: ctxT > 0 ? Math.round((dCache / ctxT) * 1000) / 10 : 0,
            cost,
          });
          if (stepRecords.length > 300) stepRecords.shift();
        }
        totalIn = nextIn; totalCached = nextCached; totalOut = nextOut; totalReason = nextReason;
      }
    }

    const billedIn = Math.max(0, totalIn - totalCached);
    const estCost = calcTokenCost(billedIn, totalCached, totalOut, model, lastCtxT || billedIn);
    const timing = computeActiveTimeFromSeq(timeSeq);
    const uuidMatch = id.match(/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    const shortId = uuidMatch ? uuidMatch[1] : id.slice(0, 8);
    const displayTitle = title || shortId;
    const toolTotal = Object.values(toolCalls).reduce((a, b) => a + b, 0);

    const s = {
      id, shortId, engine: 'codex',
      title: displayTitle,
      workspace: workspace ? [workspace] : [],
      steps: steps || requests,
      isSubagent: isCodexSubagent, parent: codexParent,
      startAt: firstAt, endAt: lastAt, lastModified: lastAt,
      tokens: { requests, input: billedIn, cache: totalCached, output: totalOut, total: billedIn + totalOut, costUSD: estCost },
      models: model ? { [model]: Math.max(1, requests) } : {},
      modelLastAt: model && lastAt ? { [model]: lastAt } : {},
      toolCalls, toolTotal, skills, programCounts, days,
      fileOps, fileChanges: captureDetail ? fileOps.filter(op => op.op === 'write' || op.op === 'edit') : [],
      stepRecords,
      execRecords: execRecords.map(({ ms: _ms, ...r }) => ({ ...r, session: shortId, title: displayTitle.slice(0, 80) })),
      events, contextEvents, contextEventCount: steps,
      timeCats: timing.timeCats, activeSeconds: timing.activeSeconds, wallSeconds: timing.wallSeconds,
      context: buildContextSummary(lastCtxT, ctxParts, ctxItems, requests),
    };
    cacheSet(cacheKey, { meta, data: s });
    if (s.tokens.total > 0 || s.steps > 0) sessions.push(s);
  }
  return sessions;
}

/* ── 4. OpenCode v2 SQLite parser ── */
function collectOpenCode(homeDir, targetSessionId = '', cutoffMs = 0) {
  const dbPath = path.join(homeDir, '.local', 'share', 'opencode', 'opencode.db');
  if (!existsSync(dbPath)) return [];
  const sessions = [];
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const hasV2 = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='session_v2'").get();
      if (!hasV2) return [];
      const hasMsg = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='session_message'").get());
      const hasPart = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='session_part'").get());
      const rows = db.prepare(`
        SELECT id, parent_id, directory, title, model, cost,
               tokens_input, tokens_output, tokens_reasoning, tokens_cache_read,
               time_created, time_updated
        FROM session_v2 ORDER BY time_updated DESC LIMIT 200
      `).all();
      for (const r of rows) {
        if (targetSessionId && r.id !== targetSessionId && !String(r.id).startsWith(targetSessionId) && !String(r.id).endsWith(targetSessionId)) continue;
        if (!targetSessionId && cutoffMs > 0 && Number(r.time_updated) > 0 && Number(r.time_updated) < cutoffMs) continue;
        const inT = Number(r.tokens_input) || 0;
        const thT = Number(r.tokens_reasoning) || 0;
        const outT = (Number(r.tokens_output) || 0) + thT;
        const cacheT = Number(r.tokens_cache_read) || 0;
        let modelName = '';
        try {
          const parsed = typeof r.model === 'string' ? JSON.parse(r.model) : r.model;
          modelName = normalizeModel(parsed?.id || parsed?.modelID || r.model || '');
        } catch { modelName = normalizeModel(r.model || ''); }
        const ctxT = inT + cacheT;
        const cost = Number(r.cost) > 0 ? Number(r.cost) : calcTokenCost(inT, cacheT, outT, modelName, ctxT);
        const startIso = r.time_created ? new Date(Number(r.time_created)).toISOString() : null;
        const lastIso = r.time_updated ? new Date(Number(r.time_updated)).toISOString() : null;
        const activeSec = r.time_created && r.time_updated
          ? Math.min(3600 * 6, Math.max(0, Math.round((Number(r.time_updated) - Number(r.time_created)) / 1000)))
          : 0;
        const days = {};
        if (lastIso) {
          const lh = localDateHour(lastIso);
          if (lh) days[lh.day] = inT + outT;
        }
        const ws = redactPath(r.directory || '', homeDir);
        const shortId = String(r.id).slice(0, 8);
        const displayTitle = String(r.title || '(未命名)').slice(0, 120);
        const captureDetail = Boolean(targetSessionId);
        let stepRecords = [];
        const fileOps = [];
        const execRecords = [];
        const contextEvents = [];
        const toolCalls = {};
        const programCounts = {};
        const ctxParts = {};
        const ctxItems = {};
        let stepsCount = 1;

        if (captureDetail && hasMsg) {
          try {
            const msgs = db.prepare('SELECT id, type, data, time_created FROM session_message WHERE session_id = ? ORDER BY time_created ASC LIMIT 300').all(r.id);
            stepsCount = Math.max(1, msgs.length);
            let sIdx = 0;
            for (const m of msgs) {
              let data = {};
              try { data = typeof m.data === 'string' ? JSON.parse(m.data) : (m.data || {}); } catch { data = {}; }
              if (m.type === 'assistant' && data.tokens) {
                sIdx += 1;
                const mi = Number(data.tokens.input) || 0;
                const mc = Number(data.tokens.cache?.read) || 0;
                const mr = Number(data.tokens.reasoning) || 0;
                const mo = (Number(data.tokens.output) || 0) + mr;
                const mModel = normalizeModel(data.model?.id || data.modelID || modelName);
                const mCtx = mi + mc;
                const durS = data.time?.completed && data.time?.created
                  ? Math.round(Math.max(0, (data.time.completed - data.time.created) / 100)) / 10
                  : null;
                stepRecords.push({
                  step: sIdx, type: 'PLANNER_RESPONSE', model: formatShortModel(mModel), modelFull: mModel,
                  speed: mo > 0 && durS > 0 ? Math.round((mo / durS) * 10) / 10 : null,
                  durSec: durS, ttft: durS, ctxT: mCtx, inT: mi, cacheT: mc, thT: mr, outT: mo,
                  cachePct: mCtx > 0 ? Math.round((mc / mCtx) * 1000) / 10 : 0,
                  cost: Number(data.cost) || calcTokenCost(mi, mc, mo, mModel, mCtx),
                });
              }
            }
          } catch { /* ignore */ }
        }

        if (captureDetail && hasPart) {
          try {
            const parts = db.prepare('SELECT type, data, time_created FROM session_part WHERE session_id = ? ORDER BY time_created ASC LIMIT 400').all(r.id);
            let pStep = 0;
            for (const pt of parts) {
              pStep += 1;
              let data = {};
              try { data = typeof pt.data === 'string' ? JSON.parse(pt.data) : (pt.data || {}); } catch { data = {}; }
              const pat = pt.time_created ? new Date(Number(pt.time_created)).toISOString() : lastIso;
              if (pt.type === 'text' && data.text) {
                const safe = redactContextText(String(data.text), homeDir);
                ctxParts.assistantMsg = (ctxParts.assistantMsg || 0) + safe.length;
                ctxItems.assistantMsg = (ctxItems.assistantMsg || 0) + 1;
                contextEvents.push({ step: pStep, at: pat, type: 'PLANNER_RESPONSE', status: '', text: safe.slice(0, 6000), truncated: safe.length > 6000, fields: [] });
              } else if (pt.type === 'reasoning' && data.text) {
                ctxParts.modelThink = (ctxParts.modelThink || 0) + String(data.text).length;
                ctxItems.modelThink = (ctxItems.modelThink || 0) + 1;
              } else if (pt.type === 'tool') {
                const tName = String(data.tool || data.name || 'tool');
                toolCalls[tName] = (toolCalls[tName] || 0) + 1;
                const st = data.state || {};
                const inp = st.input || {};
                const fp = String(inp.filePath || inp.path || '');
                if (['read', 'write', 'edit'].includes(tName.toLowerCase()) && fp) {
                  recordFileChangeOp(fileOps, {
                    op: tName.toLowerCase(), rawPath: fp,
                    beforeText: inp.oldString || '', afterText: inp.newString || inp.content || '',
                    step: pStep, at: pat, homeDir, captureDetail: true,
                  });
                } else if (tName.toLowerCase() === 'bash' && inp.command) {
                  const prog = extractProgName(inp.command, homeDir);
                  if (prog) programCounts[prog] = (programCounts[prog] || 0) + 1;
                  const durS = st.time?.end && st.time?.start ? Math.round(Math.max(0, (st.time.end - st.time.start) / 100)) / 10 : null;
                  const outText = redactContextText(String(st.output || ''), homeDir);
                  execRecords.push({
                    engine: 'opencode', step: pStep, at: pat, prog,
                    text: redactContextText(String(inp.command), homeDir).slice(0, 600),
                    command: redactContextText(String(inp.command), homeDir).slice(0, 220),
                    durSec: durS, durationSec: durS ?? 0, bg: false, failed: st.status === 'error',
                    exitCode: st.status === 'error' ? 1 : 0, status: st.status || '',
                    output: outText.slice(0, 1500), lineCount: outText ? outText.split('\n').length : 0, outLen: outText.length,
                    session: shortId, title: displayTitle.slice(0, 80),
                  });
                }
                const safeIn = redactContextText(JSON.stringify(inp), homeDir);
                ctxParts.toolDef = (ctxParts.toolDef || 0) + safeIn.length;
                ctxItems.toolDef = (ctxItems.toolDef || 0) + 1;
                contextEvents.push({ step: pStep, at: pat, type: 'TOOL_CALL_INPUT', status: '', tool: tName, text: safeIn.slice(0, 6000), truncated: safeIn.length > 6000, fields: [] });
              }
            }
          } catch { /* ignore */ }
        }

        if (!stepRecords.length && (inT || outT || cacheT)) {
          stepRecords = [{
            step: 1, type: 'PLANNER_RESPONSE', model: formatShortModel(modelName), modelFull: modelName,
            speed: outT > 0 && activeSec > 0 ? Math.round((outT / activeSec) * 10) / 10 : null,
            durSec: activeSec || null, ttft: null, ctxT, inT, cacheT, thT, outT,
            cachePct: ctxT > 0 ? Math.round((cacheT / ctxT) * 1000) / 10 : 0, cost,
          }];
        }

        const lastStepCtx = stepRecords.length ? (stepRecords.at(-1).ctxT || 0) : ctxT;
        sessions.push({
          id: r.id, shortId, engine: 'opencode',
          title: displayTitle,
          workspace: ws ? [ws] : [],
          steps: stepsCount, isSubagent: Boolean(r.parent_id), parent: r.parent_id || null,
          startAt: startIso, endAt: lastIso, lastModified: lastIso,
          tokens: { requests: Math.max(1, stepRecords.length), input: inT, cache: cacheT, output: outT, total: inT + outT, costUSD: cost },
          models: modelName ? { [modelName]: Math.max(1, stepRecords.length) } : {},
          modelLastAt: modelName && lastIso ? { [modelName]: lastIso } : {},
          toolCalls, toolTotal: Object.values(toolCalls).reduce((a, b) => a + b, 0),
          skills: {}, programCounts, days,
          fileOps, fileChanges: captureDetail ? fileOps.filter(op => op.op === 'write' || op.op === 'edit') : [],
          stepRecords: stepRecords.slice(-300), execRecords: execRecords.slice(-100),
          events: lastIso ? [{ at: lastIso, in: inT, cache: cacheT, out: outT, cost, model: modelName }] : [],
          contextEvents: contextEvents.slice(-150), contextEventCount: contextEvents.length,
          timeCats: emptyTimeCats(), activeSeconds: activeSec, wallSeconds: activeSec,
          context: Object.keys(ctxParts).length ? buildContextSummary(lastStepCtx, ctxParts, ctxItems, Math.max(1, stepRecords.length)) : { used: lastStepCtx, parts: {}, requests: Math.max(1, stepRecords.length) },
        });
      }
    } finally { db.close(); }
  } catch { /* ignore unreadable db */ }
  return sessions;
}

/* ── 5. CodeBuddy JSONL parser ── */
function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 1e11) return num;
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

function collectCodeBuddy(homeDir, targetSessionId, cutoffMs = 0) {
  const root = path.join(homeDir, '.codebuddy', 'projects');
  if (!existsSync(root)) return [];
  const files = collectJsonlPaths(root, 4, 200);
  const sessions = [];
  for (const f of files) {
    const meta = fileMeta(f.path);
    const id = path.basename(f.path, '.jsonl');
    const shortId = id.slice(0, 8);
    if (targetSessionId && id !== targetSessionId && !id.startsWith(targetSessionId) && !id.endsWith(targetSessionId)) continue;
    if (!targetSessionId && cutoffMs > 0 && f.mtimeMs < cutoffMs) continue;
    const captureDetail = Boolean(targetSessionId);
    const cacheKey = `cb3:${f.path}:${captureDetail ? 'd' : 's'}`;
    const hit = sessionCache.get(cacheKey);
    if (hit && hit.meta === meta) { sessions.push(hit.data); continue; }

    const text = readFileSafe(f.path, 8 * 1024 * 1024);
    if (!text) continue;
    let title = ''; let fallbackTitle = ''; let workspace = '';
    let firstAt = null; let lastAt = null; let firstMs = Infinity; let lastMs = -Infinity;
    let steps = 0; let requests = 0;
    let totalIn = 0; let totalCache = 0; let totalOut = 0; let totalCost = 0; let lastCtxT = 0;
    let modelGenMs = 0;
    const models = {};
    const modelLastAt = {};
    const toolCalls = {};
    const skills = {};
    const programCounts = {};
    const fileOps = [];
    const stepRecords = [];
    const execRecords = [];
    const events = [];
    const days = {};
    const contextEvents = [];
    let contextEventCount = 0;
    const timeSeq = [];
    const ctxChars = {};
    const ctxItems = {};
    const seenUsageIds = new Set();
    const pendingCalls = new Map();

    const pushCtxEvent = (ev) => {
      contextEventCount += 1;
      if (!captureDetail) return;
      contextEvents.push({ ...ev, step: contextEventCount });
      if (contextEvents.length > 150) contextEvents.shift();
    };

    const recordUsage = (j, ms, at) => {
      const u = j.message?.usage || j.providerData?.usage || null;
      const ru = j.providerData?.rawUsage || null;
      if (!u && !ru) return;
      const msgId = String(j.providerData?.messageId || j.id || '').trim();
      if (msgId && seenUsageIds.has(msgId)) return;
      if (msgId) seenUsageIds.add(msgId);

      const rawIn = Number(u?.input_tokens ?? u?.inputTokens ?? ru?.prompt_tokens ?? 0) || 0;
      const cacheT = Number(
        u?.cache_read_input_tokens
        ?? u?.inputTokensDetails?.[0]?.cached_tokens
        ?? ru?.cache_read_input_tokens
        ?? ru?.prompt_cache_hit_tokens
        ?? ru?.cached_tokens
        ?? 0,
      ) || 0;
      const outT = Number(u?.output_tokens ?? u?.outputTokens ?? ru?.completion_tokens ?? 0) || 0;
      const thT = Number(
        u?.outputTokensDetails?.[0]?.reasoning_tokens
        ?? ru?.completion_thinking_tokens
        ?? ru?.completion_tokens_details?.reasoning_tokens
        ?? 0,
      ) || 0;
      if (!rawIn && !cacheT && !outT) return;

      const promptT = Math.max(rawIn, cacheT);
      const billedIn = Math.max(0, promptT - cacheT);
      const rawModel = String(j.providerData?.model || j.providerData?.requestModelId || ru?.quota?.model || '');
      const model = normalizeModel(rawModel);
      const isFreeModel = /free$/i.test(rawModel) || (ru && typeof ru.credit === 'number' && ru.credit === 0 && /hy\d/i.test(rawModel));
      const cost = isFreeModel ? 0 : calcTokenCost(billedIn, cacheT, outT, model, promptT);

      const mc = Array.isArray(ru?.model_calls) ? ru.model_calls[0] : null;
      const durMs = Number(mc?.duration_ms) || 0;
      const ttftMs = Number(mc?.time_to_first_token_ms) || 0;
      if (durMs > 0) modelGenMs += durMs;
      const durSec = durMs > 0 ? Math.round((durMs / 1000) * 10) / 10 : null;
      const ttft = ttftMs > 0 ? Math.round((ttftMs / 1000) * 10) / 10 : null;

      requests += 1;
      totalIn += billedIn;
      totalCache += cacheT;
      totalOut += outT;
      totalCost += cost;
      if (promptT > 0) lastCtxT = promptT;

      if (model) {
        models[model] = (models[model] || 0) + 1;
        if (at && (!modelLastAt[model] || at > modelLastAt[model])) modelLastAt[model] = at;
      }

      if (at) {
        events.push({ at, in: billedIn, cache: cacheT, out: outT, cost, model });
        const lh = localDateHour(Number.isFinite(ms) ? ms : at);
        if (lh) days[lh.day] = (days[lh.day] || 0) + billedIn + outT;
      }

      const stepNum = requests;
      stepRecords.push({
        step: stepNum,
        type: 'PLANNER_RESPONSE',
        model: formatShortModel(model || rawModel),
        modelFull: model || rawModel || 'unknown',
        speed: outT > 0 && durSec > 0 ? Math.round((outT / durSec) * 10) / 10 : null,
        durSec,
        ttft,
        ctxT: promptT,
        inT: billedIn,
        cacheT,
        thT,
        outT,
        cachePct: promptT > 0 ? Math.round((cacheT / promptT) * 1000) / 10 : 0,
        cost,
      });
    };

    for (const raw of text.split(/\r?\n/)) {
      if (!raw) continue;
      let j;
      try { j = JSON.parse(raw); } catch { continue; }
      const ms = parseTimestampMs(j.timestamp);
      const at = Number.isFinite(ms) ? new Date(ms).toISOString() : null;
      if (Number.isFinite(ms) && at) {
        if (ms < firstMs) { firstMs = ms; firstAt = at; }
        if (ms > lastMs) { lastMs = ms; lastAt = at; }
      }
      if (!workspace && j.cwd) workspace = redactPath(j.cwd, homeDir);

      if (j.type === 'summary' && !fallbackTitle && j.summary) {
        fallbackTitle = String(j.summary).replace(/\s+/g, ' ').trim().slice(0, 90);
        continue;
      }

      if (j.type === 'message') {
        steps += 1;
        if (Number.isFinite(ms)) timeSeq.push({ at: ms, cat: j.role === 'user' ? 'user' : 'reply' });
        const c = Array.isArray(j.content)
          ? j.content.map(b => (typeof b === 'string' ? b : b?.text || '')).join(' ')
          : String(j.content || '');
        const clean = c.replace(/\s+/g, ' ').trim();
        if (j.role === 'user') {
          if (!title && clean && !clean.startsWith('/login')) title = clean.slice(0, 90);
          if (clean) {
            const bucket = INJECTED_RE.test(c) ? 'injected' : 'userMsg';
            ctxChars[bucket] = (ctxChars[bucket] || 0) + c.length;
            ctxItems[bucket] = (ctxItems[bucket] || 0) + 1;
          }
          if (clean) {
            const safe = redactContextText(clean, homeDir);
            pushCtxEvent({ step: steps, at, type: 'USER_INPUT', status: '', text: safe.slice(0, 6000), truncated: safe.length > 6000, fields: [] });
          }
        } else {
          if (clean) {
            ctxChars.assistantMsg = (ctxChars.assistantMsg || 0) + c.length;
            ctxItems.assistantMsg = (ctxItems.assistantMsg || 0) + 1;
            const safe = redactContextText(clean, homeDir);
            pushCtxEvent({ step: steps, at, type: 'PLANNER_RESPONSE', status: j.status || '', text: safe.slice(0, 6000), truncated: safe.length > 6000, fields: [] });
          }
          recordUsage(j, ms, at);
        }
        continue;
      }

      if (j.type === 'reasoning') {
        if (Number.isFinite(ms)) timeSeq.push({ at: ms, cat: 'think' });
        const thinkText = Array.isArray(j.rawContent)
          ? j.rawContent.map(b => b?.text || '').join('')
          : (typeof j.providerData?.reasoning === 'string' ? j.providerData.reasoning : '');
        if (thinkText) {
          ctxChars.modelThink = (ctxChars.modelThink || 0) + thinkText.length;
          ctxItems.modelThink = (ctxItems.modelThink || 0) + 1;
        }
        recordUsage(j, ms, at);
        continue;
      }

      if (j.type === 'function_call') {
        steps += 1;
        if (Number.isFinite(ms)) timeSeq.push({ at: ms, cat: 'tool' });
        const toolName = String(j.name || 'tool');
        toolCalls[toolName] = (toolCalls[toolName] || 0) + 1;
        let args = {};
        if (j.arguments && typeof j.arguments === 'object') args = j.arguments;
        else if (typeof j.arguments === 'string' && j.arguments.trim()) {
          try { args = JSON.parse(j.arguments); } catch { args = {}; }
        }
        const argsRaw = typeof j.arguments === 'string' ? j.arguments : JSON.stringify(args);
        ctxChars.toolDef = (ctxChars.toolDef || 0) + argsRaw.length;
        ctxItems.toolDef = (ctxItems.toolDef || 0) + 1;

        const fp = String(args.file_path || args.filePath || args.path || '');
        const cmd = String(args.command || args.cmd || '');
        const skill = detectSkillName(toolName, fp, cmd, args);
        if (skill) {
          skills[skill] = (skills[skill] || 0) + 1;
          ctxChars.skillInject = (ctxChars.skillInject || 0) + argsRaw.length;
          ctxItems.skillInject = (ctxItems.skillInject || 0) + 1;
        }

        const stepNum = steps;
        if (toolName === 'Read' && fp) {
          recordFileChangeOp(fileOps, {
            op: 'read', rawPath: fp, lineStart: Number(args.offset || args.startLine) || null,
            step: stepNum, at, homeDir, captureDetail,
          });
        } else if (toolName === 'Write' && fp) {
          recordFileChangeOp(fileOps, {
            op: 'write', rawPath: fp, afterText: String(args.content || ''),
            step: stepNum, at, homeDir, captureDetail,
          });
        } else if (toolName === 'Edit' && fp) {
          recordFileChangeOp(fileOps, {
            op: 'edit', rawPath: fp,
            beforeText: String(args.old_string || args.oldString || ''),
            afterText: String(args.new_string || args.newString || ''),
            step: stepNum, at, homeDir, captureDetail,
          });
        }

        const prog = (toolName === 'Bash' || toolName === 'PowerShell') ? extractProgName(cmd, homeDir) : '';
        if (prog) programCounts[prog] = (programCounts[prog] || 0) + 1;
        if (j.callId) {
          pendingCalls.set(j.callId, {
            name: toolName, cmd, prog, ms, at, step: stepNum,
          });
        }

        const safeArgs = redactContextText(argsRaw, homeDir);
        pushCtxEvent({
          step: stepNum, at, type: 'TOOL_CALL_INPUT', status: '', tool: toolName,
          text: safeArgs.slice(0, 6000), truncated: safeArgs.length > 6000, fields: [],
        });

        recordUsage(j, ms, at);
        continue;
      }

      if (j.type === 'function_call_result') {
        if (Number.isFinite(ms)) timeSeq.push({ at: ms, cat: 'tool' });
        const pending = j.callId ? pendingCalls.get(j.callId) : null;
        if (j.callId) pendingCalls.delete(j.callId);
        const toolName = String(j.name || pending?.name || 'tool');
        const outRaw = typeof j.output === 'string'
          ? j.output
          : (typeof j.output?.text === 'string' ? j.output.text : JSON.stringify(j.output || ''));
        ctxChars.toolResult = (ctxChars.toolResult || 0) + outRaw.length;
        ctxItems.toolResult = (ctxItems.toolResult || 0) + 1;

        const exitMatch = /exit\s*code[:\s]+(-?\d+)/i.exec(outRaw);
        const parsedExit = exitMatch ? Number(exitMatch[1]) : null;
        const failed = (j.status && j.status !== 'completed')
          || /<tool_use_error>/i.test(outRaw)
          || (parsedExit !== null && parsedExit !== 0);
        const exitCode = parsedExit !== null ? parsedExit : (failed ? 1 : 0);
        const durSec = (pending && Number.isFinite(pending.ms) && Number.isFinite(ms))
          ? Math.round(Math.max(0, (ms - pending.ms) / 100)) / 10
          : null;
        const safeOut = redactContextText(outRaw, homeDir);

        if (pending && (toolName === 'Bash' || toolName === 'PowerShell') && pending.cmd) {
          const safeCmd = redactContextText(pending.cmd, homeDir);
          execRecords.push({
            engine: 'codebuddy',
            step: pending.step,
            at: pending.at || at,
            prog: pending.prog,
            text: safeCmd.slice(0, 600),
            command: safeCmd.slice(0, 220),
            durSec,
            durationSec: durSec ?? 0,
            bg: false,
            failed,
            exitCode,
            status: j.status || (failed ? 'error' : 'completed'),
            output: safeOut.slice(0, 1500),
            lineCount: safeOut ? safeOut.split('\n').length : 0,
            outLen: safeOut.length,
            session: shortId,
            title: (title || fallbackTitle || id.slice(0, 12)).slice(0, 80),
          });
        }

        if (outRaw) {
          pushCtxEvent({
            step: pending?.step || steps, at, type: 'TOOL_CALL_OUTPUT', status: j.status || '', tool: toolName,
            text: safeOut.slice(0, 6000), truncated: safeOut.length > 6000, fields: [],
          });
        }
        continue;
      }

      if (j.type === 'model-usage') {
        recordUsage(j, ms, at);
      }
    }

    // Flush any in-flight shell commands without a result yet
    for (const pending of pendingCalls.values()) {
      if ((pending.name === 'Bash' || pending.name === 'PowerShell') && pending.cmd) {
        const safeCmd = redactContextText(pending.cmd, homeDir);
        execRecords.push({
          engine: 'codebuddy',
          step: pending.step,
          at: pending.at,
          prog: pending.prog,
          text: safeCmd.slice(0, 600),
          command: safeCmd.slice(0, 220),
          durSec: null,
          durationSec: 0,
          bg: true,
          failed: false,
          exitCode: null,
          status: 'running',
          output: '',
          lineCount: 0,
          outLen: 0,
          session: shortId,
          title: (title || fallbackTitle || id.slice(0, 12)).slice(0, 80),
        });
      }
    }

    if (!steps && !requests) continue;
    const timing = computeActiveTimeFromSeq(timeSeq);
    const activeSeconds = Math.max(timing.activeSeconds, Math.round(modelGenMs / 1000));
    if (!Object.keys(days).length && lastAt) {
      const lh = localDateHour(lastMs);
      if (lh) days[lh.day] = 0;
    }

    const displayTitle = title || fallbackTitle || id.slice(0, 12);
    const s = {
      id, shortId, engine: 'codebuddy',
      title: displayTitle,
      workspace: workspace ? [workspace] : [],
      steps: Math.max(steps, requests),
      isSubagent: false, parent: null,
      startAt: firstAt, endAt: lastAt, lastModified: lastAt,
      tokens: {
        requests: Math.max(requests, 0),
        input: totalIn,
        cache: totalCache,
        output: totalOut,
        total: totalIn + totalOut,
        costUSD: totalCost,
      },
      models, modelLastAt, toolCalls,
      toolTotal: Object.values(toolCalls).reduce((a, b) => a + b, 0),
      skills, programCounts, days,
      fileOps,
      fileChanges: captureDetail ? fileOps.filter(op => op.op === 'write' || op.op === 'edit') : [],
      stepRecords: stepRecords.slice(-300),
      execRecords: execRecords.slice(-100),
      events,
      contextEvents,
      contextEventCount,
      timeCats: timing.timeCats,
      activeSeconds,
      wallSeconds: timing.wallSeconds,
      context: buildContextSummary(lastCtxT, ctxChars, ctxItems, requests),
    };
    cacheSet(cacheKey, { meta, data: s });
    sessions.push(s);
  }
  return sessions;
}

/* ── 6. DeepSeek Harness (zstd JSONL v4) parser ── */
function collectDeepSeek(homeDir, targetSessionId, cutoffMs = 0, env = null) {
  if (typeof zstdDecompressSync !== 'function') return [];
  const dshHome = (homeDir !== HOME && !env?.DSH_HOME)
    ? path.join(homeDir, '.dsh')
    : resolveDshHome({ env: env || process.env, home: homeDir });
  const root = path.join(dshHome, 'sessions');
  if (!existsSync(root)) return [];

  const candidates = [];
  try {
    for (const wsEnt of readdirSync(root, { withFileTypes: true })) {
      if (!wsEnt.isDirectory()) continue;
      const wsDir = path.join(root, wsEnt.name);
      let sessEnts;
      try { sessEnts = readdirSync(wsDir, { withFileTypes: true }); } catch { continue; }
      for (const sEnt of sessEnts) {
        if (!sEnt.isDirectory()) continue;
        const fp = path.join(wsDir, sEnt.name, 'session.v4.jsonl.zstd');
        try {
          const st = statSync(fp);
          if (!st.isFile() || !st.size || st.size > 24 * 1024 * 1024) continue;
          candidates.push({ id: sEnt.name, path: fp, mtimeMs: st.mtimeMs, size: st.size });
        } catch { /* ignore */ }
      }
    }
  } catch {
    return [];
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const sessions = [];
  for (const f of candidates.slice(0, 200)) {
    const id = f.id;
    const shortId = id.replace(/^session-/, '').slice(0, 8);
    if (targetSessionId && id !== targetSessionId && !id.startsWith(targetSessionId) && !id.endsWith(targetSessionId)) continue;
    if (!targetSessionId && cutoffMs > 0 && f.mtimeMs < cutoffMs) continue;

    const meta = fileMeta(f.path);
    const captureDetail = Boolean(targetSessionId);
    const cacheKey = `dsh1:${f.path}:${captureDetail ? 'd' : 's'}`;
    const hit = sessionCache.get(cacheKey);
    if (hit && hit.meta === meta) { sessions.push(hit.data); continue; }

    let text = '';
    try {
      text = zstdDecompressSync(readFileSync(f.path), { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8');
    } catch {
      continue;
    }
    if (!text) continue;

    let title = ''; let fallbackTitle = ''; let workspace = '';
    let isSubagent = false; let parent = null;
    let firstAt = null; let lastAt = null; let firstMs = Infinity; let lastMs = -Infinity;
    let steps = 0; let requests = 0;
    let totalIn = 0; let totalCache = 0; let totalOut = 0; let totalCost = 0; let lastCtxT = 0;
    let activeModel = ''; let activeProvider = '';
    const models = {};
    const modelLastAt = {};
    const toolCalls = {};
    const skills = {};
    const programCounts = {};
    const fileOps = [];
    const stepRecords = [];
    const execRecords = [];
    const events = [];
    const days = {};
    const contextEvents = [];
    let contextEventCount = 0;
    const timeSeq = [];
    const ctxChars = {};
    const ctxItems = {};
    const pendingCalls = new Map();

    const pushCtxEvent = (ev) => {
      contextEventCount += 1;
      if (!captureDetail) return;
      contextEvents.push({ ...ev, step: contextEventCount });
      if (contextEvents.length > 150) contextEvents.shift();
    };

    const touchTime = (rawTs) => {
      const ms = parseTimestampMs(rawTs);
      const at = Number.isFinite(ms) ? new Date(ms).toISOString() : null;
      if (Number.isFinite(ms) && at) {
        if (ms < firstMs) { firstMs = ms; firstAt = at; }
        if (ms > lastMs) { lastMs = ms; lastAt = at; }
      }
      return { ms, at };
    };

    for (const raw of text.split(/\r?\n/)) {
      if (!raw) continue;
      let j;
      try { j = JSON.parse(raw); } catch { continue; }
      const { ms, at } = touchTime(j.time ?? j.createdAt);

      if (j.type === 'session') {
        if (j.cwd) workspace = redactPath(j.cwd, homeDir);
        isSubagent = j.origin === 'subagent' || Boolean(j.parentSession);
        parent = j.parentSession ? String(j.parentSession).replace(/^session-/, '').slice(0, 8) : null;
        continue;
      }

      if (j.type === 'session/title') {
        const t = String(j.data?.title || '').replace(/\s+/g, ' ').trim();
        if (t) title = t.slice(0, 90);
        continue;
      }

      if (j.type === 'request/header' && j.data?.header?.config) {
        const cfg = j.data.header.config;
        if (cfg.model) activeModel = String(cfg.model);
        if (cfg.provider) activeProvider = String(cfg.provider);
        continue;
      }

      if (j.type === 'request/context' && j.data) {
        if (j.data.model) activeModel = String(j.data.model);
        if (j.data.provider) activeProvider = String(j.data.provider);
        continue;
      }

      if (j.type === 'user/message') {
        const kind = j.data?.source?.kind || 'user';
        const parts = Array.isArray(j.data?.content) ? j.data.content : [];
        const rawText = parts.map(p => (typeof p === 'string' ? p : p?.text || '')).join('\n');
        const clean = rawText.replace(/\s+/g, ' ').trim();
        if (!clean) continue;
        steps += 1;
        if (Number.isFinite(ms)) timeSeq.push({ at: ms, cat: 'user' });
        ctxChars.user = (ctxChars.user || 0) + rawText.length;
        ctxItems.user = (ctxItems.user || 0) + 1;
        if (kind === 'user' && !fallbackTitle) fallbackTitle = clean.slice(0, 90);
        pushCtxEvent({
          step: steps, at, type: 'USER_INPUT', status: '', tool: '',
          text: redactContextText(rawText, homeDir).slice(0, 6000),
          truncated: rawText.length > 6000,
          fields: [],
        });
        continue;
      }

      if (j.type === 'assistant/message') {
        steps += 1;
        if (Number.isFinite(ms)) timeSeq.push({ at: ms, cat: 'reply' });
        const content = Array.isArray(j.data?.message?.content) ? j.data.message.content : [];
        let thoughtText = '';
        let replyText = '';
        for (const blk of content) {
          if (!blk || typeof blk !== 'object') continue;
          if (blk.type === 'reasoning' && typeof blk.text === 'string') thoughtText += (thoughtText ? '\n' : '') + blk.text;
          else if (blk.type === 'text' && typeof blk.text === 'string') replyText += (replyText ? '\n' : '') + blk.text;
        }
        if (thoughtText) {
          ctxChars.thought = (ctxChars.thought || 0) + thoughtText.length;
          ctxItems.thought = (ctxItems.thought || 0) + 1;
        }
        if (replyText) {
          ctxChars.reply = (ctxChars.reply || 0) + replyText.length;
          ctxItems.reply = (ctxItems.reply || 0) + 1;
          pushCtxEvent({
            step: steps, at, type: 'MODEL_RESPONSE', status: '', tool: '',
            text: redactContextText(replyText, homeDir).slice(0, 6000),
            truncated: replyText.length > 6000,
            fields: [],
          });
        }

        const u = j.data?.usage;
        if (u && typeof u === 'object') {
          const billedIn = Number(u.inputTokens ?? u.input_tokens ?? 0) || 0;
          const cacheT = Number(u.cacheReadTokens ?? u.cache_read_input_tokens ?? 0) || 0;
          const outT = Number(u.outputTokens ?? u.output_tokens ?? 0) || 0;
          if (billedIn || cacheT || outT) {
            const promptT = billedIn + cacheT;
            const rawModel = activeModel || 'deepseek';
            const model = normalizeModel(rawModel);
            const isFree = /free$/i.test(rawModel);
            const cost = isFree ? 0 : calcTokenCost(billedIn, cacheT, outT, model, promptT);

            requests += 1;
            totalIn += billedIn;
            totalCache += cacheT;
            totalOut += outT;
            totalCost += cost;
            if (promptT > 0) lastCtxT = promptT;

            const modelKey = activeProvider && model ? `${activeProvider}/${model}` : (model || rawModel);
            if (modelKey) {
              models[modelKey] = (models[modelKey] || 0) + 1;
              if (at && (!modelLastAt[modelKey] || at > modelLastAt[modelKey])) modelLastAt[modelKey] = at;
            }
            if (at) {
              events.push({ at, in: billedIn, cache: cacheT, out: outT, cost, model: modelKey });
              const lh = localDateHour(Number.isFinite(ms) ? ms : at);
              if (lh) days[lh.day] = (days[lh.day] || 0) + billedIn + outT;
            }
            const stepNum = Number(j.data?.step) || requests;
            stepRecords.push({
              step: stepNum,
              type: 'PLANNER_RESPONSE',
              model: formatShortModel(model || rawModel),
              modelFull: modelKey || 'deepseek',
              speed: null,
              durSec: null,
              ttft: null,
              ctxT: promptT,
              inT: billedIn,
              cacheT,
              thT: 0,
              outT,
              cachePct: promptT > 0 ? Math.round((cacheT / promptT) * 1000) / 10 : 0,
              cost,
            });
          }
        }
        continue;
      }

      if (j.type === 'tool/call') {
        const d = j.data || {};
        const toolName = String(d.name || 'tool');
        toolCalls[toolName] = (toolCalls[toolName] || 0) + 1;
        if (Number.isFinite(ms)) timeSeq.push({ at: ms, cat: 'tool' });

        const argsRaw = typeof d.arguments === 'string' ? d.arguments : JSON.stringify(d.arguments || {});
        ctxChars.toolCall = (ctxChars.toolCall || 0) + argsRaw.length;
        ctxItems.toolCall = (ctxItems.toolCall || 0) + 1;
        let args = {};
        try { args = typeof d.arguments === 'string' ? JSON.parse(d.arguments) : (d.arguments || {}); } catch {}
        const fp = String(args.path || args.file_path || args.filePath || args.target || '').trim();
        const cmd = String(args.command || args.cmd || '').trim();
        const sk = detectSkillName(toolName, fp, cmd, args);
        if (sk) skills[sk] = (skills[sk] || 0) + 1;

        const stepNum = Number(d.step) || steps;
        const lowerTool = toolName.toLowerCase();
        if (fp) {
          if (/read|view|cat|get_file/.test(lowerTool)) {
            recordFileChangeOp(fileOps, { op: 'read', rawPath: fp, lineStart: Number(args.offset || args.start_line) || null, step: stepNum, at, homeDir, captureDetail });
          } else if (/write|create/.test(lowerTool) && !/todo/.test(lowerTool)) {
            recordFileChangeOp(fileOps, { op: 'write', rawPath: fp, afterText: String(args.content || args.file_text || ''), step: stepNum, at, homeDir, captureDetail });
          } else if (/edit|replace|patch/.test(lowerTool)) {
            recordFileChangeOp(fileOps, {
              op: 'edit', rawPath: fp,
              beforeText: String(args.old_str || args.old_string || args.oldText || ''),
              afterText: String(args.new_str || args.new_string || args.newText || ''),
              step: stepNum, at, homeDir, captureDetail,
            });
          }
        }

        const isShell = /^(?:pwsh|bash|shell|terminal|exec)/i.test(toolName);
        const prog = isShell ? extractProgName(cmd, homeDir) : '';
        if (prog) programCounts[prog] = (programCounts[prog] || 0) + 1;
        if (d.callId) {
          pendingCalls.set(d.callId, { name: toolName, isShell, cmd, prog, ms, at, step: stepNum });
        }
        const safeArgs = redactContextText(argsRaw, homeDir);
        pushCtxEvent({
          step: stepNum, at, type: 'TOOL_CALL_INPUT', status: '', tool: toolName,
          text: safeArgs.slice(0, 6000), truncated: safeArgs.length > 6000, fields: [],
        });
        continue;
      }

      if (j.type === 'tool/result') {
        const d = j.data || {};
        const msg = d.message || {};
        const callId = msg.toolCallId || d.callId;
        const pending = callId ? pendingCalls.get(callId) : null;
        if (callId) pendingCalls.delete(callId);
        if (Number.isFinite(ms)) timeSeq.push({ at: ms, cat: 'tool' });

        const toolName = String(pending?.name || 'tool');
        const contentParts = Array.isArray(msg.content) ? msg.content : [];
        const outRaw = contentParts.map(p => (typeof p === 'string' ? p : p?.text || '')).join('\n');
        ctxChars.toolResult = (ctxChars.toolResult || 0) + outRaw.length;
        ctxItems.toolResult = (ctxItems.toolResult || 0) + 1;

        const failed = Boolean(msg.isError);
        const durSec = (pending && Number.isFinite(pending.ms) && Number.isFinite(ms))
          ? Math.round(Math.max(0, (ms - pending.ms) / 100)) / 10
          : null;
        const safeOut = redactContextText(outRaw, homeDir);
        if (pending?.isShell && pending.cmd) {
          const safeCmd = redactContextText(pending.cmd, homeDir);
          execRecords.push({
            engine: 'deepseek',
            step: pending.step,
            at: pending.at || at,
            prog: pending.prog,
            text: safeCmd.slice(0, 600),
            command: safeCmd.slice(0, 220),
            durSec,
            durationSec: durSec ?? 0,
            bg: false,
            failed,
            exitCode: failed ? 1 : 0,
            status: failed ? 'error' : 'completed',
            output: safeOut.slice(0, 1500),
            lineCount: safeOut ? safeOut.split('\n').length : 0,
            outLen: safeOut.length,
            session: shortId,
            title: (title || fallbackTitle || shortId).slice(0, 80),
          });
        }
        if (outRaw) {
          pushCtxEvent({
            step: pending?.step || steps, at, type: 'TOOL_CALL_OUTPUT', status: failed ? 'error' : 'completed', tool: toolName,
            text: safeOut.slice(0, 6000), truncated: safeOut.length > 6000, fields: [],
          });
        }
      }
    }

    if (!steps && !requests) continue;
    const timing = computeActiveTimeFromSeq(timeSeq);
    if (!Object.keys(days).length && lastAt) {
      const lh = localDateHour(lastMs);
      if (lh) days[lh.day] = 0;
    }

    const displayTitle = title || fallbackTitle || shortId;
    const s = {
      id, shortId, engine: 'deepseek',
      title: displayTitle,
      workspace: workspace ? [workspace] : [],
      steps: Math.max(steps, requests),
      isSubagent, parent,
      startAt: firstAt, endAt: lastAt, lastModified: lastAt,
      tokens: {
        requests: Math.max(requests, 0),
        input: totalIn,
        cache: totalCache,
        output: totalOut,
        total: totalIn + totalOut,
        costUSD: totalCost,
      },
      models, modelLastAt, toolCalls,
      toolTotal: Object.values(toolCalls).reduce((a, b) => a + b, 0),
      skills, programCounts, days,
      fileOps,
      fileChanges: captureDetail ? fileOps.filter(op => op.op === 'write' || op.op === 'edit') : [],
      stepRecords: stepRecords.slice(-300),
      execRecords: execRecords.slice(-100),
      events,
      contextEvents,
      contextEventCount,
      timeCats: timing.timeCats,
      activeSeconds: timing.activeSeconds,
      wallSeconds: timing.wallSeconds,
      context: buildContextSummary(lastCtxT, ctxChars, ctxItems, requests),
    };
    cacheSet(cacheKey, { meta, data: s });
    sessions.push(s);
  }
  return sessions;
}

/* ── Aggregator ── */
const aggregateCache = new Map();
const AGGREGATE_CACHE_MAX = 24;

function setAggregateCache(key, entry) {
  aggregateCache.delete(key);
  aggregateCache.set(key, entry);
  while (aggregateCache.size > AGGREGATE_CACHE_MAX) {
    const oldest = aggregateCache.keys().next().value;
    aggregateCache.delete(oldest);
  }
}

export function collectContextStats(options = {}) {
  const homeDir = options.home || HOME;
  const days = Number(options.days) || 0;
  const engineFilter = String(options.engine || 'all').toLowerCase();
  const rawSessionId = String(options.sessionId || '').trim();
  const sessionId = rawSessionId.split(':').at(-1)?.replace(/^native-[a-z]+-/i, '') || '';
  const force = Boolean(options.force);
  const compact = Boolean(options.compact);

  const extraCodexDirs = Array.isArray(options.codexSessionsDirs)
    ? options.codexSessionsDirs
    : (options.codexProfile ? [path.join(options.codexProfile, 'sessions')] : []);
  const dshHomeKey = options.env?.DSH_HOME || process.env.DSH_HOME || '';
  const cacheKey = `${homeDir}:${dshHomeKey}:${days}:${engineFilter}:${sessionId}:${extraCodexDirs.join('|')}`;
  const cached = aggregateCache.get(cacheKey);
  // Single-session detail reads 1 file (already guarded by mtimeMs:size sessionCache),
  // so keep TTL short (2s) for live active sessions while keeping full overview at 5min.
  const cacheTtlMs = sessionId ? 2_000 : 300_000;
  if (!force && cached && Date.now() - cached.at < cacheTtlMs) {
    aggregateCache.delete(cacheKey);
    aggregateCache.set(cacheKey, cached);
    if (compact && !sessionId) {
      return {
        ...cached.data,
        execRecords: [],
        sessions: Array.isArray(cached.data?.sessions) ? cached.data.sessions.slice(0, 120) : [],
      };
    }
    return cached.data;
  }

  const cutoffMs = !sessionId && days > 0 ? Date.now() - days * 86_400_000 : 0;
  let allSessions = [];
  if (engineFilter === 'all' || engineFilter === 'antigravity') allSessions.push(...collectAntigravity(homeDir, sessionId, cutoffMs));
  if (engineFilter === 'all' || engineFilter === 'claude') allSessions.push(...collectClaude(homeDir, sessionId, cutoffMs));
  if (engineFilter === 'all' || engineFilter === 'codex') allSessions.push(...collectCodex(homeDir, sessionId, cutoffMs, extraCodexDirs));
  if (engineFilter === 'all' || engineFilter === 'opencode') allSessions.push(...collectOpenCode(homeDir, sessionId, cutoffMs));
  if (engineFilter === 'all' || engineFilter === 'codebuddy') allSessions.push(...collectCodeBuddy(homeDir, sessionId, cutoffMs));
  if (engineFilter === 'all' || engineFilter === 'deepseek') allSessions.push(...collectDeepSeek(homeDir, sessionId, cutoffMs, options.env || null));

  allSessions.sort((a, b) => (Date.parse(b.lastModified || '') || 0) - (Date.parse(a.lastModified || '') || 0));

  if (sessionId) {
    const match = allSessions.find(s => s.id === sessionId || s.id.startsWith(sessionId) || s.id.endsWith(sessionId));
    let enriched = null;
    if (match) {
      const hourly = {};
      for (const ev of match.events || []) {
        if (!ev.at) continue;
        const lh = localDateHour(ev.at);
        if (!lh) continue;
        hourly[lh.hour] = (hourly[lh.hour] || 0) + (ev.in || 0) + (ev.out || 0);
      }
      const fileTypes = {};
      const seenFiles = new Set();
      for (const op of match.fileOps || []) {
        if (!op.path || seenFiles.has(op.path)) continue;
        seenFiles.add(op.path);
        const grp = fileTypeGroup(op.path);
        fileTypes[grp] = (fileTypes[grp] || 0) + 1;
      }
      const { events: _ev, ...rest } = match;
      const hashSrc = `${rest.id}:${rest.tokens?.total || 0}:${rest.steps || 0}:${rest.context?.used || 0}:${rest.contextEventCount || 0}:${(rest.stepRecords || []).length}:${(rest.fileOps || []).length}`;
      const contextEventsHash = createHash('sha1').update(hashSrc).digest('hex').slice(0, 12);
      enriched = { ...rest, hourly, fileTypes: sortObj(fileTypes), contextEventsHash };
    }
    const detailRes = {
      session: enriched,
      installedSkills: scanInstalledSkills(homeDir),
      generatedAt: new Date().toISOString(),
      dataHash: enriched?.contextEventsHash || 'empty',
    };
    setAggregateCache(cacheKey, { at: Date.now(), data: detailRes });
    return detailRes;
  }

  const allCount = allSessions.length;
  let filtered = allSessions;
  if (days > 0) {
    const cutoff = Date.now() - days * 86_400_000;
    filtered = allSessions.filter(s => {
      const t = Date.parse(s.lastModified || '');
      return Number.isFinite(t) && t >= cutoff;
    });
  }

  const totals = {
    sessions: filtered.length,
    allSessions: allCount,
    subagents: 0,
    steps: 0,
    requests: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estCostUSD: 0,
    toolCalls: 0,
    filesTouched: 0,
    activeSeconds: 0,
    wallSeconds: 0,
    activeDays: 0,
    outputSpeed: 0,
  };
  const byEngine = {};
  const models = {};
  const toolUsage = {};
  const skills = {};
  const programCounts = {};
  const fileTypes = {};
  const touchedFiles = new Set();
  const daily = {};
  const hourly = {};
  const heatmap = {};
  const timeCats = emptyTimeCats();
  const execRecords = [];

  for (const s of filtered) {
    if (s.isSubagent) totals.subagents += 1;
    totals.steps += s.steps || 0;
    totals.requests += s.tokens.requests || 0;
    totals.inputTokens += s.tokens.input || 0;
    totals.cacheReadTokens += s.tokens.cache || 0;
    totals.outputTokens += s.tokens.output || 0;
    totals.totalTokens += s.tokens.total || 0;
    totals.estCostUSD += s.tokens.costUSD || 0;
    totals.activeSeconds += s.activeSeconds || 0;
    totals.wallSeconds += s.wallSeconds || 0;
    addTimeCats(timeCats, s.timeCats);

    const eng = (byEngine[s.engine] ||= { sessions: 0, tokens: 0, cache: 0, costUSD: 0, requests: 0 });
    eng.sessions += 1;
    eng.tokens += s.tokens.total || 0;
    eng.cache += s.tokens.cache || 0;
    eng.costUSD += s.tokens.costUSD || 0;
    eng.requests += s.tokens.requests || 0;

    for (const [m, c] of Object.entries(s.models || {})) models[m] = (models[m] || 0) + c;
    for (const [tool, c] of Object.entries(s.toolCalls || {})) {
      toolUsage[tool] = (toolUsage[tool] || 0) + c;
      totals.toolCalls += c;
    }
    for (const [sk, c] of Object.entries(s.skills || {})) skills[sk] = (skills[sk] || 0) + c;
    for (const [pr, c] of Object.entries(s.programCounts || {})) programCounts[pr] = (programCounts[pr] || 0) + c;
    for (const op of s.fileOps || []) {
      if (!op.path) continue;
      if (!touchedFiles.has(op.path)) {
        touchedFiles.add(op.path);
        const grp = fileTypeGroup(op.path);
        fileTypes[grp] = (fileTypes[grp] || 0) + 1;
      }
    }
    for (const rec of s.execRecords || []) execRecords.push(rec);

    for (const ev of s.events || []) {
      if (!ev.at) continue;
      const lh = localDateHour(ev.at);
      if (!lh) continue;
      const tok = (ev.in || 0) + (ev.out || 0);
      const d = (daily[lh.day] ||= { tokens: 0, cost: 0, requests: 0, steps: 0 });
      d.tokens += tok;
      d.cost += ev.cost || 0;
      d.requests += 1;
      hourly[lh.hour] = (hourly[lh.hour] || 0) + tok;
    }
  }

  for (const [day, v] of Object.entries(daily)) {
    heatmap[day] = v.tokens || 0;
  }

  totals.filesTouched = touchedFiles.size;
  totals.activeDays = Object.keys(daily).length;
  totals.outputSpeed = totals.activeSeconds > 0
    ? Math.round((totals.outputTokens / totals.activeSeconds) * 10) / 10
    : 0;
  const cacheBase = totals.inputTokens + totals.cacheReadTokens;
  const cacheHitRate = cacheBase > 0 ? Math.round((totals.cacheReadTokens / cacheBase) * 1000) / 10 : null;
  const timeCatsTotal = Object.values(timeCats).reduce((a, b) => a + b, 0);

  execRecords.sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
  const withDur = execRecords.filter(x => typeof x.durSec === 'number' && x.durSec > 0);
  const failedExec = execRecords.filter(x => x.failed).length;
  const bgExec = execRecords.filter(x => x.bg).length;
  const totalExecSec = Math.round(withDur.reduce((a, b) => a + b.durSec, 0));
  const execSummary = {
    total: execRecords.length,
    failed: failedExec,
    bg: bgExec,
    totalSeconds: totalExecSec,
    avgSeconds: withDur.length ? Math.round((totalExecSec / withDur.length) * 10) / 10 : 0,
    successRate: execRecords.length ? Math.round(((execRecords.length - failedExec) / execRecords.length) * 1000) / 10 : null,
  };

  const latestWithCtx = filtered.find(s => s.context?.used > 0 && Object.keys(s.context?.parts || {}).length > 0)
    || filtered.find(s => s.context?.used > 0)
    || null;

  const installedSkills = scanInstalledSkills(homeDir);

  const hashSeed = `${totals.sessions}:${totals.totalTokens}:${totals.cacheReadTokens}:${totals.requests}:${totals.toolCalls}:${totals.activeSeconds}:${execRecords.length}:${filtered[0]?.id || ''}:${filtered[0]?.lastModified || ''}`;
  const dataHash = createHash('sha1').update(hashSeed).digest('hex').slice(0, 16);

  const payload = {
    generatedAt: new Date().toISOString(),
    dataHash,
    range: days > 0 ? `最近 ${days} 天` : '全部',
    engine: engineFilter,
    totals,
    byEngine,
    cacheHitRate,
    timeCats,
    timeCatsTotal,
    latestContext: latestWithCtx ? {
      sessionId: latestWithCtx.id,
      engine: latestWithCtx.engine,
      title: latestWithCtx.title,
      used: latestWithCtx.context.used,
      parts: latestWithCtx.context.parts,
    } : null,
    models: sortObj(models),
    toolUsage: sortObj(toolUsage),
    skills: sortObj(skills),
    installedSkills,
    programCounts: sortObj(programCounts),
    fileTypes: sortObj(fileTypes),
    daily,
    hourly,
    heatmap,
    execRecords: execRecords.slice(0, 250),
    execSummary,
    pricing: DEFAULT_PRICE,
    sessions: filtered.slice(0, 1000).map(({ events: _ev, contextEvents: _ce, execRecords: _er, fileOps: _fo, fileChanges: _fc, stepRecords: _sr, ...rest }) => ({
      ...rest,
      fileCount: new Set((_fo || []).map(f => f.path)).size,
    })),
  };

  setAggregateCache(cacheKey, { at: Date.now(), data: payload });
  if (compact) {
    return {
      ...payload,
      execRecords: [],
      sessions: payload.sessions.slice(0, 120),
    };
  }
  return payload;
}
