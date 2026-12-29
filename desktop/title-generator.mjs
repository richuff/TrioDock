import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

const MIN_PROMPT_LEN = 10;
const MAX_TITLE_LEN = 36;
const OLLAMA_BASE = 'http://127.0.0.1:11434';
const EMBED_MODEL_RE = /embed|bge|minilm|nomic|rerank/i;

export function buildTitlePrompt(userPrompt) {
  const snippet = String(userPrompt || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  return [
    '请根据下面用户的第一条消息，生成一个简短准确的中文（若原文主要为英文则用英文）对话标题。',
    '要求：',
    '- 中文 6 到 14 个字，英文 3 到 6 个单词，直接概括核心目标',
    '- 不要加引号、书名号、句号、编号或任何前缀解释（如“标题：”）',
    '- 只输出标题本身这一行',
    '',
    `用户消息：${snippet}`,
  ].join('\n');
}

export function cleanGeneratedTitle(raw) {
  if (!raw) return '';
  const lines = String(raw)
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !/^(thinking|thought|debug|info|warn|error)\b[:：]/i.test(l) && !/^[>\s]*\|/.test(l));
  let line = lines[0] || '';
  if (!line) return '';
  line = line
    .replace(/^[-*#>\d.\s]+/, '')
    .replace(/^(?:标题|总结|Title|Summary)\s*[:：]\s*/i, '')
    .replace(/^[`"“”‘’《》【】\[\]（）()]+|[`"“”‘’《》【】\[\]（）()。！!？?；;，,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!line || line.length > 60) return '';
  if (/^(?:error|failed|exception|unauthorized|cannot|timeout)/i.test(line)) return '';
  return line.length > MAX_TITLE_LEN ? line.slice(0, MAX_TITLE_LEN).trim() : line;
}

export function fallbackTitle(userPrompt) {
  let s = String(userPrompt || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  s = s
    .replace(/^@(claude|antigravity|codex|opencode|codebuddy)\s+/i, '')
    .replace(/^(?:请|麻烦|帮忙|帮我|给我|请你|你可以|你和\s*[A-Za-z]+\s*|能不能|可不可以)+/, '')
    .replace(/(?:一下|吧|啊|呢|嘛|？|\?|！|!|。)+$/g, '')
    .trim();
  const clause = s.split(/[，,。；;\n]/).map(p => p.trim()).find(p => p.length >= 2) || s;
  return clause.length > 22 ? `${clause.slice(0, 22).trim()}…` : clause;
}

function runCommandText(file, args, { timeoutMs = 18_000, env = process.env, nodePath = '', packagedRuntime = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const isJsScript = !/\.(exe|cmd|bat|ps1)$/i.test(file) && process.platform === 'win32';
    const cmd = isJsScript ? (nodePath || process.execPath) : file;
    const spawnArgs = isJsScript ? [file, ...args] : args;
    const childEnv = { ...env };
    if (isJsScript && packagedRuntime && !nodePath) childEnv.ELECTRON_RUN_AS_NODE = '1';

    let proc;
    try {
      proc = spawn(cmd, spawnArgs, {
        cwd: tmpdir(),
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        env: childEnv,
      });
    } catch {
      finish('');
      return;
    }

    let stdout = '';
    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      finish('');
    }, timeoutMs);
    timer.unref?.();

    proc.stdout?.on('data', chunk => {
      if (stdout.length < 4096) stdout += String(chunk);
    });
    proc.once('error', () => finish(''));
    proc.once('close', code => {
      finish(code === 0 ? stdout : '');
    });
  });
}

async function tryWarmOllama(instruction, timeoutMs = 6_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 400);
  try {
    const psRes = await fetch(`${OLLAMA_BASE}/api/ps`, { signal: controller.signal });
    if (!psRes.ok) return '';
    const ps = await psRes.json();
    const models = Array.isArray(ps?.models) ? ps.models : [];
    const warm = models.find(m => m?.name && !EMBED_MODEL_RE.test(m.name));
    if (!warm) return '';

    clearTimeout(timer);
    const genCtrl = new AbortController();
    const genTimer = setTimeout(() => genCtrl.abort(), timeoutMs);
    try {
      const genRes = await fetch(`${OLLAMA_BASE}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: warm.name,
          prompt: instruction,
          stream: false,
          think: false,
          options: { num_predict: 40, temperature: 0.2 },
        }),
        signal: genCtrl.signal,
      });
      if (!genRes.ok) return '';
      const data = await genRes.json();
      return cleanGeneratedTitle(data?.response || '');
    } finally {
      clearTimeout(genTimer);
    }
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export async function generateConversationTitle({
  prompt,
  commands = {},
  nodePath = '',
  packagedRuntime = false,
  timeoutMs = 30_000,
  skipOllama = false,
} = {}) {
  const raw = String(prompt || '').trim();
  if (raw.length < MIN_PROMPT_LEN) return '';
  const instruction = buildTitlePrompt(raw);

  // 1. Zero-cost instant path if a local Ollama chat model is already warm in memory.
  if (!skipOllama) {
    const ollamaTitle = await tryWarmOllama(instruction, Math.min(8_000, timeoutMs));
    if (ollamaTitle) return ollamaTitle;
  }

  // 2. Claude Code Haiku (no session persistence, no tools, fast).
  if (commands.claude && !/\.(cmd|bat|ps1)$/i.test(commands.claude)) {
    const out = await runCommandText(
      commands.claude,
      ['--print', '--no-session-persistence', '--model', 'haiku', '--tools', '', '--max-turns', '1', instruction],
      { timeoutMs, nodePath, packagedRuntime },
    );
    const cleaned = cleanGeneratedTitle(out);
    if (cleaned) return cleaned;
  }

  // 3. CodeBuddy fast flash model (no tools).
  if (commands.codebuddy && !/\.(cmd|bat|ps1)$/i.test(commands.codebuddy)) {
    const out = await runCommandText(
      commands.codebuddy,
      ['--print', '--model', 'hy4.1-flash', '--max-turns', '1', '--tools', '', instruction],
      { timeoutMs, nodePath, packagedRuntime },
    );
    const cleaned = cleanGeneratedTitle(out);
    if (cleaned) return cleaned;
  }

  // 4. OpenCode free flash model (native exe only).
  if (commands.opencode && !/\.(cmd|bat|ps1)$/i.test(commands.opencode)) {
    const out = await runCommandText(
      commands.opencode,
      ['run', '-m', 'opencode/deepseek-v4.1-flash-free', instruction],
      { timeoutMs, nodePath, packagedRuntime },
    );
    const cleaned = cleanGeneratedTitle(out);
    if (cleaned) return cleaned;
  }

  // 5. Concise rule-based fallback if all AI backends are unavailable/timed out.
  return fallbackTitle(raw);
}
