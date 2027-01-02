import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Layers3, X } from 'lucide-react';
import { useWorkbench } from '../state/workbench';
import { countUnreadThreads, partitionInboxJobs } from '../state/conversations';

const SHORT_PAGE_LABELS = {
  board: '看板',
  stats: '统计',
  flow: '工作流',
  agents: 'Agent',
  extensions: '扩展',
  inbox: '收件箱',
  settings: '设置',
};

function portalTarget() {
  if (typeof document === 'undefined') return null;
  return document.querySelector('.app-shell') || document.body;
}

export function MobileSwitcher({
  page,
  agent,
  providers,
  pages,
  Logo,
  snapshot,
  onNav,
  inProgress,
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const readIds = useWorkbench(s => s.byContext.read || null);

  const unreadByAgent = useMemo(() => {
    const out = {};
    for (const key of Object.keys(providers)) {
      out[key] = countUnreadThreads(
        key,
        snapshot.jobs,
        snapshot.nativeChats,
        snapshot.conversationArchives || {},
        readIds,
        snapshot.preferences?.readMarkers,
      );
    }
    return out;
  }, [providers, snapshot.jobs, snapshot.nativeChats, snapshot.conversationArchives, readIds, snapshot.preferences?.readMarkers]);

  const busyByAgent = useMemo(() => {
    const out = {};
    for (const key of Object.keys(providers)) {
      out[key] = snapshot.jobs.some(job => job.agent === key && inProgress.includes(job.state));
    }
    return out;
  }, [providers, snapshot.jobs, inProgress]);

  const alerts = useMemo(
    () => partitionInboxJobs(snapshot.jobs, snapshot.conversationArchives || {}, readIds, snapshot.preferences?.readMarkers).total,
    [snapshot.jobs, snapshot.conversationArchives, readIds, snapshot.preferences?.readMarkers],
  );

  const boardBadge = snapshot.hub?.stats?.blockedTasks > 0
    ? snapshot.hub.stats.blockedTasks
    : snapshot.hub?.stats?.workingAgents > 0 ? snapshot.hub.stats.workingAgents : 0;

  const totalUnread = useMemo(
    () => Object.values(unreadByAgent).reduce((sum, n) => sum + (Number(n) || 0), 0),
    [unreadByAgent],
  );
  const anyBusy = useMemo(() => Object.values(busyByAgent).some(Boolean), [busyByAgent]);

  const closeSwitcher = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => {
      if (window.innerWidth > 768) setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const currentPageMeta = pages[page];
  const CurrentPageIcon = currentPageMeta?.[1] || Layers3;
  const currentLabel = agent ? (providers[agent] || agent) : (SHORT_PAGE_LABELS[page] || currentPageMeta?.[0] || 'TrioDock');
  const otherUnread = agent ? Math.max(0, totalUnread - (unreadByAgent[agent] || 0)) : totalUnread;

  const handleSelect = nextPage => {
    setOpen(false);
    onNav(nextPage);
  };

  const target = open ? portalTarget() : null;

  return (
    <div className="mobile-switcher">
      <button
        ref={triggerRef}
        type="button"
        className={`mobile-switcher-trigger${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`当前：${currentLabel}，点击切换引擎或页面`}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="mobile-switcher-icon">
          {agent ? <Logo agent={agent} /> : <CurrentPageIcon size={15} strokeWidth={2.2} />}
        </span>
        <span className="mobile-switcher-label">{currentLabel}</span>
        {anyBusy && <i className="mobile-switcher-busy-dot" aria-label="有任务运行中" />}
        {otherUnread > 0 && (
          <span className="mobile-switcher-status">
            {Math.min(99, otherUnread)}
          </span>
        )}
        <ChevronDown size={13} className="mobile-switcher-caret" aria-hidden="true" />
      </button>

      {target && createPortal(
        <>
          <button
            type="button"
            className="mobile-switcher-backdrop"
            aria-label="关闭切换菜单"
            onClick={() => closeSwitcher(true)}
          />
          <div
            className="mobile-switcher-popover"
            role="menu"
            aria-label="切换 Agent 或工作台页面"
          >
            <div className="mobile-switcher-head">
              <strong>切换引擎</strong>
              <button
                type="button"
                className="icon-button tiny"
                aria-label="关闭"
                onClick={() => closeSwitcher(true)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="mobile-switcher-agents">
              {Object.entries(providers).map(([key, name]) => {
                const active = page === key;
                const busy = Boolean(busyByAgent[key]);
                const unread = unreadByAgent[key] || 0;
                return (
                  <button
                    key={key}
                    type="button"
                    role="menuitem"
                    aria-current={active ? 'page' : undefined}
                    className={`mobile-switcher-agent${active ? ' is-active' : ''}`}
                    onClick={() => handleSelect(key)}
                  >
                    <span className="mobile-switcher-agent-logo">
                      <Logo agent={key} />
                      {busy && <i className="busy-dot" aria-label="运行中" />}
                      {unread > 0 && <em className="mobile-switcher-badge">{Math.min(99, unread)}</em>}
                    </span>
                    <span className="mobile-switcher-agent-name">{name}</span>
                  </button>
                );
              })}
            </div>

            <div className="mobile-switcher-divider" />
            <div className="mobile-switcher-head is-sub">
              <strong>工作台</strong>
            </div>
            <div className="mobile-switcher-pages">
              {Object.entries(pages).map(([key, [label, Icon]]) => {
                const active = page === key;
                const count = key === 'inbox' ? alerts : key === 'board' ? boardBadge : 0;
                return (
                  <button
                    key={key}
                    type="button"
                    role="menuitem"
                    aria-current={active ? 'page' : undefined}
                    className={`mobile-switcher-page${active ? ' is-active' : ''}`}
                    onClick={() => handleSelect(key)}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span>{SHORT_PAGE_LABELS[key] || label}</span>
                    {count > 0 && <em className="mobile-switcher-page-badge">{Math.min(99, count)}</em>}
                  </button>
                );
              })}
            </div>
          </div>
        </>,
        target,
      )}
    </div>
  );
}
