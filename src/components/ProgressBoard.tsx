import React, { Fragment, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity, ArrowDown, ArrowRightLeft, ArrowUp, ArrowUpDown,
  CheckCircle2, ChevronDown, ChevronRight, Clock3, Columns3, Copy, Download,
  FileCode2, History, MoreHorizontal, Radio, RotateCcw, Search, Send, Table2, Trash2, TrendingUp, Users, X,
} from 'lucide-react';
import { api } from '../client/api';
import {
  BOARD_PRIORITY_LABELS,
  BOARD_STATUS_LABELS,
  DEFAULT_DONE_PREVIEW,
  DONE_PAGE_SIZE,
  cleanBoardText,
  computeBoardCounts,
  filterAndSortBoardTasks,
  formatBoardCsv,
  matchesWorkspacePath,
  mergeDuplicateBoardTasks,
  splitBoardTasks,
  taskProgressSummary,
  workspaceLabel,
} from '../state/board-table';
import { RuiBadge, RuiButton, RuiCard, RuiEmpty, RuiProgress, RuiStatusDot } from '../vendor/richuff-ui/react/index.js';

const clientLabels: Record<string, string> = {
  claude: 'Claude',
  antigravity: 'Antigravity',
  codex: 'Codex',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  deepseek: 'DeepSeek',
  custom: '外部 Agent',
  user: '用户',
};

const agentStatusLabels: Record<string, string> = {
  working: '执行中',
  idle: '空闲',
  blocked: '待确认',
  offline: '已离线',
};

const agentDotStatus: Record<string, 'live' | 'warn' | 'err' | 'muted'> = {
  working: 'live',
  idle: 'warn',
  blocked: 'warn',
  offline: 'muted',
};

const kindBadgeVariant: Record<string, 'neutral' | 'brand' | 'success' | 'warning' | 'danger'> = {
  done: 'success',
  handoff: 'warning',
  blocked: 'warning',
  failed: 'neutral',
  claim: 'brand',
  progress: 'brand',
};

const statusBadgeVariant: Record<string, 'neutral' | 'brand' | 'success' | 'warning' | 'danger'> = {
  todo: 'neutral',
  in_progress: 'brand',
  handoff: 'warning',
  blocked: 'warning',
  failed: 'neutral',
  done: 'success',
};

const columns = [
  { key: 'todo', title: '待启动', statuses: ['todo'] },
  { key: 'in_progress', title: '进行中', statuses: ['in_progress'] },
  { key: 'pending', title: '待继续 / 确认', statuses: ['blocked', 'failed'] },
  { key: 'handoff', title: '后续待交接', statuses: ['handoff'] },
  { key: 'done', title: '已完成', statuses: ['done'] },
];

const reportKindLabels: Record<string, string> = {
  checkin: '上线打卡',
  claim: '认领任务',
  progress: '进度汇报',
  blocked: '待确认',
  handoff: '后续交接',
  done: '任务完成',
  failed: '暂停记录',
  create: '创建任务',
  update: '进度更新',
};

type BoardFilter = 'all' | 'active' | 'pending' | 'followup' | 'done';
type BoardViewMode = 'table' | 'kanban';

function loadBoardViewMode(): BoardViewMode {
  try {
    return localStorage.getItem('triodock:board-view') === 'kanban' ? 'kanban' : 'table';
  } catch {
    return 'table';
  }
}

function relativeTime(iso?: string) {
  if (!iso) return '—';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff) || diff < 0) return '刚刚';
  const seconds = Math.floor(diff / 1000);
  if (seconds < 45) return '刚刚';
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  return new Date(iso).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

function fullTime(iso?: string) {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleString('zh-CN', { hour12: false });
}

function SortIcon({ active, dir }: { active: boolean; dir: string }) {
  if (!active || !dir) return <ArrowUpDown size={11} className="board-sort-icon" aria-hidden="true" />;
  return dir === 'asc'
    ? <ArrowUp size={11} className="board-sort-icon is-active" aria-hidden="true" />
    : <ArrowDown size={11} className="board-sort-icon is-active" aria-hidden="true" />;
}

const ASSIGN_AGENTS = [
  { key: 'antigravity', label: 'Antigravity', color: '#7359b8' },
  { key: 'claude', label: 'Claude', color: '#c96e5b' },
  { key: 'codex', label: 'Codex', color: '#3b82f6' },
  { key: 'opencode', label: 'OpenCode', color: '#10b981' },
  { key: 'codebuddy', label: 'CodeBuddy', color: '#06b6d4' },
  { key: 'deepseek', label: 'DeepSeek', color: '#c2781c' },
];

export function ProgressBoard({
  snapshot,
  workspace,
  perform,
  onClearWorkspace,
  onAssignTask,
}: {
  snapshot: any;
  workspace: string;
  perform: any;
  onClearWorkspace?: () => void;
  onAssignTask?: (targetAgent: string, task: any) => void;
}) {
  const [serverDetails, setServerDetails] = useState<any>(null);

  const [viewMode, setViewMode] = useState<BoardViewMode>(loadBoardViewMode);
  const [statusFilter, setStatusFilter] = useState<BoardFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<{ key: string; dir: '' | 'asc' | 'desc' }>({ key: '', dir: '' });
  const [doneOpen, setDoneOpen] = useState<boolean | null>(null);
  const [doneLimit, setDoneLimit] = useState(DONE_PAGE_SIZE);
  const [kanbanDoneExpanded, setKanbanDoneExpanded] = useState(false);
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; task: any } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<any | null>(null);
  const [undoDelete, setUndoDelete] = useState<{ title: string; backups: any[] } | null>(null);
  const [reportTaskFilter, setReportTaskFilter] = useState('');
  const [reportLimit, setReportLimit] = useState(30);

  useEffect(() => {
    if (!undoDelete) return undefined;
    const timer = setTimeout(() => setUndoDelete(null), 8_000);
    return () => clearTimeout(timer);
  }, [undoDelete]);

  useEffect(() => {
    let active = true;
    api.serverInfo().then((info: any) => { if (active) setServerDetails(info); }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!ctxMenu) return undefined;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const openContextMenuAt = (clientX: number, clientY: number, task: any) => {
    const menuW = 246;
    const menuH = 264;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const x = Math.max(8, Math.min(clientX, vw - menuW - 8));
    const y = Math.max(8, Math.min(clientY, vh - menuH - 8));
    setCtxMenu({ x, y, task });
  };

  const openContextMenu = (e: React.MouseEvent, task: any) => {
    e.preventDefault();
    e.stopPropagation();
    openContextMenuAt(e.clientX, e.clientY, task);
  };

  const requestDeleteTask = (task: any) => {
    setPendingDelete(task);
  };

  const confirmDeleteTask = () => {
    const task = pendingDelete;
    if (!task) return;
    setPendingDelete(null);
    const ids = Array.isArray(task?.mergedIds) && task.mergedIds.length > 0 ? task.mergedIds : [task.id];
    void perform(async () => {
      const backups: any[] = [];
      for (const id of ids) {
        const res = await api.hubDeleteTask(id);
        if (res?.backup) backups.push(res.backup);
      }
      if (backups.length > 0) {
        setUndoDelete({ title: cleanBoardText(task.title) || task.title || '任务', backups });
      }
    }, ids.length > 1 ? `已删除 ${ids.length} 条任务` : '任务已删除');
  };

  const handleUndoDelete = () => {
    const payload = undoDelete;
    if (!payload) return;
    setUndoDelete(null);
    void perform(async () => {
      for (const backup of payload.backups) {
        await api.hubRestoreTask(backup);
      }
    }, `已恢复「${payload.title}」`);
  };

  const changeViewMode = (mode: BoardViewMode) => {
    setViewMode(mode);
    try { localStorage.setItem('triodock:board-view', mode); } catch {}
  };

  const toggleSort = (key: string) => {
    setSortState(prev => {
      if (prev.key !== key) return { key, dir: 'desc' };
      if (prev.dir === 'desc') return { key, dir: 'asc' };
      return { key: '', dir: '' };
    });
  };

  const selectFilter = (next: BoardFilter) => {
    setStatusFilter(next);
    if (next === 'done') setDoneLimit(DONE_PAGE_SIZE);
  };

  const openRowDetail = (task: any) => {
    setExpandedRowId(prev => (prev === task.id ? null : task.id));
  };

  const selectedWs = useMemo(
    () => snapshot.workspaces.find((item: any) => item.id === workspace),
    [snapshot.workspaces, workspace],
  );
  const wsFilter = (selectedWs?.path || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  const matchesWorkspace = (value?: string) => matchesWorkspacePath(value, selectedWs?.path || '');

  const hub = snapshot.hub || { agents: [], tasks: [], reports: [], stats: {} };
  const visibleAgents = useMemo(() => {
    const online = hub.agents.filter((a: any) => a.status !== 'offline' && matchesWorkspace(a.workspace));
    const normWs = (v: any) => String(v || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
    const customAgents = online.filter((a: any) => !String(a.id || '').startsWith('triodock:'));
    return online.filter((a: any) => {
      if (!String(a.id || '').startsWith('triodock:')) return true;
      const ws = normWs(a.workspace);
      const hasMoreSpecific = customAgents.some((other: any) => {
        if (other.client !== a.client || other.status !== a.status) return false;
        const ows = normWs(other.workspace);
        return !ws || !ows || ows === ws || ows.startsWith(ws + '/') || ws.startsWith(ows + '/');
      });
      return !hasMoreSpecific;
    });
  }, [hub.agents, wsFilter]);
  const rawVisibleTasks = useMemo(
    () => hub.tasks.filter((t: any) => matchesWorkspace(t.workspace)),
    [hub.tasks, wsFilter],
  );
  const visibleTaskIds = useMemo(() => new Set(rawVisibleTasks.map((t: any) => t.id)), [rawVisibleTasks]);
  const visibleAgentIds = useMemo(() => new Set(visibleAgents.map((a: any) => a.id)), [visibleAgents]);
  const visibleReports = useMemo(() => {
    const all = hub.reports || [];
    if (!wsFilter) return all;
    return all.filter((r: any) => (r.taskId && visibleTaskIds.has(r.taskId)) || (r.agentId && visibleAgentIds.has(r.agentId)));
  }, [hub.reports, wsFilter, visibleTaskIds, visibleAgentIds]);

  const visibleTasks = useMemo(
    () => mergeDuplicateBoardTasks(rawVisibleTasks, hub.reports || []),
    [rawVisibleTasks, hub.reports],
  );
  const counts = useMemo(() => computeBoardCounts(visibleTasks), [visibleTasks]);
  const sortedTasks = useMemo(
    () => filterAndSortBoardTasks(visibleTasks, {
      filter: statusFilter,
      query: searchQuery,
      sortKey: sortState.key,
      sortDir: sortState.dir,
    }),
    [visibleTasks, statusFilter, searchQuery, sortState],
  );
  const split = useMemo(
    () => splitBoardTasks(sortedTasks, {
      filter: statusFilter,
      doneOpen: searchQuery.trim() ? true : doneOpen,
      doneLimit: searchQuery.trim() ? sortedTasks.length : doneLimit,
    }),
    [sortedTasks, statusFilter, doneOpen, doneLimit, searchQuery],
  );

  const onlineAgents = visibleAgents.filter((a: any) => a.status !== 'offline').length;

  const exportCsv = () => {
    try {
      const csv = formatBoardCsv(sortedTasks);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = `TrioDock-任务进度-${stamp}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      void perform(() => api.copy(formatBoardCsv(sortedTasks)), '已复制 CSV 表格内容');
    }
  };

  const openArtifact = (filePath: string) => {
    void perform(() => api.openPath(filePath));
  };

  const renderSortTh = (key: string, label: string, className = '') => {
    const active = sortState.key === key && Boolean(sortState.dir);
    return (
      <th
        className={`is-sortable${active ? ' is-sorted' : ''}${className ? ` ${className}` : ''}`}
        aria-sort={active ? (sortState.dir === 'asc' ? 'ascending' : 'descending') : undefined}
      >
        <button type="button" className="board-th-btn" onClick={() => toggleSort(key)}>
          <span>{label}</span>
          <SortIcon active={active} dir={sortState.dir} />
        </button>
      </th>
    );
  };

  const renderTaskRow = (task: any, rowNumber: number) => {
    const isExpanded = expandedRowId === task.id;
    const isDone = task.status === 'done';
    const progress = Number(task.progress) || 0;
    const titleText = cleanBoardText(task.title) || task.title || '未命名任务';
    const descText = cleanBoardText(task.description, task.title);
    const summaryText = taskProgressSummary(task);
    const ownerLabel = task.assigneeName || clientLabels[task.assigneeClient] || '';
    const wsShort = workspaceLabel(task.workspace);
    const progressTone = isDone ? 'success' : 'default';
    const reportCount = Number(task.reportCount) || 0;
    const mergedCount = Number(task.mergedCount) || 1;

    return (
      <Fragment key={task.id}>
        <tr
          className={`board-excel-row status-${task.status}${isExpanded ? ' is-expanded' : ''}${isDone ? ' is-done' : ''}`}
          onClick={() => openRowDetail(task)}
          onContextMenu={e => openContextMenu(e, task)}
          title="左键展开详情，右键可一键指派或删除"
        >
          <td className="col-idx">
            <span className="board-row-idx-wrap">
              {isExpanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              <span>{rowNumber}</span>
            </span>
          </td>
          <td className="col-goal">
            <div className="board-goal-cell">
              {task.priority === 'high' && <span className="board-pri-tag high" title="高优先级">高</span>}
              {task.priority === 'low' && <span className="board-pri-tag low" title="低优先级">低</span>}
              <strong title={titleText}>{titleText}</strong>
              {mergedCount > 1 && <span className="board-merged-tag" title={`同工作区已合并 ${mergedCount} 条重复记录`}>×{mergedCount}</span>}
              {task.possibleDuplicate && <span className="board-dup-hint" title="其他工作区存在同名或同描述任务，已保留各自记录">可能重复</span>}
            </div>
            {descText && !/^\/[a-z][\w-]*(?:\s.*)?$/i.test(descText) && <small className="board-cell-sub" title={descText}>{descText}</small>}
          </td>
          <td className="col-progress">
            <div className="board-excel-progress" aria-label={`进度 ${progress}%`}>
              <RuiProgress percent={progress} status={progressTone} showText={false} />
              <span className="board-excel-pct">{progress}%</span>
            </div>
          </td>
          <td className="col-status">
            <RuiBadge variant={statusBadgeVariant[task.status] || 'neutral'}>
              {BOARD_STATUS_LABELS[task.status] || task.status}
            </RuiBadge>
          </td>
          <td className="col-action">
            <div className="board-action-cell">
              {summaryText
                ? <span className="board-action-snippet" title={summaryText}>{summaryText}</span>
                : <span className="board-cell-muted">等待 AI 汇报</span>}
              {reportCount > 0 && <span className="board-report-count" title={`共 ${reportCount} 条汇报记录`}>{reportCount} 条</span>}
            </div>
          </td>
          <td className="col-followup">
            {task.handoffTo
              ? <span className="board-followup-chip" title={task.handoffTo}>{task.handoffTo}</span>
              : <span className="board-cell-muted">—</span>}
          </td>
          <td className="col-workspace">
            {wsShort !== '—'
              ? <span className="board-ws-chip" title={task.workspace}>{wsShort}</span>
              : <span className="board-cell-muted">—</span>}
          </td>
          <td className="col-updated" title={`创建：${fullTime(task.createdAt)}\n更新：${fullTime(task.updatedAt)}`}>
            <div className="board-updated-cell">
              <span>{relativeTime(task.updatedAt)}</span>
              <span className="board-row-quick" onClick={e => e.stopPropagation()}>
                <button
                  type="button"
                  className="board-quick-btn"
                  title={isExpanded ? '收起详情' : '查看详情'}
                  aria-label={isExpanded ? `收起 ${titleText} 详情` : `查看 ${titleText} 详情`}
                  onClick={() => openRowDetail(task)}
                >
                  {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <button
                  type="button"
                  className="board-quick-btn"
                  title="更多操作（指派 / 复制 / 删除）"
                  aria-label={`${titleText} 更多操作`}
                  onClick={e => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    openContextMenuAt(rect.right - 240, rect.bottom + 4, task);
                  }}
                >
                  <MoreHorizontal size={13} />
                </button>
              </span>
            </div>
          </td>
        </tr>
        {isExpanded && (
          <tr className="board-excel-detail-row">
            <td colSpan={8}>
              <div className="board-excel-detail">
                <div className="board-detail-main">
                  <div className="board-detail-block">
                    <span className="board-detail-label">目标 / 说明</span>
                    <p>{cleanBoardText(task.description) || titleText}</p>
                  </div>

                  <div className="board-detail-block">
                    <span className="board-detail-label board-timeline-label">
                      <History size={12} aria-hidden="true" /> 汇报记录时间线（{reportCount}）
                    </span>
                    {task.reports?.length > 0 ? (
                      <ol className="board-task-timeline">
                        {task.reports.map((report: any) => (
                          <li key={report.id}>
                            <time>{fullTime(report.createdAt)}</time>
                            <span className={`board-client-pill tiny ${report.client}`}>
                              {report.agentName || clientLabels[report.client] || report.client}
                            </span>
                            {typeof report.progress === 'number' && <span className="board-report-pct">{report.progress}%</span>}
                            <span className="board-timeline-msg">{cleanBoardText(report.message)}</span>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="board-cell-muted">暂无历史汇报记录，AI 执行后会自动写入。</p>
                    )}
                  </div>

                  {task.targetFiles?.length > 0 && (
                    <div className="board-detail-block">
                      <span className="board-detail-label">涉及文件</span>
                      <div className="board-files">
                        {task.targetFiles.map((file: string, i: number) => (
                          <span key={`${file}:${i}`} title={file}><FileCode2 size={11} />{file}</span>
                        ))}
                      </div>
                    </div>
                  )}
                  {task.artifacts?.length > 0 && (
                    <div className="board-detail-block">
                      <span className="board-detail-label">产出文件</span>
                      <div className="board-files artifacts">
                        {task.artifacts.map((file: string, i: number) => (
                          <button key={`${file}:${i}`} type="button" title={file} onClick={() => openArtifact(file)}>{file}</button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <dl className="board-detail-meta">
                  <div><dt>负责人</dt><dd>{ownerLabel || '未认领'}</dd></div>
                  <div><dt>阶段</dt><dd>{BOARD_STATUS_LABELS[task.status] || task.status}</dd></div>
                  <div><dt>优先级</dt><dd>{BOARD_PRIORITY_LABELS[task.priority] || '中'}</dd></div>
                  <div><dt>后续任务</dt><dd title={task.handoffTo || ''}>{task.handoffTo || '未设置'}</dd></div>
                  <div><dt>工作区</dt><dd title={task.workspace}>{task.workspace || '未绑定目录'}</dd></div>
                  <div><dt>创建时间</dt><dd>{fullTime(task.createdAt)}</dd></div>
                  <div><dt>更新时间</dt><dd>{fullTime(task.updatedAt)}</dd></div>
                </dl>

                <div className="board-detail-actions">
                  <RuiButton
                    variant="secondary"
                    size="sm"
                    onClick={() => perform(() => api.copy([
                      `目标：${titleText}`,
                      `进度：${progress}%（${BOARD_STATUS_LABELS[task.status] || task.status}）`,
                      ownerLabel ? `负责人：${ownerLabel}` : '',
                      summaryText ? `最新汇报：${summaryText}` : '',
                      task.handoffTo ? `后续任务：${task.handoffTo}` : '',
                    ].filter(Boolean).join('\n')), '任务内容已复制')}
                  >
                    <Copy size={13} />复制内容
                  </RuiButton>
                  <RuiButton
                    variant="secondary"
                    size="sm"
                    onClick={() => requestDeleteTask(task)}
                  >
                    <Trash2 size={13} />删除任务
                  </RuiButton>
                </div>
              </div>
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  const webUrl = serverDetails?.accessUrl || serverDetails?.httpUrl;
  const totalHubTasks = hub.tasks?.length || 0;
  const totalHubAgents = hub.agents?.length || 0;
  const totalHubReports = hub.reports?.length || 0;
  const hasHiddenHubData = Boolean(
    wsFilter && (
      totalHubTasks > rawVisibleTasks.length
      || totalHubAgents > visibleAgents.length
      || totalHubReports > visibleReports.length
    ),
  );

  const filterChips: Array<{ key: BoardFilter; label: string; count: number }> = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'active', label: '进行中', count: counts.active },
    { key: 'pending', label: '待推进', count: counts.pending },
    { key: 'followup', label: '有后续', count: counts.followup },
    { key: 'done', label: '已完成', count: counts.done },
  ];

  const showDoneGroupHeader = (statusFilter === 'all' || statusFilter === 'followup') && split.doneRows.length > 0 && !searchQuery.trim();
  const hasTableRows = split.activeRows.length > 0 || split.visibleDoneRows.length > 0 || showDoneGroupHeader;

  return <section className="page board-page">
    <div className="page-heading">
      <div className="board-heading-text">
        <h1>进度看板</h1>
        <p>聚焦每个目标的完成进度、后续任务与每次汇报记录。</p>
        {selectedWs && (
          <div className="board-filter-bar" role="status">
            <span className="board-filter-pill" title={selectedWs.path}>
              当前筛选工作区：<strong>{selectedWs.name}</strong>
            </span>
            {hasHiddenHubData && (
              <span className="board-filter-hint">
                全部工作区共有 {totalHubTasks} 条任务记录、{totalHubAgents} 个工位
              </span>
            )}
            {onClearWorkspace && (
              <button type="button" className="board-filter-clear" onClick={onClearWorkspace}>
                查看全部工作区
              </button>
            )}
          </div>
        )}
      </div>
      <div className="actions board-header-actions">
        {webUrl && <RuiButton variant="secondary" size="sm" onClick={() => perform(() => api.copy(webUrl), '网页看板链接已复制（含本地访问令牌）')}>
          <Copy size={14} />复制地址
        </RuiButton>}
        <RuiButton variant="secondary" size="sm" onClick={() => perform(() => api.hubClearOffline(), (res: any) => `已清理 ${res?.removed || 0} 个离线工位`)}>
          清理离线
        </RuiButton>
      </div>
    </div>

    <div className="board-kpis" aria-label="进度统计">
      <RuiCard className="board-kpi" variant="soft"><Users size={16} /><div><strong>{onlineAgents}</strong><span>在线 Agent</span></div></RuiCard>
      <RuiCard className={`board-kpi is-clickable${statusFilter === 'active' ? ' is-selected' : ''}`} variant="soft" interactive onClick={() => selectFilter(statusFilter === 'active' ? 'all' : 'active')}><Activity size={16} /><div><strong>{counts.active}</strong><span>进行中任务</span></div></RuiCard>
      <RuiCard className="board-kpi" variant="soft"><TrendingUp size={16} /><div><strong>{counts.avgProgress}%</strong><span>平均完成进度</span></div></RuiCard>
      <RuiCard className={`board-kpi is-clickable${statusFilter === 'followup' ? ' is-selected' : ''}`} variant="soft" interactive onClick={() => selectFilter(statusFilter === 'followup' ? 'all' : 'followup')}><ArrowRightLeft size={16} /><div><strong>{counts.followup}</strong><span>后续待跟进</span></div></RuiCard>
      <RuiCard className={`board-kpi is-clickable${statusFilter === 'done' ? ' is-selected' : ''}`} variant="soft" interactive onClick={() => selectFilter(statusFilter === 'done' ? 'all' : 'done')}><CheckCircle2 size={16} /><div><strong>{counts.done}</strong><span>已完成任务</span></div></RuiCard>
    </div>

    <div className="section-heading"><h2><Radio size={17} /> 在线 Agent 工位</h2></div>
    {visibleAgents.length > 0 ? <div className="board-agents">
      {visibleAgents.map((agent: any) => <RuiCard key={agent.id} className={`board-agent-card status-${agent.status}`} interactive>
        <header>
          <span className={`board-client-pill ${agent.client}`}>{clientLabels[agent.client] || agent.client}</span>
          <strong>{agent.name}</strong>
          <span className={`board-agent-dot ${agent.status}`} title={agent.stale ? '长时间未汇报，自动降级状态' : undefined}>
            <RuiStatusDot status={agentDotStatus[agent.status] || 'muted'} />{agentStatusLabels[agent.status] || agent.status}
          </span>
        </header>
        {agent.role && <small className="board-agent-role">{agent.role}</small>}
        <p className="board-agent-action">{cleanBoardText(agent.currentAction) || '暂无当前动作汇报'}</p>
        <footer>
          <span title={agent.workspace}>{agent.workspace || '未绑定目录'}</span>
          <time><Clock3 size={12} />{relativeTime(agent.lastSeenAt)}</time>
        </footer>
      </RuiCard>)}
    </div> : <RuiEmpty
      className="board-empty"
      icon="radio"
      description={wsFilter && totalHubAgents > 0
        ? `当前工作区「${selectedWs?.name || wsFilter}」暂无 Agent 打卡记录（全部工作区共有 ${totalHubAgents} 个工位）。`
        : '尚未收到外部 Agent 的打卡汇报。已配置 TrioDock MCP 的 Claude、Antigravity、Codex、OpenCode 或 CodeBuddy 会话可调用 agent_checkin、claim_task、report_progress 自动出现在这里。'}
      action={wsFilter && totalHubAgents > 0 && onClearWorkspace
        ? <RuiButton variant="secondary" size="sm" onClick={onClearWorkspace}>查看全部工作区</RuiButton>
        : undefined}
    />}

    <div className="section-heading board-tasks-heading">
      <h2>任务看板</h2>
      <div className="board-toolbar">
        <div className="board-filter-chips" role="tablist" aria-label="任务阶段筛选">
          {filterChips.map(chip => (
            <button
              key={chip.key}
              type="button"
              role="tab"
              aria-selected={statusFilter === chip.key}
              className={`board-filter-chip${statusFilter === chip.key ? ' is-active' : ''}`}
              onClick={() => selectFilter(chip.key)}
            >
              <span>{chip.label}</span>
              <small>{chip.count}</small>
            </button>
          ))}
        </div>
        <div className="board-toolbar-right">
          <label className="board-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="筛选目标、汇报、后续…"
              aria-label="筛选任务"
            />
            {searchQuery && (
              <button type="button" className="board-search-clear" aria-label="清除筛选" onClick={() => setSearchQuery('')}>
                <X size={11} />
              </button>
            )}
          </label>
          {sortedTasks.length > 0 && (
            <button type="button" className="board-tool-btn" onClick={exportCsv} title="导出为 Excel 兼容的 CSV 文件">
              <Download size={13} aria-hidden="true" />
              <span>导出 CSV</span>
            </button>
          )}
          <div className="board-view-switch" role="group" aria-label="切换任务视图">
            <button
              type="button"
              className={viewMode === 'table' ? 'is-active' : undefined}
              aria-pressed={viewMode === 'table'}
              title="表格视图（类 Excel）"
              onClick={() => changeViewMode('table')}
            >
              <Table2 size={13} aria-hidden="true" /><span>表格</span>
            </button>
            <button
              type="button"
              className={viewMode === 'kanban' ? 'is-active' : undefined}
              aria-pressed={viewMode === 'kanban'}
              title="看板列视图"
              onClick={() => changeViewMode('kanban')}
            >
              <Columns3 size={13} aria-hidden="true" /><span>看板</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    {viewMode === 'table' ? (
      <div className="board-excel-wrap" role="region" aria-label="任务进度表格">
        <table className="board-excel-table">
          <thead>
            <tr>
              <th className="col-idx">#</th>
              {renderSortTh('title', '目标', 'col-goal')}
              {renderSortTh('progress', '执行进度', 'col-progress')}
              {renderSortTh('status', '阶段', 'col-status')}
              <th className="col-action">最新汇报记录</th>
              {renderSortTh('followup', '后续任务 / 下一步', 'col-followup')}
              {renderSortTh('workspace', '工作区', 'col-workspace')}
              {renderSortTh('updatedAt', '更新时间', 'col-updated')}
            </tr>
          </thead>
          <tbody>
            {split.activeRows.map((task: any, idx: number) => renderTaskRow(task, idx + 1))}

            {showDoneGroupHeader && (
              <tr className="board-excel-group-row">
                <td colSpan={8}>
                  <button
                    type="button"
                    className="board-group-toggle"
                    aria-expanded={split.isDoneExpanded}
                    onClick={() => {
                      if (split.isDoneExpanded && !split.autoPreviewOnly) {
                        setDoneOpen(false);
                        setDoneLimit(DEFAULT_DONE_PREVIEW);
                      } else if (split.autoPreviewOnly && split.hiddenDoneCount > 0) {
                        setDoneOpen(true);
                        setDoneLimit(split.doneRows.length);
                      } else {
                        setDoneOpen(true);
                        setDoneLimit(DONE_PAGE_SIZE);
                      }
                    }}
                  >
                    {split.isDoneExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <CheckCircle2 size={13} className="board-group-icon" />
                    <strong>已完成</strong>
                    <span className="board-group-count">{split.doneRows.length}</span>
                    <span className="board-group-hint">
                      {!split.isDoneExpanded
                        ? '默认折叠，点击展开'
                        : split.autoPreviewOnly
                          ? `仅显示最近 ${split.visibleDoneRows.length} 条，点击展开全部`
                          : '点击收起'}
                    </span>
                  </button>
                </td>
              </tr>
            )}

            {split.visibleDoneRows.map((task: any, idx: number) =>
              renderTaskRow(task, split.activeRows.length + idx + 1))}

            {split.hiddenDoneCount > 0 && split.isDoneExpanded && (
              <tr className="board-excel-more-row">
                <td colSpan={8}>
                  <div className="board-more-actions">
                    <button
                      type="button"
                      className="board-more-btn"
                      onClick={() => {
                        setDoneOpen(true);
                        setDoneLimit(prev => prev + DONE_PAGE_SIZE);
                      }}
                    >
                      展开其余 {Math.min(DONE_PAGE_SIZE, split.hiddenDoneCount)} 条已完成（剩余 {split.hiddenDoneCount} 条）
                    </button>
                    {split.hiddenDoneCount > DONE_PAGE_SIZE && (
                      <button
                        type="button"
                        className="board-more-btn is-subtle"
                        onClick={() => {
                          setDoneOpen(true);
                          setDoneLimit(split.doneRows.length);
                        }}
                      >
                        全部展开
                      </button>
                    )}
                    {statusFilter === 'all' && doneOpen === true && (
                      <button
                        type="button"
                        className="board-more-btn is-subtle"
                        onClick={() => {
                          setDoneOpen(false);
                          setDoneLimit(DEFAULT_DONE_PREVIEW);
                        }}
                      >
                        收起已完成
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )}

            {!hasTableRows && (
              <tr>
                <td colSpan={8} className="board-excel-empty">
                  {searchQuery.trim()
                    ? `未找到包含「${searchQuery.trim()}」的任务`
                    : statusFilter !== 'all'
                      ? '当前筛选条件下暂无任务'
                      : wsFilter && totalHubTasks > 0
                        ? `当前工作区「${selectedWs?.name || wsFilter}」暂无任务`
                        : '暂无任务记录，AI 会话运行后会自动登记并汇报进度'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    ) : (
      <div className="board-columns">
        {columns.map(col => {
          const allItems = sortedTasks.filter((task: any) => col.statuses.includes(task.status));
          const isDoneCol = col.key === 'done';
          const items = isDoneCol && !kanbanDoneExpanded && !searchQuery.trim()
            ? allItems.slice(0, DEFAULT_DONE_PREVIEW)
            : allItems;
          const hiddenCount = allItems.length - items.length;
          return <div className={`board-column${allItems.length === 0 ? ' is-empty' : ''}`} key={col.key}>
            <header><strong>{col.title}</strong><span>{allItems.length}</span></header>
            <div className="board-column-body">
              {items.map((task: any) => {
                const descText = cleanBoardText(task.description, task.title);
                const summaryText = taskProgressSummary(task);
                const showSummary = summaryText && summaryText !== descText;
                return <RuiCard
                  key={task.id}
                  className={`board-task-card priority-${task.priority}`}
                  interactive
                  onContextMenu={e => openContextMenu(e, task)}
                >
                  <div className="board-task-top">
                    <strong title={task.title}>{task.title}</strong>
                  </div>
                  {descText && <p className="board-task-desc" title={descText}>{descText}</p>}
                  <div className="board-progress-wrap" aria-label={`进度 ${task.progress || 0}%`}>
                    <RuiProgress
                      percent={task.progress || 0}
                      status={task.status === 'done' ? 'success' : 'default'}
                      showText={false}
                    />
                  </div>
                  <div className="board-task-meta">
                    <span>{task.progress || 0}%</span>
                    {task.assigneeName && <span className={`board-client-pill tiny ${task.assigneeClient || 'custom'}`}>{task.assigneeName}</span>}
                    {task.handoffTo && <RuiBadge variant="warning" className="board-handoff-badge">→ {task.handoffTo}</RuiBadge>}
                  </div>
                  {showSummary && <p className="board-task-summary" title={summaryText}>{summaryText}</p>}
                  <div className="board-task-actions">
                    <time>{relativeTime(task.updatedAt)}</time>
                  </div>
                </RuiCard>;
              })}
              {hiddenCount > 0 && (
                <button type="button" className="board-col-more" onClick={() => setKanbanDoneExpanded(true)}>
                  展开其余 {hiddenCount} 条已完成
                </button>
              )}
              {isDoneCol && kanbanDoneExpanded && allItems.length > DEFAULT_DONE_PREVIEW && (
                <button type="button" className="board-col-more" onClick={() => setKanbanDoneExpanded(false)}>
                  收起已完成（仅保留 {DEFAULT_DONE_PREVIEW} 条）
                </button>
              )}
              {allItems.length === 0 && <div className="board-column-empty">暂无任务</div>}
            </div>
          </div>;
        })}
      </div>
    )}

    <div className="section-heading board-reports-heading">
      <h2>实时汇报流</h2>
      {visibleReports.length > 0 && (
        <select
          className="board-report-filter"
          aria-label="按任务筛选汇报"
          value={reportTaskFilter}
          onChange={e => { setReportTaskFilter(e.target.value); setReportLimit(30); }}
        >
          <option value="">全部任务（{visibleReports.length}）</option>
          {visibleTasks
            .filter((t: any) => (t.reportCount || 0) > 0)
            .slice(0, 40)
            .map((t: any) => (
              <option key={t.id} value={t.id}>
                {(cleanBoardText(t.title) || t.title).slice(0, 28)}（{t.reportCount}）
              </option>
            ))}
        </select>
      )}
    </div>
    {(() => {
      const selectedGroup = reportTaskFilter
        ? visibleTasks.find((t: any) => t.id === reportTaskFilter)
        : null;
      const filterIds = selectedGroup
        ? new Set(Array.isArray(selectedGroup.mergedIds) ? selectedGroup.mergedIds : [selectedGroup.id])
        : null;
      const filteredReports = filterIds
        ? visibleReports.filter((r: any) => r.taskId && filterIds.has(r.taskId))
        : visibleReports;
      const shownReports = filteredReports.slice(0, reportLimit);
      const remainReports = Math.max(0, filteredReports.length - shownReports.length);
      if (filteredReports.length === 0) {
        return <RuiEmpty
          className="board-empty board-empty--reports"
          icon="inbox"
          description={wsFilter && totalHubReports > 0
            ? `当前工作区「${selectedWs?.name || wsFilter}」暂无进度汇报记录（全部工作区共有 ${totalHubReports} 条记录）。`
            : '暂无进度汇报记录'}
          action={wsFilter && totalHubReports > 0 && onClearWorkspace
            ? <RuiButton variant="secondary" size="sm" onClick={onClearWorkspace}>查看全部工作区</RuiButton>
            : undefined}
        />;
      }
      return (
        <>
          <ol className="board-reports">
            {shownReports.map((report: any) => <li key={report.id}>
              <time>{relativeTime(report.createdAt)}</time>
              <span className={`board-client-pill tiny ${report.client}`}>{report.agentName || clientLabels[report.client] || report.client}</span>
              <RuiBadge variant={kindBadgeVariant[report.kind] || 'neutral'}>{reportKindLabels[report.kind] || report.kind}</RuiBadge>
              <span className="board-report-text">{cleanBoardText(report.message)}</span>
              {typeof report.progress === 'number' && <span className="board-report-pct">{report.progress}%</span>}
            </li>)}
          </ol>
          {remainReports > 0 && (
            <div className="board-more-actions board-reports-more">
              <button type="button" className="board-more-btn" onClick={() => setReportLimit(prev => prev + 30)}>
                加载更多汇报（剩余 {remainReports} 条）
              </button>
            </div>
          )}
        </>
      );
    })()}
    {ctxMenu && createPortal(
      <div
        className="board-ctx-menu"
        role="menu"
        aria-label="任务快捷操作"
        style={{ left: ctxMenu.x, top: ctxMenu.y }}
        onClick={e => e.stopPropagation()}
        onContextMenu={e => e.preventDefault()}
      >
        <div className="board-ctx-head" title={cleanBoardText(ctxMenu.task.title)}>
          {cleanBoardText(ctxMenu.task.title) || '未命名任务'}
        </div>
        {onAssignTask && (
          <div className="board-ctx-section">
            <div className="board-ctx-label"><Send size={11} aria-hidden="true" /> 一键指派给</div>
            <div className="board-ctx-assign-grid">
              {ASSIGN_AGENTS.map(item => (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  className="board-ctx-assign-btn"
                  onClick={() => {
                    const targetTask = ctxMenu.task;
                    setCtxMenu(null);
                    onAssignTask(item.key, targetTask);
                  }}
                >
                  <i style={{ background: item.color }} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="board-ctx-sep" />
        {viewMode === 'table' && (
          <button
            type="button"
            role="menuitem"
            className="board-ctx-item"
            onClick={() => {
              const t = ctxMenu.task;
              setCtxMenu(null);
              openRowDetail(t);
            }}
          >
            {expandedRowId === ctxMenu.task.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{expandedRowId === ctxMenu.task.id ? '收起详情' : '展开详情'}</span>
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className="board-ctx-item"
          onClick={() => {
            const t = ctxMenu.task;
            setCtxMenu(null);
            const titleText = cleanBoardText(t.title) || t.title || '未命名任务';
            const summaryText = taskProgressSummary(t);
            void perform(() => api.copy([
              `目标：${titleText}`,
              `进度：${Number(t.progress) || 0}%（${BOARD_STATUS_LABELS[t.status] || t.status}）`,
              summaryText ? `最新汇报：${summaryText}` : '',
              t.handoffTo ? `后续任务：${t.handoffTo}` : '',
            ].filter(Boolean).join('\n')), '任务内容已复制');
          }}
        >
          <Copy size={13} />
          <span>复制内容</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="board-ctx-item is-danger"
          onClick={() => {
            const t = ctxMenu.task;
            setCtxMenu(null);
            requestDeleteTask(t);
          }}
        >
          <Trash2 size={13} />
          <span>{ctxMenu.task.mergedCount > 1 ? `删除任务（含 ${ctxMenu.task.mergedCount} 条合并）` : '删除任务'}</span>
        </button>
      </div>,
      document.querySelector('.app-shell') || document.body,
    )}
    {pendingDelete && createPortal(
      <div className="board-confirm-backdrop" role="presentation" onClick={() => setPendingDelete(null)}>
        <div
          className="board-confirm-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-label="确认删除任务"
          onClick={e => e.stopPropagation()}
        >
          <strong>确认删除以下任务？</strong>
          <p className="board-confirm-sub">
            {pendingDelete.mergedCount > 1
              ? `该行关联 ${pendingDelete.mergedCount} 条同工作区记录，删除后可点左下角「撤销」恢复。`
              : '删除后关联的汇报记录也会移除，可在提示栏点击「撤销」恢复。'}
          </p>
          <ul className="board-confirm-list">
            <li>
              <span className="board-confirm-title">{cleanBoardText(pendingDelete.title) || pendingDelete.title}</span>
              <span className="board-confirm-ws">{workspaceLabel(pendingDelete.workspace)} · {BOARD_STATUS_LABELS[pendingDelete.status] || pendingDelete.status}</span>
            </li>
          </ul>
          <div className="board-confirm-actions">
            <RuiButton variant="secondary" size="sm" onClick={() => setPendingDelete(null)}>取消</RuiButton>
            <RuiButton variant="primary" size="sm" onClick={confirmDeleteTask}>
              <Trash2 size={13} />确认删除
            </RuiButton>
          </div>
        </div>
      </div>,
      document.querySelector('.app-shell') || document.body,
    )}
    {undoDelete && createPortal(
      <div className="board-undo-toast" role="status">
        <span>已删除「{undoDelete.title}」</span>
        <button type="button" className="board-undo-btn" onClick={handleUndoDelete}>
          <RotateCcw size={12} />撤销
        </button>
        <button type="button" className="board-undo-close" aria-label="关闭提示" onClick={() => setUndoDelete(null)}>
          <X size={12} />
        </button>
      </div>,
      document.querySelector('.app-shell') || document.body,
    )}
  </section>;
}
