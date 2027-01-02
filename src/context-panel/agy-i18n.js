/**
 * agy-i18n.js — Complete migration of agy-context i18n & persistent preference engine
 *
 * - Full ZH <-> EN dictionary (longest-match single compiled RegExp + WeakMap restore)
 * - Scoped TreeWalker + MutationObserver (never mutates user titles, code, or paths)
 * - Unified reactive preferences store (window size, autoRefresh, compact, auto-compact,
 *   language, UI zoom, showHome, showSide, sideCollapsed)
 */

const PREF_KEY = 'agy-context:prefs';
const LANG_KEY = 'agy-context:lang';
const ZOOM_KEY = 'agy-context:zoom';
const SIDE_KEY = 'agy-context:side';
const HOME_KEY = 'agy-context:home';
const SIDE_COLLAPSE_KEY = 'agy-context:side-collapsed-v2';
const AC_ENABLED_KEY = 'agy-context:auto-compact';
const AC_MIN_KEY = 'agy-context:auto-compact-min';
const AC_SCOPE_KEY = 'agy-context:auto-compact-scope';

export const DEFAULT_PREFS = Object.freeze({
  winSize: 1000000,
  autoRefresh: true,
  compact: false,
  acEnabled: true,
  acScope: 'family',
  acMinTokens: 20000,
  lang: 'zh',
  zoom: '100',
  showSide: true,
  showHome: true,
  sideCollapsed: false,
});

function readLS(key, fallback) {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function writeLS(key, val) {
  try {
    localStorage.setItem(key, String(val));
  } catch { /* ignore */ }
}

let currentPrefs = loadPrefs();
const listeners = new Set();

function loadPrefs() {
  let saved = {};
  try {
    saved = JSON.parse(readLS(PREF_KEY, '{}') || '{}') || {};
  } catch {
    saved = {};
  }
  const winSize = Number(saved.winSize) || DEFAULT_PREFS.winSize;
  const acMin = Number(readLS(AC_MIN_KEY, String(saved.acMinTokens ?? DEFAULT_PREFS.acMinTokens)));
  const rawLang = readLS(LANG_KEY, saved.lang || DEFAULT_PREFS.lang);
  const rawZoom = readLS(ZOOM_KEY, saved.zoom || DEFAULT_PREFS.zoom);
  return {
    winSize: [200000, 1000000, 2000000].includes(winSize) ? winSize : 1000000,
    autoRefresh: saved.autoRefresh !== undefined ? Boolean(saved.autoRefresh) : DEFAULT_PREFS.autoRefresh,
    compact: saved.compact !== undefined ? Boolean(saved.compact) : DEFAULT_PREFS.compact,
    acEnabled: readLS(AC_ENABLED_KEY, saved.acEnabled === false ? '0' : '1') !== '0',
    acScope: readLS(AC_SCOPE_KEY, saved.acScope || 'family') === 'all' ? 'all' : 'family',
    acMinTokens: Number.isFinite(acMin) && acMin >= 0 ? acMin : 20000,
    lang: rawLang === 'en' ? 'en' : 'zh',
    zoom: ['90', '100', '110'].includes(rawZoom) ? rawZoom : '100',
    showSide: readLS(SIDE_KEY, '1') !== '0',
    showHome: readLS(HOME_KEY, '1') !== '0',
    sideCollapsed: readLS(SIDE_COLLAPSE_KEY, '0') === '1',
  };
}

export function getPrefs() {
  return currentPrefs;
}

export function applyGlobalZoom(zoom = currentPrefs.zoom) {
  if (typeof document === 'undefined' || !document.body) return;
  document.body.classList.remove('agy-i18n-z90', 'agy-i18n-z110');
  if (zoom === '90') document.body.classList.add('agy-i18n-z90');
  else if (zoom === '110') document.body.classList.add('agy-i18n-z110');
}

export function setPrefs(patch) {
  currentPrefs = { ...currentPrefs, ...patch };
  writeLS(PREF_KEY, JSON.stringify({
    winSize: currentPrefs.winSize,
    autoRefresh: currentPrefs.autoRefresh,
    compact: currentPrefs.compact,
  }));
  writeLS(LANG_KEY, currentPrefs.lang);
  writeLS(ZOOM_KEY, currentPrefs.zoom);
  writeLS(SIDE_KEY, currentPrefs.showSide ? '1' : '0');
  writeLS(HOME_KEY, currentPrefs.showHome ? '1' : '0');
  writeLS(SIDE_COLLAPSE_KEY, currentPrefs.sideCollapsed ? '1' : '0');
  writeLS(AC_ENABLED_KEY, currentPrefs.acEnabled ? '1' : '0');
  writeLS(AC_SCOPE_KEY, currentPrefs.acScope);
  writeLS(AC_MIN_KEY, String(currentPrefs.acMinTokens));
  applyGlobalZoom(currentPrefs.zoom);
  applyI18nAll(currentPrefs.lang);
  for (const fn of listeners) {
    try { fn(currentPrefs); } catch { /* ignore */ }
  }
  return currentPrefs;
}

export function resetAllPrefs() {
  return setPrefs({ ...DEFAULT_PREFS });
}

export function subscribePrefs(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/* ── Complete ZH -> EN dictionary migrated verbatim from agy-context/sidecars/context-panel/i18n.js ── */
export const I18N_DICT = {
  '近 7 天': 'Last 7 days',
  '近 30 天': 'Last 30 days',
  '近 14 天用量': 'Last 14 days',
  '14 天用量': '14 days usage',
  '上下文总览': 'Context Overview',
  '会话统计': 'Session Stats',
  '会话': 'Conversations',
  '当前会话明细': 'Current session details',
  '当前会话 ·': 'Current session ·',
  '最近 ': 'Latest ',
  '更多维度': 'More dimensions',
  '当前上下文': 'Current Context',
  '上下文事件': 'Context Events',
  '工具输入': 'Tool input',
  '文件活动': 'File Activity',
  '文件类型': 'File Types',
  '活跃时段': 'Hourly Activity',
  '活跃度': 'Activity',
  '每日用量': 'Daily Usage',
  '模型分布': 'Models',
  '命令执行明细': 'Command details',
  '命令执行': 'Command Execution',
  '技能加载': 'Skills Loaded',
  '技能': 'Skills',
  '全部已安装': 'All Installed',
  '已调用': 'Invoked',
  '已安装': 'Installed',
  '个已安装': 'installed',
  '个已用': 'used',
  '技能在 Agent 需要时按需读取': 'Skills are loaded on-demand when needed by the Agent',
  '个（来自本机插件、全局与内置技能）': '(from local plugins, global & built-in skills)',
  '个（来自 Antigravity 插件与内置能力）': '(from Antigravity plugins & built-in)',
  '暂未检测到已安装技能': 'No installed skills detected',
  '当前时段暂无调用记录': 'No invocation records in this range',
  'Agent 执行任务时会根据需要自动读取技能': 'Agent reads skills on-demand when executing tasks',
  '查看全部': 'View all',
  '当前时段调用': 'Calls in range',
  '内置/全局': 'Built-in / Global',
  '插件:': 'Plugin:',
  '档位:': 'Tiers:',
  '最后使用:': 'Last used:',
  '个已安装技能': 'installed skills',
  '工具调用': 'Tool Calls',
  '耗时统计': 'Time Breakdown',
  'Token 统计': 'Token Breakdown',
  'Token 消耗': 'Token usage',
  'Token 总用量': 'Total tokens',
  '预估费用': 'Est. cost',
  '缓存命中': 'Cache hit',
  '缓存读取': 'Cache read',
  '活跃时长': 'Active time',
  '全部会话': 'Conversations',
  '全部引擎': 'All engines',
  '会话累计 · 输出速度': 'Session total · Output speed',
  '当前会话': 'Current session',
  '进入会话': 'Open chat',
  '复制 ID': 'Copy ID',
  '预览文件': 'Preview file',
  '刷新': 'Refresh',
  '加载中…': 'Loading…',

  '按公开单价估算，仅供参考': 'Estimated from public pricing, for reference only',
  '按公开单价估算': 'From public pricing',
  '公开单价估算': 'Public pricing',
  '平均每轮': 'Avg per round',
  '平均输出速度': 'Avg output speed',
  '输出速度': 'Output speed',
  '缓存命中率': 'Cache hit rate',
  '缓存读取 / (输入 + 缓存读取)': 'Cache read / (input + cache read)',
  '输入（未缓存）': 'Input (uncached)',
  '未缓存输入': 'Uncached input',
  '总吞吐': 'Throughput',
  '轮次': 'rounds',
  '步数': 'steps',
  '次请求': 'requests',
  '次调用': 'calls',
  '次加载': 'loads',
  '次执行': 'runs',
  '次 · ': '× ',
  '个会话': 'conversations',
  '个工具': 'tools',
  '个技能': 'skills',
  '个程序': 'programs',
  '个模型': 'models',
  '个文件': 'files',
  '种工具': 'tool types',
  '读取': 'cached',

  '系统提示词': 'System prompt',
  '工具定义': 'Tool definitions',
  '用户消息': 'User messages',
  '注入内容': 'Injected',
  '技能注入': 'Skill injection',
  '助手消息': 'Assistant msgs',
  '模型思考': 'Model thinking',
  '工具结果': 'Tool results',

  '工具执行': 'Tool execution',
  '模型回复': 'Model reply',
  '等待输入': 'Awaiting input',
  '等待用户输入': 'Awaiting user input',
  '系统开销': 'System overhead',

  '系统消息': 'System msg',
  '工具输出': 'Tool output',
  '模型响应': 'Model resp.',
  '用户输入': 'User input',
  '错误消息': 'Error msg',
  '检查点': 'Checkpoint',
  '未知模型': 'Unknown model',
  '上下文截断': 'Context truncation',
  '系统本地时区': 'System local time',
  '全部事件': 'All events',
  '其他类型': 'Other types',
  '搜索工具输入输出、模型响应、系统消息…': 'Search tool input/output, model responses, system messages…',
  '内容过长，已截取前 6000 字符': 'Content is long; showing the first 6,000 characters',
  '没有匹配的上下文事件': 'No matching context events',
  '本次会话没有可查询的 transcript 事件': 'No searchable transcript events in this session',
  '点击事件可查看完整内容': 'Click an event to view its full content',
  '（无文本内容）': '(No text content)',
  '匹配 ': 'Matches ',
  '（显示最新 100 条）': '(showing latest 100)',

  '运行记录': 'Runs',
  '合计耗时': 'Total time',
  '成功率': 'success rate',
  '退出码': 'exit code',
  '后台运行': 'Background',
  '后台': 'Background',
  '失败最多': 'Most failures',
  '值得注意': 'Worth noting',
  '最慢': 'Slowest',
  '失败': 'Failed',
  '慢': 'Slow',
  '全部': 'All',
  '最新': 'Newest',
  '命令': 'Command',
  '结果': 'Result',
  '合计': 'Total',
  '占比': 'share',
  '峰值': 'Peak',
  '高峰': 'Peak',
  '其他': 'Other',
  '字符': 'chars',
  '退出码 ': 'exit ',
  '成功率 ': 'success ',

  '主会话（子 Agent 折叠）': 'Main (sub-agents folded)',
  '全部会话（含子 Agent）': 'All (incl. sub-agents)',
  '仅子 Agent': 'Sub-agents only',
  '主会话': 'Main',
  '子 Agent': 'Sub-agent',
  '最近更新': 'Recently updated',
  '未分组': 'Ungrouped',
  '(未命名)': '(Untitled)',
  '当前': 'current',
  '会话 ID': 'Session ID',
  '已复制会话 ID': 'Session ID copied',
  '点击跳转': 'Click to jump',
  '找不到则复制 ID': 'Copy ID if not found',
  '没有匹配的会话': 'No matching conversations',
  '没有匹配的命令': 'No matching commands',
  '暂无文件操作': 'No file operations',
  '暂无数据': 'No data',
  '无数据': 'No data',
  '（显示前 100）': '(top 100)',

  '写': 'W',
  '改': 'E',
  '读': 'R',
  '写入': 'Write',
  '修改': 'Edit',
  '步骤 ': 'Step ',
  '第 ': 'Line ',
  ' 行起': ' onward',
  '变更内容过长，仅显示前 120 行': 'Change is long; showing the first 120 lines',
  '原始日志已截断，缺少 ': 'Source log truncated; missing ',
  ' 字节': ' bytes',
  '仅显示最近 10 次修改': 'Showing the 10 most recent edits',
  '工具记录中没有修改前后的文本片段': 'The tool record did not include the before/after text',
  '本次会话只记录了文件读取，没有可展示的增删行': 'This session only recorded reads; no changed lines are available',

  '设置': 'Settings',
  '上下文窗口': 'Context window',
  '自动刷新': 'Auto refresh',
  '紧凑模式': 'Compact mode',
  '切换模型自动 /compact': 'Auto /compact on switch',
  '触发范围': 'Trigger scope',
  '模型或档位': 'Model or effort',
  '仅切换模型': 'Model change only',
  '最小上下文': 'Min context',
  '始终': 'Always',
  '模型已切换': 'Model switched',
  '2s 后自动 /compact': 'auto /compact in 2s',
  '立即': 'Now',
  '取消': 'Cancel',
  '已取消自动 /compact': 'Auto /compact canceled',
  '已切回原模型，取消自动 /compact': 'Reverted to previous model; canceled',
  '检测到输入或生成，已取消自动 /compact': 'Input or generation active; canceled',
  '检测到输入，已取消自动 /compact': 'Typing detected; auto /compact canceled',
  '模型已切换，当前上下文低于阈值，跳过 /compact': 'Below threshold; skipped /compact',
  '模型已切换，当前生成中暂缓 /compact': 'Generation active; skipped /compact',
  '模型已切换，输入框非空，已跳过 /compact': 'Draft in input; skipped /compact',
  '已自动发送 /compact': 'Sent /compact automatically',
  '已填入 /compact，请按 Enter 发送': 'Filled /compact; press Enter to send',
  '版本': 'Version',
  '路径已脱敏 · 费用为估算值': 'Paths redacted · Cost estimated',
  'TrioDock · agy-context 本地统计，不联网': 'TrioDock · agy-context local only, no network',
  'agy-context · 本地统计，不联网': 'agy-context · Local only, no network',

  '打开上下文总览': 'Open context overview',
  '打开总览': 'Open overview',
  '总览': 'Overview',
  '暂未找到该会话的统计数据（新会话需等待几秒刷新）。': 'No stats yet for this session (new sessions take a few seconds).',
  '当前上下文 = 会话累计至当前的完整上下文（含历史缓存与本轮输入）；分项按字符占比估算。': 'Context = cumulative session context up to current turn (cache & new input incl.); Segments estimated by char share.',
  '悬停环形图或图例查看各项；Token 消耗 = 输入 + 输出（不含缓存读取）。': 'Hover donut or legend to inspect segments. Throughput = input + output (cache excluded).',
  '悬停环形图或图例查看各项': 'Hover donut or legend to inspect segments',
  '不含缓存读取': 'cache excluded',
  '（不含缓存读取）': ' (cache excluded)',
  '按 transcript 时间戳分类：工具执行 / 模型生成 / 等待用户输入 / 系统开销。': 'Classified from transcript timestamps: tool exec / model gen / awaiting input / system overhead.',
  '分项按字符占比估算': 'Segments estimated by char share',

  '外观与行为': 'Appearance & behavior',
  '语言': 'Language',
  '界面缩放': 'UI scale',
  '显示主页概览': 'New-chat overview',
  '显示侧边卡片': 'Side panel card',
  '恢复默认': 'Reset defaults',
  '已恢复默认设置': 'Settings reset',

  '费用（按公开单价估算）': 'Cost (from public pricing)',
  '费用为估算值': 'Cost estimated',
  '费用': 'Cost',
  '点击行展开命令与输出': 'Click a row to expand command & output',
  '周一': 'Mon', '周二': 'Tue', '周三': 'Wed', '周四': 'Thu',
  '周五': 'Fri', '周六': 'Sat', '周日': 'Sun',
  '活跃天数': 'Active days',
  '最长连续': 'Longest streak',
  '活跃': 'Active',
  '个 · 费用': ' · Cost',
  ' 个 · 费用 ': ' · Cost ',
  '记录': ' records',
  '搜索标题 / 工作区 / 会话 ID / 模型…': 'Search title / workspace / session ID / model…',
  '关闭 (Esc)': 'Close (Esc)',
  '显示更多（还有': 'Show more (',
  '显示前 100': 'top 100',
  '模型生成': 'model gen',
  '合计 Token': 'Total tokens',
  '路径已脱敏': 'Paths redacted',
  '（显示前 100）': '(top 100)',
  '（还有': ' (',
  '）': ')',
  '（': ' (',
  '；': '; ',
  '，': ', ',
  '无 token': 'No token',

  '悬停查看单步输入/思考/生成详细构成': 'Hover a row to inspect step input / thinking / output breakdown',
  '上下文/思考/正文': 'Context/Think/Out',
  '暂无步骤记录': 'No step records yet',
  '按步查看': 'By Step',
  '最新在前': 'Newest first',
  '首字(TTFT): ': 'TTFT: ',
  '缓存命中: ': 'Cache hit: ',
  '单步费用: ': 'Step cost: ',
  ' 步': ' steps',
  '步序 ': 'Step ',
  '步序': 'Step',
  '模型: ': 'Model: ',
  '模型': 'Model',
  '速度: ': 'Speed: ',
  '速度': 'Speed',
  '首字': 'TTFT',
  '耗时 ': 'took ',
  '上下文: ': 'Context: ',
  '思考: ': 'Thinking: ',
  '正文: ': 'Output: ',
  '思考': 'Thinking',
  '正文': 'Output',
  '缓存': 'Cache',

  '刚刚': 'just now',
  '天用量': 'd usage',
  '天 · 最长连续': 'd · Longest streak',
  '分钟前': 'm ago',
  '小时前': 'h ago',
  '天前': 'd ago',
  '近 ': 'Last ',
  '天': 'd',
  '少': 'Less',
  '多': 'More',
  '输入': 'Input',
  '输出': 'Output',
  '条': ' events',
  '次': '×',
  '个': '',
  '行': ' lines',
  '共 ': 'Total ',
  '共': 'Total',
  '配置': 'Config',
  '文档': 'Docs',
  '种': 'types',
  '轮': ' rounds',
  '步': ' steps',
  '工具': 'tool',
  '上下文': 'Context',
  '不含': 'excl.',
};

const KEYS = Object.keys(I18N_DICT).sort((a, b) => b.length - a.length);
const RE = new RegExp(KEYS.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
const trCache = new Map();

export function trText(s) {
  if (typeof s !== 'string' || !s) return s;
  const hit = trCache.get(s);
  if (hit !== undefined) return hit;
  const out = s.replace(RE, m => I18N_DICT[m]);
  if (trCache.size > 4000) trCache.clear();
  trCache.set(s, out);
  return out;
}

export function t(s) {
  return currentPrefs.lang === 'en' ? trText(s) : s;
}

const savedText = new WeakMap();
const savedAttr = new WeakMap();
const ATTRS = ['data-tip', 'title', 'placeholder', 'data-n', 'data-v', 'data-def'];
const SKIP = '[data-notr],.agy-mono,.agy-sc-t,.agy-sd-ht,.agy-fa-nm,.agy-fa-dir,.agy-hd-s,code,pre,input,textarea';
const CN = /[\u4e00-\u9fa5]/;
const WD_MAP = { 一: 'Mon', 二: 'Tue', 三: 'Wed', 四: 'Thu', 五: 'Fri', 六: 'Sat', 日: 'Sun' };

function skipped(el) {
  return Boolean(el && el.closest && el.closest(SKIP));
}

function axisText(node) {
  const p = node.parentElement;
  if (!p || !p.classList) return null;
  if (p.classList.contains('agy-hw')) return WD_MAP[node.nodeValue.trim()] || null;
  if (p.classList.contains('agy-hm')) return node.nodeValue.replace(/月/g, '');
  return null;
}

function translateNode(node) {
  const v = node.nodeValue;
  if (!v || !CN.test(v)) return;
  if (skipped(node.parentElement)) return;
  const ax = axisText(node);
  if (ax !== null) {
    if (!savedText.has(node)) savedText.set(node, v);
    if (ax !== v) node.nodeValue = ax;
    return;
  }
  if (!savedText.has(node)) savedText.set(node, v);
  const translated = trText(v);
  if (translated !== v) node.nodeValue = translated;
}

function translateElAttrs(el) {
  if (!el || !el.getAttribute) return;
  let sk = null;
  for (const attr of ATTRS) {
    const v = el.getAttribute(attr);
    if (!v || !CN.test(v)) continue;
    if (sk === null) sk = skipped(el);
    if (sk && attr === 'title') continue;
    let rec = savedAttr.get(el);
    if (!rec) { rec = {}; savedAttr.set(el, rec); }
    if (!(attr in rec)) rec[attr] = v;
    const translated = trText(v);
    if (translated !== v) el.setAttribute(attr, translated);
  }
}

export function translateTree(root) {
  if (!root) return;
  if (root.nodeType === 3) { translateNode(root); return; }
  if (root.nodeType !== 1) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
  let node;
  while ((node = walker.nextNode())) translateNode(node);
  translateElAttrs(root);
  const all = root.querySelectorAll('*');
  for (let i = 0; i < all.length; i++) translateElAttrs(all[i]);
}

export function restoreTree(root) {
  if (!root || root.nodeType !== 1) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
  let node;
  while ((node = walker.nextNode())) {
    const orig = savedText.get(node);
    if (orig !== undefined && node.nodeValue !== orig) node.nodeValue = orig;
  }
  const restoreEl = el => {
    const rec = savedAttr.get(el);
    if (!rec) return;
    for (const [attr, orig] of Object.entries(rec)) {
      if (el.getAttribute(attr) !== orig) el.setAttribute(attr, orig);
    }
  };
  restoreEl(root);
  const all = root.querySelectorAll('*');
  for (let i = 0; i < all.length; i++) restoreEl(all[i]);
}

const observedRoots = new Set();
const observerByRoot = new WeakMap();

export function applyI18nToRoot(root, lang = currentPrefs.lang) {
  if (!root || !root.isConnected) return;
  if (lang === 'en') translateTree(root);
  else restoreTree(root);
}

export function applyI18nAll(lang = currentPrefs.lang) {
  for (const el of Array.from(observedRoots)) {
    if (!el.isConnected) {
      observedRoots.delete(el);
      continue;
    }
    applyI18nToRoot(el, lang);
  }
}

export function watchI18nRoot(root) {
  if (!root || observerByRoot.has(root)) {
    if (root) applyI18nToRoot(root, currentPrefs.lang);
    return () => {};
  }
  observedRoots.add(root);
  applyI18nToRoot(root, currentPrefs.lang);
  const mo = new MutationObserver(records => {
    if (currentPrefs.lang !== 'en') return;
    for (const r of records) {
      if (r.type === 'childList') {
        for (const n of r.addedNodes) translateTree(n);
      } else if (r.type === 'characterData') {
        translateNode(r.target);
      } else if (r.type === 'attributes') {
        translateElAttrs(r.target);
      }
    }
    mo.takeRecords();
  });
  mo.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  });
  observerByRoot.set(root, mo);
  return () => {
    mo.disconnect();
    observerByRoot.delete(root);
    observedRoots.delete(root);
  };
}
