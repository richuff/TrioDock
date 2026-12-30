import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, Check, CheckCheck, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Clock, Copy, Folder, FolderOpen, Hash, Pencil, Pin, Plus, Repeat, SlidersHorizontal, SquarePen } from 'lucide-react';
import { api } from '../client/api';
import {
  LIVE_STATES,
  PENDING_ACTION_STATES,
  conversationsFor,
  displayProjectName,
  groupConversations,
  isThreadUnread,
  isUtilityDirectory,
  projectsFor,
} from '../state/conversations';
import { useWorkbench } from '../state/workbench';

const MAX_VISIBLE_PER_PROJECT = 6;

function shortTime(iso) {
  if (!iso) return '';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff) || diff < 0) return '';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return new Date(iso).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

function loadFoldState() {
  try {
    const parsed = JSON.parse(localStorage.getItem('triodock:sidebar-folds') || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function highlightMatch(text, term) {
  const raw = String(text || '');
  if (!term) return raw;
  const idx = raw.toLocaleLowerCase().indexOf(term);
  if (idx < 0) return raw;
  return <>{raw.slice(0, idx)}<mark className="sidebar-match">{raw.slice(idx, idx + term.length)}</mark>{raw.slice(idx + term.length)}</>;
}

export function ConversationSidebar({ agent, snapshot, projectId, selectedId, query, cloudProject, choose, onMarkRead, pick, perform }) {
  const readIds = useWorkbench(s => s.byContext.read || null);
  const savedMarkers = snapshot.preferences?.readMarkers;
  const [folds, setFolds] = useState(loadFoldState);
  const [expandedProjects, setExpandedProjects] = useState(() => new Set());
  const [showScheduled, setShowScheduled] = useState(false);
  const [openScheduledGroups, setOpenScheduledGroups] = useState(() => new Set());
  const [showNoise, setShowNoise] = useState(false);
  const [showOtherProjects, setShowOtherProjects] = useState(false);
  const [showAllUnassigned, setShowAllUnassigned] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [renamingKey, setRenamingKey] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [ctxMenu, setCtxMenu] = useState(null);
  const renameDoneRef = useRef(false);
  const ctxMenuRef = useRef(null);

  useEffect(() => {
    if (!ctxMenu) return undefined;
    const close = () => setCtxMenu(null);
    const onKey = e => { if (e.key === 'Escape') close(); };
    const onDown = e => {
      if (ctxMenuRef.current?.contains(e.target)) return;
      close();
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctxMenu]);

  function openContextMenu(e, thread) {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 196;
    const menuH = 260;
    const x = Math.min(Math.max(8, e.clientX), Math.max(8, window.innerWidth - menuW - 8));
    const y = Math.min(Math.max(8, e.clientY), Math.max(8, window.innerHeight - menuH - 8));
    setCtxMenu({ x, y, thread });
  }
  const projectsId = useId();
  const pinnedSet = useMemo(() => new Set(Array.isArray(snapshot.preferences?.pinnedConversations) ? snapshot.preferences.pinnedConversations : []), [snapshot.preferences?.pinnedConversations]);
  const rawTitles = snapshot.preferences?.conversationTitles;
  const titleMap = useMemo(() => (rawTitles && typeof rawTitles === 'object' ? rawTitles : {}), [rawTitles]);

  const threads = useMemo(
    () => conversationsFor(agent, snapshot.jobs, snapshot.nativeChats, snapshot.conversationArchives || {})
      .map(t => (titleMap[t.key] ? { ...t, rawTitle: t.rawTitle || t.title, title: titleMap[t.key] } : t)),
    [agent, snapshot.jobs, snapshot.nativeChats, snapshot.conversationArchives, titleMap],
  );
  const term = query.trim().toLocaleLowerCase();
  const visible = useMemo(
    () => threads.filter(thread =>
      (!cloudProject || thread.workspaceName === cloudProject) &&
      (!term || thread.title.toLocaleLowerCase().includes(term) || thread.workspaceName?.toLocaleLowerCase().includes(term))),
    [threads, cloudProject, term],
  );

  const unarchivedAll = useMemo(() => visible.filter(thread => !thread.archived), [visible]);
  const unreadCount = useMemo(
    () => unarchivedAll.filter(t => isThreadUnread(t, readIds, savedMarkers)).length,
    [unarchivedAll, readIds, savedMarkers],
  );
  useEffect(() => {
    if (onlyUnread && unreadCount === 0) setOnlyUnread(false);
  }, [onlyUnread, unreadCount]);
  const filteredUnarchived = useMemo(
    () => onlyUnread ? unarchivedAll.filter(t => isThreadUnread(t, readIds, savedMarkers)) : unarchivedAll,
    [onlyUnread, unarchivedAll, readIds, savedMarkers],
  );
  const archived = useMemo(() => visible.filter(thread => thread.archived), [visible]);
  const { normal: unarchived, scheduled, noise } = useMemo(
    () => groupConversations(filteredUnarchived),
    [filteredUnarchived],
  );

  const rawProjects = useMemo(() => projectsFor(snapshot, agent), [snapshot, agent]);
  const projectIds = useMemo(() => new Set(rawProjects.map(item => item.id)), [rawProjects]);
  const unassigned = useMemo(
    () => unarchived
      .filter(thread => !projectIds.has(thread.workspaceId))
      .sort((a, b) => (pinnedSet.has(b.key) ? 1 : 0) - (pinnedSet.has(a.key) ? 1 : 0) || (b.updated || '').localeCompare(a.updated || '')),
    [unarchived, projectIds, pinnedSet],
  );
  const selectedKey = threads.find(thread => thread.id === selectedId || thread.latestId === selectedId)?.key
    || snapshot.jobs.find(job => job.id === selectedId)?.conversationId;
  const unreadThreads = useMemo(
    () => unarchivedAll.filter(t => isThreadUnread(t, readIds, savedMarkers)),
    [unarchivedAll, readIds, savedMarkers],
  );

  // Split projects into active (have real normal conversations or manually selected)
  // vs empty / utility directories (e.g. Downloads, zero real chats).
  const { activeProjects, otherProjects } = useMemo(() => {
    const withCounts = rawProjects.map(item => {
      const items = unarchived.filter(t => t.workspaceId === item.id)
        .sort((a, b) => (pinnedSet.has(b.key) ? 1 : 0) - (pinnedSet.has(a.key) ? 1 : 0) || (b.updated || '').localeCompare(a.updated || ''));
      const latest = items[0]?.updated || items[0]?.created || '';
      const utility = isUtilityDirectory(item.path) && !item.manualAgents?.includes(agent);
      return { item, items, latest, utility };
    });
    const active = [];
    const other = [];
    for (const entry of withCounts) {
      if (term) {
        if (entry.items.length > 0) active.push(entry);
      } else if ((entry.items.length > 0 && !entry.utility) || entry.item.id === projectId || entry.item.manualAgents?.includes(agent)) {
        active.push(entry);
      } else {
        other.push(entry);
      }
    }
    active.sort((a, b) => (b.latest || '').localeCompare(a.latest || '') || b.items.length - a.items.length);
    return { activeProjects: active, otherProjects: other };
  }, [rawProjects, unarchived, projectId, agent, term, pinnedSet]);

  function toggleFold(id, currentlyExpanded) {
    setFolds(previous => {
      const next = { ...previous, [id]: !currentlyExpanded };
      try { localStorage.setItem('triodock:sidebar-folds', JSON.stringify(next)); } catch {}
      return next;
    });
  }

  const allExpanded = activeProjects.length > 0 && activeProjects.every(({ item, items }) => {
    const hasOverride = Object.hasOwn(folds, item.id);
    const defaultExpanded = items.length > 0 && (item.id === projectId || activeProjects.length <= 4);
    return hasOverride ? folds[item.id] : defaultExpanded;
  });

  function toggleAllFolds() {
    const target = !allExpanded;
    setFolds(previous => {
      const next = { ...previous };
      for (const { item } of activeProjects) next[item.id] = target;
      try { localStorage.setItem('triodock:sidebar-folds', JSON.stringify(next)); } catch {}
      return next;
    });
  }

  function newChat(workspaceId) {
    choose({ workspaceId, taskId: null, changePreview: null });
    requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
  }

  function commitRename(key) {
    if (renameDoneRef.current) return;
    renameDoneRef.current = true;
    const next = renameDraft.trim();
    const existingOverride = titleMap[key] ?? '';
    const originalTitle = threads.find(t => t.key === key)?.rawTitle || threads.find(t => t.key === key)?.title || '';
    setRenamingKey('');
    setRenameDraft('');
    if (next === existingOverride || (!existingOverride && next === originalTitle)) return;
    void perform(() => api.preferences({ conversationTitle: { key, title: next } }));
  }

  function row(thread) {
    const isLive = LIVE_STATES.has(thread.state);
    const isPending = PENDING_ACTION_STATES.has(thread.state);
    const isUnreadFinished = isThreadUnread(thread, readIds, savedMarkers);
    const isDoneUnread = isUnreadFinished && thread.state === 'done';
    const isAlertUnread = isUnreadFinished && (thread.state === 'failed' || thread.state === 'interrupted');
    const isPinned = pinnedSet.has(thread.key);
    const meta = shortTime(thread.updated || thread.created);
    if (renamingKey === thread.key) {
      return <div className="chat-conversation-row" key={thread.key}>
        <input
          autoFocus
          className="sidebar-rename-input"
          aria-label="重命名对话"
          value={renameDraft}
          maxLength={120}
          onChange={e => setRenameDraft(e.target.value)}
          onBlur={() => commitRename(thread.key)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); commitRename(thread.key); }
            if (e.key === 'Escape') { e.preventDefault(); renameDoneRef.current = true; setRenamingKey(''); setRenameDraft(''); }
          }}
        />
      </div>;
    }
    const rowClasses = 'chat-conversation-row'
      + (isPinned ? ' is-pinned' : '')
      + (isDoneUnread ? ' is-done-unread' : '')
      + (isAlertUnread ? ' is-alert-unread' : '')
      + (isPending ? ' is-pending' : '')
      + (isLive ? ' is-live' : '');
    return <div className={rowClasses} key={thread.key} onContextMenu={e => openContextMenu(e, thread)}>
      <button type="button" className="nav-item project chat-title" title={thread.rawTitle && thread.rawTitle !== thread.title ? `${thread.title}\n（原：${thread.rawTitle}）` : thread.title}
        aria-current={selectedKey === thread.key ? 'true' : undefined}
        onClick={() => {
          if (isUnreadFinished) onMarkRead?.(thread);
          choose({ workspaceId: projectIds.has(thread.workspaceId) ? thread.workspaceId : projectId, taskId: thread.id });
        }}>
        {isLive && <span className="chat-status-dot live" aria-label="执行中" />}
        {!isLive && isPending && <span className="chat-status-dot warn" aria-label="待处理" />}
        {!isLive && !isPending && isDoneUnread && <span className="chat-done-icon" aria-label="任务已完成"><Check size={10} strokeWidth={3} /></span>}
        {!isLive && !isPending && isAlertUnread && <span className="chat-status-dot alert" aria-label="任务异常结束" />}
        {isPinned && <Pin size={11} className="chat-pin-icon" aria-hidden="true" />}
        <span>{highlightMatch(thread.title, term)}</span>
        {isDoneUnread && <span className="chat-status-pill done">已完成</span>}
        {!isDoneUnread && isAlertUnread && <span className="chat-status-pill alert">{thread.state === 'interrupted' ? '已中断' : '异常'}</span>}
        {!isDoneUnread && !isAlertUnread && isPending && <span className="chat-status-pill warn">待处理</span>}
        {!isDoneUnread && !isAlertUnread && !isPending && meta && <small className="chat-row-meta">{meta}</small>}
      </button>
      {!thread.archived && <div className="chat-row-actions">
        <button type="button" className={'icon-button tiny chat-row-action' + (isPinned ? ' is-active' : '')}
          title={isPinned ? '取消置顶' : '置顶对话'} aria-label={(isPinned ? '取消置顶 ' : '置顶对话 ') + thread.title}
          onClick={() => perform(() => api.preferences({ pinnedConversation: { key: thread.key, pinned: !isPinned } }))}>
          <Pin size={12} />
        </button>
        <button type="button" className="icon-button tiny chat-row-action"
          title="重命名对话" aria-label={'重命名对话 ' + thread.title}
          onClick={() => { renameDoneRef.current = false; setRenamingKey(thread.key); setRenameDraft(thread.title); }}>
          <Pencil size={12} />
        </button>
        <button type="button" className="icon-button tiny chat-row-action" title="归档对话" aria-label={'归档对话 ' + thread.title}
          onClick={() => perform(() => api.setConversationArchive(thread.key, true), '已归档，可在设置中恢复')}>
          <Archive size={12} />
        </button>
      </div>}
    </div>;
  }

  function renderProjectGroup({ item, items }) {
    const hasOverride = Object.hasOwn(folds, item.id);
    const defaultExpanded = items.length > 0 && (item.id === projectId || activeProjects.length <= 4);
    const expanded = term ? items.length > 0 : (hasOverride ? folds[item.id] : defaultExpanded);
    const showAll = expandedProjects.has(item.id) || Boolean(term);
    let shownItems = showAll ? items : items.slice(0, MAX_VISIBLE_PER_PROJECT);
    if (!showAll && selectedKey && !shownItems.some(t => t.key === selectedKey)) {
      const selectedItem = items.find(t => t.key === selectedKey);
      if (selectedItem) shownItems = [...shownItems, selectedItem];
    }
    const hiddenCount = items.length - shownItems.length;
    const projectUnread = items.reduce((sum, t) => sum + (isThreadUnread(t, readIds, savedMarkers) ? 1 : 0), 0);
    const projectLive = items.some(t => LIVE_STATES.has(t.state));
    const projectPending = items.some(t => PENDING_ACTION_STATES.has(t.state));
    const FolderIcon = expanded ? FolderOpen : Folder;
    const ChevronIcon = expanded ? ChevronDown : ChevronRight;
    const threadsId = projectsId + '-' + item.id;
    const label = displayProjectName(item, snapshot.workspaces);

    return <section key={item.id} className="chat-project-group">
      <div className="chat-project-heading">
        <button type="button" className="nav-item project" title={item.name + '\n' + item.path} aria-pressed={projectId === item.id}
          aria-expanded={expanded} aria-controls={threadsId}
          onClick={() => {
            toggleFold(item.id, expanded);
            if (projectId !== item.id) choose({ workspaceId: item.id });
          }}>
          <ChevronIcon size={13} className="chat-project-chevron" />
          <FolderIcon size={15} />
          <span>{label}</span>
          {!expanded && projectLive && <span className="chat-status-dot live" aria-label="有执行中对话" />}
          {!expanded && !projectLive && projectPending && <span className="chat-status-dot warn" aria-label="有待处理对话" />}
          {!expanded && projectUnread > 0 && <small className="chat-project-unread" aria-label={`${projectUnread} 条未读`}>{Math.min(99, projectUnread)}</small>}
          {items.length > 0 && <small className="chat-project-count">{items.length}</small>}
        </button>
        <button type="button" className="icon-button tiny chat-row-action" title="在此项目新建对话" aria-label={'在 ' + item.name + ' 新建对话'}
          onClick={event => {
            event.stopPropagation();
            setFolds(previous => {
              const next = { ...previous, [item.id]: true };
              try { localStorage.setItem('triodock:sidebar-folds', JSON.stringify(next)); } catch {}
              return next;
            });
            newChat(item.id);
          }}><SquarePen size={14} /></button>
      </div>
      <div className="chat-project-disclosure" id={threadsId} inert={!expanded} data-expanded={expanded}>
        <div className="chat-project-threads">
          {shownItems.map(row)}
          {hiddenCount > 0 && <button type="button" className="sidebar-show-more" onClick={() => setExpandedProjects(prev => new Set(prev).add(item.id))}>
            展开其余 {hiddenCount} 条对话
          </button>}
          {!items.length && !term && <span className="muted small-text sidebar-empty-hint">暂无对话</span>}
        </div>
      </div>
    </section>;
  }

  return <div className="workspace-list chat-tree" tabIndex={0} role="region" aria-label="项目和对话">
    <div className="workspace-header chat-section">
      <span>项目 ({activeProjects.length})</span>
      <span className="chat-section-actions">
        {unreadCount > 0 && (
          <button
            type="button"
            className={`sidebar-unread-pill${onlyUnread ? ' active' : ''}`}
            aria-pressed={onlyUnread}
            title={onlyUnread ? '显示全部对话' : '仅显示未读对话'}
            onClick={() => setOnlyUnread(v => !v)}
          >
            未读 {unreadCount}
          </button>
        )}
        {unreadThreads.length > 0 && onMarkRead && (
          <button type="button" className="icon-button tiny" title={`全部标为已读（${unreadThreads.length}）`} aria-label="全部标为已读"
            onClick={() => unreadThreads.forEach(t => onMarkRead(t))}>
            <CheckCheck size={14} />
          </button>
        )}
        {activeProjects.length > 1 && (
          <button
            type="button"
            className="icon-button tiny"
            title={allExpanded ? '全部折叠' : '全部展开'}
            aria-label={allExpanded ? '全部折叠项目' : '全部展开项目'}
            onClick={toggleAllFolds}
          >
            {allExpanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
          </button>
        )}
        <button type="button" className="icon-button tiny" title="添加项目" aria-label="导入工程" onClick={async () => {
          const workspace = await pick(agent);
          if (workspace) newChat(workspace.id);
        }}><Plus size={15} /></button>
      </span>
    </div>

    <div className="chat-projects">
      {activeProjects.map(renderProjectGroup)}
      {!activeProjects.length && <span className="muted small-text sidebar-empty-hint">{term ? '未找到匹配对话' : '暂无活跃项目'}</span>}
    </div>

    {unassigned.length > 0 && (() => {
      const expandAll = showAllUnassigned || Boolean(term);
      let shown = expandAll ? unassigned : unassigned.slice(0, 8);
      if (!expandAll && selectedKey && !shown.some(t => t.key === selectedKey)) {
        const sel = unassigned.find(t => t.key === selectedKey);
        if (sel) shown = [...shown, sel];
      }
      const hidden = unassigned.length - shown.length;
      return <>
        <div className="workspace-header chat-section"><span>未归属对话 ({unassigned.length})</span></div>
        <div className="chat-history">
          {shown.map(row)}
          {hidden > 0 && <button type="button" className="sidebar-show-more" onClick={() => setShowAllUnassigned(true)}>
            展开其余 {hidden} 条对话
          </button>}
        </div>
      </>;
    })()}

    {scheduled.length > 0 && <div className="sidebar-bucket">
      <button type="button" className="sidebar-bucket-toggle" aria-expanded={showScheduled || Boolean(term)} onClick={() => setShowScheduled(v => !v)}>
        {showScheduled || term ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Clock size={13} />
        <span>定时任务</span>
        <small>{scheduled.reduce((sum, g) => sum + g.items.length, 0)}</small>
      </button>
      {(showScheduled || term) && <div className="sidebar-bucket-body">
        {scheduled.map(group => {
          const isOpen = openScheduledGroups.has(group.key);
          const count = group.items.length;
          return <div key={group.key} className="sched-group">
            <button type="button" className="nav-item project chat-title sched-row"
              title={`${group.title}（共 ${count} 次运行）`}
              aria-current={count === 1 && selectedKey === group.latest.key ? 'true' : undefined}
              onClick={() => {
                if (count === 1) {
                  choose({ workspaceId: projectIds.has(group.latest.workspaceId) ? group.latest.workspaceId : projectId, taskId: group.latest.id });
                } else {
                  setOpenScheduledGroups(prev => {
                    const next = new Set(prev);
                    if (next.has(group.key)) next.delete(group.key); else next.add(group.key);
                    return next;
                  });
                }
              }}>
              <Repeat size={12} />
              <span>{group.title}</span>
              {count > 1 && <small className="sched-count">×{count}</small>}
            </button>
            {isOpen && count > 1 && <div className="sched-runs">
              {group.items.map(run => <button key={run.key} type="button" className="sched-run-item"
                aria-current={selectedKey === run.key ? 'true' : undefined}
                onContextMenu={e => openContextMenu(e, run)}
                onClick={() => {
                  if (isThreadUnread(run, readIds, savedMarkers)) onMarkRead?.(run);
                  choose({ workspaceId: projectIds.has(run.workspaceId) ? run.workspaceId : projectId, taskId: run.id });
                }}>
                <span>{run.workspaceName || '未绑定项目'}</span>
                <small>{shortTime(run.updated || run.created)}</small>
              </button>)}
            </div>}
          </div>;
        })}
      </div>}
    </div>}

    {otherProjects.length > 0 && <div className="sidebar-bucket">
      <button type="button" className="sidebar-bucket-toggle" aria-expanded={showOtherProjects || Boolean(term)} onClick={() => setShowOtherProjects(v => !v)}>
        {showOtherProjects || term ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Folder size={13} />
        <span>空项目与其他目录</span>
        <small>{otherProjects.length}</small>
      </button>
      {(showOtherProjects || term) && <div className="sidebar-bucket-body">
        {otherProjects.map(renderProjectGroup)}
      </div>}
    </div>}

    {noise.length > 0 && <div className="sidebar-bucket muted-bucket">
      <button type="button" className="sidebar-bucket-toggle" aria-expanded={showNoise || Boolean(term)} onClick={() => setShowNoise(v => !v)}>
        {showNoise || term ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <SlidersHorizontal size={12} />
        <span>系统与测试记录</span>
        <small>{noise.length}</small>
      </button>
      {(showNoise || term) && <div className="sidebar-bucket-body">{noise.map(row)}</div>}
    </div>}

    {archived.length > 0 && <div className="sidebar-bucket muted-bucket">
      <button type="button" className="sidebar-bucket-toggle" aria-expanded={showArchived || Boolean(term)} onClick={() => setShowArchived(v => !v)}>
        {showArchived || term ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Archive size={12} />
        <span>已归档</span>
        <small>{archived.length}</small>
      </button>
      {(showArchived || term) && <div className="sidebar-bucket-body">
        {archived.map(thread => <div className="chat-conversation-row" key={thread.key} onContextMenu={e => openContextMenu(e, thread)}>
          <button type="button" className="nav-item project chat-title" title={thread.title}
            aria-current={selectedKey === thread.key ? 'true' : undefined}
            onClick={() => choose({ workspaceId: projectIds.has(thread.workspaceId) ? thread.workspaceId : projectId, taskId: thread.id })}>
            <span>{highlightMatch(thread.title, term)}</span>
          </button>
          <div className="chat-row-actions">
            <button type="button" className="icon-button tiny chat-row-action" title="恢复对话" aria-label={'恢复对话 ' + thread.title}
              onClick={() => perform(() => api.setConversationArchive(thread.key, false), '对话已恢复')}>
              <ArchiveRestore size={12} />
            </button>
          </div>
        </div>)}
      </div>}
    </div>}

    {ctxMenu && (() => {
      const th = ctxMenu.thread;
      const isPinned = pinnedSet.has(th.key);
      const isUnread = isThreadUnread(th, readIds, savedMarkers);
      const copyId = String(th.sessionId || th.nativeId || th.id || '').replace(/^native-[a-z]+-/i, '');
      const wsPath = rawProjects.find(w => w.id === th.workspaceId)?.path || th.cwd || '';
      const closeAnd = fn => () => { setCtxMenu(null); fn(); };
      return createPortal(
        <div
          ref={ctxMenuRef}
          className="sidebar-ctx-menu"
          role="menu"
          aria-label="会话操作"
          style={{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }}
          onContextMenu={e => e.preventDefault()}
        >
          <button type="button" role="menuitem" className="sidebar-ctx-item" onClick={closeAnd(() => perform(() => api.copy(th.title), '会话标题已复制'))}>
            <Copy size={13} aria-hidden="true" />
            <span>复制会话标题</span>
          </button>
          {copyId && (
            <button type="button" role="menuitem" className="sidebar-ctx-item" onClick={closeAnd(() => perform(() => api.copy(copyId), '会话 ID 已复制'))}>
              <Hash size={13} aria-hidden="true" />
              <span>复制会话 ID</span>
            </button>
          )}
          {wsPath && (
            <button type="button" role="menuitem" className="sidebar-ctx-item" onClick={closeAnd(() => perform(() => api.openPath(wsPath)))}>
              <FolderOpen size={13} aria-hidden="true" />
              <span>打开项目目录</span>
            </button>
          )}
          <div className="sidebar-ctx-sep" role="separator" />
          {!th.archived && (
            <>
              <button type="button" role="menuitem" className="sidebar-ctx-item" onClick={closeAnd(() => perform(() => api.preferences({ pinnedConversation: { key: th.key, pinned: !isPinned } })))}>
                <Pin size={13} aria-hidden="true" />
                <span>{isPinned ? '取消置顶' : '置顶对话'}</span>
              </button>
              <button type="button" role="menuitem" className="sidebar-ctx-item" onClick={closeAnd(() => { renameDoneRef.current = false; setRenamingKey(th.key); setRenameDraft(th.title); })}>
                <Pencil size={13} aria-hidden="true" />
                <span>重命名对话</span>
              </button>
              {isUnread && onMarkRead && (
                <button type="button" role="menuitem" className="sidebar-ctx-item" onClick={closeAnd(() => onMarkRead(th))}>
                  <CheckCheck size={13} aria-hidden="true" />
                  <span>标记为已读</span>
                </button>
              )}
              <div className="sidebar-ctx-sep" role="separator" />
              <button type="button" role="menuitem" className="sidebar-ctx-item is-muted" onClick={closeAnd(() => perform(() => api.setConversationArchive(th.key, true), '已归档，可在设置中恢复'))}>
                <Archive size={13} aria-hidden="true" />
                <span>归档对话</span>
              </button>
            </>
          )}
          {th.archived && (
            <button type="button" role="menuitem" className="sidebar-ctx-item" onClick={closeAnd(() => perform(() => api.setConversationArchive(th.key, false), '对话已恢复'))}>
              <ArchiveRestore size={13} aria-hidden="true" />
              <span>恢复对话</span>
            </button>
          )}
        </div>,
        document.querySelector('.app-shell') || document.body,
      );
    })()}
  </div>;
}
