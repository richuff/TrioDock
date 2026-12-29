const ENGINE_NAMES = {
  claude: 'Claude',
  antigravity: 'Antigravity',
  codex: 'Codex',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  deepseek: 'DeepSeek',
};

const ENGINE_ALIASES = {
  claude: ['claude', 'claude code', 'claudecode', 'claude-code'],
  antigravity: ['antigravity', 'agy'],
  codex: ['codex', 'openai codex'],
  opencode: ['opencode', 'open code', 'open-code'],
  codebuddy: ['codebuddy', 'code buddy', 'code-buddy'],
  deepseek: ['deepseek', 'deepseek harness', 'deepseek-harness', 'dsh'],
};

const ALIAS_PATTERN = 'claude(?:(?:\\s*-\\s*|\\s+)?code)?|antigravity|agy|(?:openai\\s+)?codex|open(?:\\s*-\\s*|\\s+)?code|code(?:\\s*-\\s*|\\s+)?buddy|deepseek(?:(?:\\s*-\\s*|\\s+)?harness)?|dsh';

const LEADING_MENTION_RE = new RegExp(`^@(${ALIAS_PATTERN})(?=$|[\\s，,。；;：:！!？?、])\\s*([\\s\\S]*)$`, 'i');
const ZH_DELEGATE_RE = new RegExp(
  `(?:(?:请|帮我|帮忙|麻烦)\\s*)?(?:把|将)?(?:这个|该|此|当前|本)?(?:任务|工作|需求|活|问题|项目)?(?:指派给?|委派给?|分派给?|派发给?|交给|转交给?|转给|交由|交接给?)\\s*[:：]?\\s*@?(${ALIAS_PATTERN})(?=$|[^a-z0-9_./-])`,
  'gi',
);
const EN_DELEGATE_RE = new RegExp(
  `(?:please\\s+)?\\b(?:delegate|assign|hand\\s*off|handoff|pass|route)\\s+(?:(?:this|the|my)\\s+)?(?:(?:task|work|job|request)\\s+)?to\\s+@?(${ALIAS_PATTERN})(?=$|[^a-z0-9_./-])`,
  'gi',
);
const AT_TARGET_RE = new RegExp(
  `(?:^|[^a-z0-9._%+-])@(${ALIAS_PATTERN})(?=$|[^a-z0-9_./-])`,
  'gi',
);
const ZH_DIRECT_TARGET_RE = new RegExp(
  `(?:请|让|叫|找|由|与|和|通知|邀请)\\s*@?(${ALIAS_PATTERN})(?=$|[^a-z0-9_./-])`,
  'gi',
);
const EN_DIRECT_TARGET_RE = new RegExp(
  `\\b(?:ask|let|have|tell|with)\\s+@?(${ALIAS_PATTERN})(?=$|[^a-z0-9_./-])`,
  'gi',
);

export function normalizeEngineAlias(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ');
  if (!cleaned) return null;
  for (const [engine, aliases] of Object.entries(ENGINE_ALIASES)) {
    if (aliases.includes(cleaned)) return engine;
  }
  return null;
}

/**
 * Extracts engine identity even from role-suffixed handoff labels like "Codex-后端" or "AGY/前端".
 */
export function extractEngineAlias(raw) {
  const direct = normalizeEngineAlias(raw);
  if (direct) return direct;
  const text = String(raw || '').trim().replace(/^@+/, '');
  if (!text) return null;
  const prefixMatch = new RegExp(`^(${ALIAS_PATTERN})(?=$|[\\s\\-_/：:（(])`, 'i').exec(text);
  return prefixMatch ? normalizeEngineAlias(prefixMatch[1]) : null;
}

export function detectSelfDelegation(prompt, currentAgent) {
  const normalizedCurrent = normalizeEngineAlias(currentAgent);
  const text = String(prompt || '').trim();
  if (!normalizedCurrent || !text) return null;

  const mentionMatch = LEADING_MENTION_RE.exec(text);
  if (mentionMatch && normalizeEngineAlias(mentionMatch[1]) === normalizedCurrent) {
    return { matched: true, targetAgent: normalizedCurrent, rawMatch: mentionMatch[0].trim() };
  }

  for (const re of [ZH_DELEGATE_RE, EN_DELEGATE_RE]) {
    re.lastIndex = 0;
    for (const match of text.matchAll(re)) {
      if (normalizeEngineAlias(match[1]) === normalizedCurrent) {
        return { matched: true, targetAgent: normalizedCurrent, rawMatch: match[0].trim() };
      }
    }
  }
  return null;
}

// True only when the user explicitly asks to hand work to / collaborate with another engine,
// not for ordinary prompts that merely mention an engine or file name.
export function hasDelegationIntent(prompt) {
  const raw = String(prompt || '').trim();
  if (!raw) return false;
  // Strip fenced and inline code spans so quoted code/examples mentioning @agent don't trigger hints.
  const text = raw.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ').trim();
  if (!text) return false;
  if (LEADING_MENTION_RE.test(text)) return true;
  for (const re of [ZH_DELEGATE_RE, EN_DELEGATE_RE, AT_TARGET_RE, ZH_DIRECT_TARGET_RE, EN_DIRECT_TARGET_RE]) {
    re.lastIndex = 0;
    if (re.test(text)) return true;
  }
  return false;
}

export function buildSelfDelegationGuardNote(agent) {
  const normalized = normalizeEngineAlias(agent);
  if (!normalized) return '';
  const name = ENGINE_NAMES[normalized] || normalized;
  const others = Object.entries(ENGINE_NAMES)
    .filter(([key]) => key !== normalized)
    .map(([, label]) => label)
    .join(' / ');
  return `系统防自我委派说明：当前会话本身即由 ${name}（${normalized}）执行。用户消息中提到的「指派给 ${name}」属于误指派给当前自身引擎，严禁在终端另起新的 ${name} CLI 子会话或通过 MCP 委派给自己；请直接在本会话内完成用户的实际任务需求，如用户本意是要改派给其他引擎，请简要询问要改派给哪一个（${others}）。\n\n`;
}
