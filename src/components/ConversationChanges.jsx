import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign, BarChart3, ChevronDown, ChevronRight, Code2, Copy, Download, FileDiff, FileText,
  Folder, FolderOpen, GitBranch, Globe, Image as ImageIcon, MessageSquareQuote, RefreshCw, Search, Sparkles, X,
} from 'lucide-react';
import { createTwoFilesPatch, formatPatch, parsePatch } from 'diff';
import { api } from '../client/api';
const FilePreview = lazy(() => import('./FilePreview').then(m => ({ default: m.FilePreview })));
import { ContextSidebarPane } from './ContextOverview';
import { SidebarBrowser } from './SidebarBrowser';
import { SideQuestionPane } from './SideQuestionPane';
import { FileTypeIcon } from './FileTypeIcon';

const DOT_TEMP_RE = /(?:^|\/)\.(?:gemini\/cache|triodock\/tmp)\//i;
const APPDATA_TEMP_RE = /(?:^|\/)appdata\/local\/temp\//i;
const ROOT_TEMP_RE = /^(?:\/private)?\/(?:tmp|var\/tmp)\//i;
const RELATIVE_TMP_RE = /^(?:\.\/)?tmp\//i;

function isTempScratchPath(filePath) {
  const norm = String(filePath || '').replaceAll('\\', '/').toLowerCase();
  return DOT_TEMP_RE.test(norm)
    || APPDATA_TEMP_RE.test(norm)
    || ROOT_TEMP_RE.test(norm)
    || RELATIVE_TMP_RE.test(norm);
}

function patchFiles(text) {
  if (!text) return [];
  try {
    return parsePatch(text).filter(file => file.oldFileName || file.newFileName).map(file => {
      const fileName = file.newFileName === '/dev/null' ? file.oldFileName : file.newFileName || file.oldFileName;
      const path = fileName.replace(/^[ab]\//, '');
      return { path, patch: { text: formatPatch(file) } };
    });
  } catch { return []; }
}

function synthesizePatch(path, before, after) {
  if (typeof before !== 'string' && typeof after !== 'string') return null;
  try {
    const text = createTwoFilesPatch(path, path, String(before ?? ''), String(after ?? ''), '', '', { context: 3 });
    return { text };
  } catch {
    return null;
  }
}

export function turnFiles(blocks) {
  const files = new Map();
  const aggregate = blocks.find(block => block.kind === 'diff' && block.aggregate);
  for (const file of patchFiles(aggregate?.patch?.text)) files.set(file.path, file);
  for (const block of blocks) {
    if (block.kind !== 'diff' || block.aggregate || !block.path) continue;
    const path = String(block.path).replaceAll('\\', '/').replace(/^\.\//, '');
    const existing = files.get(path);
    if (!existing) {
      const hasBeforeAfter = typeof block.before === 'string' || typeof block.after === 'string';
      const patch = block.patch?.text ? block.patch : (hasBeforeAfter ? synthesizePatch(path, block.before, block.after) : null);
      files.set(path, patch ? { ...block, path, patch } : { ...block, path });
    } else if (!block.patch?.text && (typeof block.before === 'string' || typeof block.after === 'string')) {
      const before = typeof existing.before === 'string' ? existing.before : block.before;
      const after = typeof block.after === 'string' ? block.after : existing.after;
      const patch = synthesizePatch(path, before, after) || existing.patch;
      files.set(path, { ...existing, ...block, path, before, after, patch });
    } else if (!existing.patch?.text && block.patch?.text) {
      files.set(path, { ...block, path });
    }
  }
  for (const block of blocks) {
    if (block.kind !== 'tool' || block.failed) continue;
    const toolName = String(block.name || '').trim();
    if (!/^(?:write|write_file|create_file|write_to_file)$/i.test(toolName)) continue;
    const input = block.input && typeof block.input === 'object' ? block.input : null;
    const rawPath = input?.path || input?.file_path || input?.filePath || input?.TargetFile || '';
    if (!rawPath) continue;
    const path = String(rawPath).replaceAll('\\', '/').replace(/^\.\//, '');
    if (isTempScratchPath(path) || files.has(path)) continue;
    const content = typeof input.content === 'string'
      ? input.content
      : (typeof input.Content === 'string' ? input.Content : (typeof input.CodeContent === 'string' ? input.CodeContent : null));
    const patch = content !== null ? synthesizePatch(path, '', content) : null;
    files.set(path, {
      kind: 'diff',
      path,
      change: 'created',
      before: '',
      ...(content !== null ? { after: content } : {}),
      ...(patch ? { patch } : {}),
    });
  }
  const filtered = [...files.values()].filter(f => !isTempScratchPath(f.path));
  if (filtered.length > 0) return filtered;
  // Never fall back to the raw aggregate patch when every parsed change was a temp/scratch file.
  if (files.size > 0) return [];
  return aggregate?.patch?.text && !isTempScratchPath(aggregate.path) ? [aggregate] : [];
}

export function diffCounts(patch) {
  const lines = patch?.text?.split('\n') || [];
  return {
    added: lines.filter(line => line.startsWith('+') && !line.startsWith('+++ ')).length,
    removed: lines.filter(line => line.startsWith('-') && !line.startsWith('--- ')).length,
  };
}

function DiffCounts({ counts }) {
  return <span className="diff-counts"><span className="changes-add">+{counts.added}</span>{' '}
    <span className="changes-remove">−{counts.removed}</span></span>;
}

function getFileIcon(path, size = 14) {
  if (!path) return <FileDiff size={size} />;
  return <FileTypeIcon path={path} size={size} />;
}

export function ChangeSummary({ files, showChanges, onPreviewFile }) {
  const [expanded, setExpanded] = useState(false);
  const more = files.length - 3;
  const rows = files.map(file => ({ ...file, counts: diffCounts(file.patch) }));
  const totals = rows.reduce((sum, { counts }) => ({
    added: sum.added + counts.added, removed: sum.removed + counts.removed,
  }), { added: 0, removed: 0 });

  if (!files.length) return null;
  return <section className="chat-change-summary" aria-label="本轮文件变更">
    <header>
      <span className="chat-changes-icon"><FileDiff size={19} /></span>
      <div className="chat-changes-label"><strong>变更 {files.length} 个文件</strong><DiffCounts counts={totals} /></div>
      <button type="button" className="button" onClick={() => showChanges ? showChanges() : null}>查看变更</button>
    </header>
    <ul className="chat-changes-rows">
      {(expanded ? rows : rows.slice(0, 3)).map(file => {
        const lower = file.path.toLowerCase();
        const isDoc = lower.endsWith('.md') || lower.endsWith('.markdown');
        return <li key={file.path} className="chat-change-item">
          <button
            type="button"
            className="chat-change-file-btn"
            title={`在侧边栏中预览: ${file.path}`}
            onClick={() => {
              if (onPreviewFile) {
                onPreviewFile(file.path, 'preview');
              } else if (showChanges) {
                showChanges(file.path);
              }
            }}
          >
            {getFileIcon(file.path, 13)}
            <span className="chat-change-path">{file.path}</span>
          </button>
          <DiffCounts counts={file.counts} />
        </li>;
      })}
    </ul>
    {more > 0 && <button type="button" className="chat-changes-more" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '收起文件' : `再显示 ${more} 个文件`}<ChevronDown size={15} /></button>}
  </section>;
}

const explorerCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function buildFileTree(files) {
  const root = { type: 'dir', name: '', path: '', dirs: new Map(), files: [] };
  for (const item of files) {
    const raw = String(item?.path || '').replaceAll('\\', '/').replace(/^\/+/, '');
    if (!raw) continue;
    const parts = raw.split('/').filter(Boolean);
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      if (!node.dirs.has(seg)) {
        const dirPath = parts.slice(0, i + 1).join('/');
        node.dirs.set(seg, { type: 'dir', name: seg, path: dirPath, dirs: new Map(), files: [] });
      }
      node = node.dirs.get(seg);
    }
    node.files.push({ type: 'file', name: parts[parts.length - 1], path: raw });
  }
  const finalize = node => {
    const dirs = [...node.dirs.values()]
      .sort((a, b) => explorerCollator.compare(a.name, b.name))
      .map(d => ({ type: 'dir', name: d.name, path: d.path, children: finalize(d) }));
    const fileNodes = node.files
      .sort((a, b) => explorerCollator.compare(a.name, b.name));
    return [...dirs, ...fileNodes];
  };
  return finalize(root);
}

function WorkspaceDirectoryPane({ visible, directoryProps }) {
  const workspace = directoryProps?.workspace;
  const [query, setQuery] = useState('');
  const [files, setFiles] = useState([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [expandedDirs, setExpandedDirs] = useState(() => new Set());
  const [gitStatus, setGitStatus] = useState(null);
  const [loadingGit, setLoadingGit] = useState(false);
  const [gitOpen, setGitOpen] = useState(true);

  const fileTree = useMemo(() => buildFileTree(files), [files]);
  const isSearching = Boolean(query.trim());

  const toggleDir = dirPath => {
    setExpandedDirs(prev => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const refreshGit = () => {
    if (!workspace?.id || !api.gitWorkspaceStatus) return;
    setLoadingGit(true);
    Promise.resolve(api.gitWorkspaceStatus(workspace.id))
      .then(res => setGitStatus(res && typeof res === 'object' ? res : null))
      .catch(() => setGitStatus(null))
      .finally(() => setLoadingGit(false));
  };

  useEffect(() => {
    setQuery('');
    setFiles([]);
    setExpandedDirs(new Set());
    setLoadingFiles(false);
    setGitStatus(null);
    setLoadingGit(false);
  }, [workspace?.id]);

  useEffect(() => {
    if (!visible || !workspace?.id || !api.gitWorkspaceStatus) return;
    let alive = true;
    setLoadingGit(true);
    Promise.resolve(api.gitWorkspaceStatus(workspace.id))
      .then(res => { if (alive) setGitStatus(res && typeof res === 'object' ? res : null); })
      .catch(() => { if (alive) setGitStatus(null); })
      .finally(() => { if (alive) setLoadingGit(false); });
    return () => { alive = false; };
  }, [visible, workspace?.id]);

  useEffect(() => {
    if (!visible || !workspace?.id || !api.listWorkspaceFiles) {
      setLoadingFiles(false);
      return;
    }
    let alive = true;
    setLoadingFiles(true);
    const timer = setTimeout(() => {
      Promise.resolve(api.listWorkspaceFiles(workspace.id, query))
        .then(items => { if (alive) setFiles(Array.isArray(items) ? items : []); })
        .catch(() => { if (alive) setFiles([]); })
        .finally(() => { if (alive) setLoadingFiles(false); });
    }, 120);
    return () => { alive = false; clearTimeout(timer); };
  }, [visible, workspace?.id, query]);

  const mentionFile = relPath => {
    window.dispatchEvent(new CustomEvent('triodock:insert-composer', { detail: { text: `@${relPath} ` } }));
  };

  const openGitFile = async item => {
    if (!item?.path) return;
    if (item.status === 'untracked' || !workspace?.id || !api.gitWorkspaceDiff) {
      directoryProps.onOpenFile?.(item.path);
      return;
    }
    try {
      const res = await api.gitWorkspaceDiff(workspace.id, item.path);
      const diffText = typeof res?.diff === 'string' ? res.diff : '';
      directoryProps.onOpenFile?.(item.path, diffText ? { patch: { text: diffText }, preferDiff: true } : undefined);
    } catch {
      directoryProps.onOpenFile?.(item.path);
    }
  };

  const askAiForCommit = () => {
    if (!gitStatus?.files?.length) return;
    const summary = gitStatus.files
      .slice(0, 25)
      .map(f => `- [${f.label}] ${f.path}${f.additions || f.deletions ? ` (+${f.additions} -${f.deletions})` : ''}`)
      .join('\n');
    const prompt = `请查看当前工作区 Git 变更（分支 ${gitStatus.branch || 'HEAD'}，共 ${gitStatus.totalChanged} 个文件），帮我快速审查风险并生成一条简洁清晰的中文 Git 提交信息：\n${summary}`;
    window.dispatchEvent(new CustomEvent('triodock:insert-composer', { detail: { text: prompt } }));
  };

  return (
    <div className="sidebar-pane-body directory-sidebar-pane" role="region" aria-label="项目目录与文件">
      {workspace?.path ? (
        <>
          <div className="directory-card directory-card-inline">
            <div className="directory-card-head" title={workspace.path}>
              <FolderOpen size={14} aria-hidden="true" />
              <strong>{workspace.name || '当前项目'}</strong>
              <span className="directory-path-inline">{workspace.path}</span>
            </div>
            <div className="directory-inline-actions">
              <button type="button" className="directory-icon-btn is-primary" title="打开本地目录" aria-label="打开本地目录" onClick={() => directoryProps.onOpenFolder?.()}>
                <FolderOpen size={13} aria-hidden="true" />
              </button>
              <button type="button" className="directory-icon-btn" title={`复制路径：${workspace.path}`} aria-label="复制路径" onClick={() => directoryProps.onCopyPath?.()}>
                <Copy size={13} aria-hidden="true" />
              </button>
              {directoryProps.canExport && (
                <button type="button" className="directory-icon-btn" title="导出对话 Markdown" aria-label="导出对话 Markdown" onClick={() => directoryProps.onExportMarkdown?.()}>
                  <Download size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {gitStatus?.isRepo && (
            <div className="directory-git-card">
              <div className="directory-git-head">
                <button type="button" className="directory-git-toggle" onClick={() => setGitOpen(v => !v)} aria-expanded={gitOpen}>
                  {gitOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <GitBranch size={12} aria-hidden="true" />
                  <strong>{gitStatus.branch || 'HEAD'}</strong>
                  {gitStatus.ahead > 0 && <em className="git-ahead-pill">↑{gitStatus.ahead}</em>}
                  {gitStatus.behind > 0 && <em className="git-ahead-pill">↓{gitStatus.behind}</em>}
                  <span className={`git-count-pill${gitStatus.totalChanged > 0 ? ' is-dirty' : ''}`}>
                    {gitStatus.totalChanged > 0 ? `${gitStatus.totalChanged} 项变更` : '工作区干净'}
                  </span>
                </button>
                <div className="directory-git-actions">
                  {gitStatus.totalChanged > 0 && (
                    <button type="button" className="directory-mini-btn" title="引用变更列表并让 AI 审查 / 写提交信息" onClick={askAiForCommit}>
                      <Sparkles size={12} />
                    </button>
                  )}
                  <button type="button" className="directory-mini-btn" title="刷新 Git 状态" disabled={loadingGit} onClick={refreshGit}>
                    <RefreshCw size={12} className={loadingGit ? 'spinning' : undefined} />
                  </button>
                </div>
              </div>
              {gitOpen && gitStatus.files?.length > 0 && (
                <div className="directory-git-list">
                  {gitStatus.files.slice(0, 40).map(item => (
                    <div key={item.path} className="directory-file-wrap">
                      <button
                        type="button"
                        className="directory-file-row git-row"
                        title={item.status === 'untracked' ? `预览 ${item.path}` : `查看 ${item.path} 的 Git Diff`}
                        onClick={() => void openGitFile(item)}
                      >
                        <em className={`git-status-badge is-${item.status}`}>{item.label}</em>
                        <span className="directory-file-path">{item.path}</span>
                        {(item.additions > 0 || item.deletions > 0) && (
                          <span className="git-numstat">
                            {item.additions > 0 && <i className="is-add">+{item.additions}</i>}
                            {item.deletions > 0 && <i className="is-del">-{item.deletions}</i>}
                          </span>
                        )}
                      </button>
                      <button type="button" className="directory-at-btn" title={`引用 @${item.path} 到输入框`} onClick={() => mentionFile(item.path)}>
                        <AtSign size={11} />
                      </button>
                    </div>
                  ))}
                  {gitStatus.files.length > 40 && (
                    <p className="muted small-text directory-empty">还有 {gitStatus.files.length - 40} 个变更文件…</p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="directory-browser">
            <div className="directory-search-wrap">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                className="directory-search-input"
                placeholder="筛选项目文件，点击即预览…"
                value={query}
                onChange={event => setQuery(event.target.value)}
                aria-label="筛选项目文件"
              />
            </div>
            <div className="directory-file-list directory-tree-list" role="tree" aria-label="项目文件树">
              {loadingFiles && <p className="muted small-text directory-empty">正在读取项目文件…</p>}
              {!loadingFiles && files.length === 0 && (
                <p className="muted small-text directory-empty">{query ? '未找到匹配的文件。' : '当前目录暂无可预览文件。'}</p>
              )}
              {!loadingFiles && (() => {
                const renderNodes = (nodes, depth = 0) => nodes.map(node => {
                  if (node.type === 'dir') {
                    const expanded = isSearching || expandedDirs.has(node.path);
                    return (
                      <div key={`dir:${node.path}`} className="directory-tree-group" role="treeitem" aria-expanded={expanded}>
                        <button
                          type="button"
                          className="directory-file-row directory-tree-dir"
                          style={{ paddingLeft: `${6 + depth * 14}px` }}
                          title={node.path}
                          onClick={() => toggleDir(node.path)}
                        >
                          {expanded ? <ChevronDown size={12} className="tree-chevron" /> : <ChevronRight size={12} className="tree-chevron" />}
                          {expanded ? <FolderOpen size={13} className="tree-folder-icon" /> : <Folder size={13} className="tree-folder-icon" />}
                          <span className="directory-file-path">{node.name}</span>
                        </button>
                        {expanded && node.children.length > 0 && (
                          <div className="directory-tree-children" role="group">
                            {renderNodes(node.children, depth + 1)}
                          </div>
                        )}
                      </div>
                    );
                  }
                  return (
                    <div key={node.path} className="directory-file-wrap" role="treeitem">
                      <button
                        type="button"
                        className="directory-file-row directory-tree-file"
                        style={{ paddingLeft: `${22 + depth * 14}px` }}
                        title={`预览 ${node.path}`}
                        onClick={() => directoryProps.onOpenFile?.(node.path)}
                      >
                        {getFileIcon(node.path, 13)}
                        <span className="directory-file-path">{node.name}</span>
                      </button>
                      <button type="button" className="directory-at-btn" title={`引用 @${node.path} 到输入框`} onClick={() => mentionFile(node.path)}>
                        <AtSign size={11} />
                      </button>
                    </div>
                  );
                });
                return renderNodes(fileTree, 0);
              })()}
            </div>
          </div>
        </>
      ) : (
        <div className="sidebar-empty-hint">
          尚未选择项目目录；请在左侧会话列表或新建对话输入框上方选择一个本地项目。
          {directoryProps?.canExport && (
            <div className="directory-quick-actions" style={{ marginTop: 10 }}>
              <button type="button" className="button" onClick={() => directoryProps.onExportMarkdown?.()}>
                <Download size={13} aria-hidden="true" />
                <span>导出对话 Markdown</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ConversationChanges({
  turns,
  selectedTurn,
  loading,
  visible,
  activeWorkspace,
  initialFile,
  changeNonce,
  previewFile,
  onClearPreview,
  section = 'context',
  onSectionChange,
  changeCount = 0,
  handoffProps,
  directoryProps,
  contextProps,
  browserProps,
  sideProps,
  onClose,
}) {
  const activeTurn = turns.find(turn => turn.id === selectedTurn) || turns.findLast(turn => turn.files.length) || turns.at(-1);
  const [selection, setSelection] = useState(null);
  const [browserMounted, setBrowserMounted] = useState(false);
  const [usingExternalPreview, setUsingExternalPreview] = useState(Boolean(previewFile?.path));
  const lastHandledNonceRef = useRef(0);

  // Explicit external file / attachment preview (works even outside activeTurn.files)
  useEffect(() => {
    if (!previewFile?.path) {
      setUsingExternalPreview(false);
      return;
    }
    setUsingExternalPreview(true);
  }, [previewFile?.path, previewFile?.nonce]);

  // Sync initialFile when a fresh explicit review request arrives (changeNonce changes)
  useEffect(() => {
    if (!activeTurn) return;
    if (!changeNonce || changeNonce === lastHandledNonceRef.current) return;
    lastHandledNonceRef.current = changeNonce;
    setUsingExternalPreview(false);
    if (initialFile) {
      setSelection({ turn: activeTurn.id, file: initialFile });
    }
  }, [initialFile, changeNonce, activeTurn?.id]);

  const matchedTurnFile = (selection?.turn === activeTurn?.id && activeTurn?.files.find(file => file.path === selection?.file))
    || (initialFile && activeTurn?.files.find(file => file.path === initialFile))
    || activeTurn?.files[0];

  const externalEntry = previewFile?.path ? {
    path: previewFile.path,
    line: previewFile.line || null,
    content: previewFile.content,
    dataUrl: previewFile.dataUrl || '',
    virtual: Boolean(previewFile.virtual),
    nonce: previewFile.nonce,
    patch: previewFile.patch || null,
    preferDiff: Boolean(previewFile.preferDiff),
  } : null;

  const selected = usingExternalPreview && externalEntry ? externalEntry : matchedTurnFile;

  const activeSection = section && section !== 'handoff' && section !== 'ssh' ? section : 'context';
  const prevNonReviewRef = useRef(activeSection !== 'review' ? activeSection : 'directory');
  const returnSectionRef = useRef(null);
  const lastPreviewNonceRef = useRef(null);
  useEffect(() => {
    if (activeSection !== 'review') prevNonReviewRef.current = activeSection;
  }, [activeSection]);
  useEffect(() => {
    if (!previewFile?.path) return;
    const key = `${previewFile.path}:${previewFile.nonce || ''}`;
    if (key === lastPreviewNonceRef.current) return;
    lastPreviewNonceRef.current = key;
    returnSectionRef.current = activeSection !== 'review' ? activeSection : prevNonReviewRef.current;
  }, [previewFile?.path, previewFile?.nonce, activeSection]);
  const sectionLabels = { directory: '目录', context: '上下文', side: '侧问', browser: '网页' };
  const backTarget = returnSectionRef.current && returnSectionRef.current !== 'review'
    ? returnSectionRef.current
    : (!matchedTurnFile ? 'directory' : 'review');
  const backLabel = backTarget !== 'review' && sectionLabels[backTarget]
    ? `返回${sectionLabels[backTarget]}`
    : '返回上一级';
  const handlePreviewBack = () => {
    onClearPreview?.();
    if (backTarget && backTarget !== 'review') {
      onSectionChange?.(backTarget);
    }
  };
  const tabsRef = useRef(null);
  useEffect(() => {
    if (activeSection === 'browser' || browserProps?.url) setBrowserMounted(true);
  }, [activeSection, browserProps?.url]);
  useEffect(() => {
    if (!visible) return;
    const activeTab = tabsRef.current?.querySelector('.right-sidebar-tab.active');
    activeTab?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [activeSection, visible]);

  return <aside className="conversation-changes" aria-label="右侧工作侧边栏">
    <div className="changes-title">
      <div ref={tabsRef} className="right-sidebar-tabs" role="tablist" aria-label="侧边栏功能切换">
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'review'}
          className={`right-sidebar-tab${activeSection === 'review' ? ' active' : ''}`}
          onClick={() => onSectionChange?.('review')}
        >
          <FileDiff size={13} aria-hidden="true" />
          <span>审阅</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'context'}
          className={`right-sidebar-tab${activeSection === 'context' ? ' active' : ''}`}
          onClick={() => onSectionChange?.('context')}
        >
          <BarChart3 size={13} aria-hidden="true" />
          <span>上下文</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'directory'}
          className={`right-sidebar-tab${activeSection === 'directory' ? ' active' : ''}`}
          onClick={() => onSectionChange?.('directory')}
        >
          <FolderOpen size={13} aria-hidden="true" />
          <span>目录</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'side'}
          className={`right-sidebar-tab${activeSection === 'side' ? ' active' : ''}`}
          onClick={() => onSectionChange?.('side')}
        >
          <MessageSquareQuote size={12} aria-hidden="true" />
          <span>侧问</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'browser'}
          className={`right-sidebar-tab${activeSection === 'browser' ? ' active' : ''}`}
          onClick={() => onSectionChange?.('browser')}
        >
          <Globe size={12} aria-hidden="true" />
          <span>网页</span>
        </button>
      </div>
      {onClose && (
        <button
          type="button"
          className="icon-button changes-mobile-close"
          aria-label="关闭右侧边栏"
          title="关闭右侧边栏"
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>

    {browserMounted && (
      <SidebarBrowser
        key={browserProps?.sessionKey || 'default'}
        visible={visible && activeSection === 'browser'}
        initialUrl={browserProps?.url}
        nonce={browserProps?.nonce}
        sessionKey={browserProps?.sessionKey}
      />
    )}

    {sideProps && (
      <SideQuestionPane
        visible={visible && activeSection === 'side'}
        {...sideProps}
      />
    )}

    {activeSection === 'context' && contextProps && (
      <ContextSidebarPane
        visible={visible && activeSection === 'context'}
        engine={contextProps.engine}
        sessionId={contextProps.sessionId}
        busy={Boolean(contextProps.busy)}
        onOpenOverview={contextProps.onOpenOverview}
        onPreviewFile={contextProps.onPreviewFile}
      />
    )}

    {activeSection === 'directory' && (
      <WorkspaceDirectoryPane visible={visible && activeSection === 'directory'} directoryProps={directoryProps} />
    )}

    {activeSection === 'review' && (
      <>
        {loading && <p role="status" className="muted small-text">正在读取变更…</p>}
        {!loading && !selected && (
          <div className="sidebar-empty-hint">
            <p>当前暂无可显示的文件变更或预览。</p>
          </div>
        )}

        {selected && (
          <div className="changes-content-pane">
            <div className="changes-preview">
              <Suspense fallback={<div className="file-preview-loading muted small-text">正在加载预览组件…</div>}>
                <FilePreview
                  file={selected}
                  activeWorkspace={activeWorkspace}
                  onBack={usingExternalPreview && externalEntry ? handlePreviewBack : undefined}
                  backLabel={backLabel}
                />
              </Suspense>
            </div>
          </div>
        )}
      </>
    )}
  </aside>;
}
