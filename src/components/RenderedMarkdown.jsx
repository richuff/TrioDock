import React, { useEffect, useId, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Code2, Copy, FileText, Image as ImageIcon } from 'lucide-react';
import { api } from '../client/api';
import { repairMarkdownTables } from '../state/markdown-tables';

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
  if (!source) return <pre {...props}>{children}</pre>;
  return (
    <div className="markdown-code-block">
      <div className="markdown-code-head">
        <span>{lang || 'text'}</span>
        <button type="button" className="markdown-code-copy" aria-label={copied ? '已复制代码' : '复制代码'} onClick={handleCopy}>
          {copied ? <><Check size={12} />已复制</> : <><Copy size={12} />复制</>}
        </button>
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
  if (['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'json', 'css', 'scss', 'html', 'htm', 'vue', 'java', 'c', 'cpp', 'sh', 'ps1', 'sql', 'yaml', 'yml', 'toml'].includes(ext)) {
    return <Code2 size={12} aria-hidden="true" />;
  }
  return <FileText size={12} aria-hidden="true" />;
}

function MarkdownLink({ href, children, ...props }) {
  const isExternal = !href || /^(?:https?|mailto):/i.test(href) || href.startsWith('#');
  let clean = '';
  let isFileOrDoc = false;
  if (!isExternal) {
    clean = href.replace(/^file:\/\/\/?/i, '');
    if (/^file:\/\//i.test(href)) {
      try { clean = decodeURIComponent(clean); } catch {}
    }
    const cleanNoHash = clean.split('#')[0];
    isFileOrDoc = /^file:\/\//i.test(href) ||
      /\.(md|markdown|txt|json|js|jsx|ts|tsx|mjs|cjs|py|html|htm|css|scss|vue|go|rs|java|c|cpp|sh|ps1|sql|yaml|yml|toml|png|jpg|jpeg|svg|webp)$/i.test(cleanNoHash) ||
      /^[a-zA-Z]:[\\/]/.test(cleanNoHash);
    if (isFileOrDoc) clean = cleanNoHash;
  }

  const handleClick = (e) => {
    if (!isFileOrDoc) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('triodock:open-preview', { detail: { path: clean } }));
  };

  if (isFileOrDoc) {
    return (
      <a
        href={href}
        onClick={handleClick}
        className="markdown-file-link"
        title={`在侧边栏预览：${clean}`}
        {...props}
      >
        {fileLinkIcon(clean)}
        <span>{children}</span>
      </a>
    );
  }
  return <a href={href} target="_blank" rel="noopener noreferrer" {...props}>{children}</a>;
}

const renderers = { pre: MarkdownPre, table: MarkdownTable, a: MarkdownLink };
const plainRenderers = { pre: StreamingPre, table: MarkdownTable, a: MarkdownLink };
const markdownPlugins = [[remarkGfm, { singleTilde: false }], repairMarkdownTables];

export function RenderedMarkdown({ children, diagrams = true }) {
  const prefix = `markdown-${useId()}-`;
  return <Markdown skipHtml remarkPlugins={markdownPlugins} components={diagrams ? renderers : plainRenderers}
    remarkRehypeOptions={{ clobberPrefix: prefix, footnoteLabel: '脚注', footnoteBackLabel: '返回正文' }}>{children}</Markdown>;
}
