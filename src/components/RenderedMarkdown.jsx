import React, { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Code2, Copy, CornerDownLeft, Eye, FileText, Image as ImageIcon, MessageSquareQuote, WrapText } from 'lucide-react';
import { api, isDesktop } from '../client/api';
import { repairMarkdownTables } from '../state/markdown-tables';
import { parseMarkdownFileHref, safeMarkdownUrl } from '../state/file-links';

function MermaidDiagram({ source }) {
  const frame = useRef(null);
  const [url, setUrl] = useState('');
  const [height, setHeight] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let previewUrl;
    const timeout = setTimeout(() => setFailed(true), 20_000);
    const receive = event => {
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null' || event.data?.type !== 'triodock:mermaid') return;
      if (event.data.failed === true) {
        clearTimeout(timeout);
        setFailed(true);
      } else if (Number.isFinite(event.data.height) && event.data.height > 0) {
        clearTimeout(timeout);
        setHeight(Math.min(Math.ceil(event.data.height), 16_000));
      }
    };
    window.addEventListener('message', receive);
    api.preview('mermaid', source).then(result => {
      previewUrl = result;
      if (active) setUrl(result);
      else void api.releasePreview(result);
    }).catch(() => {
      clearTimeout(timeout);
      if (active) setFailed(true);
    });
    return () => {
      active = false;
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      if (previewUrl) void api.releasePreview(previewUrl);
    };
  }, [source]);

  return <figure className="mermaid-diagram">
    {failed ? <><p role="status">暂时无法渲染此图表。</p><pre><code>{source}</code></pre></> : <>
      {!height && <p role="status">正在渲染图表…</p>}
      {url && <iframe className="mermaid-frame" ref={frame} title="Mermaid 图表" src={url}
        sandbox="allow-scripts" referrerPolicy="no-referrer" style={{ height: height || 1 }} />}
      {height > 0 && <details><summary>查看 Mermaid 源码</summary><pre><code>{source}</code></pre></details>}
    </>}
  </figure>;
}

function MarkdownPre({ node, children, diagrams = true, ...props }) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const timerRef = useRef(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  const code = node?.children[0];
  const rawClass = code?.properties?.className;
  const langMatch = Array.isArray(rawClass) ? rawClass.find(c => typeof c === 'string' && c.startsWith('language-')) : '';
  const lang = langMatch ? langMatch.slice('language-'.length) : '';
  const source = code?.tagName === 'code'
    ? code.children.map(part => part.type === 'text' ? part.value : '').join('').trimEnd()
    : '';
  if (diagrams && lang === 'mermaid' && source) {
    return <MermaidDiagram key={source} source={source} />;
  }
  const handleCopy = () => {
    if (!source) return;
    void api.copy(source).then(() => {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  const handleInsert = () => {
    if (!source) return;
    const fenced = '```' + (lang || '') + '\n' + source.slice(0, 4000) + '\n```';
    window.dispatchEvent(new CustomEvent('triodock:insert-composer', { detail: { text: fenced } }));
  };
  const handleSideAsk = () => {
    if (!source) return;
    const fenced = '```' + (lang || '') + '\n' + source.slice(0, 2000) + '\n```';
    window.dispatchEvent(new CustomEvent('triodock:side-question', { detail: { text: fenced } }));
  };
  const canPreview = ['html', 'htm', 'svg', 'md', 'markdown'].includes((lang || '').toLowerCase());
  const handlePreview = () => {
    if (!source || !canPreview) return;
    const lower = lang.toLowerCase();
    const isSvg = lower === 'svg';
    const isMd = lower === 'md' || lower === 'markdown';
    const content = isSvg
      ? `<!doctype html><html><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fff;">${source}</body></html>`
      : source;
    const ext = isMd ? 'md' : 'html';
    window.dispatchEvent(new CustomEvent('triodock:open-preview', {
      detail: { path: `snippet.${ext}`, content, virtual: true, nonce: Date.now() },
    }));
  };
  if (!source) return <pre {...props}>{children}</pre>;
  return (
    <div className={`markdown-code-block${wrapped ? ' is-wrapped' : ''}`}>
      <div className="markdown-code-head">
        <span>{lang || 'text'}</span>
        <div className="markdown-code-actions">
          {canPreview && (
            <button
              type="button"
              className="markdown-code-copy"
              aria-label="在侧边栏实时预览"
              title="在右侧边栏实时预览"
              onClick={handlePreview}
            >
              <Eye size={12} />预览
            </button>
          )}
          <button
            type="button"
            className="markdown-code-copy"
            aria-label="用这段代码打开侧问"
            title="在右侧侧问中提问这段代码"
            onClick={handleSideAsk}
          >
            <MessageSquareQuote size={12} />侧问
          </button>
          <button
            type="button"
            className={`markdown-code-copy${wrapped ? ' is-active' : ''}`}
            aria-label={wrapped ? '关闭自动换行' : '开启自动换行'}
            aria-pressed={wrapped}
            title={wrapped ? '关闭自动换行' : '自动换行'}
            onClick={() => setWrapped(v => !v)}
          >
            <WrapText size={12} />换行
          </button>
          <button
            type="button"
            className="markdown-code-copy"
            aria-label="引用代码块到输入框"
            title="引用到输入框"
            onClick={handleInsert}
          >
            <CornerDownLeft size={12} />引用
          </button>
          <button type="button" className="markdown-code-copy" aria-label={copied ? '已复制代码' : '复制代码'} onClick={handleCopy}>
            {copied ? <><Check size={12} />已复制</> : <><Copy size={12} />复制</>}
          </button>
        </div>
      </div>
      <pre {...props}>{children}</pre>
    </div>
  );
}

function StreamingPre(props) {
  return <MarkdownPre {...props} diagrams={false} />;
}

function MarkdownTable({ node, children, ...props }) {
  return <div className="markdown-table-scroll" tabIndex={0} role="region" aria-label="表格">
    <table {...props}>{children}</table>
  </div>;
}

function fileLinkIcon(path) {
  const ext = String(path || '').split('.').at(-1)?.toLowerCase() || '';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'].includes(ext)) return <ImageIcon size={12} aria-hidden="true" />;
  if ([
    'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'mts', 'cts',
    'cs', 'xaml', 'csproj', 'sln', 'razor', 'cshtml',
    'py', 'go', 'rs', 'java', 'kt', 'swift', 'dart', 'rb', 'php', 'lua',
    'c', 'cc', 'cpp', 'cxx', 'h', 'hpp',
    'json', 'css', 'scss', 'html', 'htm', 'xml', 'vue',
    'sh', 'ps1', 'bat', 'cmd', 'sql', 'yaml', 'yml', 'toml', 'gradle', 'cmake',
  ].includes(ext)) {
    return <Code2 size={12} aria-hidden="true" />;
  }
  return <FileText size={12} aria-hidden="true" />;
}

function MarkdownLink({ href, children, ...props }) {
  const parsed = parseMarkdownFileHref(href);

  const handleClick = (e) => {
    if (!parsed) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('triodock:open-preview', {
      detail: { path: parsed.path, line: parsed.line },
    }));
  };

  if (parsed) {
    const title = parsed.line ? `在侧边栏预览：${parsed.path}（第 ${parsed.line} 行）` : `在侧边栏预览：${parsed.path}`;
    return (
      <a
        href={href}
        onClick={handleClick}
        className="markdown-file-link"
        title={title}
        {...props}
      >
        {fileLinkIcon(parsed.path)}
        <span>{children}</span>
      </a>
    );
  }
  const safeHref = safeMarkdownUrl(href);
  const isWeb = Boolean(safeHref && /^https?:\/\//i.test(safeHref));
  if (isWeb) {
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        title={`在侧边栏打开：${safeHref}（Ctrl/中键在新浏览器打开）`}
        onClick={e => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          const openMode = typeof window !== 'undefined' ? window.__triodockLinkOpenMode : 'sidebar';
          if (openMode === 'external') {
            if (isDesktop && api.openExternal) {
              void Promise.resolve(api.openExternal(safeHref)).catch(() => window.open(safeHref, '_blank', 'noopener,noreferrer'));
            } else {
              window.open(safeHref, '_blank', 'noopener,noreferrer');
            }
            return;
          }
          window.dispatchEvent(new CustomEvent('triodock:open-browser', {
            detail: { url: safeHref, nonce: Date.now() },
          }));
        }}
        {...props}
      >
        {children}
      </a>
    );
  }
  return <a href={safeHref || href} target="_blank" rel="noopener noreferrer" {...props}>{children}</a>;
}

const renderers = { pre: MarkdownPre, table: MarkdownTable, a: MarkdownLink };
const plainRenderers = { pre: StreamingPre, table: MarkdownTable, a: MarkdownLink };
const markdownPlugins = [[remarkGfm, { singleTilde: false }], repairMarkdownTables];

export const RenderedMarkdown = memo(function RenderedMarkdown({ children, diagrams = true }) {
  const prefix = `markdown-${useId()}-`;
  const remarkRehypeOptions = useMemo(
    () => ({ clobberPrefix: prefix, footnoteLabel: '脚注', footnoteBackLabel: '返回正文' }),
    [prefix],
  );
  return <Markdown skipHtml urlTransform={safeMarkdownUrl} remarkPlugins={markdownPlugins} components={diagrams ? renderers : plainRenderers}
    remarkRehypeOptions={remarkRehypeOptions}>{children}</Markdown>;
});
