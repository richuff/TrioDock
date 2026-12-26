function stripFencedCode(text) {
  return String(text || '').replace(/```[\s\S]*?```/g, '\n');
}

function cleanInlineMarkdown(text) {
  return String(text || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitLabelAndDesc(rawBody) {
  const cleaned = cleanInlineMarkdown(rawBody);
  const recommended = /[（(]\s*(?:推荐|recommended|默认推荐)\s*[）)]/i.test(cleaned);
  const body = cleaned.replace(/\s*[（(]\s*(?:推荐|recommended|默认推荐)\s*[）)]\s*/gi, '').trim();
  const parts = body.split(/[；;。]/).map(s => s.trim()).filter(Boolean);
  const firstClause = parts[0] || body;
  const label = firstClause.length > 42 ? firstClause.slice(0, 42) + '…' : firstClause;
  const description = body.length > label.length ? body : '';
  return { label, description, fullText: body, recommended };
}

function findQuestionBefore(lines, firstOptLine) {
  for (let i = firstOptLine - 1; i >= Math.max(0, firstOptLine - 3); i--) {
    const line = cleanInlineMarkdown(lines[i].replace(/^[-*+]\s+/, ''));
    if (!line) continue;
    if (line.length <= 120) return line.replace(/[:：]\s*$/, '');
  }
  return '';
}

function findClosingPrompt(lines, lastOptLine) {
  for (let i = lines.length - 1; i > lastOptLine; i--) {
    const line = cleanInlineMarkdown(lines[i]);
    if (!line) continue;
    if (/(?:选择|选哪|回复|告诉我|倾向|决定|确认|[A-F]\s*\/\s*[A-F]|[？?])/i.test(line) && line.length <= 140) {
      return line;
    }
    break;
  }
  return '';
}

/**
 * Extract interactive single-choice options (A / B / C... or explicit numbered choices)
 * from an assistant markdown message. Returns null when the text is ordinary prose.
 */
export function extractChoices(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const text = stripFencedCode(rawText);
  const lines = text.split(/\r?\n/);

  // 1) Lettered choice blocks: "- **A（推荐）**：...", "A. ...", "A、...", "选项 A：...", "方案 B: ..."
  const letterRe = /^\s*(?:[-*+]\s+)?(?:(?:选项|方案)\s*)?(?:\*\*|__)?([A-F])(?:\*\*|__)?(?:\s*[（(]\s*(推荐|recommended|默认推荐)\s*[）)])?(?:\*\*|__)?\s*[.:：、)）]\s*(.+)$/i;
  const letterGroups = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = letterRe.exec(line);
    if (match) {
      const id = match[1].toUpperCase();
      const recInPrefix = Boolean(match[2]);
      const rest = match[3].trim();
      const parsed = splitLabelAndDesc(rest);
      const opt = {
        id,
        label: parsed.label,
        description: parsed.description,
        fullText: parsed.fullText,
        recommended: recInPrefix || parsed.recommended,
        lineIndex: i,
      };
      if (id === 'A' && !current) {
        current = [opt];
      } else if (current && id.charCodeAt(0) === current[current.length - 1].id.charCodeAt(0) + 1) {
        current.push(opt);
      } else {
        if (current && current.length >= 2) letterGroups.push(current);
        current = id === 'A' ? [opt] : null;
      }
    } else if (current && line.trim() !== '' && !/^\s{2,}/.test(line)) {
      if (current.length >= 2) letterGroups.push(current);
      current = null;
    }
  }
  if (current && current.length >= 2) letterGroups.push(current);

  if (letterGroups.length > 0) {
    const chosen = letterGroups[letterGroups.length - 1];
    const firstIdx = chosen[0].lineIndex;
    const lastIdx = chosen[chosen.length - 1].lineIndex;
    const question = findClosingPrompt(lines, lastIdx) || findQuestionBefore(lines, firstIdx) || '请选择一个方案';
    return {
      question,
      options: chosen.map(({ lineIndex, ...opt }) => opt),
    };
  }

  // 2) Explicit numbered choice prompt (only when the text explicitly asks user to pick)
  const hasExplicitChoicePrompt = /(?:请选择|选哪个|选哪项|你倾向|回复\s*[1-9]|选择\s*[1-9]\s*(?:\/|或|还是)\s*[1-9]|[1-9]\s*还是\s*[1-9]|告诉我.*选)/i.test(text);
  if (!hasExplicitChoicePrompt) return null;

  const numRe = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?([1-6])(?:\*\*|__)?\s*[.:：、)）]\s*(.+)$/;
  const numGroups = [];
  let numGroup = null;
  for (let i = 0; i < lines.length; i++) {
    const match = numRe.exec(lines[i]);
    if (match) {
      const n = Number(match[1]);
      const parsed = splitLabelAndDesc(match[2].trim());
      const opt = {
        id: String(n),
        label: parsed.label,
        description: parsed.description,
        fullText: parsed.fullText,
        recommended: parsed.recommended,
        lineIndex: i,
      };
      if (n === 1 && !numGroup) {
        numGroup = [opt];
      } else if (numGroup && n === Number(numGroup[numGroup.length - 1].id) + 1) {
        numGroup.push(opt);
      } else {
        if (numGroup && numGroup.length >= 2) numGroups.push(numGroup);
        numGroup = n === 1 ? [opt] : null;
      }
    } else if (numGroup && lines[i].trim() !== '' && !/^\s{2,}/.test(lines[i])) {
      if (numGroup.length >= 2) numGroups.push(numGroup);
      numGroup = null;
    }
  }
  if (numGroup && numGroup.length >= 2) numGroups.push(numGroup);

  if (numGroups.length > 0) {
    const chosen = numGroups[numGroups.length - 1];
    const firstIdx = chosen[0].lineIndex;
    const lastIdx = chosen[chosen.length - 1].lineIndex;
    const question = findClosingPrompt(lines, lastIdx) || findQuestionBefore(lines, firstIdx) || '请选择一项继续';
    return {
      question,
      options: chosen.map(({ lineIndex, ...opt }) => opt),
    };
  }

  return null;
}
