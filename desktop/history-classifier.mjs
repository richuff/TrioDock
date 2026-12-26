// Classifies and cleans native conversation titles imported from Claude Code,
// Claude Desktop, Codex, and Antigravity so scheduled jobs, slash commands,
// internal review rounds, and smoke tests never bury real user conversations.

const SYSTEM_TAG_BLOCKS = [
  /<system-reminder(?:\s[^>]*)?>[\s\S]*?<\/system-reminder>/gi,
  /<ide_opened_file(?:\s[^>]*)?>[\s\S]*?<\/ide_opened_file>/gi,
  /<ide_selection(?:\s[^>]*)?>[\s\S]*?<\/ide_selection>/gi,
  /<CONTEXT_SUMMARY(?:\s[^>]*)?>[\s\S]*?<\/CONTEXT_SUMMARY>/gi,
  /<SYSTEM_MESSAGE(?:\s[^>]*)?>[\s\S]*?<\/SYSTEM_MESSAGE>/gi,
  /<command-message(?:\s[^>]*)?>[\s\S]*?<\/command-message>/gi,
  /<command-args(?:\s[^>]*)?>[\s\S]*?<\/command-args>/gi,
  /<local-command-stdout(?:\s[^>]*)?>[\s\S]*?<\/local-command-stdout>/gi,
  /<local-command-caveat(?:\s[^>]*)?>[\s\S]*?<\/local-command-caveat>/gi,
];

const SLASH_COMMAND_TAG = /<command-name>\s*([^<]+?)\s*<\/command-name>/i;

const NOISE_TITLE_PATTERNS = [
  /^Guardian review$/i,
  /^Generate a title that will help the user recognize/i,
  /^The following system message was injected/i,
  /^系统消息\s*·/,
  /^The following is a <SYSTEM_MESSAGE>/i,
  /^Reply (?:with )?exactly(?: with)?:?\s*(?:pong|ok|TRIO_READY)\b/i,
  /^Respond with exactly\s+TRIO_READY\b/i,
  /^In this isolated test fixture\b/i,
  /^\/plan\s+TrioDock\s+只读任务$/i,
  /^(?:test|hi|hello|ping|pong|say ok|ok|1|测试)$/i,
  /^Antigravity\s+对话$/i,
  /^Codex\s+对话$/i,
  /^Claude(?:\s+Code)?\s+对话$/i,
  /^OpenCode\s+对话$/i,
  /^CodeBuddy\s+对话$/i,
  /^\/(?:model|clear|help|cost|compact|login|logout|status|stats|doctor|resume|exit|quit|config|init|memory|permissions|mcp|agents|hooks|plugins|bug|review|terminal-setup|vim|ide)\b/i,
  /^[a-z]:[\\/].*?[\\/]git[\\/](?:login|status|logout|help|model|stats|clear|compact)$/i,
  /^(?:login|logout|status|stats|debug)$/i,
  /^只回复\s+\S+/i,
  /^直接回答[:：]/i,
  /^这是一次连通性测试/i,
  /连通性测试$/i,
];

const SCHEDULED_TITLE_PATTERNS = [
  /^(?:每小时|每天|每日|每周|每月|每分钟|定时|自动检查|自动巡检|轮询)/i,
  /\[(?:scheduled|cron|auto)\]/i,
  /\b(?:scheduled task|cron job|hourly check)\b/i,
];

const NOISE_DIR_PATTERNS = [
  /[\\/]downloads?$/i,
  /[\\/]download_chrome$/i,
  /[\\/]temp$/i,
  /[\\/]tmp$/i,
  /[\\/]desktop$/i,
];

export function stripInjectedXml(text) {
  if (typeof text !== 'string') return '';
  let value = text;
  const cmdMatch = SLASH_COMMAND_TAG.exec(value);
  for (const pattern of SYSTEM_TAG_BLOCKS) value = value.replace(pattern, ' ');
  value = value.replace(/<command-name>[\s\S]*?<\/command-name>/gi, ' ');
  value = value.replace(/\s+/g, ' ').trim();
  if (!value && cmdMatch?.[1]) return cmdMatch[1].trim();
  return value;
}

export function cleanChatTitle(rawTitle, preview = '', fallback = '对话') {
  const candidates = [rawTitle, preview];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    let cleaned = stripInjectedXml(candidate);
    if (!cleaned) continue;
    // Shorten internal CLI continuation wrappers while keeping intent readable
    cleaned = cleaned.replace(/^用户要求接续本机CLI对话跑完任务。你负责\s*\S+[。\s]*/, '接续 CLI 任务 · ');
    cleaned = cleaned.replace(/^The following system message was injected by a\s+\S+[:\s]*/i, '系统消息 · ');
    if (cleaned.trim()) return cleaned.trim().slice(0, 140);
  }
  return fallback;
}

export function isNoiseRawMessage(text) {
  if (typeof text !== 'string') return true;
  const cleaned = stripInjectedXml(text);
  if (!cleaned) return true;
  return /^Generate a title that will help the user recognize/i.test(cleaned)
    || /^\/(?:model|clear|help|cost|compact|login|logout|status|stats|doctor|resume|exit|quit)\b/i.test(cleaned)
    || /^[a-z]:[\\/].*?[\\/]git[\\/](?:login|status|logout|help|model|stats|clear|compact)$/i.test(cleaned)
    || /^(?:login|logout|status|stats|debug)$/i.test(cleaned);
}

export function classifyConversation(chat, titleCount = 1) {
  const title = String(chat?.title || '').trim();
  const rawPreview = String(chat?.preview || '').trim();
  const source = String(chat?.source || '');

  // Explicit internal / slash-command / probe sessions
  if (SLASH_COMMAND_TAG.test(title) || SLASH_COMMAND_TAG.test(rawPreview) && !stripInjectedXml(rawPreview).replace(/^\/\S+/, '').trim()) {
    return { kind: 'noise', reason: 'command' };
  }
  if (/^<ide_opened_file>/i.test(title) && !stripInjectedXml(title)) {
    return { kind: 'noise', reason: 'meta' };
  }
  if (NOISE_TITLE_PATTERNS.some(re => re.test(title))) {
    return { kind: 'noise', reason: 'system' };
  }
  if (source === 'codex' && /^guardian review$/i.test(title)) {
    return { kind: 'noise', reason: 'review' };
  }

  // Scheduled / recurring automated tasks (pattern match or repeated >= 3x)
  if (SCHEDULED_TITLE_PATTERNS.some(re => re.test(title))) {
    return { kind: 'scheduled', reason: 'pattern' };
  }
  if (title && title.length >= 4 && titleCount >= 3) {
    return { kind: 'scheduled', reason: 'repeated' };
  }

  return { kind: 'normal' };
}

export function isUtilityDirectory(path) {
  if (typeof path !== 'string' || !path.trim()) return false;
  return NOISE_DIR_PATTERNS.some(re => re.test(path.trim()));
}

// Produces short, disambiguated display labels when multiple workspace names
// share a long prefix that would otherwise truncate identically in narrow sidebars.
export function displayProjectName(workspace, allWorkspaces = [], maxLen = 22) {
  const name = String(workspace?.name || '').trim();
  if (!name) return '未命名项目';
  if (name.length <= maxLen) return name;

  const prefix = name.slice(0, 14).toLowerCase();
  const collides = allWorkspaces.some(other =>
    other?.id !== workspace?.id
    && typeof other?.name === 'string'
    && other.name.length > maxLen
    && other.name.slice(0, 14).toLowerCase() === prefix,
  );
  if (!collides) return name;

  // Keep meaningful head + distinguishing tail (e.g. study_room…backend / study_room…UI)
  const head = name.slice(0, 8);
  const tail = name.slice(-10);
  return `${head}…${tail}`;
}
