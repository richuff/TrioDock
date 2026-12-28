import type { ThemedToken } from '@shikijs/core';

export const SHIKI_THEMES = {
  light: 'github-light-default',
  dark: 'github-dark-default',
} as const;

export const grammars = {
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

export type Language = keyof typeof grammars;

const byExtension = new Map<string, Language>([
  ['js', 'javascript'], ['mjs', 'javascript'], ['cjs', 'javascript'], ['jsx', 'jsx'],
  ['ts', 'typescript'], ['mts', 'typescript'], ['cts', 'typescript'], ['tsx', 'tsx'],
  ['json', 'jsonc'], ['jsonc', 'jsonc'], ['css', 'css'], ['scss', 'scss'], ['html', 'html'],
  ['htm', 'html'], ['vue', 'vue'], ['xml', 'xml'], ['svg', 'xml'], ['py', 'python'], ['pyi', 'python'],
  ['sh', 'shellscript'], ['bash', 'shellscript'], ['zsh', 'shellscript'], ['ps1', 'powershell'],
  ['psm1', 'powershell'], ['bat', 'batch'], ['cmd', 'batch'], ['yaml', 'yaml'], ['yml', 'yaml'],
  ['toml', 'toml'], ['sql', 'sql'], ['c', 'c'], ['h', 'c'], ['cpp', 'cpp'], ['cc', 'cpp'],
  ['hpp', 'cpp'], ['cs', 'csharp'], ['java', 'java'], ['rs', 'rust'], ['go', 'go'],
  ['dockerfile', 'dockerfile'],
]);

export function languageFor(filePath: string): Language | undefined {
  const file = String(filePath || '').split(/[/\\]/).at(-1)?.toLowerCase() || '';
  if (file === 'dockerfile' || file.startsWith('dockerfile.')) return 'dockerfile';
  return byExtension.get(file.split('.').at(-1) || '');
}

async function createSharedHighlighter() {
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark] = await Promise.all([
    import('@shikijs/core'),
    import('@shikijs/engine-javascript'),
    import('@shikijs/themes/github-light-default'),
    import('@shikijs/themes/github-dark-default'),
  ]);
  return createHighlighterCore({
    langs: [],
    themes: [light.default, dark.default],
    engine: createJavaScriptRegexEngine(),
  });
}

let highlighterPromise: ReturnType<typeof createSharedHighlighter> | undefined;
const loadedGrammars = new Map<Language, Promise<void>>();

export async function ensureLanguage(lang: Language) {
  const syntax = await (highlighterPromise ??= createSharedHighlighter());
  if (!loadedGrammars.has(lang)) {
    const loading = grammars[lang]()
      .then(module => syntax.loadLanguage(module.default))
      .catch(error => {
        loadedGrammars.delete(lang);
        throw error;
      });
    loadedGrammars.set(lang, loading);
  }
  await loadedGrammars.get(lang);
  return syntax;
}

export async function highlightCodeLines(source: string, lang: Language): Promise<ThemedToken[][] | null> {
  if (!source || !lang || source.length >= 150_000) return null;
  const lineCount = source.split(/\r?\n/).length;
  if (lineCount > 4000) return null;
  const syntax = await ensureLanguage(lang);
  const { tokens } = syntax.codeToTokens(source, {
    lang,
    themes: SHIKI_THEMES,
    defaultColor: 'light-dark()',
  });
  return tokens;
}
