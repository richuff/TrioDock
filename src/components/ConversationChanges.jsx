import React, { lazy, Suspense, useEffect, useState } from 'react';
import { ChevronDown, FileDiff, Eye, X, FileText, Code2, Image as ImageIcon } from 'lucide-react';
import { formatPatch, parsePatch } from 'diff';
import { FilePreview } from './FilePreview';

const DiffViewer = lazy(() => import('./DiffViewer').then(module => ({ default: module.DiffViewer })));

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

export function turnFiles(blocks) {
  const files = new Map();
  const aggregate = blocks.find(block => block.kind === 'diff' && block.aggregate);
  for (const file of patchFiles(aggregate?.patch?.text)) files.set(file.path, file);
  for (const block of blocks) {
    if (block.kind !== 'diff' || block.aggregate || !block.path) continue;
    const path = String(block.path).replaceAll('\\', '/').replace(/^\.\//, '');
    if (!files.has(path) || !files.get(path)?.patch?.text) files.set(path, block);
  }
  return files.size > 0 ? [...files.values()] : aggregate?.patch?.text ? [aggregate] : [];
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
  const ext = path.split('.').at(-1)?.toLowerCase() || '';
  if (['md', 'markdown'].includes(ext)) return <FileText size={size} className="icon-md" />;
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'].includes(ext)) return <ImageIcon size={size} className="icon-img" />;
  if (['html', 'htm', 'js', 'jsx', 'ts', 'tsx', 'py', 'go', 'rs', 'json', 'css', 'scss', 'vue'].includes(ext)) {
    return <Code2 size={size} className="icon-code" />;
  }
  return <FileDiff size={size} />;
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
            title={isDoc ? `在侧边栏中预览: ${file.path}` : `在侧边栏中查看对比: ${file.path}`}
            onClick={() => {
              if (onPreviewFile) {
                onPreviewFile(file.path, isDoc ? 'preview' : 'diff');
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

export function ConversationChanges({
  turns,
  selectedTurn,
  selectTurn,
  close,
  loading,
  visible,
  activeWorkspace,
  initialFile,
  initialTab,
  previewFile,
  onSelectFile,
  onClearPreview,
}) {
  const activeTurn = turns.find(turn => turn.id === selectedTurn) || turns.findLast(turn => turn.files.length) || turns.at(-1);
  const [selection, setSelection] = useState(null);
  const [tab, setTab] = useState(initialTab || 'diff');
  const [usingExternalPreview, setUsingExternalPreview] = useState(Boolean(previewFile?.path));

  // Explicit external file / attachment preview (works even outside activeTurn.files)
  useEffect(() => {
    if (!previewFile?.path) {
      setUsingExternalPreview(false);
      return;
    }
    setUsingExternalPreview(true);
    setTab('preview');
  }, [previewFile?.path, previewFile?.nonce]);

  // Sync initialFile or initialTab when explicitly triggered
  useEffect(() => {
    if (!initialFile || !activeTurn) return;
    setUsingExternalPreview(false);
    setSelection({ turn: activeTurn.id, file: initialFile });
    const lower = initialFile.toLowerCase();
    if (initialTab) setTab(initialTab);
    else if (lower.endsWith('.md') || lower.endsWith('.markdown')) setTab('preview');
  }, [initialFile, initialTab, activeTurn?.id]);

  const matchedTurnFile = (selection?.turn === activeTurn?.id && activeTurn?.files.find(file => file.path === selection?.file))
    || (initialFile && activeTurn?.files.find(file => file.path === initialFile))
    || activeTurn?.files[0];

  const externalEntry = previewFile?.path ? {
    path: previewFile.path,
    content: previewFile.content,
    virtual: Boolean(previewFile.virtual),
    patch: null,
  } : null;

  const selected = usingExternalPreview && externalEntry ? externalEntry : matchedTurnFile;

  const handleSelectFile = (filePath) => {
    setUsingExternalPreview(false);
    onClearPreview?.();
    setSelection({ turn: activeTurn?.id, file: filePath });
    if (onSelectFile) onSelectFile(filePath);
    const ext = filePath.split('.').at(-1)?.toLowerCase();
    if (['md', 'markdown', 'png', 'jpg', 'jpeg', 'svg', 'webp'].includes(ext)) {
      setTab('preview');
    }
  };

  return <aside className="conversation-changes" aria-label="对话变更与产物预览">
    <div className="changes-title">
      <div className="changes-title-text">
        <FileDiff size={17} />
        <strong>变更与预览</strong>
      </div>
      <div className="changes-tab-switcher" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'diff' && Boolean(selected?.patch)}
          disabled={Boolean(selected && !selected.patch)}
          className={`changes-tab ${tab === 'diff' && selected?.patch ? 'active' : ''}`}
          onClick={() => setTab('diff')}
          title={selected && !selected.patch ? '当前外部文件或附件无代码对比' : '代码改动对比'}
        >
          <FileDiff size={13} /> 对比
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'preview'}
          className={`changes-tab ${tab === 'preview' ? 'active' : ''}`}
          onClick={() => setTab('preview')}
          title="文件或产物渲染预览"
        >
          <Eye size={13} /> 预览
        </button>
      </div>
      <button className="icon-button tiny" type="button" aria-label="关闭侧边栏" onClick={close}>
        <X size={15} />
      </button>
    </div>

    {turns.length > 0 && <select aria-label="选择变更轮次" value={activeTurn?.id || ''} onChange={event => {
      setUsingExternalPreview(false);
      onClearPreview?.();
      selectTurn(event.target.value);
      setSelection(null);
    }}>
      {turns.map((turn, index) => <option key={turn.id} value={turn.id}>{'第 ' + (index + 1) + ' 轮 · ' + turn.files.length + ' 个文件'}</option>)}
    </select>}

    {loading && <p role="status" className="muted small-text">正在读取变更…</p>}
    {!loading && !selected && <p className="muted small-text">这一轮没有可显示的文件变更。</p>}

    {selected && <>
      {activeTurn?.files?.length > 0 && (
        <div className="changes-files">
          {activeTurn.files.map(file => {
            const counts = diffCounts(file.patch);
            const isSelected = !usingExternalPreview && selected.path === file.path;
            return <button
              type="button"
              key={file.path}
              aria-pressed={isSelected}
              title={file.path}
              className={`change-file-item ${isSelected ? 'selected' : ''}`}
              onClick={() => handleSelectFile(file.path)}
            >
              {getFileIcon(file.path, 13)}
              <span>{file.path}</span>
              <small className="changes-add">+{counts.added}</small>
              <small className="changes-remove">−{counts.removed}</small>
            </button>;
          })}
        </div>
      )}

      <div className="changes-content-pane">
        {tab === 'diff' && selected.patch ? (
          <div className="changes-diff">
            {visible && <Suspense fallback={<p className="muted small-text">正在加载补丁…</p>}><DiffViewer block={selected} /></Suspense>}
          </div>
        ) : (
          <div className="changes-preview">
            <FilePreview file={selected} activeWorkspace={activeWorkspace} />
          </div>
        )}
      </div>
    </>}
  </aside>;
}
