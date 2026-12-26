import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, FolderOpen, FolderPlus, Search } from 'lucide-react';
import { displayProjectName, isUtilityDirectory } from '../state/conversations';

function sortProjects(items) {
  return [...items].sort((left, right) => {
    const leftUtil = isUtilityDirectory(left.path || left.name) ? 1 : 0;
    const rightUtil = isUtilityDirectory(right.path || right.name) ? 1 : 0;
    if (leftUtil !== rightUtil) return leftUtil - rightUtil;
    return (left.name || left.path || '').localeCompare(right.name || right.path || '', 'zh-CN');
  });
}

export function ComposerProjectPicker({
  agent,
  name,
  workspace,
  projectList,
  allWorkspaces,
  disabled,
  onSelect,
  onPickFolder,
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [picking, setPicking] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();

  const { engineItems, otherItems, totalCount } = useMemo(() => {
    const engineIds = new Set((projectList || []).map(item => item.id));
    const engineSorted = sortProjects(projectList || []);
    const otherSorted = sortProjects((allWorkspaces || []).filter(item => !engineIds.has(item.id)));
    return {
      engineItems: engineSorted,
      otherItems: otherSorted,
      totalCount: engineSorted.length + otherSorted.length,
    };
  }, [projectList, allWorkspaces]);

  const term = filter.trim().toLowerCase();
  const matches = item => {
    if (!term) return true;
    const label = displayProjectName(item, allWorkspaces || []).toLowerCase();
    return label.includes(term) || (item.name || '').toLowerCase().includes(term) || (item.path || '').toLowerCase().includes(term);
  };
  const visibleEngine = useMemo(() => engineItems.filter(matches), [engineItems, allWorkspaces, term]);
  const visibleOther = useMemo(() => otherItems.filter(matches), [otherItems, allWorkspaces, term]);
  const showSearch = totalCount > 8;

  useEffect(() => {
    if (!open) {
      setFilter('');
      return;
    }
    const handlePointerDown = event => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const handleKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    requestAnimationFrame(() => {
      const target = menuRef.current?.querySelector('input.composer-project-search-input')
        || menuRef.current?.querySelector('[aria-checked="true"]')
        || menuRef.current?.querySelector('button:not(:disabled)');
      target?.focus({ preventScroll: true });
    });
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  function navigate(event) {
    if (event.target?.closest?.('input')) return;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const buttons = [...(menuRef.current?.querySelectorAll('button:not(:disabled)') || [])];
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
      : index === -1 ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1)
      : (index + buttons.length + (event.key === 'ArrowDown' ? 1 : -1)) % buttons.length;
    buttons[next].focus();
  }

  function choose(workspaceId) {
    setOpen(false);
    onSelect(workspaceId);
  }

  async function browse() {
    setOpen(false);
    if (picking) return;
    setPicking(true);
    try {
      await onPickFolder();
    } finally {
      setPicking(false);
    }
  }

  function renderOption(item) {
    const selected = item.id === workspace?.id;
    const label = displayProjectName(item, allWorkspaces || []);
    return (
      <button
        key={item.id}
        type="button"
        role="menuitemradio"
        aria-checked={selected}
        className={`composer-project-option${selected ? ' selected' : ''}`}
        tabIndex={-1}
        title={item.path}
        onClick={() => choose(item.id)}
      >
        <span className="composer-project-option-body">
          <strong>{label}</strong>
          <small>{item.path}</small>
        </span>
        {selected && <Check size={14} aria-hidden="true" />}
      </button>
    );
  }

  const displayText = workspace?.path || '选择项目目录…';

  return (
    <div className={`composer-project-bar engine-${agent}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`composer-project-trigger${workspace ? '' : ' is-empty'}`}
        aria-label="选择新对话项目目录"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={workspace?.path ? `当前项目目录：${workspace.path}（点击切换）` : '选择新对话的项目目录'}
        disabled={disabled || picking}
        onClick={() => setOpen(prev => !prev)}
      >
        <FolderOpen size={13} aria-hidden="true" />
        <span className="composer-project-path">{displayText}</span>
        <ChevronDown size={12} aria-hidden="true" className="composer-project-chevron" />
      </button>
      {open && (
        <div
          id={menuId}
          ref={menuRef}
          className={`composer-project-popover engine-${agent}`}
          role="menu"
          aria-label="选择项目目录"
          onKeyDown={navigate}
        >
          {showSearch && (
            <label className="composer-project-search" role="presentation">
              <Search size={13} aria-hidden="true" />
              <input
                type="text"
                className="composer-project-search-input"
                value={filter}
                onChange={event => setFilter(event.target.value)}
                placeholder="筛选项目名称或目录…"
                aria-label="筛选项目目录"
              />
            </label>
          )}
          <div className="composer-project-list">
            {visibleEngine.length > 0 && (
              <div className="composer-project-group" role="presentation">
                <div className="composer-project-group-label">{name} 项目</div>
                {visibleEngine.map(renderOption)}
              </div>
            )}
            {visibleOther.length > 0 && (
              <div className="composer-project-group" role="presentation">
                <div className="composer-project-group-label">其他已添加目录</div>
                {visibleOther.map(renderOption)}
              </div>
            )}
            {!visibleEngine.length && !visibleOther.length && (
              <div className="composer-project-empty">
                {term ? '未找到匹配的目录' : '尚未添加项目目录，请点击下方选择文件夹。'}
              </div>
            )}
          </div>
          <div className="composer-project-footer" role="presentation">
            <button
              type="button"
              role="menuitem"
              className="composer-project-browse"
              tabIndex={-1}
              onClick={browse}
            >
              <FolderPlus size={14} aria-hidden="true" />
              <span>选择其他文件夹…</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
