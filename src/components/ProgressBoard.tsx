import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, ArrowRightLeft, CheckCircle2, Clock3, Copy,
  FileCode2, Plus, Radio, Trash2, Users, X,
} from 'lucide-react';
import { api } from '../client/api';
import { RuiBadge, RuiButton, RuiCard, RuiEmpty, RuiProgress, RuiStatusDot } from '../vendor/richuff-ui/react/index.js';

const clientLabels: Record<string, string> = {
  claude: 'Claude',
  antigravity: 'Antigravity',
  codex: 'Codex',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  custom: '外部 Agent',
  user: '用户',
};

const agentStatusLabels: Record<string, string> = {
  working: '执行中',
  idle: '空闲',
  blocked: '阻塞中',
  offline: '已离线',
};

const agentDotStatus: Record<string, 'live' | 'warn' | 'err' | 'muted'> = {
  working: 'live',
  idle: 'warn',
  blocked: 'err',
  offline: 'muted',
};

function cleanBoardText(raw: unknown, duplicateOf?: string) {
  const stripMd = (val: unknown) => String(val || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^\w])__([^_]+)__(?=[^\w]|$)/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cleaned = stripMd(raw);
  if (!cleaned) return '';
  if (duplicateOf && cleaned.toLocaleLowerCase() === stripMd(duplicateOf).toLocaleLowerCase()) {
    return '';
  }
  return cleaned;
}

const kindBadgeVariant: Record<string, 'neutral' | 'brand' | 'success' | 'warning' | 'danger'> = {
  done: 'success',
  handoff: 'warning',
  blocked: 'danger',
  failed: 'danger',
  claim: 'brand',
  progress: 'brand',
};

const columns = [
  { key: 'todo', title: '待认领', statuses: ['todo'] },
  { key: 'in_progress', title: '进行中', statuses: ['in_progress'] },
  { key: 'handoff', title: '待交接', statuses: ['handoff'] },
  { key: 'blocked', title: '阻塞 / 失败', statuses: ['blocked', 'failed'] },
  { key: 'done', title: '已完成', statuses: ['done'] },
];

const reportKindLabels: Record<string, string> = {
  checkin: '上线打卡',
  claim: '认领任务',
  progress: '进度汇报',
  blocked: '遇到阻塞',
  handoff: '发起交接',
  done: '任务完成',
  failed: '执行失败',
  create: '创建任务',
  update: '状态变更',
};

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

export function ProgressBoard({ snapshot, workspace, perform, onClearWorkspace }: { snapshot: any; workspace: string; perform: any; onClearWorkspace?: () => void }) {
  const [creating, setCreating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [handoffTo, setHandoffTo] = useState('');
  const [targetFiles, setTargetFiles] = useState('');
  const [priority, setPriority] = useState<'low' | 'normal' | 'high'>('normal');
  const [serverDetails, setServerDetails] = useState<any>(null);

  useEffect(() => {
    let active = true;
    api.serverInfo().then((info: any) => { if (active) setServerDetails(info); }).catch(() => {});
    return () => { active = false; };
  }, []);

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
  const visibleAgents = useMemo(
    () => hub.agents.filter((a: any) => matchesWorkspace(a.workspace)),
    [hub.agents, wsFilter],
  );
  const visibleTasks = useMemo(
    () => hub.tasks.filter((t: any) => matchesWorkspace(t.workspace)),
    [hub.tasks, wsFilter],
  );
  const visibleTaskIds = useMemo(() => new Set(visibleTasks.map((t: any) => t.id)), [visibleTasks]);
  const visibleAgentIds = useMemo(() => new Set(visibleAgents.map((a: any) => a.id)), [visibleAgents]);
  const visibleReports = useMemo(() => {
    const all = hub.reports || [];
    if (!wsFilter) return all;
    return all.filter((r: any) => (r.taskId && visibleTaskIds.has(r.taskId)) || (r.agentId && visibleAgentIds.has(r.agentId)));
  }, [hub.reports, wsFilter, visibleTaskIds, visibleAgentIds]);
  const stats = useMemo(() => {
    if (!wsFilter) return hub.stats || {};
    return {
      onlineAgents: visibleAgents.filter((a: any) => a.status !== 'offline').length,
      activeTasks: visibleTasks.filter((t: any) => t.status === 'in_progress').length,
      handoffTasks: visibleTasks.filter((t: any) => t.status === 'handoff').length,
      blockedTasks: visibleTasks.filter((t: any) => t.status === 'blocked' || t.status === 'failed').length,
      doneTasks: visibleTasks.filter((t: any) => t.status === 'done').length,
    };
  }, [hub.stats, wsFilter, visibleAgents, visibleTasks]);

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

  const openArtifact = (filePath: string) => {
    void perform(() => api.openPath(filePath));
  };

  const webUrl = serverDetails?.accessUrl || serverDetails?.httpUrl;
  const totalHubTasks = hub.tasks?.length || 0;
  const totalHubAgents = hub.agents?.length || 0;
  const totalHubReports = hub.reports?.length || 0;
  const hasHiddenHubData = Boolean(
    wsFilter && (
      totalHubTasks > visibleTasks.length
      || totalHubAgents > visibleAgents.length
      || totalHubReports > visibleReports.length
    ),
  );

  return <section className="page board-page">
    <div className="page-heading">
      <div className="board-heading-text">
        <h1>进度看板</h1>
        <p>汇总五个客户端独立窗口的在线状态、任务认领与进度汇报。</p>
        {selectedWs && (
          <div className="board-filter-bar" role="status">
            <span className="board-filter-pill" title={selectedWs.path}>
              当前筛选工作区：<strong>{selectedWs.name}</strong>
            </span>
            {hasHiddenHubData && (
              <span className="board-filter-hint">
                全部工作区共有 {totalHubTasks} 项任务、{totalHubAgents} 个工位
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
      <RuiCard className="board-kpi" variant="soft"><Users size={16} /><div><strong>{stats.onlineAgents || 0}</strong><span>在线 Agent</span></div></RuiCard>
      <RuiCard className="board-kpi" variant="soft"><Activity size={16} /><div><strong>{stats.activeTasks || 0}</strong><span>进行中任务</span></div></RuiCard>
      <RuiCard className="board-kpi" variant="soft"><ArrowRightLeft size={16} /><div><strong>{stats.handoffTasks || 0}</strong><span>待交接任务</span></div></RuiCard>
      <RuiCard className={`board-kpi ${(stats.blockedTasks || 0) > 0 ? 'warn' : ''}`} variant="soft"><AlertTriangle size={16} /><div><strong>{stats.blockedTasks || 0}</strong><span>阻塞 / 失败</span></div></RuiCard>
      <RuiCard className="board-kpi" variant="soft"><CheckCircle2 size={16} /><div><strong>{stats.doneTasks || 0}</strong><span>已完成任务</span></div></RuiCard>
    </div>

    {creating && <form className="board-create-form" onSubmit={handleCreate}>
      <div className="board-form-head">
        <strong>发布新任务到看板</strong>
        <button type="button" className="icon-button tiny" aria-label="关闭" onClick={() => setCreating(false)}><X size={15} /></button>
      </div>
      <div className="board-form-grid">
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="任务标题，例如：完成用户鉴权单测" maxLength={140} required autoFocus />
        <select value={priority} onChange={e => setPriority(e.target.value as any)} aria-label="优先级">
          <option value="low">低优先级</option>
          <option value="normal">普通优先级</option>
          <option value="high">高优先级</option>
        </select>
        <input value={handoffTo} onChange={e => setHandoffTo(e.target.value)} placeholder="期望交接给（可选，如 codex / 前端）" maxLength={80} />
      </div>
      <textarea value={description} onChange={e => setDescription(e.target.value)} placeholder="补充要求、验收标准或上下文说明（可选）" rows={2} maxLength={4000} />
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

    <div className="section-heading"><h2>任务看板</h2></div>
    <div className="board-columns">
      {columns.map(col => {
        const items = visibleTasks.filter((task: any) => col.statuses.includes(task.status));
        return <div className={`board-column${items.length === 0 ? ' is-empty' : ''}`} key={col.key}>
          <header><strong>{col.title}</strong><span>{items.length}</span></header>
          <div className="board-column-body">
            {items.map((task: any) => {
              const descText = cleanBoardText(task.description, task.title);
              const actionText = task.status === 'in_progress' ? cleanBoardText(task.currentAction, task.title) : '';
              const summaryText = task.status !== 'in_progress' ? cleanBoardText(task.summary || task.currentAction, task.title) : '';
              const showSummary = summaryText && summaryText !== descText;
              return <RuiCard key={task.id} className={`board-task-card priority-${task.priority}`} interactive>
                <div className="board-task-top">
                  <strong title={task.title}>{task.title}</strong>
                  <button type="button" className="icon-button tiny" title="删除任务" aria-label={`删除 ${task.title}`}
                    onClick={() => perform(() => api.hubDeleteTask(task.id), '任务已删除')}><Trash2 size={13} /></button>
                </div>
                {descText && <p className="board-task-desc" title={descText}>{descText}</p>}
                {actionText && <p className="board-task-action" title={actionText}>{actionText}</p>}
                <div className="board-progress-wrap" aria-label={`进度 ${task.progress || 0}%`}>
                  <RuiProgress
                    percent={task.progress || 0}
                    status={task.status === 'done' ? 'success' : task.status === 'blocked' || task.status === 'failed' ? 'danger' : 'default'}
                    showText={false}
                  />
                </div>
                <div className="board-task-meta">
                  <span>{task.progress || 0}%</span>
                  {task.assigneeName && <span className={`board-client-pill tiny ${task.assigneeClient || 'custom'}`}>{task.assigneeName}</span>}
                  {task.handoffTo && <RuiBadge variant="warning" className="board-handoff-badge">→ {task.handoffTo}</RuiBadge>}
                </div>
                {task.targetFiles?.length > 0 && <div className="board-files">
                  {task.targetFiles.slice(0, 3).map((file: string, i: number) => <span key={`${file}:${i}`} title={file}><FileCode2 size={11} />{file.split(/[\\/]/).at(-1)}</span>)}
                  {task.targetFiles.length > 3 && <span>+{task.targetFiles.length - 3}</span>}
                </div>}
                {task.artifacts?.length > 0 && <div className="board-files artifacts">
                  {task.artifacts.slice(0, 3).map((file: string, i: number) => <button key={`${file}:${i}`} type="button" title={file} onClick={() => openArtifact(file)}>{file.split(/[\\/]/).at(-1)}</button>)}
                </div>}
                {showSummary && <p className="board-task-summary" title={summaryText}>{summaryText}</p>}
                <div className="board-task-actions">
                  <time>{relativeTime(task.updatedAt)}</time>
                </div>
              </RuiCard>;
            })}
            {items.length === 0 && <div className="board-column-empty">暂无任务</div>}
          </div>
        </div>;
      })}
    </div>

    <div className="section-heading"><h2>实时汇报流</h2></div>
    {visibleReports.length > 0 ? <ol className="board-reports">
      {visibleReports.slice(0, 25).map((report: any) => <li key={report.id}>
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
