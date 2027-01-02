import { runCommandText } from './title-generator.mjs';

const OLLAMA_BASE = 'http://127.0.0.1:11434';
const EMBED_MODEL_RE = /embed|bge|minilm|nomic|rerank/i;
const MAX_PREDICTION_LEN = 64;
const MIN_STAGE_BUDGET = 250;
const MAX_CONCURRENT_PREDICTIONS = 1;

let activePredictions = 0;

export function buildPredictPrompt(turns = []) {
  const safeTurns = Array.isArray(turns) ? turns.slice(-3) : [];
  if (!safeTurns.length) return '';
  const transcript = safeTurns
    .map(t => {
      const role = t?.role === 'assistant' ? '助手' : '用户';
      const maxLen = t?.role === 'assistant' ? 700 : 300;
      const body = String(t?.text || '').replace(/```[\s\S]*?```/g, '[代码块]').replace(/\s+/g, ' ').trim();
      const snippet = body.length > maxLen ? `${body.slice(0, maxLen)}…` : body;
      return snippet ? `${role}：${snippet}` : '';
    })
    .filter(Boolean)
    .join('\n');
  if (!transcript) return '';
  return [
    '请根据下面的对话，预测用户接下来**最可能直接发送的下一句话**（追问、确认、继续推进或修复指令）。',
    '要求：',
    '- 与对话保持同一语言，中文控制在 4 到 26 个字，英文不超过 12 个单词',
    '- 必须具体、自然、可直接发送；不要输出空泛的“好的”“继续”“谢谢”',
    '- 不要加引号、编号、解释或任何前缀（如“下一句：”“建议：”）',
    '- 只输出预测的这一句话本身',
    '',
    transcript,
    '',
    '用户最可能的下一句：',
  ].join('\n');
}

export function cleanPredictedPrompt(raw) {
  if (!raw) return '';
  const lines = String(raw)
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !/^```/.test(l) && !/^(thinking|thought|debug|info|warn|error)\b[:：]/i.test(l));
  let line = lines[0] || '';
  if (!line) return '';
  line = line
    .replace(/^[-*#>\d.\s]+/, '')
    .replace(/^(?:下一句|用户最可能的下一句|预测|建议|追问|Next|Suggestion|Prompt)\s*[:：]\s*/i, '')
    .replace(/^[`"“”‘’《》【】「」『』\[\]]+|[`"“”‘’《》【】「」『』\[\]]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!line || line.length < 2 || line.length > MAX_PREDICTION_LEN) return '';
  if (/^(?:error|failed|exception|unauthorized|cannot|timeout|429\b|rate\s+limit)/i.test(line)) return '';
  if (/^(?:好的|好|行|ok|okay|yes|thanks|thank you|谢谢|继续)[。.!！]?$/i.test(line)) return '';
  return line;
}

async function tryWarmOllamaPredict(instruction, timeoutMs = 4_500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 350);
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
          options: { num_predict: 48, temperature: 0.3 },
        }),
        signal: genCtrl.signal,
      });
      if (!genRes.ok) return '';
      const data = await genRes.json();
      return cleanPredictedPrompt(data?.response || '');
    } finally {
      clearTimeout(genTimer);
    }
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export async function generateNextPromptPrediction({
  turns = [],
  commands = {},
  nodePath = '',
  packagedRuntime = false,
  timeoutMs = 14_000,
  skipOllama = false,
} = {}) {
  const instruction = buildPredictPrompt(turns);
  if (!instruction) return '';
  if (activePredictions >= MAX_CONCURRENT_PREDICTIONS) return '';
  activePredictions += 1;
  try {
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    const remaining = () => Math.max(0, deadline - Date.now());

    // 1. Instant zero-cost path when a local Ollama chat model is already warm in memory.
    if (!skipOllama && remaining() >= 500) {
      const local = await tryWarmOllamaPredict(instruction, Math.min(4_500, remaining()));
      if (local) return local;
    }

    // 2. Fast lightweight CLI fallback sharing remaining deadline.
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
      const prediction = cleanPredictedPrompt(out);
      if (prediction) return prediction;
    }

    return '';
  } finally {
    activePredictions -= 1;
  }
}
