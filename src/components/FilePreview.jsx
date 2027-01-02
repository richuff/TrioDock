import React, { Suspense, lazy, useEffect, useState, useMemo, useRef } from 'react';
import { ArrowLeft, Copy, Check, FolderOpen, FileText, Code2, Image as ImageIcon, AlertCircle } from 'lucide-react';
import { api } from '../client/api';
import { RenderedMarkdown } from './RenderedMarkdown';
const DiffViewer = lazy(() => import('./DiffViewer').then(m => ({ default: m.DiffViewer })));
import { highlightCodeLines, languageFor } from '../state/syntax-highlight';

function extractContentFromPatch(patchText) {
  if (!patchText) return '';
  const lines = patchText.split(/\r?\n/);
  const result = [];
  let inHunk = false;
  for (const line of lines) {
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    if (inHunk) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        result.push(line.slice(1));
      } else if (line.startsWith(' ')) {
        result.push(line.slice(1));
      }
    }
  }
  return result.join('\n');
}

function getFileType(filePath) {
  if (!filePath) return 'text';
  const ext = filePath.split('.').at(-1)?.toLowerCase() || '';
  if (['md', 'markdown'].includes(ext)) return 'markdown';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'].includes(ext)) return 'image';
  if (['html', 'htm'].includes(ext)) return 'html';
  return 'code';
}

export function FilePreview({ file, activeWorkspace, onBack, backLabel }) {
  const filePath = file?.path || '';
  const isVirtual = Boolean(file?.virtual);
  const virtualContent = typeof file?.content === 'string' ? file.content : '';
  const hasPatch = Boolean(file?.patch?.text);
  const fileType = useMemo(() => getFileType(filePath), [filePath]);
  const language = useMemo(() => languageFor(filePath), [filePath]);
  const [viewMode, setViewMode] = useState(hasPatch && file?.preferDiff ? 'diff' : 'source');
  const [data, setData] = useState({ loading: true, content: '', dataUrl: '', resolvedPath: '', fromDisk: false, fromAttachment: false });
  useEffect(() => {
    setViewMode(hasPatch && file?.preferDiff ? 'diff' : 'source');
  }, [filePath, file?.nonce, hasPatch, file?.preferDiff]);
  const [highlighted, setHighlighted] = useState(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef(null);
  const codeWrapRef = useRef(null);
  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);

  useEffect(() => {
    let active = true;
    if (!filePath) {
      setData({ loading: false, content: '', dataUrl: '', resolvedPath: '', fromDisk: false, fromAttachment: false });
      return;
    }

    if (isVirtual) {
      setData({
        loading: false,
        content: virtualContent,
        dataUrl: file?.dataUrl || '',
        resolvedPath: filePath,
        fromDisk: false,
        fromAttachment: true,
      });
      return;
    }

    setData({ loading: true, content: '', dataUrl: '', resolvedPath: '', fromDisk: false, fromAttachment: false });

    async function load() {
      try {
        if (api?.readFile) {
          const res = await api.readFile(filePath, activeWorkspace?.id);
          if (res && active) {
            setData({
              loading: false,
              content: res.content || '',
              dataUrl: res.dataUrl || '',
              resolvedPath: res.path || filePath,
              fromDisk: true,
              fromAttachment: false,
            });
            return;
          }
        }
      } catch {
        // Fallback to patch extraction
      }

      if (!active) return;
      const fallbackText = virtualContent || (typeof file?.after === 'string' ? file.after : '') || extractContentFromPatch(file?.patch?.text);
      setData({
        loading: false,
        content: fallbackText,
        dataUrl: '',
        resolvedPath: filePath,
        fromDisk: false,
        fromAttachment: Boolean(virtualContent),
      });
    }

    load();
    return () => { active = false; };
  }, [filePath, isVirtual, virtualContent, file?.patch?.text, file?.nonce, activeWorkspace?.id]);

  // Lazy Shiki syntax highlighting (falls back to plain text while loading or for huge files).
  useEffect(() => {
    if (data.loading || fileType !== 'code' || !data.content || !language) {
      setHighlighted(null);
      return;
    }
    let active = true;
    const source = data.content;
    highlightCodeLines(source, language).then(tokens => {
      if (active && tokens) setHighlighted({ source, language, tokens });
    }).catch(() => { /* Keep plain readable code if grammar loading fails. */ });
    return () => { active = false; };
  }, [data.loading, data.content, fileType, language]);

  const targetLine = Number(file?.line) || 0;
  useEffect(() => {
    if (data.loading || fileType !== 'code' || !targetLine || !codeWrapRef.current) return;
    const raf = requestAnimationFrame(() => {
      const row = codeWrapRef.current?.querySelector(`[data-line="${targetLine}"]`);
      row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [data.loading, data.content, fileType, targetLine]);

  const handleCopy = async () => {
    if (!data.content) return;
    try {
      if (api?.copy) {
        await api.copy(data.content);
      } else {
        await navigator.clipboard.writeText(data.content);
      }
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch (e) {
      console.error(e);
    }
  };

  const handleOpenFolder = () => {
    const target = data.resolvedPath || filePath;
    if (api?.openPath) {
      api.openPath(target);
    }
  };

  const fileName = filePath.split(/[/\\]/).at(-1) || filePath;

  if (!file) {
    return <div className="file-preview-empty muted small-text">请在上方选择一个文件查看预览。</div>;
  }

  return (
    <div className="file-preview-container">
      <div className="file-preview-toolbar">
        <div className="file-preview-info">
          {onBack && (
            <button
              type="button"
              className="icon-button tiny preview-back-btn"
              title={backLabel || '返回上一级'}
              aria-label={backLabel || '返回上一级'}
              onClick={onBack}
            >
              <ArrowLeft size={14} aria-hidden="true" />
            </button>
          )}
          {fileType === 'markdown' && <FileText size={14} className="preview-type-icon" />}
          {fileType === 'image' && <ImageIcon size={14} className="preview-type-icon" />}
          {(fileType === 'code' || fileType === 'html') && <Code2 size={14} className="preview-type-icon" />}
          <strong className="preview-filename" title={data.resolvedPath || filePath}>{fileName}</strong>
          {data.fromDisk ? (
            <span className="file-source-tag from-disk" title="从本地磁盘实时读取">实时文件</span>
          ) : data.fromAttachment ? (
            <span className="file-source-tag from-attachment" title="来自发送或待发送的附件内容">附件快照</span>
          ) : file?.patch?.text ? (
            <span className="file-source-tag from-patch" title="基于本轮变更构建补丁内容">变更快照</span>
          ) : (
            <span className="file-source-tag from-attachment" title="未在本地磁盘定位到该文件">未找到文件</span>
          )}
          {file?.line && <span className="file-source-tag">L{file.line}</span>}
          {fileType === 'code' && language && <span className="file-source-tag file-lang-tag">{language}</span>}
        </div>
        <div className="file-preview-actions">
          {hasPatch && (
            <div className="file-preview-mode-toggle" role="group" aria-label="视图切换">
              <button
                type="button"
                className={viewMode === 'diff' ? 'active' : undefined}
                aria-pressed={viewMode === 'diff'}
                onClick={() => setViewMode('diff')}
              >
                Diff
              </button>
              <button
                type="button"
                className={viewMode === 'source' ? 'active' : undefined}
                aria-pressed={viewMode === 'source'}
                onClick={() => setViewMode('source')}
              >
                原文
              </button>
            </div>
          )}
          {data.content && (
            <button
              type="button"
              className="icon-button tiny"
              title={copied ? '已复制' : '复制内容'}
              onClick={handleCopy}
              aria-label="复制文件内容"
            >
              {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
            </button>
          )}
          {data.fromDisk && (
            <button
              type="button"
              className="icon-button tiny"
              title="在系统文件管理器中定位"
              onClick={handleOpenFolder}
              aria-label="打开所在文件夹"
            >
              <FolderOpen size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="file-preview-body">
        {hasPatch && viewMode === 'diff' && (
          <div className="file-preview-diff-wrap">
            <Suspense fallback={<div className="file-preview-loading muted small-text">正在加载差异视图…</div>}>
              <DiffViewer block={file} />
            </Suspense>
          </div>
        )}

        {(!hasPatch || viewMode !== 'diff') && data.loading && (
          <div className="file-preview-loading muted small-text">
            <span>正在读取文件预览…</span>
          </div>
        )}

        {(!hasPatch || viewMode !== 'diff') && !data.loading && fileType === 'image' && data.dataUrl && (
          <div className="file-preview-image-wrap">
            <img src={data.dataUrl} alt={fileName} className="file-preview-image" />
          </div>
        )}

        {(!hasPatch || viewMode !== 'diff') && !data.loading && fileType === 'markdown' && data.content && (
          <div className="file-preview-markdown prose">
            <RenderedMarkdown>{data.content}</RenderedMarkdown>
          </div>
        )}

        {(!hasPatch || viewMode !== 'diff') && !data.loading && fileType === 'html' && data.content && (
          <div className="file-preview-html-wrap">
            <iframe
              title={`HTML 预览 - ${fileName}`}
              srcDoc={data.content}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              className="file-preview-html-frame"
            />
          </div>
        )}

        {(!hasPatch || viewMode !== 'diff') && !data.loading && fileType === 'code' && data.content && (() => {
          const codeLines = data.content.split(/\r?\n/);
          const activeTokens = highlighted?.source === data.content && highlighted?.language === language
            ? highlighted.tokens
            : null;
          return (
            <div className="file-preview-code-wrap" ref={codeWrapRef}>
              <div className="file-preview-code-lines" role="region" aria-label={fileName}>
                {codeLines.map((lineText, idx) => {
                  const lineNo = idx + 1;
                  const isTarget = targetLine > 0 && lineNo === targetLine;
                  const lineTokens = activeTokens?.[idx];
                  return (
                    <div key={lineNo} data-line={lineNo} className={`file-code-line${isTarget ? ' is-target' : ''}`}>
                      <span className="file-code-gutter" aria-hidden="true">{lineNo}</span>
                      <span className="file-code-text">
                        {lineTokens?.length
                          ? lineTokens.map((token, ti) => (
                            <span key={ti} className="diff-token" style={{ color: token.htmlStyle?.color }}>{token.content}</span>
                          ))
                          : (lineText || ' ')}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {(!hasPatch || viewMode !== 'diff') && !data.loading && fileType === 'image' && !data.dataUrl && (
          <div className="file-preview-empty muted small-text">
            <AlertCircle size={15} /> 暂未读取到图片预览数据。
          </div>
        )}

        {(!hasPatch || viewMode !== 'diff') && !data.loading && !data.content && !data.dataUrl && fileType !== 'image' && (
          <div className="file-preview-empty muted small-text">
            <AlertCircle size={15} /> {data.fromDisk ? '此文件内容为空。' : `未能在磁盘找到该文件：${filePath}`}
          </div>
        )}
      </div>
    </div>
  );
}
