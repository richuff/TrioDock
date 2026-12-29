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

function stripLeadingClause(text, match) {
  if (!match || match.index !== 0) return text.trim();
  const after = text.slice(match[0].length).replace(/^[\s，,。；;：:！!？?、\-—]+/, '').trim();
  return after;
}

/**
 * Detects whether a composer prompt attempts to delegate/assign the task
 * to the very same engine the user is currently chatting with.
 */
export function detectSelfDelegation(prompt, currentAgent) {
  const normalizedCurrent = normalizeEngineAlias(currentAgent);
  const text = String(prompt || '').trim();
  if (!normalizedCurrent || !text) return null;

  const mentionMatch = LEADING_MENTION_RE.exec(text);
  if (mentionMatch) {
    const mentioned = normalizeEngineAlias(mentionMatch[1]);
    if (mentioned === normalizedCurrent) {
      const stripped = String(mentionMatch[2] || '').replace(/^[\s，,。；;：:！!？?、\-—]+/, '').trim();
      return {
        matched: true,
        kind: 'mention',
        targetAgent: normalizedCurrent,
        rawMatch: `@${mentionMatch[1]}`,
        strippedPrompt: stripped,
      };
    }
  }

  for (const re of [ZH_DELEGATE_RE, EN_DELEGATE_RE]) {
    re.lastIndex = 0;
    for (const match of text.matchAll(re)) {
      if (normalizeEngineAlias(match[1]) === normalizedCurrent) {
        return {
          matched: true,
          kind: 'phrase',
          targetAgent: normalizedCurrent,
          rawMatch: match[0].trim(),
          strippedPrompt: stripLeadingClause(text, match),
        };
      }
    }
  }

  return null;
}
