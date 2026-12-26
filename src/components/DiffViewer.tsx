import React, { useEffect, useMemo, useState } from 'react';
import { createTwoFilesPatch } from 'diff';
import type { ThemedToken } from '@shikijs/core';

const grammars = {
  javascript: () => import('@shikijs/langs/javascript'),
  jsx: () => import('@shikijs/langs/jsx'),
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  jsonc: () => import('@shikijs/langs/jsonc'),
  css: () => import('@shikijs/langs/css'),
  scss: () => import('@shikijs/langs/scss'),
  html: () => import('@shikijs/langs/html'),
  vue: () => import('@shikijs/langs/vue'),
  xml: () => import('@shikijs/langs/xml'),
  python: () => import('@shikijs/langs/python'),
  shellscript: () => import('@shikijs/langs/shellscript'),
  powershell: () => import('@shikijs/langs/powershell'),
  batch: () => import('@shikijs/langs/batch'),
  yaml: () => import('@shikijs/langs/yaml'),
  toml: () => import('@shikijs/langs/toml'),
  sql: () => import('@shikijs/langs/sql'),
  c: () => import('@shikijs/langs/c'),
  cpp: () => import('@shikijs/langs/cpp'),
  csharp: () => import('@shikijs/langs/csharp'),
  java: () => import('@shikijs/langs/java'),
  rust: () => import('@shikijs/langs/rust'),
  go: () => import('@shikijs/langs/go'),
  dockerfile: () => import('@shikijs/langs/dockerfile'),
};

type Language = keyof typeof grammars;
const byExtension = new Map<string, Language>([
  ['js', 'javascript'], ['mjs', 'javascript'], ['cjs', 'javascript'], ['jsx', 'jsx'],
  ['ts', 'typescript'], ['mts', 'typescript'], ['cts', 'typescript'], ['tsx', 'tsx'],
  ['json', 'jsonc'], ['jsonc', 'jsonc'], ['css', 'css'], ['scss', 'scss'], ['html', 'html'],
  ['htm', 'html'], ['vue', 'vue'], ['xml', 'xml'], ['svg', 'xml'], ['py', 'python'], ['pyi', 'python'],
  ['sh', 'shellscript'], ['bash', 'shellscript'], ['zsh', 'shellscript'], ['ps1', 'powershell'],
  ['bat', 'batch'], ['cmd', 'batch'], ['yaml', 'yaml'], ['yml', 'yaml'], ['toml', 'toml'],
  ['sql', 'sql'], ['c', 'c'], ['h', 'c'], ['cpp', 'cpp'], ['cc', 'cpp'], ['hpp', 'cpp'],
  ['cs', 'csharp'], ['java', 'java'], ['rs', 'rust'], ['go', 'go'], ['dockerfile', 'dockerfile'],
]);

function languageFor(path: string) {
  const file = path.split(/[/\\]/).at(-1)?.toLowerCase() || '';
  if (file === 'dockerfile' || file.startsWith('dockerfile.')) return 'dockerfile';
  return byExtension.get(file.split('.').at(-1) || '');
}

const themes = { light: 'github-light-default', dark: 'github-dark-default' };

async function createDiffHighlighter() {
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark] = await Promise.all([
    import('@shikijs/core'), import('@shikijs/engine-javascript'),
    import('@shikijs/themes/github-light-default'), import('@shikijs/themes/github-dark-default'),
  ]);
  return createHighlighterCore({ langs: [], themes: [light.default, dark.default], engine: createJavaScriptRegexEngine() });
}

let highlighter: ReturnType<typeof createDiffHighlighter> | undefined;
const loadedGrammars = new Map<Language, Promise<void>>();

type DiffLine = { text: string; kind: 'plain' | 'hunk' | 'meta' | 'ins' | 'del' };
type Hunk = { before: DiffLine[]; after: DiffLine[] };

function readDiff(patch: string) {
  const hunks: Hunk[] = [];
  let remainingOld = 0;
  let remainingNew = 0;
  const lines = patch.split(/\r?\n/).map((text): DiffLine => {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(text);
    if (header) {
      hunks.push({ before: [], after: [] });
      remainingOld = Number(header[1] ?? 1);
      remainingNew = Number(header[2] ?? 1);
      return { text, kind: 'hunk' };
    }

    const hunk = hunks.at(-1);
    if (hunk && (remainingOld > 0 || remainingNew > 0)) {
      const marker = text[0];
      if (marker === '+' || marker === '-' || marker === ' ') {
        const line: DiffLine = { text, kind: marker === '+' ? 'ins' : marker === '-' ? 'del' : 'plain' };
        if (marker !== '+') { hunk.before.push(line); remainingOld--; }
        if (marker !== '-') { hunk.after.push(line); remainingNew--; }
        return line;
      }
    }

    if (/^(?:diff |index |---(?:\s|$)|\+\+\+(?:\s|$)|\\ )/.test(text)) return { text, kind: 'meta' };
    return { text, kind: text.startsWith('+') ? 'ins' : text.startsWith('-') ? 'del' : 'plain' };
  });
  return { lines, hunks };
}

async function highlightDiff(hunks: Hunk[], lang: Language) {
  const syntax = await (highlighter ??= createDiffHighlighter());
  if (!loadedGrammars.has(lang)) {
    const loading = grammars[lang]().then(module => syntax.loadLanguage(module.default)).catch(error => {
      loadedGrammars.delete(lang);
      throw error;
    });
    loadedGrammars.set(lang, loading);
  }
  await loadedGrammars.get(lang);

  const tokensByLine = new Map<DiffLine, ThemedToken[]>();
  function tokenize(lines: DiffLine[], removedOnly = false) {
    const source = lines.map(line => line.text.slice(1)).join('\n');
    const { tokens } = syntax.codeToTokens(source, { lang, themes, defaultColor: 'light-dark()' });
    lines.forEach((line, index) => {
      if (!removedOnly || line.kind === 'del') tokensByLine.set(line, tokens[index] || []);
    });
  }

  for (const hunk of hunks) {
    // Tokenize the two versions independently so edits to comments and strings don't leak across the diff.
    if (hunk.before.some(line => line.kind === 'del')) tokenize(hunk.before, true);
    if (hunk.after.length) tokenize(hunk.after);
  }
  return tokensByLine;
}

type DiffBlock = {
  path: string;
  oldPath?: string;
  patch?: { text?: string };
  before?: string;
  after?: string;
  binary?: boolean;
  aggregate?: boolean;
};

export function DiffViewer({ block }: { block: DiffBlock }) {
  const patch = useMemo(() => block.patch?.text ?? (block.before !== undefined || block.after !== undefined
    ? createTwoFilesPatch(block.oldPath || block.path, block.path, block.before || '', block.after || '') : ''), [block]);
  const diff = useMemo(() => readDiff(patch), [patch]);
  const language = block.aggregate ? undefined : languageFor(block.path);
  const [highlighted, setHighlighted] = useState<{ diff: typeof diff; language: Language; tokens: Map<DiffLine, ThemedToken[]> }>();

  useEffect(() => {
    if (!language || !diff.hunks.length || patch.length >= 150_000) return;
    let active = true;
    highlightDiff(diff.hunks, language).then(tokens => {
      if (active) setHighlighted({ diff, language, tokens });
    }).catch(() => { /* The plain diff remains readable if a grammar fails to load. */ });
    return () => { active = false; };
  }, [diff, language, patch.length]);

  if (!patch) return <small>{block.binary ? '二进制文件' : '执行器仅提供了文件路径'}</small>;
  const tokens = highlighted?.diff === diff && highlighted.language === language ? highlighted.tokens : undefined;
  return <pre className="diff-code" tabIndex={0} aria-label="代码变更"><code className="diff-lines">
    {diff.lines.map((line, index) => {
      const parts = tokens?.get(line);
      return <span className={`diff-line ${line.kind}`} key={index}>
        <i aria-hidden="true">{index + 1}</i>
        <span className="diff-content">{parts?.length ? <>
          <span className="diff-marker">{line.text[0]}</span>
          {parts.map((token, tokenIndex) => <span className="diff-token" key={tokenIndex} style={{ color: token.htmlStyle?.color }}>{token.content}</span>)}
        </> : line.text}</span>
      </span>;
    })}
  </code></pre>;
}
