import React, { Fragment, useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowDown, ArrowRightLeft, ArrowUp, ArrowUpDown, Check,
  CheckCircle2, ChevronDown, ChevronRight, Clock3, Columns3, Copy, Download,
  FileCode2, History, Pencil, Plus, Radio, Search, Table2, Trash2, TrendingUp, Users, X,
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

export function ProgressBoard({ snapshot, workspace, perform, onClearWorkspace }: { snapshot: any; workspace: string; perform: any; onClearWorkspace?: () => void }) {
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [handoffTo, setHandoffTo] = useState('');
  const [targetFiles, setTargetFiles] = useState('');
  const [priority, setPriority] = useState<'low' | 'normal' | 'high'>('normal');
  const [serverDetails, setServerDetails] = useState<any>(null);

  const [viewMode, setViewMode] = useState<BoardViewMode>(loadBoardViewMode);
  const [statusFilter, setStatusFilter] = useState<BoardFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<{ key: string; dir: '' | 'asc' | 'desc' }>({ key: '', dir: '' });
  const [doneOpen, setDoneOpen] = useState<boolean | null>(null);
  const [doneLimit, setDoneLimit] = useState(DONE_PAGE_SIZE);
  const [kanbanDoneExpanded, setKanbanDoneExpanded] = useState(false);
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  // Inline progress / follow-up report draft inside expanded row
  const [draftNote, setDraftNote] = useState('');
  const [draftProgress, setDraftProgress] = useState('0');
  const [draftNext, setDraftNext] = useState('');
  const [savingReport, setSavingReport] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [draftGoalTitle, setDraftGoalTitle] = useState('');
  const [draftGoalDesc, setDraftGoalDesc] = useState('');
  const [savingGoal, setSavingGoal] = useState(false);

  useEffect(() => {
    let active = true;
    api.serverInfo().then((info: any) => { if (active) setServerDetails(info); }).catch(() => {});
    return () => { active = false; };
  }, []);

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
    if (expandedRowId === task.id) {
      setExpandedRowId(null);
      return;
    }
    setExpandedRowId(task.id);
    setEditingGoalId(null);
    setDraftNote('');
    setDraftProgress(String(Number(task.progress) || 0));
    setDraftNext(task.handoffTo || '');
  };

  async function handleSaveGoal(event: React.FormEvent, task: any) {
    event.preventDefault();
    const nextTitle = draftGoalTitle.trim();
    if (!nextTitle || savingGoal) return;
    setSavingGoal(true);
    try {
      await perform(() => api.hubUpdateTask({
        taskId: task.id,
        title: nextTitle,
        description: draftGoalDesc.trim(),
      }), '已更新任务目标');
      setEditingGoalId(null);
    } finally {
      setSavingGoal(false);
    }
  }

  const selectedWs = useMemo(
    () => snapshot.workspaces.find((item: any) => item.id === workspace),
    [snapshot.workspaces, workspace],
  );
  const wsFilter = (selectedWs?.path || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  const matchesWorkspace = (value?: string) => {
    if (!wsFilter) return true;
    const normalized = String(value || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
    return normalized === wsFilter || normalized.startsWith(wsFilter + '/');
  };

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

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim() || submitting) return;
    setSubmitting(true);
    try {
      const files = targetFiles.split(/[,，\n]/).map(item => item.trim()).filter(Boolean);
      const created = await perform(() => api.hubCreateTask({
        title: title.trim(),
        description: description.trim() || undefined,
        workspace: selectedWs?.path || '',
        priority,
        handoffTo: handoffTo.trim() || undefined,
        targetFiles: files,
      }), '任务已发布到看板');
      if (created) {
        setTitle('');
        setDescription('');
        setHandoffTo('');
        setTargetFiles('');
        setPriority('normal');
        setCreating(false);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveReport(event: React.FormEvent, task: any) {
    event.preventDefault();
    if (savingReport) return;
    const clamped = Math.max(0, Math.min(100, Math.round(Number(draftProgress) || 0)));
    const nextStatus = clamped >= 100 ? 'done' : (task.status === 'done' && clamped < 100 ? 'in_progress' : task.status === 'failed' ? 'in_progress' : task.status);
    setSavingReport(true);
    try {
      await perform(() => api.hubUpdateTask({
        taskId: task.id,
        progress: clamped,
        status: nextStatus,
        summary: draftNote.trim() || undefined,
        handoffTo: draftNext.trim(),
      }), '已记录进度与后续任务');
      setDraftNote('');
    } finally {
      setSavingReport(false);
    }
  }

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
              {mergedCount > 1 && <span className="board-merged-tag" title={`已合并 ${mergedCount} 条重复目标`}>×{mergedCount}</span>}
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
          <td className="col-owner">
            {ownerLabel ? (
              <span className={`board-client-pill tiny ${task.assigneeClient || 'custom'}`} title={ownerLabel}>
                {clientLabels[task.assigneeClient] || ownerLabel}
              </span>
            ) : <span className="board-cell-muted">未认领</span>}
          </td>
          <td className="col-action">
            <div className="board-action-cell">
              {summaryText
                ? <span className="board-action-snippet" title={summaryText}>{summaryText}</span>
                : <span className="board-cell-muted">点击记录汇报</span>}
              {reportCount > 0 && <span className="board-report-count" title={`共 ${reportCount} 条汇报记录`}>{reportCount} 条</span>}
            </div>
          </td>
          <td className="col-followup">
            {task.handoffTo
              ? <span className="board-followup-chip" title={task.handoffTo}>{task.handoffTo}</span>
              : <span className="board-cell-muted">待补充</span>}
          </td>
          <td className="col-workspace">
            {wsShort !== '—'
              ? <span className="board-ws-chip" title={task.workspace}>{wsShort}</span>
              : <span className="board-cell-muted">—</span>}
          </td>
          <td className="col-updated" title={`创建：${fullTime(task.createdAt)}\n更新：${fullTime(task.updatedAt)}`}>
            {relativeTime(task.updatedAt)}
          </td>
          <td className="col-ops" onClick={e => e.stopPropagation()}>
            <div className="board-row-ops">
              <button
                type="button"
                className="icon-button tiny"
                title="删除任务"
                aria-label={`删除 ${titleText}`}
                onClick={() => perform(() => api.hubDeleteTask(task.id), '任务已删除')}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </td>
        </tr>
        {isExpanded && (
          <tr className="board-excel-detail-row">
            <td colSpan={10}>
              <div className="board-excel-detail">
                <div className="board-detail-main">
                  <div className="board-detail-block">
                    <div className="board-goal-head">
                      <span className="board-detail-label">目标 / 说明</span>
                      {editingGoalId !== task.id && (
                        <button
                          type="button"
                          className="board-edit-goal-btn"
                          onClick={() => {
                            setEditingGoalId(task.id);
                            setDraftGoalTitle(titleText);
                            setDraftGoalDesc(cleanBoardText(task.description));
                          }}
                        >
                          <Pencil size={11} aria-hidden="true" />编辑
                        </button>
                      )}
                    </div>
                    {editingGoalId === task.id ? (
                      <form className="board-goal-edit-form" onSubmit={e => void handleSaveGoal(e, task)}>
                        <input
                          className="board-report-input"
                          value={draftGoalTitle}
                          onChange={e => setDraftGoalTitle(e.target.value)}
                          placeholder="任务目标标题"
                          maxLength={140}
                          required
                        />
                        <textarea
                          className="board-report-input board-goal-textarea"
                          rows={2}
                          value={draftGoalDesc}
                          onChange={e => setDraftGoalDesc(e.target.value)}
                          placeholder="任务目标说明（可选）"
                          maxLength={4000}
                        />
                        <div className="board-goal-edit-actions">
                          <RuiButton type="button" size="sm" onClick={() => setEditingGoalId(null)}>取消</RuiButton>
                          <RuiButton type="submit" variant="primary" size="sm" disabled={savingGoal || !draftGoalTitle.trim()}>
                            <Check size={12} />{savingGoal ? '保存中…' : '保存目标'}
                          </RuiButton>
                        </div>
                      </form>
                    ) : (
                      <p>{cleanBoardText(task.description) || titleText}</p>
                    )}
                  </div>

                  <form className="board-report-form" onSubmit={e => void handleSaveReport(e, task)}>
                    <span className="board-detail-label">记录本次汇报 / 后续任务</span>
                    <div className="board-report-form-row">
                      <input
                        className="board-report-input"
                        value={draftNote}
                        onChange={e => setDraftNote(e.target.value)}
                        placeholder="写下当前完成内容、阶段结论或进度说明…"
                        maxLength={600}
                      />
                      <label className="board-progress-input" title="完成进度百分比">
                        <span>进度</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          maxLength={3}
                          aria-label="完成进度百分比"
                          value={draftProgress}
                          onChange={e => setDraftProgress(e.target.value.replace(/\D+/g, '').slice(0, 3))}
                        />
                        <span>%</span>
                      </label>
                    </div>
                    <div className="board-report-form-row">
                      <input
                        className="board-report-input"
                        value={draftNext}
                        onChange={e => setDraftNext(e.target.value)}
                        placeholder="后续任务 / 下一步安排（可选，例如：补单测 → 交接 Codex）"
                        maxLength={200}
                      />
                      <RuiButton type="submit" variant="primary" size="sm" disabled={savingReport}>
                        <Check size={13} />{savingReport ? '记录中…' : '保存记录'}
                      </RuiButton>
                    </div>
                  </form>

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
                      <p className="board-cell-muted">暂无历史汇报记录，可通过上方表单补充一条。</p>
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
                    onClick={() => perform(() => api.hubDeleteTask(task.id), '任务已删除')}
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
        <RuiButton variant="primary" size="sm" onClick={() => setCreating(value => !value)}>
          <Plus size={14} />新建任务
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

    {creating && <form className="board-create-form" onSubmit={handleCreate}>
      <div className="board-form-head">
        <strong>发布新任务到看板</strong>
        <button type="button" className="icon-button tiny" aria-label="关闭" onClick={() => setCreating(false)}><X size={15} /></button>
      </div>
      <div className="board-form-grid">
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="目标标题，例如：完成用户鉴权单测" maxLength={140} required autoFocus />
        <select value={priority} onChange={e => setPriority(e.target.value as any)} aria-label="优先级">
          <option value="low">低优先级</option>
          <option value="normal">普通优先级</option>
          <option value="high">高优先级</option>
        </select>
        <input value={handoffTo} onChange={e => setHandoffTo(e.target.value)} placeholder="后续任务 / 下一步安排（可选）" maxLength={200} />
      </div>
      <textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="补充目标说明、验收标准或上下文（可选）" rows={2} maxLength={4000} />
      <input value={targetFiles} onChange={e => setTargetFiles(e.target.value)} placeholder="预计涉及文件（可选，逗号分隔，用于冲突提醒）" />
      <div className="actions">
        <RuiButton variant="secondary" size="sm" onClick={() => setCreating(false)} disabled={submitting}>取消</RuiButton>
        <RuiButton type="submit" variant="primary" size="sm" disabled={submitting}>{submitting ? '发布中…' : '发布任务'}</RuiButton>
      </div>
    </form>}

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
              {renderSortTh('assignee', '负责人', 'col-owner')}
              <th className="col-action">最新汇报记录</th>
              {renderSortTh('followup', '后续任务 / 下一步', 'col-followup')}
              {renderSortTh('workspace', '工作区', 'col-workspace')}
              {renderSortTh('updatedAt', '更新时间', 'col-updated')}
              <th className="col-ops">操作</th>
            </tr>
          </thead>
          <tbody>
            {split.activeRows.map((task: any, idx: number) => renderTaskRow(task, idx + 1))}

            {showDoneGroupHeader && (
              <tr className="board-excel-group-row">
                <td colSpan={10}>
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
                <td colSpan={10}>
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
                <td colSpan={10} className="board-excel-empty">
                  {searchQuery.trim()
                    ? `未找到包含「${searchQuery.trim()}」的任务`
                    : statusFilter !== 'all'
                      ? '当前筛选条件下暂无任务'
                      : wsFilter && totalHubTasks > 0
                        ? `当前工作区「${selectedWs?.name || wsFilter}」暂无任务`
                        : '暂无任务记录，点击右上角「新建任务」或等待 Agent 自动认领汇报'}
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
                return <RuiCard key={task.id} className={`board-task-card priority-${task.priority}`} interactive>
                  <div className="board-task-top">
                    <strong title={task.title}>{task.title}</strong>
                    <button type="button" className="icon-button tiny" title="删除任务" aria-label={`删除 ${task.title}`}
                      onClick={() => perform(() => api.hubDeleteTask(task.id), '任务已删除')}><Trash2 size={13} /></button>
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

    <div className="section-heading"><h2>实时汇报流</h2></div>
    {visibleReports.length > 0 ? <ol className="board-reports">
      {visibleReports.slice(0, 30).map((report: any) => <li key={report.id}>
        <time>{relativeTime(report.createdAt)}</time>
        <span className={`board-client-pill tiny ${report.client}`}>{report.agentName || clientLabels[report.client] || report.client}</span>
        <RuiBadge variant={kindBadgeVariant[report.kind] || 'neutral'}>{reportKindLabels[report.kind] || report.kind}</RuiBadge>
        <span className="board-report-text">{cleanBoardText(report.message)}</span>
        {typeof report.progress === 'number' && <span className="board-report-pct">{report.progress}%</span>}
      </li>)}
    </ol> : <RuiEmpty
      className="board-empty board-empty--reports"
      icon="inbox"
      description={wsFilter && totalHubReports > 0
        ? `当前工作区「${selectedWs?.name || wsFilter}」暂无进度汇报记录（全部工作区共有 ${totalHubReports} 条记录）。`
        : '暂无进度汇报记录'}
      action={wsFilter && totalHubReports > 0 && onClearWorkspace
        ? <RuiButton variant="secondary" size="sm" onClick={onClearWorkspace}>查看全部工作区</RuiButton>
        : undefined}
    />}
  </section>;
}
