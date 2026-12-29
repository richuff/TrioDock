/**
 * agy-renderer.js — Complete ES-module migration of agy-context v3.2.1 panel.js
 *
 * Includes EVERY chart, interactive widget, tooltip system, donut/stacked-bar hover
 * linkage, per-step table (按步查看), expandable file activity diff + Markdown preview,
 * context event inspector, skills tabs, 7-row calendar heatmap, dual-axis daily chart,
 * command execution details, session card grid with mini-donuts, settings popover,
 * frosted sidebar layout, and new-chat home widget.
 */

import { watchI18nRoot, t } from './agy-i18n';

export const VER = '3.2.1';
export const TIP_ID = '__agy_ctx_tip_v3__';
export const TOAST_ID = '__agy_ctx_toast_v3__';

export const ENGINE_META = {
  antigravity: { label: 'Antigravity', color: '#7359b8', bg: 'rgba(115, 89, 184, 0.14)' },
  claude: { label: 'Claude', color: '#c96e5b', bg: 'rgba(201, 110, 91, 0.14)' },
  codex: { label: 'Codex', color: '#3b82f6', bg: 'rgba(59, 130, 246, 0.14)' },
  opencode: { label: 'OpenCode', color: '#10b981', bg: 'rgba(16, 185, 129, 0.14)' },
  codebuddy: { label: 'CodeBuddy', color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.14)' },
  deepseek: { label: 'DeepSeek', color: '#c2781c', bg: 'rgba(194, 120, 28, 0.14)' },
};

const DAY = 86400000;
const WD = ['一', '二', '三', '四', '五', '六', '日'];
const PALETTE = ['#3b82f6', '#8b5cf6', '#06b6d4', '#f59e0b', '#10b981', '#ec4899', '#f97316', '#64748b', '#14b8a6', '#a855f7'];
const col = i => PALETTE[i % PALETTE.length];

const CTX_COLORS = {
  系统提示词: '#6366f1',
  工具定义: '#f59e0b',
  用户消息: '#10b981',
  注入内容: '#d946ef',
  技能注入: '#f97316',
  助手消息: '#3b82f6',
  模型思考: '#ec4899',
  工具结果: '#06b6d4',
};
const CTX_ORDER = ['系统提示词', '工具定义', '用户消息', '注入内容', '技能注入', '助手消息', '模型思考', '工具结果'];

const TIME_SEGS = [
  { key: 'toolExec', name: '工具执行', color: '#3b82f6' },
  { key: 'modelReply', name: '模型回复', color: '#8b5cf6' },
  { key: 'modelThink', name: '模型思考', color: '#ec4899' },
  { key: 'userWait', name: '等待输入', color: '#f59e0b' },
  { key: 'systemOverhead', name: '系统开销', color: '#94a3b8' },
];

const IC = {
  chart: '<path d="M4 20V10M10 20V5M16 20v-6M22 20H2"/>',
  pie: '<path d="M21 12a9 9 0 1 1-9-9v9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  spark: '<path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z"/>',
  code: '<path d="M8 6l-6 6 6 6M16 6l6 6-6 6"/>',
  term: '<path d="M4 6l6 6-6 6M12 19h8"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  msg: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z"/>',
  cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.1 8.1L20 20M8.1 15.9L20 4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
};

export const icon = k =>
  '<svg class="agy-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + (IC[k] || '') + '</svg>';

export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const fn = n => {
  n = Number(n) || 0;
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(a >= 1e10 ? 1 : 2) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e8 ? 0 : 1) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(Math.round(n));
};

export const usd = v => {
  v = Number(v) || 0;
  if (v === 0) return '$0';
  return v < 0.01 ? '$' + v.toFixed(4) : '$' + v.toFixed(2);
};

export const dur = sec => {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return h + 'h' + String(m).padStart(2, '0') + 'm';
  if (m > 0) return m + 'm' + String(s).padStart(2, '0') + 's';
  return s + 's';
};

export const pctStr = (v, tot) => (tot > 0 ? (v / tot * 100) : 0).toFixed(1);
export const sumVals = o => Object.values(o || {}).reduce((a, b) => a + (Number(b) || 0), 0);
export const sortEntries = o => Object.entries(o || {}).sort((a, b) => b[1] - a[1]);

const pad2 = n => String(n).padStart(2, '0');
export const localDkey = tMs => {
  const d = new Date(tMs);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const parseDay = k => Date.parse(k + 'T00:00:00Z');
export const parseTs = s => {
  if (!s) return NaN;
  if (typeof s === 'number') return s;
  return Date.parse(String(s).replace(' ', 'T'));
};
const wdIdx = tMs => (new Date(tMs).getUTCDay() + 6) % 7;

export function relTime(s) {
  const ts = parseTs(s);
  if (!Number.isFinite(ts)) return '';
  const d = Date.now() - ts;
  if (d < 60e3) return '刚刚';
  if (d < 3600e3) return Math.floor(d / 60e3) + ' 分钟前';
  if (d < DAY) return Math.floor(d / 3600e3) + ' 小时前';
  if (d < 30 * DAY) return Math.floor(d / DAY) + ' 天前';
  return localDkey(ts);
}

export const sessTime = s => parseTs(s?.endAt || s?.lastModified || s?.startAt);
export const sessName = s => (s?.title && s.title !== '(未命名)' ? s.title : (s?.shortId || s?.id || '(未命名)'));
export const wsName = p => {
  const parts = String(p || '').split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
};

function workspacesOf(s) {
  if (Array.isArray(s?.workspace)) return s.workspace;
  if (typeof s?.workspace === 'string' && s.workspace) return [s.workspace];
  return [];
}

function addInto(dst, src) {
  for (const [k, v] of Object.entries(src || {})) dst[k] = (dst[k] || 0) + (Number(v) || 0);
  return dst;
}

function splitModelTier(name) {
  const raw = String(name || '').trim();
  let m = /^(.+?)\s*\((thinking|xhigh|extra[- ]?high|high|medium|low)\)\s*$/i.exec(raw);
  if (m) return { base: m[1].trim(), tier: m[2].toLowerCase().replace(/\s+/g, '-') };
  m = /^(.+?)-(xhigh|extra[- ]?high|high|medium|low|thinking)$/i.exec(raw);
  if (m) return { base: m[1].replace(/-tiered$/i, '').trim(), tier: m[2].toLowerCase() };
  return { base: raw.replace(/-tiered$/i, '').trim(), tier: '' };
}

function fmtLastUsed(ts) {
  const ms = parseTs(ts);
  if (!Number.isFinite(ms)) return '';
  const dt = new Date(ms);
  const abs = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
  const rel = relTime(ms);
  return rel ? `${abs} (${rel})` : abs;
}

export function formatShortModel(m, type) {
  if (type === 'CHECKPOINT' || m === 'Compact') return 'Compact';
  if (typeof m !== 'string' || !m.trim() || m === '—') return '—';
  const s = m.trim().toLowerCase()
    .replace(/\s*\((thinking|xhigh|extra[- ]?high|high|medium|low)\)\s*$/i, '')
    .replace(/-tiered(?=-|$)/g, '')
    .replace(/-(xhigh|extra[- ]?high|high|medium|low|thinking|n)$/i, '');
  const cm = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:[-.](\d+))?/.exec(s);
  if (cm) return cm[1] + ' ' + cm[2] + (cm[3] ? '.' + cm[3] : '');
  const gm = /^gpt-(\d+(?:[a-z]+)?)(?:[-.](\d+))?/.exec(s);
  if (gm) return 'gpt ' + gm[1] + (gm[2] ? '.' + gm[2] : '');
  const EL_SHORT = {
    hydrogen: 'h', helium: 'he', lithium: 'li', beryllium: 'be',
    boron: 'b', carbon: 'c', nitrogen: 'n', oxygen: 'o',
    fluorine: 'f', neon: 'ne', argon: 'ar',
  };
  const em = /^gemini-(?:\d+(?:\.\d+)?-)?(hydrogen|helium|lithium|beryllium|boron|carbon|nitrogen|oxygen|fluorine|neon|argon|h|he|li|be|b|c|n|o|f|ne|ar)$/i.exec(s);
  if (em) return 'gemini ' + (EL_SHORT[em[1]] || em[1]);
  const fm = /^gemini-(\d+(?:\.\d+)?)-(flash|pro)(-lite)?/.exec(s);
  if (fm) return 'gemini ' + fm[1] + fm[2][0] + (fm[3] ? 'l' : '');
  return s;
}

/* ==========================================================================
   Global Singleton Floating Tooltip + Donut/Stacked-Bar Hover Linkage
   ========================================================================== */
let interactionsWired = false;
let tipEl = null;
let tipFor = null;

function tipHtml(raw) {
  const translated = t(String(raw || ''));
  const lines = translated.split('\n');
  let head = lines.shift() || '';
  let dot = '';
  const m = /^\[(#[0-9a-fA-F]{3,8})\]\s*/.exec(head);
  if (m) {
    dot = '<span class="d" style="background:' + m[1] + '"></span>';
    head = head.slice(m[0].length);
  }
  return '<b>' + dot + esc(head) + '</b>' + esc(lines.join('\n'));
}

function placeTip(x, y) {
  if (!tipEl) return;
  const w = tipEl.offsetWidth || 160;
  const h = tipEl.offsetHeight || 40;
  let left = x + 14;
  let top = y + 14;
  if (left + w > window.innerWidth - 8) left = x - w - 14;
  if (top + h > window.innerHeight - 8) top = y - h - 14;
  tipEl.style.left = Math.max(8, left) + 'px';
  tipEl.style.top = Math.max(8, top) + 'px';
}

function setHot(group, idx) {
  if (!group) return;
  const items = group.querySelectorAll('[data-i]');
  if (idx == null) {
    group.classList.remove('hot');
    items.forEach(n => n.classList.remove('on'));
  } else {
    group.classList.add('hot');
    items.forEach(n => n.classList.toggle('on', n.getAttribute('data-i') === idx));
  }
  const cv = group.querySelector('[data-cv]');
  const cl = group.querySelector('[data-cl]');
  if (!cv || !cl) return;
  if (idx == null) {
    cv.textContent = cv.getAttribute('data-def') || '';
    cl.textContent = cl.getAttribute('data-def') || '';
    cv.style.color = '';
  } else {
    const src = group.querySelector('[data-i="' + idx + '"][data-n]');
    if (!src) return;
    cv.textContent = src.getAttribute('data-v') || '';
    cl.textContent = src.getAttribute('data-n') || '';
    const cp = group.querySelector('[data-cp]');
    if (cp) cp.textContent = (src.getAttribute('data-p') || '0') + '%';
    cv.style.color = src.getAttribute('data-c') || '';
  }
}

export function hideTooltip() {
  if (tipEl) tipEl.classList.remove('on');
  tipFor = null;
}

export function ensureGlobalInteractions() {
  if (typeof document === 'undefined' || interactionsWired) return;
  interactionsWired = true;

  tipEl = document.getElementById(TIP_ID);
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.id = TIP_ID;
    document.body.appendChild(tipEl);
  }
  watchI18nRoot(tipEl);

  const inOurs = el => Boolean(el && el.closest && el.closest('.agy-scope'));

  document.addEventListener('mousemove', e => {
    const target = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (!target || !inOurs(target)) {
      if (tipFor) hideTooltip();
      return;
    }
    if (tipFor !== target) {
      tipFor = target;
      tipEl.innerHTML = tipHtml(target.getAttribute('data-tip'));
      tipEl.classList.add('on');
    }
    placeTip(e.clientX, e.clientY);
  }, true);

  document.addEventListener('mouseover', e => {
    const it = e.target && e.target.closest ? e.target.closest('[data-dng] [data-i]') : null;
    if (!it || !inOurs(it)) return;
    setHot(it.closest('[data-dng]'), it.getAttribute('data-i'));
  }, true);

  document.addEventListener('mouseout', e => {
    const it = e.target && e.target.closest ? e.target.closest('[data-dng] [data-i]') : null;
    if (!it) return;
    const g = it.closest('[data-dng]');
    const to = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-dng] [data-i]') : null;
    if (to && to.closest('[data-dng]') === g) return;
    setHot(g, null);
  }, true);

  document.addEventListener('scroll', () => {
    if (tipFor) hideTooltip();
  }, true);
}

/* ==========================================================================
   Core Visualization Primitives
   ========================================================================== */
export function donutSvg(segs, opts) {
  const size = opts.size || 120;
  const sw = opts.sw || 12;
  const fmt = opts.fmt || fn;
  const r = size / 2 - sw / 2 - 4;
  const c = size / 2;
  const C = 2 * Math.PI * r;
  const total = segs.reduce((a, b) => a + (b.value || 0), 0);
  const gap = segs.filter(s => s.value > 0).length > 1 ? Math.min(2, C * 0.006) : 0;
  let acc = 0;
  const arcs = segs.map((s, i) => {
    const frac = total > 0 ? s.value / total : 0;
    const len = frac * C;
    const dash = Math.max(0.001, len - gap);
    const p = pctStr(s.value, total);
    const lbl = s.label != null ? s.label : fmt(s.value);
    const tipText = s.tip ? `[${s.color}] ${s.tip}` : `[${s.color}] ${s.name}\n${lbl} · ${p}%`;
    const el = `<circle class="agy-arc" data-i="${i}" data-n="${esc(s.name)}" data-v="${esc(lbl)}" data-p="${p}" data-c="${s.color}" data-tip="${esc(tipText)}" cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${s.color}" stroke-dasharray="${dash} ${C - dash}" stroke-dashoffset="${-acc}"></circle>`;
    acc += len;
    return el;
  }).join('');
  return `<div class="agy-dn" style="width:${size}px;height:${size}px">` +
    `<svg width="${size}" height="${size}" style="--sw:${sw}px">` +
      `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="var(--c-track)" stroke-width="${sw}"></circle>` +
      arcs +
    '</svg>' +
    `<div class="agy-dn-c"><div class="agy-dn-v" data-cv data-def="${esc(opts.cv)}">${esc(opts.cv)}</div>` +
      `<div class="agy-dn-l" data-cl data-def="${esc(opts.cl)}">${esc(opts.cl)}</div><div class="agy-dn-p" data-cp></div></div>` +
  '</div>';
}

function legendItems(segs, opts) {
  const fmt = opts.fmt || fn;
  const total = segs.reduce((a, b) => a + (b.value || 0), 0);
  return segs.map((s, i) => {
    const lbl = s.label != null ? s.label : fmt(s.value);
    const sub = s.sub ? ' · ' + s.sub : '';
    const tipText = s.tip ? `[${s.color}] ${s.tip}` : `[${s.color}] ${s.name}\n${lbl} · ${pctStr(s.value, total)}%`;
    return `<div class="agy-leg" data-i="${i}" data-tip="${esc(tipText)}">` +
      `<span class="agy-leg-d" style="background:${s.color}"></span>` +
      `<div class="agy-leg-m"><div class="agy-leg-r"><span class="agy-leg-n">${esc(s.name)}</span>` +
        `<span class="agy-leg-p">${pctStr(s.value, total)}%</span></div>` +
        `<div class="agy-leg-v">${opts.approx ? '≈' : ''}${esc(lbl)}${esc(sub)}</div></div>` +
    '</div>';
  }).join('');
}

export function donutBlock(segs, opts) {
  const valid = segs.filter(s => s.value > 0);
  if (!valid.length) return '<div class="agy-empty">暂无数据</div>';
  return `<div class="agy-dnw agy-dng" data-dng>${donutSvg(valid, opts)}<div class="agy-leggrid">${legendItems(valid, opts)}</div></div>`;
}

function stackBlock(parts, used, pctOfWin) {
  const legend = parts.map((p, i) => {
    const pp = pctStr(p.value, used);
    return `<div class="agy-leg" data-i="${i}" data-tip="${esc(`[${p.color}] ${p.name}\n≈${fn(p.value)} tok · ${pp}%`)}">` +
      `<span class="agy-leg-d" style="background:${p.color}"></span>` +
      `<div class="agy-leg-m"><div class="agy-leg-r"><span class="agy-leg-n">${esc(p.name)}</span>` +
      `<span class="agy-leg-p">${pp}%</span></div><div class="agy-leg-v">≈${fn(p.value)} tok</div></div></div>`;
  }).join('');
  const segs = parts.map((p, i) =>
    `<i data-i="${i}" style="width:${used > 0 ? p.value / used * pctOfWin : 0}%;background:${p.color}" data-tip="${esc(`[${p.color}] ${p.name}\n≈${fn(p.value)} tok · ${pctStr(p.value, used)}%`)}"></i>`
  ).join('');
  return { stack: `<div class="agy-stk">${segs}</div>`, legend };
}

function rankList(entries) {
  if (!entries.length) return '<div class="agy-empty">暂无数据</div>';
  const max = entries[0][1] || 1;
  const total = entries.reduce((a, b) => a + b[1], 0);
  return '<div class="agy-rk agy-scroll">' + entries.map((e, i) => {
    const color = col(i);
    return `<div class="agy-rk-r" data-tip="${esc(`[${color}] ${e[0]}\n×${e[1]} · 占比 ${pctStr(e[1], total)}%`)}">` +
      `<span class="agy-rk-d" style="background:${color}"></span>` +
      `<span class="agy-rk-n agy-mono">${esc(e[0])}</span>` +
      `<span class="agy-rk-v">×${fn(e[1])}</span>` +
      `<span class="agy-rk-b"><i style="width:${Math.max(2, e[1] / max * 100)}%;background:${color}"></i></span>` +
    '</div>';
  }).join('') + '</div>';
}

export function cardHead(ic, title, extra) {
  return `<div class="agy-ch"><div class="agy-ct">${icon(ic)}${esc(title)}</div>${extra ? `<div class="agy-cx">${extra}</div>` : ''}</div>`;
}

/* ==========================================================================
   Data Range Filtering & Aggregation
   ========================================================================== */
export function filterOverviewData(data, range = 'all') {
  const d = data || {};
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 0;
  const cut = days ? Date.now() - days * DAY : 0;
  let sessions = (d.sessions || []).slice();
  if (days) {
    sessions = sessions.filter(s => {
      const ts = sessTime(s);
      return Number.isFinite(ts) && ts >= cut;
    });
  }

  const tot = {
    sessions: sessions.length, main: 0, sub: 0, tokens: 0, input: 0, output: 0, cache: 0,
    cost: 0, requests: 0, activeSeconds: 0, toolCalls: 0, steps: 0,
  };
  const tools = {};
  const skills = {};
  const progs = {};
  const models = {};
  const modelTiers = {};
  const modelLastAt = {};
  const timeCats = {};
  let hasSessCats = false;
  let hasSessSkills = false;
  let hasSessProgs = false;

  for (const s of sessions) {
    const tk = s.tokens || {};
    if (s.isSubagent) tot.sub++;
    else tot.main++;
    tot.tokens += tk.total || 0;
    tot.input += tk.input || 0;
    tot.output += tk.output || 0;
    tot.cache += tk.cache || 0;
    tot.cost += tk.costUSD || 0;
    tot.requests += tk.requests || 0;
    tot.activeSeconds += s.activeSeconds || 0;
    tot.toolCalls += s.toolTotal || sumVals(s.toolCalls);
    tot.steps += s.steps || 0;
    addInto(tools, s.toolCalls);

    const sModelLast = s.modelLastAt || {};
    for (const [rawName, cnt] of Object.entries(s.models || {})) {
      const n = Number(cnt) || 0;
      if (n <= 0) continue;
      const { base, tier } = splitModelTier(rawName);
      if (!base) continue;
      models[base] = (models[base] || 0) + n;
      if (tier) {
        if (!modelTiers[base]) modelTiers[base] = {};
        modelTiers[base][tier] = (modelTiers[base][tier] || 0) + n;
      }
      const cand = parseTs(sModelLast[rawName] || sessTime(s));
      if (Number.isFinite(cand) && (!modelLastAt[base] || cand > modelLastAt[base])) {
        modelLastAt[base] = cand;
      }
    }
    if (s.timeCats && sumVals(s.timeCats) > 0) { hasSessCats = true; addInto(timeCats, s.timeCats); }
    if (s.skills && Object.keys(s.skills).length) { hasSessSkills = true; addInto(skills, s.skills); }
    if (s.programCounts && Object.keys(s.programCounts).length) { hasSessProgs = true; addInto(progs, s.programCounts); }
  }

  const all = !days;
  if (!Object.keys(models).length && all && d.models) {
    for (const [rawName, cnt] of Object.entries(d.models)) {
      const n = Number(cnt) || 0;
      if (n <= 0) continue;
      const { base, tier } = splitModelTier(rawName);
      if (!base) continue;
      models[base] = (models[base] || 0) + n;
      if (tier) {
        if (!modelTiers[base]) modelTiers[base] = {};
        modelTiers[base][tier] = (modelTiers[base][tier] || 0) + n;
      }
    }
  }

  const execRecords = (d.execRecords || []).filter(r => {
    if (all) return true;
    const ts = parseTs(r.at);
    return Number.isFinite(ts) && ts >= cut;
  });

  return {
    all: d,
    sessions,
    tot,
    execRecords,
    tools: sortEntries(Object.keys(tools).length || !all ? tools : d.toolUsage),
    skills: sortEntries(hasSessSkills || !all ? skills : d.skills),
    progs: sortEntries(hasSessProgs || !all ? progs : d.programCounts).filter(([k]) => k && !/^created$/i.test(k)),
    models: sortEntries(models),
    modelTiers,
    modelLastAt,
    timeCats: hasSessCats ? timeCats : (d.timeCats || {}),
  };
}

/* ==========================================================================
   Overview Cards
   ========================================================================== */
export function cardKpis(f) {
  const t = f.tot;
  const cacheRate = (t.input + t.cache) > 0 ? t.cache / (t.input + t.cache) * 100 : 0;
  const speed = t.activeSeconds > 0 ? t.output / t.activeSeconds : 0;
  const k = (label, val, sub, tipText, acc) =>
    `<div class="agy-k" data-tip="${esc(tipText)}"><div class="agy-k-l">${label}</div>` +
    `<div class="agy-k-v${acc ? ' acc' : ''}">${val}</div><div class="agy-k-d">${sub}</div></div>`;
  return '<div class="s6 agy-kgrid">' +
    k('全部会话', t.sessions, `主会话 ${t.main} · 子 Agent ${t.sub}`, `会话\n主会话 ${t.main}\n子 Agent ${t.sub}`) +
    k('Token 消耗', fn(t.tokens), `轮次 ${fn(t.requests)}`, `Token 消耗\n输入 ${fn(t.input)}\n输出 ${fn(t.output)}\n缓存读取 ${fn(t.cache)}`, true) +
    k('预估费用', usd(t.cost), '按公开单价估算', `预估费用\n按公开单价估算，仅供参考\n平均每轮 ${usd(t.requests ? t.cost / t.requests : 0)}`) +
    k('缓存命中', cacheRate.toFixed(2) + '%', `缓存读取 ${fn(t.cache)}`, `缓存命中率\n缓存读取 / (输入 + 缓存读取)\n= ${fn(t.cache)} / ${fn(t.input + t.cache)}`) +
    k('工具调用', fn(t.toolCalls), `步数 ${fn(t.steps)}`, `工具调用\n共 ${t.toolCalls} 次 · ${f.tools.length} 种工具\n步数 ${t.steps}`) +
    k('活跃时长', dur(t.activeSeconds), `输出 ${speed.toFixed(1)} tok/s`, `活跃时长\n${dur(t.activeSeconds)}\n平均输出速度 ${speed.toFixed(1)} tok/s`) +
  '</div>';
}

export function cardDaily(f, range = 'all') {
  const daily = f.all.daily || {};
  const n = range === '7d' ? 7 : range === '30d' ? 30 : 14;
  const today = parseDay(localDkey(Date.now()));
  const days = [];
  for (let i = n - 1; i >= 0; i--) days.push(new Date(today - i * DAY).toISOString().slice(0, 10));
  const vals = days.map(k => daily[k] || { tokens: 0, cost: 0, requests: 0 });
  const maxT = Math.max(...vals.map(v => v.tokens || 0), 1);
  const maxC = Math.max(...vals.map(v => v.cost || 0), 0.0001);
  const sumT = vals.reduce((a, v) => a + (v.tokens || 0), 0);
  const sumC = vals.reduce((a, v) => a + (v.cost || 0), 0);
  const ticks = [1, 0.75, 0.5, 0.25, 0];
  const every = n > 16 ? Math.ceil(n / 10) : 1;
  const cols = days.map((k, i) => {
    const v = vals[i];
    const ht = (v.tokens || 0) / maxT * 100;
    const hc = (v.cost || 0) / maxC * 100;
    const wd = WD[wdIdx(parseDay(k))];
    const lab = (n <= 14 && v.tokens > 0 && (i % 2 === 0 || i === n - 1 || v.tokens === maxT))
      ? `<span class="agy-dc-val">${fn(v.tokens)}</span>`
      : '';
    return `<div class="agy-dc${i === n - 1 ? ' today' : ''}" data-tip="${esc(`${k} 周${wd}\nToken ${fn(v.tokens)}\n费用 ${usd(v.cost)}\n轮次 ${v.requests || 0}`)}">` +
      `${lab}<div class="agy-dbars"><i class="t" style="height:${v.tokens ? Math.max(2, ht) : 0}%"></i>` +
      `<i class="c" style="height:${v.cost ? Math.max(2, hc) : 0}%"></i></div>` +
      `<span class="agy-dx">${(i % every === 0 || i === n - 1) ? k.slice(5) : ''}</span></div>`;
  }).join('');
  return '<div class="agy-card s6">' +
    cardHead('chart', `近 ${n} 天用量`, `合计 <b>${fn(sumT)}</b> · <b>${usd(sumC)}</b>`) +
    '<div class="agy-dch">' +
      `<div class="agy-dax l">${ticks.map(tk => `<span>${fn(maxT * tk)}</span>`).join('')}</div>` +
      `<div class="agy-dplot"><div class="agy-dgrid">${ticks.map(() => '<i></i>').join('')}</div>${cols}</div>` +
      `<div class="agy-dax r">${ticks.map(tk => `<span>${usd(maxC * tk)}</span>`).join('')}</div>` +
    '</div>' +
    '<div class="agy-lg"><span><i style="background:#3b82f6"></i>Token</span><span><i style="background:#10b981"></i>费用（按公开单价估算）</span></div>' +
  '</div>';
}

export function cardToken(f) {
  const t = f.tot;
  const cacheRate = (t.input + t.cache) > 0 ? t.cache / (t.input + t.cache) * 100 : 0;
  const segs = [
    { name: '缓存读取', value: t.cache, color: '#06b6d4' },
    { name: '输入（未缓存）', value: t.input, color: '#3b82f6' },
    { name: '输出', value: t.output, color: '#8b5cf6' },
  ];
  return '<div class="agy-card s6">' +
    cardHead('pie', 'Token 统计', `缓存命中 <b>${cacheRate.toFixed(1)}%</b>`) +
    donutBlock(segs, { size: 132, sw: 13, cv: fn(t.input + t.output + t.cache), cl: '总吞吐' }) +
    '<div class="agy-ft">悬停环形图或图例查看各项；Token 消耗 = 输入 + 输出（不含缓存读取）。</div>' +
  '</div>';
}

export function cardTime(f) {
  const cats = f.timeCats || {};
  const total = sumVals(cats);
  const speed = f.tot.activeSeconds > 0 ? f.tot.output / f.tot.activeSeconds : 0;
  const segs = TIME_SEGS.map(s => ({ name: s.name, value: cats[s.key] || 0, color: s.color }));
  return '<div class="agy-card s6">' +
    cardHead('clock', '耗时统计', `会话累计 · 输出速度 <b>${speed.toFixed(1)} tok/s</b>`) +
    donutBlock(segs, { size: 132, sw: 13, cv: dur(total), cl: '活跃时长', fmt: dur }) +
    '<div class="agy-ft">按 transcript 时间戳分类：工具执行 / 模型生成 / 等待用户输入 / 系统开销。</div>' +
  '</div>';
}

export function cardHeat(f, heatMetric = 'tokens', extraBtnHtml = '') {
  const d = f.all || {};
  const daily = d.daily || {};
  const sessPerDay = {};
  for (const s of d.sessions || []) {
    const ks = s.days && Object.keys(s.days).length
      ? Object.keys(s.days)
      : (Number.isFinite(sessTime(s)) ? [localDkey(sessTime(s))] : []);
    for (const k of ks) sessPerDay[k] = (sessPerDay[k] || 0) + 1;
  }
  const valOf = k => {
    if (heatMetric === 'tokens') {
      const hv = d.heatmap && d.heatmap[k];
      return (daily[k] && daily[k].tokens) || (typeof hv === 'number' ? hv : (hv && hv.tokens)) || 0;
    }
    if (heatMetric === 'req') return (daily[k] && daily[k].requests) || 0;
    return sessPerDay[k] || 0;
  };
  const fmtV = v => (heatMetric === 'tokens' ? `${fn(v)} tok` : heatMetric === 'req' ? `${v} 轮` : `${v} 个会话`);

  const allKeys = Object.keys(Object.assign({}, daily, sessPerDay, d.heatmap || {}))
    .filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k) && parseDay(k) >= Date.UTC(2000, 0, 1))
    .sort();
  const todayT = parseDay(localDkey(Date.now()));
  const monThis = todayT - wdIdx(todayT) * DAY;
  let W = 16;
  if (allKeys.length) {
    const f0 = parseDay(allKeys[0]);
    const monFirst = f0 - wdIdx(f0) * DAY;
    W = Math.round((monThis - monFirst) / (7 * DAY)) + 1;
  }
  W = Math.max(12, Math.min(20, W));
  const start = monThis - (W - 1) * 7 * DAY;

  let max = 0;
  for (let i = 0; i < W * 7; i++) {
    const dk = new Date(start + i * DAY).toISOString().slice(0, 10);
    max = Math.max(max, valOf(dk));
  }
  const COLORS = ['var(--c-heat0)', 'var(--c-heat1)', 'var(--c-heat2)', 'var(--c-heat3)', 'var(--c-heat4)'];

  let cells = '';
  for (let c = 0; c < W; c++) {
    const t0 = start + c * 7 * DAY;
    let label = '';
    for (let r = 0; r < 7; r++) {
      const dt = new Date(t0 + r * DAY);
      if (dt.getUTCDate() === 1) { label = (dt.getUTCMonth() + 1) + '月'; break; }
    }
    if (!label && c === 0) label = (new Date(t0).getUTCMonth() + 1) + '月';
    cells += `<div class="agy-hm" style="grid-row:1;grid-column:${c + 2}">${label}</div>`;
    for (let r = 0; r < 7; r++) {
      const ts = t0 + r * DAY;
      const k = new Date(ts).toISOString().slice(0, 10);
      const pos = `grid-row:${r + 2};grid-column:${c + 2}`;
      if (ts > todayT) {
        cells += `<div class="agy-hc fut" style="${pos}"></div>`;
        continue;
      }
      const v = valOf(k);
      const lvl = v <= 0 ? 0 : Math.max(1, Math.min(4, Math.ceil(Math.sqrt(v / (max || 1)) * 4)));
      const dd = daily[k] || {};
      cells += `<div class="agy-hc${ts === todayT ? ' today' : ''}" style="${pos};background:${COLORS[lvl]}" data-tip="${esc(`${k} 周${WD[r]}\nToken ${fn(dd.tokens || 0)} · 轮次 ${dd.requests || 0}\n会话 ${sessPerDay[k] || 0} 个 · 费用 ${usd(dd.cost || 0)}`)}"></div>`;
    }
  }
  const rows = WD.map((w, r) => `<div class="agy-hw" style="grid-row:${r + 2};grid-column:1">${w}</div>`).join('');

  let active = 0;
  let streak = 0;
  let best = 0;
  let prevDay = null;
  const activeDays = allKeys
    .map(k => ({ k, n: Math.round(parseDay(k) / DAY) }))
    .filter(x => Number.isFinite(x.n) && valOf(x.k) > 0)
    .sort((a, b) => a.n - b.n);
  for (const day of activeDays) {
    active++;
    if (prevDay !== null && day.n === prevDay + 1) streak++;
    else streak = 1;
    best = Math.max(best, streak);
    prevDay = day.n;
  }

  return '<div class="agy-card s3">' +
    cardHead('grid', '活跃度',
      '<div class="agy-seg sm" data-heatseg>' +
        [['tokens', 'Token'], ['req', '轮次'], ['sess', '会话']].map(x =>
          `<button type="button" data-hm="${x[0]}" class="${heatMetric === x[0] ? 'on' : ''}">${x[1]}</button>`
        ).join('') +
      '</div>' + extraBtnHtml) +
    `<div class="agy-heat" style="grid-template-columns:max-content repeat(${W},minmax(0,1fr));grid-template-rows:13px repeat(7,auto)">${rows}${cells}</div>` +
    `<div class="agy-hlg"><span>活跃 ${active} 天 · 最长连续 ${best} 天</span><span class="agy-hlg-s">少${COLORS.map(c => `<i style="background:${c}"></i>`).join('')}多</span></div>` +
    `<div class="agy-hlg" style="margin-top:4px"><span>峰值 ${fmtV(max)}</span></div>` +
  '</div>';
}

export function cardSkills(f, data, skillTab = null) {
  const installed = (data && data.installedSkills) || [];
  const total = f.skills.reduce((a, b) => a + b[1], 0);
  const tab = skillTab || (f.skills.length > 0 ? 'calls' : 'installed');

  const tabs = '<div class="agy-seg sm" style="margin-bottom:8px">' +
    `<button type="button" class="${tab === 'calls' ? 'on' : ''}" data-skt="calls">已调用 (${f.skills.length})</button>` +
    `<button type="button" class="${tab === 'installed' ? 'on' : ''}" data-skt="installed">全部已安装 (${installed.length})</button>` +
  '</div>';

  let content = '';
  if (tab === 'calls') {
    if (f.skills.length > 0) {
      content = rankList(f.skills);
    } else {
      content = '<div class="agy-empty" style="padding:14px 0 10px">当前时段暂无调用记录<br><small style="color:var(--c-dim);margin-top:4px;display:inline-block">Agent 执行任务时会根据需要自动读取技能</small></div>' +
        (installed.length ? `<div style="text-align:center;margin-bottom:6px"><button type="button" class="agy-modal-act" data-skt="installed">查看全部 ${installed.length} 个已安装技能</button></div>` : '');
    }
  } else if (!installed.length) {
    content = '<div class="agy-empty">暂未检测到已安装技能</div>';
  } else {
    const callsMap = Object.fromEntries(f.skills);
    content = '<div class="agy-rk agy-scroll" style="max-height:228px">' + installed.map((s, i) => {
      const count = callsMap[s.name] || 0;
      const badge = s.plugin ? s.plugin : s.source;
      const color = col(i);
      return `<div class="agy-rk-r" data-tip="${esc(s.name + (s.plugin ? ` · 插件: ${s.plugin}` : ' · 内置/全局') + (count ? `\n当前时段调用 ×${count}` : ''))}">` +
        `<span class="agy-rk-d" style="background:${count > 0 ? color : '#94a3b8'}"></span>` +
        `<span class="agy-rk-n agy-mono" style="font-size:11px">${esc(s.name)}</span>` +
        `<span class="agy-cmd-tag" style="font-size:9.5px;padding:1px 5px;opacity:.85">${esc(badge)}</span>` +
        (count > 0 ? `<span class="agy-rk-v" style="color:var(--c-accent);font-weight:600">×${count}</span>` : '') +
      '</div>';
    }).join('') + '</div>';
  }

  const sub = `${f.skills.length ? `${f.skills.length} 个已用 / ` : ''}${installed.length} 个已安装${total ? ` · ${total} 次加载` : ''}`;
  return '<div class="agy-card s3" data-skillscard>' +
    cardHead('spark', '技能', sub) +
    tabs + content +
    `<div class="agy-ft">技能在 Agent 需要时按需读取；已安装 ${installed.length} 个（来自本机插件、全局与内置技能）</div>` +
  '</div>';
}

export function cardTools(f) {
  const total = f.tools.reduce((a, b) => a + b[1], 0);
  return '<div class="agy-card s3">' +
    cardHead('code', '工具调用', `${f.tools.length} 个工具 · ${fn(total)} 次调用`) +
    rankList(f.tools) + '</div>';
}

export function cardProgs(f) {
  const total = f.progs.reduce((a, b) => a + b[1], 0);
  return '<div class="agy-card s3">' +
    cardHead('term', '命令执行', `${f.progs.length} 个程序 · ${fn(total)} 次执行`) +
    rankList(f.progs) + '</div>';
}

export function cardModels(f) {
  const total = f.models.reduce((a, b) => a + b[1], 0);
  const tiersMap = f.modelTiers || {};
  const lastMap = f.modelLastAt || {};
  const buildTip = (name, count, lastTs, tierObj) => {
    const lines = [name, `${count} 次 · ${pctStr(count, total)}%`];
    if (tierObj) {
      const ts = sortEntries(tierObj).map(([k, v]) => `${k} ${v}`).join(' · ');
      if (ts) lines.push(`档位: ${ts}`);
    }
    const lu = fmtLastUsed(lastTs);
    if (lu) lines.push(`最后使用: ${lu}`);
    return lines.join('\n');
  };
  const segs = f.models.slice(0, 7).map((e, i) => ({
    name: e[0],
    value: e[1],
    color: col(i),
    label: `${e[1]} 次`,
    tip: buildTip(e[0], e[1], lastMap[e[0]], tiersMap[e[0]]),
  }));
  const restEntries = f.models.slice(7);
  const rest = restEntries.reduce((a, b) => a + b[1], 0);
  if (rest) {
    let restLast = 0;
    for (const e of restEntries) {
      const ts = lastMap[e[0]] || 0;
      if (ts > restLast) restLast = ts;
    }
    segs.push({
      name: '其他',
      value: rest,
      color: '#94a3b8',
      label: `${rest} 次`,
      tip: buildTip('其他', rest, restLast || null, null),
    });
  }
  return '<div class="agy-card s4">' +
    cardHead('cpu', '模型分布', `${f.models.length} 个模型`) +
    donutBlock(segs, { size: 112, sw: 12, cv: String(total), cl: '次调用' }) + '</div>';
}

export function cardFileTypes(fileTypesMap, filesTouched = 0) {
  const es = sortEntries(fileTypesMap);
  const segs = es.slice(0, 7).map((e, i) => ({ name: e[0], value: e[1], color: col(i + 2), label: `${e[1]} 个` }));
  const rest = es.slice(7).reduce((a, b) => a + b[1], 0);
  if (rest) segs.push({ name: '其他', value: rest, color: '#94a3b8', label: `${rest} 个` });
  const n = filesTouched || es.reduce((a, b) => a + b[1], 0);
  return '<div class="agy-card s4">' +
    cardHead('file', '文件类型', `共 ${n} 个文件`) +
    donutBlock(segs, { size: 112, sw: 12, cv: String(n), cl: '个文件' }) + '</div>';
}

export function cardHourly(hourlyMap) {
  const h = hourlyMap || {};
  const vals = [];
  for (let i = 0; i < 24; i++) vals.push(h[pad2(i)] || 0);
  const max = Math.max(...vals, 1);
  const peak = vals.indexOf(Math.max(...vals));
  const tot = vals.reduce((a, b) => a + b, 0);
  if (!tot) return '<div class="agy-card s4">' + cardHead('sun', '活跃时段') + '<div class="agy-empty">暂无数据</div></div>';
  return '<div class="agy-card s4">' +
    cardHead('sun', '活跃时段', `系统本地时区 · 高峰 <b>${pad2(peak)}:00</b>`) +
    '<div class="agy-hr">' + vals.map((v, i) =>
      `<div class="agy-hr-c${i === peak ? ' pk' : ''}" data-tip="${esc(`${pad2(i)}:00 – ${pad2(i)}:59\nToken ${fn(v)} · ${pctStr(v, tot)}%`)}">` +
      `<i style="height:${v ? Math.max(2, v / max * 100) : 0}%"></i></div>`
    ).join('') + '</div>' +
    '<div class="agy-hr-x">' +
      '<span style="grid-column:1">0</span>' +
      '<span style="grid-column:7">6</span>' +
      '<span style="grid-column:13">12</span>' +
      '<span style="grid-column:19">18</span>' +
      '<span style="grid-column:24">23</span>' +
    '</div>' +
  '</div>';
}

/* ==========================================================================
   Session Detail Cards (Context, Steps, Events, Files, Exec)
   ========================================================================== */
function ctxParts(sess) {
  const ctx = sess && sess.context;
  if (!ctx || !ctx.used) return null;
  const keys = CTX_ORDER.filter(k => ctx.parts && ctx.parts[k])
    .concat(Object.keys(ctx.parts || {}).filter(k => !CTX_ORDER.includes(k)));
  return keys.map(k => ({ name: k, value: ctx.parts[k].tokens || 0, color: CTX_COLORS[k] || '#94a3b8' }));
}

export function cardContext(sess, winSize = 1000000, opts = {}) {
  const parts = ctxParts(sess);
  const inlineWin = opts.inlineWinSelector
    ? `<select class="agy-win-inline" data-inline-win aria-label="上下文窗口">` +
      `<option value="200000"${winSize === 200000 ? ' selected' : ''}>200K</option>` +
      `<option value="1000000"${winSize === 1000000 ? ' selected' : ''}>1.0M</option>` +
      `<option value="2000000"${winSize === 2000000 ? ' selected' : ''}>2.0M</option></select>`
    : '';
  if (!parts) {
    return `<div class="agy-card s6">${cardHead('layers', '当前上下文', inlineWin)}<div class="agy-empty">暂无数据</div></div>`;
  }
  const used = sess.context.used;
  const pct = Math.min(100, used / winSize * 100);
  const sb = stackBlock(parts, used, pct);
  const reqs = sess.context.requests || sess.tokens?.requests || 0;
  return `<div class="agy-card s6 agy-dng" data-dng>` +
    cardHead('layers', '当前上下文', `<span>${reqs} 次请求</span>${inlineWin}`) +
    `<div class="agy-big"><div><span class="agy-big-v">${fn(used)}</span><span class="agy-big-u">/ ${fn(winSize)} tokens</span></div>` +
      `<div class="agy-big-p" style="color:${pct > 80 ? 'var(--c-bad)' : pct > 60 ? 'var(--c-warn)' : 'var(--c-accent)'}">${pct.toFixed(1)}%</div></div>` +
    sb.stack +
    `<div class="agy-leggrid" style="margin-top:10px">${sb.legend}</div>` +
    '<div class="agy-ft">当前上下文 = 会话累计至当前的完整上下文（含历史缓存与本轮输入）；分项按字符占比估算。</div>' +
  '</div>';
}

export function cardSteps(sess) {
  const rawList = (sess && sess.stepRecords) || [];
  const list = rawList.slice().reverse();
  const totalSteps = list.length;

  if (!totalSteps) {
    return '<div class="agy-card s12">' + cardHead('list', '按步查看') + '<div class="agy-empty">暂无步骤记录</div></div>';
  }

  const rows = list.map(r => {
    const stepStr = r.step != null ? `#${r.step}` : '—';
    const isCompact = r.type === 'CHECKPOINT' || r.model === 'Compact';
    const modelLabel = formatShortModel(r.modelFull || r.model, r.type);
    const modelFullLabel = isCompact ? 'Compact (CHECKPOINT)' : (r.modelFull || r.model || '未知模型');
    const modelCls = 'td-model' + (isCompact ? ' is-compact' : '');
    const speedStr = r.speed != null ? `${r.speed} t/s` : '—';
    const ttftStr = r.ttft != null ? `${r.ttft}s` : '—';
    const ctxK = (r.ctxT || 0) >= 1000 ? `${Math.round((r.ctxT || 0) / 1000)}k` : String(r.ctxT || 0);
    const ctxThinkOut = `${esc(ctxK)}<span class="agy-slash">/</span>${r.thT || 0}<span class="agy-slash">/</span>${r.outT || 0}`;
    const cacheStr = r.cachePct != null ? `${Number(r.cachePct).toFixed(1)}%` : '—';
    const isLowCache = r.cachePct != null && Number(r.cachePct) < 50;
    const cacheCls = 'td-cache' + (isLowCache ? ' bad' : '');
    const costStr = '$' + (r.cost != null ? Number(r.cost).toFixed(4) : '0.0000');

    const tipText = [
      `步序 ${stepStr}`,
      `模型: ${modelFullLabel}`,
      `速度: ${speedStr}${r.durSec != null ? ` (耗时 ${r.durSec}s)` : ''}`,
      `首字(TTFT): ${ttftStr}`,
      `上下文: ${fn(r.ctxT || 0)} (输入 ${fn(r.inT || 0)} + 缓存 ${fn(r.cacheT || 0)})`,
      `思考: ${fn(r.thT || 0)} tokens`,
      `正文: ${fn(r.outT || 0)} tokens`,
      `缓存命中: ${cacheStr}`,
      `单步费用: ${costStr}`,
    ].join('\n');

    return `<tr data-tip="${esc(tipText)}">` +
      `<td class="td-step">${esc(stepStr)}</td>` +
      `<td class="${modelCls}">${esc(modelLabel)}</td>` +
      `<td class="td-speed">${esc(speedStr)}</td>` +
      `<td class="td-ttft">${esc(ttftStr)}</td>` +
      `<td class="td-ctx">${ctxThinkOut}</td>` +
      `<td class="${cacheCls}">${esc(cacheStr)}</td>` +
      `<td class="td-cost">${esc(costStr)}</td>` +
    '</tr>';
  }).join('');

  return '<div class="agy-card s12 agy-steps-card">' +
    cardHead('list', '按步查看', `${totalSteps} 步 (最新在前)`) +
    '<div class="agy-steps-wrap agy-scroll">' +
      '<table class="agy-steps-tbl">' +
        '<thead><tr><th>步序</th><th>模型</th><th>速度</th><th class="th-ttft">首字</th><th>上下文/思考/正文</th><th>缓存</th><th>费用</th></tr></thead>' +
        `<tbody>${rows}</tbody>` +
      '</table>' +
    '</div>' +
    `<div class="agy-ft">共 ${totalSteps} 步 · 悬停查看单步输入/思考/生成详细构成</div>` +
  '</div>';
}

function localEventTime(at) {
  const d = new Date(at);
  return Number.isFinite(d.getTime()) ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '';
}

function prettyEventValue(value) {
  if (typeof value !== 'string') return JSON.stringify(value, null, 2);
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === 'string' ? parsed : JSON.stringify(parsed, null, 2);
  } catch {
    return value;
  }
}

function formatEventDetail(event, text) {
  if (event.type === 'TOOL_CALL_INPUT') {
    try {
      const args = JSON.parse(text);
      if (args && typeof args === 'object' && !Array.isArray(args)) {
        return Object.entries(args).map(([key, value]) => {
          const codeLike = typeof value === 'string' && /(content|replacement|targetcontent|code|script|commandline|patch|diff|old_string|new_string)/i.test(key);
          const body = codeLike
            ? `<pre class="agy-ce-code agy-mono">${esc(value)}</pre>`
            : `<pre class="agy-ce-json agy-mono">${esc(prettyEventValue(value))}</pre>`;
          return `<div class="agy-ce-arg"><div class="agy-ce-arg-k">${esc(key)}</div>${body}</div>`;
        }).join('');
      }
      return `<pre class="agy-ce-json agy-mono">${esc(JSON.stringify(args, null, 2))}</pre>`;
    } catch { /* fall through */ }
  }
  return `<pre class="agy-ce-json agy-mono">${esc(prettyEventValue(text))}</pre>`;
}

export function cardContextEvents(sess, state = {}) {
  const list = (sess && sess.contextEvents) || [];
  const evType = state.eventType || 'all';
  const evQuery = state.eventQuery || '';
  const evExpanded = state.eventExpanded || '';
  const names = {
    SYSTEM_MESSAGE: '系统消息',
    GENERIC: '工具输出',
    TOOL_CALL_OUTPUT: '工具输出',
    TOOL_CALL_INPUT: '工具输入',
    PLANNER_RESPONSE: '模型响应',
    USER_INPUT: '用户输入',
    ERROR_MESSAGE: '错误消息',
    CHECKPOINT: '检查点',
    TRUNCATED: '上下文截断',
  };
  const colors = {
    SYSTEM_MESSAGE: '#8b5cf6',
    GENERIC: '#0891b2',
    TOOL_CALL_OUTPUT: '#0891b2',
    TOOL_CALL_INPUT: '#b45309',
    PLANNER_RESPONSE: '#2563eb',
    USER_INPUT: '#059669',
    ERROR_MESSAGE: '#dc2626',
    CHECKPOINT: '#64748b',
  };
  const matchEventType = (e, type) => {
    if (type === 'all') return true;
    if (type === 'other') return !names[e.type];
    if (type === 'GENERIC') return e.type === 'GENERIC' || e.type === 'TOOL_CALL_OUTPUT';
    return e.type === type;
  };
  const count = type => list.filter(e => matchEventType(e, type)).length;
  const options = [
    ['all', '全部事件'], ['TOOL_CALL_INPUT', '工具输入'], ['GENERIC', '工具输出'],
    ['PLANNER_RESPONSE', '模型响应'], ['SYSTEM_MESSAGE', '系统消息'],
    ['USER_INPUT', '用户输入'], ['ERROR_MESSAGE', '错误消息'],
    ['CHECKPOINT', '检查点'], ['other', '其他类型'],
  ];
  const query = evQuery.trim().toLocaleLowerCase();
  const matches = list.map((e, i) => ({ ...e, _key: 'ce' + i })).filter(e => {
    if (!matchEventType(e, evType)) return false;
    if (!query) return true;
    return [e.type, e.tool, e.status, e.text, ...(e.fields || [])].join(' ').toLocaleLowerCase().includes(query);
  });
  const shown = matches.slice(-100).reverse();
  const rows = shown.map(e => {
    const color = colors[e.type] || '#94a3b8';
    const text = String(e.text || (e.fields || []).join(', ') || e.status || '').trim();
    const preview = (e.tool ? `${e.tool} · ` : '') + (text.replace(/\s+/g, ' ').slice(0, 180) || '（无文本内容）');
    const open = evExpanded === e._key;
    const key = `<button type="button" class="agy-ev-row agy-ce-row" data-ce-row="${e._key}" aria-expanded="${open}">` +
      `<span style="color:${color}">●</span>` +
      `<span class="agy-ev-nm" style="color:${color}">${esc(names[e.type] || e.type)}</span>` +
      `<span class="agy-ev-d agy-mono">${esc(preview)}</span>` +
      `<span class="agy-ev-w">step ${e.step == null ? '-' : e.step}</span>` +
      `<span class="agy-ev-w">${esc(localEventTime(e.at))}</span></button>`;
    return key + (open
      ? `<div class="agy-ce-detail">${text ? formatEventDetail(e, text) : '（无文本内容）'}</div>` +
        (e.truncated ? '<div class="agy-fa-missing">内容过长，已截取前 6000 字符</div>' : '')
      : '');
  }).join('');
  const shownText = matches.length > 100 ? '（显示最新 100 条）' : '';

  const totalEv = sess && sess.contextEventCount != null ? sess.contextEventCount : list.length;
  const evBadge = totalEv > list.length ? `最近 ${list.length} / 共 ${totalEv} 条` : `${totalEv} 条`;
  return '<div class="agy-card s6" data-context-event-card>' +
    cardHead('cut', '上下文事件', evBadge) +
    '<div class="agy-ce-controls"><select data-ce-type aria-label="事件类型筛选">' +
      options.map(([v, label]) =>
        `<option value="${v}"${evType === v ? ' selected' : ''}>${label} ${v === 'all' ? list.length : count(v)}</option>`
      ).join('') +
    `</select><input type="search" data-ce-query value="${esc(evQuery)}" placeholder="搜索工具输入输出、模型响应、系统消息…" aria-label="搜索上下文事件"></div>` +
    (list.length
      ? `<div class="agy-list agy-scroll" data-ce-list>${rows || '<div class="agy-empty">没有匹配的上下文事件</div>'}</div>` +
        `<div class="agy-ft">匹配 ${matches.length} 条${shownText} · 点击事件可查看完整内容</div>`
      : '<div class="agy-empty">本次会话没有可查询的 transcript 事件</div>') +
  '</div>';
}

/* ── File Activity: Language Badges + Code Diff + Markdown Preview ── */
function langOf(p) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(p);
  const ext = m ? m[1].toLowerCase() : '';
  const MAP = {
    ts: ['TS', '#3178c6'], tsx: ['TSX', '#3178c6'], js: ['JS', '#d4b106'], jsx: ['JSX', '#d4b106'], mjs: ['JS', '#d4b106'],
    py: ['PY', '#3776ab'], go: ['GO', '#00add8'], rs: ['RS', '#c4703c'], java: ['JV', '#b07219'], kt: ['KT', '#A97BFF'],
    c: ['C', '#555'], h: ['H', '#555'], cpp: ['C++', '#f34b7d'], hpp: ['C++', '#f34b7d'], cc: ['C++', '#f34b7d'],
    cs: ['C#', '#178600'], php: ['PHP', '#4F5D95'], rb: ['RB', '#701516'], html: ['HT', '#e34c26'], css: ['CSS', '#563d7c'],
    scss: ['SC', '#c6538c'], vue: ['VUE', '#41b883'], json: ['{}', '#a08a00'], yaml: ['YML', '#cb171e'], yml: ['YML', '#cb171e'],
    toml: ['TML', '#9c4221'], md: ['MD', '#083fa1'], sql: ['SQL', '#e38c00'], sh: ['SH', '#4c9a2a'], ps1: ['PS', '#2b6cb0'],
  };
  return MAP[ext] || ['?', '#94a3b8'];
}

function fileDiffSnippet(lines, missingBytes) {
  if (missingBytes != null) return { lines: lines || [], missingBytes };
  let source = (lines || []).join('\n');
  const marker = /(?:^|\n)<truncated (\d+) bytes>[ \t]*$/.exec(source);
  if (marker) source = source.slice(0, marker.index);
  return { lines: source ? source.replace(/\r\n?/g, '\n').split('\n') : [], missingBytes: marker ? Number(marker[1]) : 0 };
}

function fileMarkdownInline(line) {
  let html = '';
  let pos = 0;
  for (const m of line.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*|!\[([^\]]*)\]\([^)]+\)|\[([^\]]+)\]\([^)]+\)/g)) {
    html += esc(line.slice(pos, m.index));
    html += m[1] != null ? `<code>${esc(m[1])}</code>`
      : m[2] != null ? `<strong>${esc(m[2])}</strong>` : esc(m[3] ?? m[4]);
    pos = m.index + m[0].length;
  }
  return html + esc(line.slice(pos));
}

function renderFileMarkdown(lines) {
  const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(s => s.trim().replace(/\\\|/g, '|'));
  const divider = line => Boolean(line && line.includes('|') && cells(line).every(s => /^:?-{3,}:?$/.test(s)));
  const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
  const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const list = /^\s*([-+*]|\d+[.)])\s+(.+)$/;
  const quote = /^ {0,3}>\s?/;
  const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
  let html = '';
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line.trim()) continue;
    const code = fence.exec(line);
    const head = heading.exec(line);
    const item = list.exec(line);
    if (code) {
      const end = new RegExp(`^ {0,3}${code[1][0]}{${code[1].length},}\\s*$`);
      const body = [];
      while (i < lines.length && !end.test(lines[i])) body.push(lines[i++]);
      if (i < lines.length) i++;
      html += `<pre class="agy-fa-code">${esc(body.join('\n'))}</pre>`;
    } else if (head) {
      const tag = 'h' + head[1].length;
      html += `<${tag}>${fileMarkdownInline(head[2])}</${tag}>`;
    } else if (rule.test(line)) {
      html += '<hr>';
    } else if (line.includes('|') && divider(lines[i]) && cells(line).length === cells(lines[i]).length) {
      const header = cells(line);
      i++;
      const row = (values, tag) => `<tr>${values.map(s => `<${tag}>${fileMarkdownInline(s)}</${tag}>`).join('')}</tr>`;
      html += `<div class="agy-fa-md-table"><table><thead>${row(header, 'th')}</thead><tbody>`;
      while (i < lines.length && lines[i].includes('|') && cells(lines[i]).length === header.length) html += row(cells(lines[i++]), 'td');
      html += '</tbody></table></div>';
    } else if (item) {
      const tag = /^\d/.test(item[1]) ? 'ol' : 'ul';
      html += `<${tag}><li>${fileMarkdownInline(item[2])}</li>`;
      let next;
      while (i < lines.length && (next = list.exec(lines[i])) && /^\d/.test(next[1]) === (tag === 'ol')) {
        html += `<li>${fileMarkdownInline(next[2])}</li>`;
        i++;
      }
      html += `</${tag}>`;
    } else if (quote.test(line)) {
      const quoted = [line.replace(quote, '')];
      while (i < lines.length && quote.test(lines[i])) quoted.push(lines[i++].replace(quote, ''));
      html += `<blockquote>${quoted.map(fileMarkdownInline).join('<br>')}</blockquote>`;
    } else {
      html += `<p>${fileMarkdownInline(line)}</p>`;
    }
  }
  return html;
}

function renderFileDiffLines(snippet, kind, markdown) {
  const sign = kind === 'del' ? '−' : '+';
  const { lines, missingBytes } = snippet;
  let body = '';
  if (lines.length) {
    body = markdown
      ? `<div class="agy-fa-md agy-fa-${kind}" data-notr><div class="agy-fa-md-sign">${sign}</div><div class="agy-fa-md-body">${renderFileMarkdown(lines)}</div></div>`
      : `<div class="agy-fa-diff" data-notr>${lines.map(line => `<div class="agy-fa-line agy-fa-${kind}"><span class="agy-fa-sign">${sign}</span><code class="agy-fa-code">${esc(line || ' ')}</code></div>`).join('')}</div>`;
  }
  if (missingBytes) body += `<div class="agy-fa-missing">${sign} · 原始日志已截断，缺少 ${esc(missingBytes.toLocaleString())} 字节</div>`;
  return body;
}

export function cardFileActivity(sess, opts = {}) {
  const ops = (sess && sess.fileOps) || [];
  if (!ops.length) return '<div class="agy-card s12">' + cardHead('file', '文件活动') + '<div class="agy-empty">暂无文件操作</div></div>';
  const agg = {};
  for (const o of ops) {
    const a = agg[o.path] || (agg[o.path] = { write: 0, edit: 0, read: 0, chars: 0, rawPath: o.rawPath || o.path });
    a[o.op] = (a[o.op] || 0) + 1;
    a.chars += o.chars || 0;
    if (o.rawPath) a.rawPath = o.rawPath;
  }
  const es = Object.entries(agg).sort((a, b) =>
    (b[1].write * 3 + b[1].edit * 2 + b[1].read) - (a[1].write * 3 + a[1].edit * 2 + a[1].read)
  );
  const countOp = op => ops.filter(o => o.op === op).length;
  const rows = es.slice(0, 30).map(([p, v]) => {
    const segs = String(p).split(/[\\/]/);
    const dir = segs.length > 1 ? segs[segs.length - 2] : '';
    const nm = segs[segs.length - 1] || p;
    const lang = langOf(p);
    const changes = ((sess && sess.fileChanges) || []).filter(op => op.path === p);
    const markdown = /\.(?:md|markdown|mdx)$/i.test(p);
    const changedLines = changes.slice(-10).map(op => {
      const diff = op.changes || {};
      const removed = Array.isArray(diff.removed) ? diff.removed : [];
      const added = Array.isArray(diff.added) ? diff.added : [];
      const lineRows = renderFileDiffLines(fileDiffSnippet(removed, diff.removedMissingBytes), 'del', markdown) +
        renderFileDiffLines(fileDiffSnippet(added, diff.addedMissingBytes), 'add', markdown);
      const opName = op.op === 'write' ? '写入' : '修改';
      const step = op.step == null ? '—' : op.step;
      const lineLabel = op.lineStart ? ` · 第 ${op.lineStart} 行起` : '';
      const time = op.at ? new Date(op.at).toLocaleString() : '';
      const omitted = (diff.removedTruncated || diff.addedTruncated) ? '<div class="agy-fa-missing">（变更内容过长，仅显示前 120 行）</div>' : '';
      return `<div class="agy-fa-op"><div class="agy-fa-op-h"><span>${opName}</span><span>步骤 ${step}${lineLabel}</span><span>${esc(time)}</span></div>` +
        (lineRows || '<div class="agy-fa-missing">工具记录中没有修改前后的文本片段</div>') + omitted + '</div>';
    });
    const changeDetail = changedLines.length
      ? changedLines.join('') + (changes.length > 10 ? '<div class="agy-fa-missing">仅显示最近 10 次修改</div>' : '')
      : '<div class="agy-fa-missing">本次会话只记录了文件读取，没有可展示的增删行</div>';
    const previewBtn = opts.enablePreview && v.rawPath
      ? `<button type="button" class="agy-fa-open" data-preview-file="${esc(v.rawPath)}" title="预览文件">预览</button>`
      : '';
    return `<details class="agy-fa-item"><summary class="agy-fa-row" data-tip="${esc(`${p}\n写 ${v.write} · 改 ${v.edit} · 读 ${v.read}${v.chars ? `\n${v.chars} 字符` : ''}`)}">` +
      '<span class="agy-fa-toggle">›</span>' +
      `<span class="agy-fa-lang" style="background:${lang[1]}1f;color:${lang[1]}">${esc(lang[0])}</span>` +
      `<span class="agy-fa-path"><span class="agy-fa-dir">${esc(dir)}</span><span class="agy-fa-nm">${esc(nm)}</span></span>` +
      '<span class="agy-fa-bs">' +
        (v.write ? `<span class="agy-fa-b w">写 ${v.write}</span>` : '') +
        (v.edit ? `<span class="agy-fa-b e">改 ${v.edit}</span>` : '') +
        (v.read ? `<span class="agy-fa-b r">读 ${v.read}</span>` : '') +
      '</span>' +
      previewBtn +
      `<span class="agy-fa-ch">${v.chars ? (v.chars >= 1000 ? `${(v.chars / 1000).toFixed(1)}k` : v.chars) : ''}</span></summary>` +
      `<div class="agy-fa-detail">${changeDetail}</div></details>`;
  }).join('');

  return '<div class="agy-card s12">' +
    cardHead('file', '文件活动', `${es.length} 个文件 <span class="agy-fa-b w">写 ${countOp('write')}</span><span class="agy-fa-b e">改 ${countOp('edit')}</span><span class="agy-fa-b r">读 ${countOp('read')}</span>`) +
    `<div class="agy-list agy-scroll agy-fa-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:2px 16px;max-height:360px">${rows}</div></div>`;
}

export function cardExec(execRecords = [], execSummary = {}, execFilter = 'all', execExpanded = {}) {
  const base = execRecords || [];
  let list = base.slice();
  const failed = list.filter(r => r.failed).length;
  const slow = list.filter(r => (r.durSec || 0) >= 10).length;
  const bg = list.filter(r => r.bg).length;
  const totalSec = list.reduce((a, r) => a + (r.durSec || 0), 0);
  const all = list.length;

  if (execFilter === 'failed') list = list.filter(r => r.failed);
  else if (execFilter === 'bg') list = list.filter(r => r.bg);
  else if (execFilter === 'slow') list = list.filter(r => (r.durSec || 0) >= 10).sort((a, b) => (b.durSec || 0) - (a.durSec || 0));

  const slowest = base.slice().sort((a, b) => (b.durSec || 0) - (a.durSec || 0))[0];
  const fm = {};
  for (const r of base) if (r.failed) fm[r.prog || '工具'] = (fm[r.prog || '工具'] || 0) + 1;
  const failProg = sortEntries(fm)[0];
  const ddur = v => (typeof v === 'number' && v > 0 ? (v >= 60 ? `${Math.floor(v / 60)}m${Math.round(v % 60)}s` : `${v}s`) : '—');

  const rows = list.slice(0, 100).map((r, idx) => {
    const ico = r.failed ? '✕' : (r.exitCode === 0 ? '✓' : (r.tool ? '▸' : '?'));
    const cls = r.failed ? 'fail' : (r.exitCode === 0 ? 'ok' : 'run');
    const txt = String(r.text || r.command || '').trim();
    const key = `c${r.step || 0}_${r.at || ''}_${idx}`;
    const open = Boolean(execExpanded[key]);
    let h = `<div class="agy-cmd-row ${cls}${open ? ' open' : ''}" data-cmd="${esc(key)}">` +
      `<span class="agy-cmd-ico">${ico}</span>` +
      `<span class="agy-cmd-prog">${esc(r.prog || '工具')}</span>` +
      `<span class="agy-cmd-txt agy-mono" title="${esc(txt.slice(0, 400))}">${esc(txt.slice(0, 160))}</span>` +
      (r.bg ? '<span class="agy-cmd-tag">后台</span>' : '') +
      (r.lineCount ? `<span class="agy-cmd-meta">${r.lineCount} 行</span>` : '') +
      `<span class="agy-cmd-meta" style="min-width:40px;text-align:right">${ddur(r.durSec)}</span>` +
      `<span class="agy-cmd-meta" style="min-width:70px;text-align:right">${esc(r.at ? String(r.at).slice(5, 16).replace('T', ' ') : '')}</span>` +
    '</div>';
    if (open) {
      h += `<div class="agy-cmd-detail"><div class="agy-cmd-dh"><span>命令 · ${esc(r.session || '')}</span><span>${r.lineCount || 0} 行</span></div>` +
        `<pre class="agy-cmd-pre agy-cmd-command agy-mono">${esc(txt)}</pre>` +
        (r.output ? `<div class="agy-cmd-dh"><span>结果</span><span>${ddur(r.durSec)}${r.exitCode != null ? ` · 退出码 ${r.exitCode}` : ''}</span></div>` +
          `<pre class="agy-cmd-pre agy-mono">${esc(String(r.output).slice(0, 1500))}</pre>` : '') +
      '</div>';
    }
    return h;
  }).join('');

  return '<div class="agy-card s12" data-execcard>' +
    cardHead('term', '命令执行明细',
      '<div class="agy-seg sm">' + [['all', `全部 ${all}`], ['failed', `失败 ${failed}`], ['slow', `慢 ${slow}`], ['bg', `后台 ${bg}`]].map(x =>
        `<button type="button" data-ef="${x[0]}" class="${execFilter === x[0] ? 'on' : ''}">${x[1]}</button>`
      ).join('') + '</div>') +
    '<div class="agy-csum">' +
      `<div><b>${all}</b><span>运行记录</span></div>` +
      `<div><b>${dur(totalSec || execSummary.totalSeconds || 0)}</b><span>合计耗时</span></div>` +
      `<div><b class="bad">${failed}</b><span>失败${all ? ` · 成功率 ${((all - failed) / all * 100).toFixed(1)}%` : ''}</span></div>` +
      `<div><b class="ok">${bg}</b><span>后台运行</span></div>` +
    '</div>' +
    ((slowest && slowest.durSec) || failProg ? '<div class="agy-cn">' +
      (slowest && slowest.durSec ? `<div class="agy-cn-r"><span class="agy-cn-k">最慢</span><span class="agy-cn-v agy-mono">${esc(String(slowest.text || slowest.command || '').slice(0, 120))}</span><span class="agy-cn-n">${ddur(slowest.durSec)}</span></div>` : '') +
      (failProg ? `<div class="agy-cn-r"><span class="agy-cn-k bad">失败最多</span><span class="agy-cn-v">${esc(failProg[0])}</span><span class="agy-cn-n bad">×${failProg[1]}</span></div>` : '') +
    '</div>' : '') +
    `<div class="agy-cmd-list agy-scroll">${rows || '<div class="agy-empty">没有匹配的命令</div>'}</div>` +
    `<div class="agy-ft">${list.length} 条${list.length > 100 ? '（显示前 100）' : ''} · 点击行展开命令与输出 · 路径已脱敏</div>` +
  '</div>';
}

/* ==========================================================================
   Session Card Grid (76px interactive mini-donut per card!)
   ========================================================================== */
export function cardSessionsShell(sq = '', sscope = 'main', ssort = 'recent') {
  return '<div class="agy-card s12" data-sesscard>' +
    cardHead('msg', '会话', '<span data-scount></span>') +
    '<div class="agy-stool">' +
      `<label class="agy-search">${icon('search')}<input data-sq placeholder="搜索标题 / 工作区 / 会话 ID / 模型…" value="${esc(sq)}"></label>` +
      '<select class="agy-sel" data-sscope>' +
        [['main', '主会话（子 Agent 折叠）'], ['all', '全部会话（含子 Agent）'], ['sub', '仅子 Agent']].map(x =>
          `<option value="${x[0]}"${sscope === x[0] ? ' selected' : ''}>${x[1]}</option>`
        ).join('') +
      '</select>' +
      '<div class="agy-seg" data-ssortseg>' +
        [['recent', '最近更新'], ['tokens', 'Token 总用量'], ['cost', '预估费用'], ['ctx', '当前上下文']].map(x =>
          `<button type="button" data-ssort="${x[0]}" class="${ssort === x[0] ? 'on' : ''}">${x[1]}</button>`
        ).join('') +
      '</div>' +
    '</div>' +
    '<div class="agy-chips" data-schips></div>' +
    '<div class="agy-sgrid" data-sgrid></div>' +
  '</div>';
}

function sessCardHtml(s, curId, kids) {
  const tk = s.tokens || {};
  const isCur = curId && String(s.id).toLowerCase() === String(curId).toLowerCase();
  const cacheRate = (tk.input + tk.cache) > 0 ? tk.cache / (tk.input + tk.cache) * 100 : 0;
  const ts = sessTime(s);
  const ws = workspacesOf(s).map(wsName).filter(Boolean);
  const topModel = sortEntries(s.models)[0];
  const eng = ENGINE_META[s.engine] || ENGINE_META.antigravity;
  const segs = [
    { name: '缓存读取', value: tk.cache || 0, color: '#06b6d4' },
    { name: '输入', value: tk.input || 0, color: '#3b82f6' },
    { name: '输出', value: tk.output || 0, color: '#8b5cf6' },
  ].filter(x => x.value > 0);
  const kidTok = kids.reduce((a, k) => a + ((k.tokens && k.tokens.total) || 0), 0);
  const dn = segs.length
    ? `<div class="agy-dng" data-dng>${donutSvg(segs, { size: 76, sw: 8, cv: fn(tk.total), cl: `${cacheRate.toFixed(1)}%` })}</div>`
    : '<div class="agy-dn" style="width:76px;height:76px;display:flex;align-items:center;justify-content:center;color:var(--c-dim);font-size:10px">无 token</div>';

  return `<div class="agy-sc${isCur ? ' cur' : ''}" data-open-sess="${esc(s.id)}" data-open-eng="${esc(s.engine || 'antigravity')}">` +
    `<div class="agy-sc-h"><div class="agy-sc-t" title="${esc(sessName(s))}">${isCur ? '<span class="live"></span>' : ''}${esc(sessName(s))}</div>` +
      `<div class="agy-sc-w"><b>${esc(relTime(ts))}</b>${Number.isFinite(ts) ? localDkey(ts) : ''}</div></div>` +
    '<div class="agy-tags">' +
      `<span class="agy-tag eng agy-eng-${esc(s.engine || 'antigravity')}" data-notr>${esc(eng.label)}</span>` +
      (isCur ? '<span class="agy-tag blue">当前</span>' : '') +
      ws.slice(0, 2).map(w => `<span class="agy-tag agy-mono" data-notr>${esc(w)}</span>`).join('') +
      (s.isSubagent ? '<span class="agy-tag vio">子 Agent</span>' : '') +
      (kids.length ? `<span class="agy-tag vio" data-tip="${esc(`子 Agent ×${kids.length}\n合计 Token ${fn(kidTok)}`)}">子 Agent ×${kids.length}</span>` : '') +
      (!ws.length && !isCur && !s.isSubagent && !kids.length ? '<span class="agy-tag">未分组</span>' : '') +
    '</div>' +
    `<div class="agy-sc-m">${dn}<div class="agy-sc-kv">` +
      `<span>轮次</span><b>${tk.requests || 0} 轮 · ${s.steps || 0} 步</b>` +
      `<span>Token 总用量</span><b>${fn(tk.total)}</b>` +
      `<span>预估费用</span><b>${tk.costUSD ? usd(tk.costUSD) : '—'}</b>` +
      `<span>上下文</span><b>${s.context && s.context.used ? fn(s.context.used) : '—'}</b>` +
    '</div></div>' +
    `<div class="agy-sc-f"><span class="k">${esc(s.shortId)}</span>·<span>工具 ${s.toolTotal || sumVals(s.toolCalls)}</span>·<span>${dur(s.activeSeconds || 0)}</span>` +
      (topModel ? `·<span style="overflow:hidden;text-overflow:ellipsis" data-notr>${esc(topModel[0])}</span>` : '') +
    '</div>' +
  '</div>';
}

export function renderSessionsInto(host, f, state = {}) {
  if (!host) return;
  const all = f.sessions || [];
  const sscope = state.sscope || 'main';
  const sws = state.sws || '';
  const sq = state.sq || '';
  const ssort = state.ssort || 'recent';
  const slimit = state.slimit || 24;
  const curId = state.curId || '';

  const kids = {};
  for (const s of all) if (s.isSubagent && s.parent) (kids[s.parent] = kids[s.parent] || []).push(s);
  const ids = new Set(all.map(s => s.id));

  let list = all.filter(s => {
    if (sscope === 'sub') return s.isSubagent;
    if (sscope === 'main') return !s.isSubagent || !ids.has(s.parent);
    return true;
  });

  const wsCount = {};
  let ungrouped = 0;
  for (const s of list) {
    const w = workspacesOf(s).map(wsName).filter(Boolean);
    if (!w.length) ungrouped++;
    for (const x of new Set(w)) wsCount[x] = (wsCount[x] || 0) + 1;
  }
  const chips = [['', '全部', list.length]].concat(sortEntries(wsCount).map(([k, v]) => [k, k, v]));
  if (ungrouped) chips.push(['__none__', '未分组', ungrouped]);
  const chipsEl = host.querySelector('[data-schips]');
  if (chipsEl) {
    chipsEl.innerHTML = chips.map(c =>
      `<button type="button" class="agy-chip${sws === c[0] ? ' on' : ''}" data-sws="${esc(c[0])}">${c[0] && c[0] !== '__none__' ? `<span data-notr>${esc(c[1])}</span>` : esc(c[1])} <em>${c[2]}</em></button>`
    ).join('');
  }

  if (sws) {
    list = list.filter(s => {
      const w = workspacesOf(s).map(wsName).filter(Boolean);
      return sws === '__none__' ? !w.length : w.includes(sws);
    });
  }
  const q = sq.trim().toLowerCase();
  if (q) {
    list = list.filter(s => [s.title, s.id, s.engine, workspacesOf(s).join(' '), Object.keys(s.models || {}).join(' ')].join(' ').toLowerCase().includes(q));
  }
  const tok = s => (s.tokens && s.tokens.total) || 0;
  const sorters = {
    recent: (a, b) => (sessTime(b) || 0) - (sessTime(a) || 0),
    tokens: (a, b) => tok(b) - tok(a),
    cost: (a, b) => ((b.tokens && b.tokens.costUSD) || 0) - ((a.tokens && a.tokens.costUSD) || 0),
    ctx: (a, b) => ((b.context && b.context.used) || 0) - ((a.context && a.context.used) || 0),
  };
  list.sort(sorters[ssort] || sorters.recent);

  const countEl = host.querySelector('[data-scount]');
  if (countEl) countEl.innerHTML = `<b>${list.length}</b> / ${all.length}`;
  const shown = list.slice(0, slimit);
  const grid = host.querySelector('[data-sgrid]');
  if (!grid) return;
  if (!shown.length) {
    grid.innerHTML = '<div class="agy-empty" style="grid-column:1/-1">没有匹配的会话</div>';
    return;
  }
  grid.innerHTML = shown.map(s => sessCardHtml(s, curId, sscope === 'main' ? (kids[s.id] || []) : [])).join('') +
    (list.length > slimit ? `<button type="button" class="agy-more" data-smore style="grid-column:1/-1">显示更多（还有 ${list.length - slimit} 个）</button>` : '');
}

/* ==========================================================================
   Sidebar Body & Home Widget & Settings Popover HTML
   ========================================================================== */
export function buildSessionDetailBodyHtml(sess, state = {}) {
  const winSize = state.winSize || 1000000;
  const tk = sess.tokens || {};
  const cacheRate = (tk.input + tk.cache) > 0 ? tk.cache / (tk.input + tk.cache) * 100 : 0;
  const speed = (sess.activeSeconds || 0) > 0 ? (tk.output || 0) / sess.activeSeconds : 0;

  const k = (label, val, sub, tipText, acc) =>
    `<div class="agy-k" data-tip="${esc(tipText)}"><div class="agy-k-l">${label}</div>` +
    `<div class="agy-k-v${acc ? ' acc' : ''}">${val}</div><div class="agy-k-d">${sub}</div></div>`;

  const kpis = '<div class="s12" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:11px">' +
    k('Token 消耗', fn(tk.total), `轮次 ${tk.requests || 0} · 步数 ${sess.steps || 0}`, `Token 消耗\n输入 ${fn(tk.input)}\n输出 ${fn(tk.output)}\n缓存读取 ${fn(tk.cache)}`, true) +
    k('预估费用', usd(tk.costUSD), '公开单价估算', `预估费用\n平均每轮 ${usd(tk.requests ? tk.costUSD / tk.requests : 0)}`) +
    k('缓存命中', `${cacheRate.toFixed(1)}%`, `缓存读取 ${fn(tk.cache)}`, `缓存命中率\n缓存读取 ${fn(tk.cache)}\n未缓存输入 ${fn(tk.input)}`) +
    k('活跃时长', dur(sess.activeSeconds || 0), `输出 ${speed.toFixed(1)} tok/s`, `活跃时长\n输出速度 ${speed.toFixed(1)} tok/s`) +
  '</div>';

  const sessFilter = {
    all: { fileTypes: sess.fileTypes || {}, hourly: sess.hourly || {}, totals: { filesTouched: Object.values(sess.fileTypes || {}).reduce((a, b) => a + b, 0) } },
    tot: { activeSeconds: sess.activeSeconds || 0, output: tk.output || 0 },
    timeCats: sess.timeCats || {},
    models: sortEntries(sess.models),
    modelTiers: {},
    modelLastAt: sess.modelLastAt || {},
  };

  return kpis +
    cardContext(sess, winSize) +
    cardTime(sessFilter) +
    cardSteps(sess) +
    cardContextEvents(sess, state) +
    '<div class="s6" style="display:flex;flex-direction:column;gap:12px">' +
      cardModels(sessFilter).replace('s4', 's12') +
      cardHourly(sess.hourly || {}).replace('s4', 's12') +
    '</div>' +
    cardFileActivity(sess, { enablePreview: Boolean(state.enablePreview) }) +
    cardExec(sess.execRecords || [], {}, state.execFilter || 'all', state.execExpanded || {});
}

export function sideBodyHtml(sess, overview, state = {}) {
  const winSize = state.winSize || 1000000;
  const f = filterOverviewData(overview, 'all');

  if (!sess) {
    if (state.inConversation) {
      const head = '<div class="agy-sd-head"><div class="agy-sd-head-m">' +
        '<div class="agy-sd-ht">当前会话上下文</div>' +
        '<div class="agy-sd-hm">等待本轮日志写入后自动更新</div></div>' +
        `<div class="agy-sd-acts"><button type="button" class="agy-sd-btn" data-sd-refresh title="刷新">${icon('refresh')}</button>` +
        `<button type="button" class="agy-sd-btn" data-sd-open title="打开上下文总览">${icon('chart')}总览</button></div></div>`;
      return head + '<div class="agy-card"><div class="agy-empty" style="padding:26px 12px">会话刚开始执行，正在等待模型写入第一条统计记录…</div></div>';
    }
    const t = f.tot;
    const cacheRate = (t.input + t.cache) > 0 ? t.cache / (t.input + t.cache) * 100 : 0;
    const k = (v, l, d2, tipText, acc) => `<div class="agy-sd-k" data-tip="${esc(tipText)}">` +
      `<div class="agy-sd-kv${acc ? ' acc' : ''}">${v}</div><div class="agy-sd-kl">${l}</div><div class="agy-sd-kd">${d2}</div></div>`;
    const head = '<div class="agy-sd-head"><div class="agy-sd-head-m">' +
      '<div class="agy-sd-ht">上下文总览</div>' +
      `<div class="agy-sd-hm">${t.sessions || 0} 个会话 · ${fn(t.tokens || 0)} tokens</div></div>` +
      `<div class="agy-sd-acts"><button type="button" class="agy-sd-btn" data-sd-refresh title="刷新">${icon('refresh')}</button>` +
      `<button type="button" class="agy-sd-btn" data-sd-open title="打开上下文总览">${icon('chart')}总览</button></div></div>`;
    const kpis = '<div class="agy-sd-kpis">' +
      k(fn(t.tokens), 'Token 消耗', `${t.requests || 0} 轮次`, `Token 消耗\n输入 ${fn(t.input)}\n输出 ${fn(t.output)}`, true) +
      k(usd(t.cost), '预估费用', '公开单价估算', `预估费用\n平均每轮 ${usd(t.requests ? t.cost / t.requests : 0)}`) +
      k(`${cacheRate.toFixed(1)}%`, '缓存命中', `${fn(t.cache)} 读取`, `缓存命中率\n缓存读取 ${fn(t.cache)}\n未缓存输入 ${fn(t.input)}`) +
      k(dur(t.activeSeconds || 0), '活跃时长', `${t.sessions || 0} 个会话`, `活跃时长\n共 ${t.sessions || 0} 个会话`) +
    '</div>';
    return head + kpis + cardHeat(f, state.heatMetric || 'tokens') + cardModels(f) + cardHourly(overview?.hourly || {});
  }

  const tk = sess.tokens || {};
  const cacheRate = (tk.input + tk.cache) > 0 ? tk.cache / (tk.input + tk.cache) * 100 : 0;
  const speed = (sess.activeSeconds || 0) > 0 ? (tk.output || 0) / sess.activeSeconds : 0;
  const eng = ENGINE_META[sess.engine] || ENGINE_META.antigravity;

  const head = '<div class="agy-sd-head"><div class="agy-sd-head-m">' +
    `<div class="agy-sd-hm" style="margin-top:0"><span class="agy-tag eng agy-eng-${esc(sess.engine || 'antigravity')}" style="margin-right:5px" data-notr>${esc(eng.label)}</span>${esc(sess.shortId)} · ${sess.steps || 0} 步${sess.isSubagent ? ' · 子 Agent' : ''} · ${esc(relTime(sessTime(sess)))}</div></div>` +
    `<div class="agy-sd-acts"><button type="button" class="agy-sd-btn" data-sd-refresh title="刷新">${icon('refresh')}</button>` +
    `<button type="button" class="agy-sd-btn" data-sd-open title="打开上下文总览">${icon('chart')}总览</button></div></div>`;

  const k = (v, l, d2, tipText, acc) => `<div class="agy-sd-k" data-tip="${esc(tipText)}">` +
    `<div class="agy-sd-kv${acc ? ' acc' : ''}">${v}</div><div class="agy-sd-kl">${l}</div><div class="agy-sd-kd">${d2}</div></div>`;
  const kpis = '<div class="agy-sd-kpis">' +
    k(fn(tk.total), 'Token 消耗', `${tk.requests || 0} 轮次`, `Token 消耗\n输入 ${fn(tk.input)}\n输出 ${fn(tk.output)}`, true) +
    k(usd(tk.costUSD), '预估费用', '公开单价估算', `预估费用\n平均每轮 ${usd(tk.requests ? tk.costUSD / tk.requests : 0)}`) +
    k(`${cacheRate.toFixed(1)}%`, '缓存命中', `${fn(tk.cache)} 读取`, `缓存命中率\n缓存读取 ${fn(tk.cache)}\n未缓存输入 ${fn(tk.input)}`) +
    k(dur(sess.activeSeconds || 0), '活跃时长', `${speed.toFixed(1)} tok/s`, `活跃时长\n输出速度 ${speed.toFixed(1)} tok/s`) +
  '</div>';

  const sessModels = sortEntries(sess.models);
  const sideDimFilter = sessModels.length
    ? { models: sessModels, modelTiers: {}, modelLastAt: sess.modelLastAt || {} }
    : f;
  const sideFileTypes = Object.keys(sess.fileTypes || {}).length ? sess.fileTypes : (overview?.fileTypes || {});
  const sideHourly = Object.keys(sess.hourly || {}).length ? sess.hourly : (overview?.hourly || {});

  return head + kpis +
    '<div class="agy-sd-sec"><span>当前会话明细</span></div>' +
    cardContext(sess, winSize) +
    cardSteps(sess) +
    cardContextEvents(sess, state) +
    cardFileActivity(sess, { enablePreview: Boolean(state.enablePreview) }) +
    '<div class="agy-sd-sec"><span>更多维度</span></div>' +
    cardModels(sideDimFilter) +
    cardFileTypes(sideFileTypes, 0) +
    cardHourly(sideHourly) +
    ((sess.execRecords || []).length ? cardExec(sess.execRecords, {}, state.execFilter || 'all', state.execExpanded || {}) : '');
}

export function homeBodyHtml(overview, heatMetric = 'tokens') {
  const f = filterOverviewData(overview, 'all');
  const t = f.tot;
  const cacheRate = (t.input + t.cache) > 0 ? t.cache / (t.input + t.cache) * 100 : 0;
  const k = (v, l, tipText, acc) => `<div class="agy-hm-k" data-tip="${esc(tipText)}">` +
    `<div class="agy-hm-kv${acc ? ' acc' : ''}">${v}</div><div class="agy-hm-kl">${l}</div></div>`;
  const kpis = '<div class="agy-hm-kpis">' +
    k(fn(t.tokens), 'Token 消耗', `Token 消耗\n输入 ${fn(t.input)}\n输出 ${fn(t.output)}\n轮次 ${t.requests || 0}`, true) +
    k(usd(t.cost), '预估费用', `预估费用（按公开单价估算）\n平均每轮 ${usd(t.requests ? t.cost / t.requests : 0)}`) +
    k(`${cacheRate.toFixed(1)}%`, '缓存命中', `缓存命中率\n缓存读取 ${fn(t.cache)}\n未缓存输入 ${fn(t.input)}`) +
    k(dur(t.activeSeconds || 0), '活跃时长', `活跃时长\n共 ${t.sessions || 0} 个会话`) +
  '</div>';
  const openBtn = `<button type="button" class="agy-home-ov" data-home-open title="打开上下文总览">${icon('chart')}总览</button>`;
  return '<div class="agy-hm-wrap">' + kpis + cardHeat(f, heatMetric, openBtn) + '</div>';
}

export function settingsPopoverHtml(prefs) {
  return '<div class="agy-set-hd"><div class="agy-set-t">设置</div><button type="button" class="agy-set-x" data-set-close>×</button></div>' +
    '<div class="agy-set-r"><div class="agy-set-l">上下文窗口</div>' +
      `<select class="agy-set-sel" data-set-win>` +
        `<option value="200000"${prefs.winSize === 200000 ? ' selected' : ''}>200K</option>` +
        `<option value="1000000"${prefs.winSize === 1000000 ? ' selected' : ''}>1.0M</option>` +
        `<option value="2000000"${prefs.winSize === 2000000 ? ' selected' : ''}>2.0M</option>` +
      '</select></div>' +
    `<div class="agy-set-r"><div class="agy-set-l">自动刷新</div><label class="agy-set-sw"><input type="checkbox" data-set-auto${prefs.autoRefresh ? ' checked' : ''}><span></span></label></div>` +
    `<div class="agy-set-r"><div class="agy-set-l">紧凑模式</div><label class="agy-set-sw"><input type="checkbox" data-set-compact${prefs.compact ? ' checked' : ''}><span></span></label></div>` +
    `<div class="agy-set-r" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--c-line)"><div class="agy-set-l">切换模型自动 /compact</div><label class="agy-set-sw"><input type="checkbox" data-set-ac${prefs.acEnabled ? ' checked' : ''}><span></span></label></div>` +
    '<div class="agy-set-r"><div class="agy-set-l">触发范围</div>' +
      '<select class="agy-set-sel" data-set-ac-scope>' +
        `<option value="all"${prefs.acScope === 'all' ? ' selected' : ''}>模型或档位</option>` +
        `<option value="family"${prefs.acScope === 'family' ? ' selected' : ''}>仅切换模型</option>` +
      '</select></div>' +
    '<div class="agy-set-r"><div class="agy-set-l">最小上下文</div>' +
      '<select class="agy-set-sel" data-set-ac-min>' +
        `<option value="0"${prefs.acMinTokens === 0 ? ' selected' : ''}>始终</option>` +
        `<option value="20000"${prefs.acMinTokens === 20000 ? ' selected' : ''}>20K</option>` +
        `<option value="50000"${prefs.acMinTokens === 50000 ? ' selected' : ''}>50K</option>` +
        `<option value="100000"${prefs.acMinTokens === 100000 ? ' selected' : ''}>100K</option>` +
      '</select></div>' +
    '<div class="agy-set-i18n">' +
      '<div class="agy-set-grp">外观与行为</div>' +
      '<div class="agy-set-r"><span class="agy-set-l">语言</span>' +
        '<span class="agy-i18n-seg" data-set-lang>' +
          `<button type="button" data-val="en"${prefs.lang === 'en' ? ' class="on"' : ''}>EN</button>` +
          `<button type="button" data-val="zh"${prefs.lang === 'zh' ? ' class="on"' : ''}>中文</button>` +
        '</span></div>' +
      '<div class="agy-set-r"><span class="agy-set-l">界面缩放</span>' +
        '<span class="agy-i18n-seg" data-set-zoom>' +
          `<button type="button" data-val="90"${prefs.zoom === '90' ? ' class="on"' : ''}>90%</button>` +
          `<button type="button" data-val="100"${prefs.zoom === '100' ? ' class="on"' : ''}>100%</button>` +
          `<button type="button" data-val="110"${prefs.zoom === '110' ? ' class="on"' : ''}>110%</button>` +
        '</span></div>' +
      `<div class="agy-set-r"><span class="agy-set-l">显示主页概览</span><label class="agy-set-sw"><input type="checkbox" data-set-home${prefs.showHome ? ' checked' : ''}><span></span></label></div>` +
      `<div class="agy-set-r"><span class="agy-set-l">显示侧边卡片</span><label class="agy-set-sw"><input type="checkbox" data-set-side${prefs.showSide ? ' checked' : ''}><span></span></label></div>` +
      '<button type="button" class="agy-set-reset" data-set-reset>恢复默认</button>' +
    '</div>' +
    '<div class="agy-set-ft">' +
      `<div>版本 <b>v${VER}</b></div>` +
      '<div>TrioDock · agy-context 本地统计，不联网</div>' +
      '<div style="margin-top:3px;color:var(--c-dim);font-size:10px">路径已脱敏 · 费用为估算值</div>' +
    '</div>';
}
