import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { systemTool } from './process.mjs';

const MIN_PROMPT_LEN = 10;
const MAX_TITLE_LEN = 36;
const MIN_STAGE_BUDGET = 200;
const MAX_CONCURRENT_TITLES = 2;
const OLLAMA_BASE = 'http://127.0.0.1:11434';
const EMBED_MODEL_RE = /embed|bge|minilm|nomic|rerank/i;

let activeTitles = 0;
const titleWaiters = [];

async function withTitleSlot(task) {
  if (activeTitles < MAX_CONCURRENT_TITLES) activeTitles += 1;
  else await new Promise(resolve => titleWaiters.push(resolve));
  try {
    return await task();
  } finally {
    // Hand the slot directly to the next waiter so a fresh caller cannot barge in.
    const next = titleWaiters.shift();
    if (next) next();
    else activeTitles -= 1;
  }
}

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
    .filter(l => l && !/^```/.test(l) && !/^(thinking|thought|debug|info|warn|error)\b[:：]/i.test(l) && !/^[>\s]*\|/.test(l));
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
    .replace(/^(?:@(?:claude|antigravity|codex|opencode|codebuddy|deepseek(?:\s+harness)?|dsh)\s+)+/i, '')
    .replace(/^(?:请|麻烦|帮忙|帮我|给我|请你|你可以|你和\s*[A-Za-z]+\s*|能不能|可不可以)+/, '')
    .replace(/(?:一下|吧|啊|呢|嘛|？|\?|！|!|。)+$/g, '')
    .trim();
  const clause = s.split(/[，,。；;\n]/).map(p => p.trim()).find(p => p.length >= 2) || s;
  return clause.length > 22 ? `${clause.slice(0, 22).trim()}…` : clause;
}

export function resolveCommandSpawn(file, args = [], {
  env = process.env,
  nodePath = '',
  packagedRuntime = false,
  platform = process.platform,
} = {}) {
  const isJsScript = !/\.(exe|cmd|bat|ps1)$/i.test(String(file || '')) && platform === 'win32';
  const command = isJsScript ? (nodePath || process.execPath) : file;
  const spawnArgs = isJsScript ? [file, ...args] : args;
  const childEnv = { ...env };
  // Packaged Electron (or the packager-provided nodePath) must opt into Node mode for JS CLI entrypoints.
  if (isJsScript && packagedRuntime) childEnv.ELECTRON_RUN_AS_NODE = '1';
  return { command, args: spawnArgs, env: childEnv, isJsScript };
}

function terminateTitleProcess(proc) {
  return new Promise(resolve => {
    if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) { resolve(); return; }
    let done = false;
    let cap;
    const finish = () => {
      if (done) return;
      done = true;
      if (cap) clearTimeout(cap);
      resolve();
    };
    proc.once('close', finish);
    cap = setTimeout(() => {
      try { proc.kill(); } catch {}
      finish();
    }, 1500);
    if (process.platform === 'win32') {
      try {
        const killer = spawn(systemTool('taskkill.exe'), ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
        killer.once('error', () => { try { proc.kill(); } catch {} });
        killer.unref?.();
        return;
      } catch {}
    }
    try { proc.kill('SIGKILL'); } catch { finish(); }
  });
}

export function runCommandText(file, args, { timeoutMs = 18_000, env = process.env, nodePath = '', packagedRuntime = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    let timedOut = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(val);
    };
    const launch = resolveCommandSpawn(file, args, { env, nodePath, packagedRuntime });

    let proc;
    try {
      proc = spawn(launch.command, launch.args, {
        cwd: tmpdir(),
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        env: launch.env,
      });
    } catch {
      finish('');
      return;
    }

    let stdout = '';
    timer = setTimeout(() => {
      timedOut = true;
      // Wait for the hung CLI (and its process tree on Windows) to exit before
      // resolving so the caller's title-generation concurrency slot is not released early.
      void terminateTitleProcess(proc).then(() => finish(''));
    }, timeoutMs);
    timer.unref?.();

    proc.stdout?.on('data', chunk => {
      if (stdout.length < 4096) stdout += String(chunk);
    });
    proc.once('error', () => finish(''));
    proc.once('close', code => {
      finish(!timedOut && code === 0 ? stdout : '');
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

export function generateConversationTitle(options = {}) {
  const raw = String(options.prompt || '').trim();
  if (raw.length < MIN_PROMPT_LEN) return Promise.resolve('');
  return withTitleSlot(() => generateTitleNow({ ...options, prompt: raw }));
}

async function generateTitleNow({
  prompt,
  commands = {},
  nodePath = '',
  packagedRuntime = false,
  timeoutMs = 30_000,
  skipOllama = false,
} = {}) {
  const instruction = buildTitlePrompt(prompt);
  // One shared deadline across Ollama + every CLI backend so fallback always lands within timeoutMs.
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  const remaining = () => Math.max(0, deadline - Date.now());

  // 1. Zero-cost instant path if a local Ollama chat model is already warm in memory.
  if (!skipOllama && remaining() >= 600) {
    const ollamaTitle = await tryWarmOllama(instruction, Math.min(8_000, remaining()));
    if (ollamaTitle) return ollamaTitle;
  }

  // 2-4. Try available CLIs in order, sharing the remaining deadline fairly.
  const cliStages = [
    ['claude', [
      '--print', '--no-session-persistence', '--model', 'haiku',
      '--permission-mode', 'dontAsk', '--tools', '', '--max-turns', '1', instruction,
    ]],
    ['codebuddy', [
      '--print', '--model', 'hy4.1-flash', '--permission-mode', 'dontAsk',
      '--max-turns', '1', '--tools', '', instruction,
    ]],
    ['opencode', [
      'run', '-m', 'opencode/deepseek-v4.1-flash-free', instruction,
    ]],
  ].filter(([key]) => commands[key] && !/\.(cmd|bat|ps1)$/i.test(commands[key]));

  for (let index = 0; index < cliStages.length; index += 1) {
    const [key, args] = cliStages[index];
    const budget = remaining();
    if (budget < MIN_STAGE_BUDGET) break;
    const stagesLeft = cliStages.length - index;
    const stageBudget = Math.max(MIN_STAGE_BUDGET, Math.min(budget, Math.floor(budget / stagesLeft)));
    const out = await runCommandText(commands[key], args, { timeoutMs: stageBudget, nodePath, packagedRuntime });
    const title = cleanGeneratedTitle(out);
    if (title) return title;
  }

  // 5. Concise rule-based fallback if all AI backends are unavailable/timed out.
  return fallbackTitle(prompt);
}
