import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, AlertTriangle, Archive, ArchiveRestore, ArrowDown, ArrowDownRight, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, ArrowUpRight, Asterisk, BarChart3, Bell, Blocks, Check, CheckCheck, ChevronRight,
  CircleHelp, Clock3, Code2, Command, Copy, Cpu, Download, ExternalLink, FileCode2, Folder, FolderOpen, GitBranch, Inbox, LayoutGrid,
  ChevronUp,
  Layers3, Link2, ListTree, Minus, PanelRight, Paperclip, Pencil, Plus, Quote, Radio, RotateCcw, Settings2, Sparkles, Square, SquarePen,
  Terminal, Workflow, X,
} from 'lucide-react';
import { api, authenticateWeb, isDesktop } from './client/api';
import { ProgressBoard } from './components/ProgressBoard';
import { ExtensionsPage } from './components/ExtensionsPage';
import { AutoCompactToast, ContextHomeWidget, ContextOverview } from './components/ContextOverview';
import { ProtocolDetails } from './components/ProtocolDetails.jsx';
import { PanelLeft, Search, BookOpen } from 'lucide-react';
import { ClaudeView } from './views/ClaudeView';
import { AntigravityView } from './views/AntigravityView';
import { CodexView, GitStatus } from './views/CodexView';
import { OpenCodeView } from './views/OpenCodeView';
import { CodeBuddyView } from './views/CodeBuddyView';
import { DeepSeekView } from './views/DeepSeekView';
import { useTimeline } from './components/useTimeline';
import { PipelineMap } from './components/PipelineMap';
import { PipelineEditor } from './components/PipelineEditor';
import { ComposerAttachments, ComposerToolbar } from './components/ComposerToolbar';
import { collectBrowserAttachments, mergeAttachments } from './state/attachments';
import { ComposerProjectPicker } from './components/ComposerProjectPicker';
import { computeSessionTelemetry, estimateTokenCount } from './state/telemetry';
import { AgentBalanceBadge, AgentBalanceSummary } from './components/AgentBalanceBadge';
import { TranscriptFindBar } from './components/TranscriptFindBar';
import { SelectionToolbar } from './components/SelectionToolbar';
import { TurnOutlineRail } from './components/TurnOutlineRail';
import { ShortcutSheet } from './components/ShortcutSheet';
import { QuickSwitcher } from './components/QuickSwitcher';
import { SlashMenu, filterSlashCommands } from './components/SlashMenu';
import { MentionMenu } from './components/MentionMenu';
import { useElapsed, formatElapsed } from './components/useElapsed';
import { QuestionChoiceCard } from './components/QuestionChoiceCard';
import { extractChoices } from './state/question-parser';
import { detectSelfDelegation } from './state/delegation';
import { ConversationSidebar } from './components/ConversationSidebar';
import {
  FINISHED_BADGE_STATES,
  PENDING_ACTION_STATES,
  conversationId,
  conversationsFor,
  countUnreadThreads,
  displayProjectName,
  isUtilityDirectory,
  partitionInboxJobs,
  projectsFor,
} from './state/conversations';
import { NativeMessages, sourceNames } from './components/NativeConversation';
import { ChatMessage } from './components/ChatMessage';
import { ConversationChanges, ChangeSummary, turnFiles } from './components/ConversationChanges';
import { saveSessionBrowserUrl } from './components/SidebarBrowser';
import { ExecutionTrace, RunBlocks } from './components/RunBlocks';
import { FileDiff } from 'lucide-react';
import { Knowledge } from './components/Knowledge';
import { ClaudeProvidersModal, ClaudeProvidersPanel } from './components/ClaudeProvidersPanel';
import { CodexProvidersModal, CodexProvidersPanel } from './components/CodexProvidersPanel';
import { DeepSeekProvidersModal, DeepSeekProvidersPanel } from './components/DeepSeekProvidersPanel';
import { RemoteAccessSection } from './components/RemoteAccessSection';
import { PromptTemplatesModal, expandPromptTemplate } from './components/PromptTemplatesModal';
import { useWorkbench, recalled, remember } from './state/workbench';
import {
  isExistingTask,
  readLastTask,
  readSavedRightSidebarState,
  resolveCarriedRightSidebarPatch,
  resolveRightSidebarKey,
  writeLastTask,
  writeRightSidebarState,
} from './state/right-sidebar';
import { FLORAL_THEMES, resolveFloralTheme } from './state/floral-themes';
import {
  LEFT_SIDEBAR_BOUNDS,
  RIGHT_SIDEBAR_BOUNDS,
  clampSidebarWidth,
  resolveSidebarDrag,
} from './state/sidebar-resize';
import { RuiTooltipProvider, toast as ruiToast } from './vendor/richuff-ui/react/index.js';
import './theme.css';
import './vendor/richuff-ui/richuff-ui.css';
import './richuff-theme.css';
import './workbench.css';
import './chat-controls.css';
import './board.css';
import './extensions.css';
import './deepseek-providers.css';
import './remote-access.css';
import './prompt-templates.css';
import './context-panel/agy-context.css';
import './native-shells.css';
import './floral-themes.css';
import './motion.css';
import './mobile.css';
const engineViews = { claude:ClaudeView, antigravity:AntigravityView, codex:CodexView, opencode:OpenCodeView, codebuddy:CodeBuddyView, deepseek:DeepSeekView };
const welcomes = {
  claude:'今天，我们写点什么？',
  antigravity:'今天想一起完成什么？',
  codex:'今天要构建什么？',
  opencode:'今天在终端里构建什么？',
  codebuddy:'让 CodeBuddy 一起写代码。',
  deepseek:'让 DeepSeek Harness 开始工作。',
};
const starters = {
  claude:['整理项目说明','起草设计文档','解释一段代码','优化文案结构'],
  antigravity:['检查最近改动','审阅界面实现','排查当前报错'],
  codex:[
    { title:'梳理代码结构', desc:'分析模块边界与核心入口' },
    { title:'检查测试覆盖', desc:'识别关键路径与缺失用例' },
    { title:'审查未提交改动', desc:'查找潜在风险与回归点' },
  ],
  opencode:[
    { title:'阅读仓库结构', desc:'快速定位核心文件与脚本' },
    { title:'运行并修复报错', desc:'复现问题并给出最小补丁' },
    { title:'补充单元测试', desc:'覆盖关键边界与异常路径' },
  ],
  codebuddy:['分析当前项目结构','排查最近改动风险','补充接口注释与类型','编写单元测试'],
  deepseek:['梳理当前仓库结构','排查最近改动隐患','编写并运行单元测试','优化性能瓶颈'],
};

const providers = { claude: 'Claude', antigravity: 'Antigravity', codex: 'Codex', opencode: 'OpenCode', codebuddy: 'CodeBuddy', deepseek: 'DeepSeek' };
const agentDefaults = { taskId: null, prompt: '', workspaceId: '' };
const agentHelp = {
  claude: { mode: 'Claude Code CLI', intro: '在工作台直接对话、读写代码与执行命令，并支持本机项目与会话导入。', setup: '在设置中扫描或选择 Claude Code CLI 后即可使用（自动读取本机配置）。' },
  antigravity: { mode: 'Antigravity CLI', intro: '复核实现、梳理改动，或检查测试覆盖。', setup: '在设置中选择已安装的 Antigravity CLI。' },
  codex: { mode: 'Codex App Server', intro: '调查问题，或在独立 Git worktree 中修改代码。', setup: '在设置中选择 Codex CLI，并登录 TrioDock 的独立执行器。' },
  opencode: { mode: 'OpenCode CLI', intro: '极简终端原生编程 Agent，自动导入 ~/.local/share/opencode 历史并支持多模型切换。', setup: '在设置中扫描或选择 opencode.exe 后即可使用（复用本机 OpenCode 配置）。' },
  codebuddy: { mode: 'CodeBuddy CLI', intro: '腾讯 CodeBuddy 编程助手，兼容流式 JSON 会话与 ~/.codebuddy 历史导入。', setup: '在设置中扫描或选择 CodeBuddy CLI 后即可使用（复用本机 CodeBuddy 配置）。' },
  deepseek: { mode: 'DeepSeek Harness ACP', intro: '本机 DeepSeek Harness（dsh）ACP v1 会话引擎，支持多轮续聊、MCP 协作与实时工具流。', setup: '在设置中扫描或选择 @deepseek-ai/dsh/lib/bin.js 后即可使用（复用本机 DSH_HOME 配置）。' },
};
const pages = { board: ['进度看板', LayoutGrid], stats: ['上下文总览', BarChart3], flow: ['工作流', Workflow], agents: ['Agent', Activity], extensions: ['扩展与知识库', Blocks], inbox: ['收件箱', Inbox], settings: ['设置', Settings2] };
const states = {
  blocked: ['等待上游', 'neutral'], gate: ['待确认方案', 'gold'], skipped: ['已跳过', 'neutral'],
  queued: ['排队中', 'neutral'], running: ['执行中', 'green'], approval: ['待审批', 'gold'], stopping: ['正在取消', 'neutral'],
  manual: ['待发送', 'gold'], permission: ['待授权', 'gold'], done: ['已完成', 'green'], failed: ['失败', 'red'], interrupted: ['已中断', 'red'], canceled: ['已取消', 'neutral'],
};
const inProgress = ['queued', 'running', 'approval', 'stopping'];
const canCancel = [...inProgress, 'manual', 'permission', 'blocked', 'gate'];
const needsAttention = ['gate', 'approval', 'manual', 'permission', 'failed', 'interrupted'];
const canRetry = ['failed', 'interrupted', 'canceled'];
const readableTime = value => value ? new Date(value).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const NoticeContext = React.createContext(null);

function Logo({ agent, size = '' }) {
  return <span className={`provider-logo ${agent} ${size}`} aria-hidden="true">
    {agent === 'claude' && <Asterisk strokeWidth={2.7} />}
    {agent === 'antigravity' && <svg viewBox="0 0 24 24" fill="none"><path d="M4 18 9.7 7.5c1.1-2 3.5-2 4.6 0L20 18" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round"/><path d="M9.5 17.8c1.4-1.9 3.6-1.9 5 0" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>}
    {agent === 'codex' && <Terminal strokeWidth={2.25} />}
    {agent === 'opencode' && <Code2 strokeWidth={2.3} />}
    {agent === 'codebuddy' && <Sparkles strokeWidth={2.15} />}
    {agent === 'deepseek' && <Cpu strokeWidth={2.15} />}
  </span>;
}

function Button({ icon: Icon, children, variant = '', ...props }) {
  return <button className={`button ${variant}`} {...props}>{Icon && <Icon size={15} />}{children}</button>;
}

function Status({ state }) {
  const [label, color] = states[state] || [state, 'neutral'];
  return <span className={`status ${color} ${state === 'running' ? 'live' : ''}`}><i />{label}</span>;
}

function Modal({ title, onClose, children }) {
  const ref = React.useRef();
  const pointerDownBackdrop = React.useRef(false);
  const notice = React.useContext(NoticeContext);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    return () => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
    };
  }, []);
  return <dialog ref={ref} className="modal" onCancel={event => { event.preventDefault(); onClose(); }}
    onPointerDown={event => { pointerDownBackdrop.current = event.target === event.currentTarget; }}
    onClick={event => {
      if (event.target === event.currentTarget && pointerDownBackdrop.current) onClose();
      pointerDownBackdrop.current = false;
    }}>
    <div className="modal-content">
      <div className="modal-title"><h2>{title}</h2><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={18} /></button></div>
      {notice && <div className={`modal-notice ${notice.error ? 'inline-notice' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</div>}
      {children}
    </div>
  </dialog>;
}

function CreateTask({ snapshot, initial, workspace, onClose, onSubmit, perform }) {
  const pipeline = initial === 'pipeline';
  const [requestId] = useState(() => crypto.randomUUID());
  const [agent, setAgent] = useState(pipeline ? 'claude' : initial === 'chain' ? 'codex' : initial || 'codex');
  const [workspaceId, setWorkspaceId] = useState(workspace || snapshot.workspaces[0]?.id || '');
  const [write, setWrite] = useState(initial === 'chain');
  const [followUp, setFollowUp] = useState(initial === 'chain');
  const [saving, setSaving] = useState(false);
  const connection = snapshot.connections[agent];
  const missingPipelineAgents = pipeline
    ? ['claude', 'codex', 'antigravity'].filter(key => !snapshot.connections[key]?.automatic).map(key => providers[key])
    : [];
  const missingReviewAgent = !pipeline && agent === 'codex' && followUp && !snapshot.connections.antigravity?.automatic;
  const available = pipeline ? missingPipelineAgents.length === 0 : connection?.automatic;
  async function submit(event) {
    event.preventDefault();
    if (saving || !available || missingReviewAgent) return;
    const fields = new FormData(event.currentTarget);
    const promptText = String(fields.get('prompt') || '').trim();
    const titleText = String(fields.get('title') || '').trim();
    if (!promptText || (!pipeline && !titleText)) return;
    setSaving(true);
    try {
      await perform(async () => {
        if (pipeline) {
          await api.startPipeline({ workspaceId, requestId, prompt: promptText });
          onSubmit(null);
          return;
        }
        const job = await api.submit({ agent, workspaceId, title: titleText, prompt: promptText, write, followUp });
        onSubmit(job);
      });
    } finally {
      setSaving(false);
    }
  }
  return <Modal title={pipeline ? "启动预设流水线" : "新建任务"} onClose={onClose}><form className="task-form" onSubmit={submit}>
    {pipeline ? <p>预设模板：Claude 拆解需求 → 人工确认方案 → Codex 在独立工作树实施 → Antigravity 复核（自定义 5 引擎流请点「编辑流水线」）</p> : <><label>执行 Agent</label>
    <div className="agent-choices" aria-label="执行 Agent">
      {Object.entries(providers).map(([key, name]) => <button key={key} type="button" aria-pressed={agent === key}
        className={agent === key ? 'active' : ''} onClick={() => {
          setAgent(key);
          if (key !== 'codex') setFollowUp(false);
        }}><Logo agent={key} size="small" />{name}</button>)}
    </div></>}
    <label htmlFor="workspace">工作区</label>
    <div className="split"><select id="workspace" value={workspaceId} required onChange={event => setWorkspaceId(event.target.value)}>
      <option value="">选择工作区</option>{snapshot.workspaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select><Button type="button" icon={FolderOpen} onClick={() => perform(async () => {
      const result = await api.pickWorkspace(pipeline ? undefined : agent);
      if (result) setWorkspaceId(result.id);
    })}>添加</Button></div>
    {!pipeline && <><label htmlFor="task-title">任务名称</label><input id="task-title" name="title" placeholder="例如，修复导出按钮" required maxLength={100} autoFocus /></>}
    <label htmlFor="task-prompt">需要做什么？</label><textarea id="task-prompt" name="prompt" placeholder="描述预期结果，并写下需要参考的文件或验证条件。" required maxLength={pipeline ? 8000 : 12000} rows={4} autoFocus={pipeline} />
    {!pipeline && <div className="checks">
      <label><input type="checkbox" checked={write} onChange={event => setWrite(event.target.checked)} />在独立 Git worktree 中允许修改</label>
      {agent === 'codex' && <label><input type="checkbox" checked={followUp} onChange={event => setFollowUp(event.target.checked)} />完成后交给 Antigravity 只读复核</label>}
    </div>}
    {!available && <p className="inline-notice">{pipeline
      ? `预设流水线需要先在设置中配置：${missingPipelineAgents.join('、')}。`
      : agent === 'codex' && connection.cli ? '请先在设置中登录 TrioDock 的独立 Codex 执行器。' : '请在设置中检查对应的应用或执行程序。'}</p>}
    {available && missingReviewAgent && <p className="inline-notice">已开启自动复核，请先在设置中配置 Antigravity 执行器，或取消勾选只读复核。</p>}
    <footer><Button type="button" onClick={onClose}>取消</Button><Button icon={ArrowRight} variant="primary" disabled={saving || !available || missingReviewAgent}>{saving ? '正在创建' : '创建任务'}</Button></footer>
  </form></Modal>;
}

function Sidebar({ snapshot, page, workspace, onNav, pick, agentView, changeAgentView, perform, collapsed, leftCollapsing, onStartResize, onResetWidth, onEdgeReopen, onClose }) {
  const [query,setQuery]=useState('');
  const [searchOpen,setSearchOpen]=useState(false);
  const [nativeProject,setNativeProject]=useState('');
  const railRef = useRef(null);
  useEffect(() => {
    if (typeof window === 'undefined' || window.innerWidth > 768) return;
    const active = railRef.current?.querySelector('.rail-app.current, .rail-tool.current');
    active?.scrollIntoView?.({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }, [page]);
  const readIds=useWorkbench(s=>s.byContext.read||null);
  const projectId = agentView?.workspaceId || '';
  const project=snapshot.workspaces.find(w=>w.id===projectId);
  const alerts = useMemo(
    () => partitionInboxJobs(snapshot.jobs, snapshot.conversationArchives || {}, readIds, snapshot.preferences?.readMarkers).total,
    [snapshot.jobs, snapshot.conversationArchives, readIds, snapshot.preferences?.readMarkers],
  );
  const running = snapshot.jobs.filter(job => inProgress.includes(job.state)).length;
  const boardBadge = snapshot.hub?.stats?.blockedTasks > 0
    ? snapshot.hub.stats.blockedTasks
    : snapshot.hub?.stats?.workingAgents > 0 ? snapshot.hub.stats.workingAgents : 0;
  const unreadByAgent = useMemo(() => Object.fromEntries(
    Object.keys(providers).map(key => [
      key,
      countUnreadThreads(key, snapshot.jobs, snapshot.nativeChats, snapshot.conversationArchives || {}, readIds, snapshot.preferences?.readMarkers),
    ]),
  ), [snapshot.jobs, snapshot.nativeChats, snapshot.conversationArchives, readIds, snapshot.preferences?.readMarkers]);
  const totalUnread = useMemo(
    () => Object.values(unreadByAgent).reduce((sum, n) => sum + (Number(n) || 0), 0),
    [unreadByAgent],
  );
  useEffect(() => {
    if (!isDesktop || typeof api.setTaskbarBadge !== 'function') return;
    if (totalUnread <= 0) {
      void api.setTaskbarBadge(0, '').catch(() => {});
      return;
    }
    // Quiet Muse-style subtle accent dot instead of a screaming red numbered alarm badge.
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.beginPath();
    ctx.arc(21, 21, 8.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(21, 21, 6.2, 0, Math.PI * 2);
    ctx.fillStyle = '#6d5ce7';
    ctx.fill();
    void api.setTaskbarBadge(totalUnread, canvas.toDataURL('image/png')).catch(() => {});
  }, [totalUnread]);
  const navItem = (key, [name, Icon]) => <button key={key}
          className={`nav-item ${key === page ? 'selected' : ''}`} aria-current={key === page ? 'page' : undefined} onClick={() => onNav(key)}>
          <Icon size={17} />{name}{key === 'inbox' && alerts > 0 && <span className="badge">{alerts}</span>}
          {key === 'board' && boardBadge > 0 && <span className="badge">{boardBadge}</span>}
        </button>;
  return <>
    <aside ref={railRef} className="rail" aria-label="Agent 工作区">
      <button className="brand-mark" aria-label="回到工作台" title="回到工作台" onClick={() => onNav('board')}><Layers3 size={21} strokeWidth={2.15} /></button>
      <div className="rail-rule" />
      {Object.entries(providers).map(([key, name], index) => {
        const busy = snapshot.jobs.some(job => job.agent === key && inProgress.includes(job.state));
        const unread = unreadByAgent[key] || 0;
        return <button key={key} className={`rail-app ${page === key ? 'current' : ''}`} onClick={() => onNav(key)}
          aria-current={page === key ? 'page' : undefined} title={`${name} · Ctrl+${index + 1}`} aria-label={`切换到 ${name}`}>
          <Logo agent={key} />{busy && <span className="busy-dot" />}{unread>0&&<span className="rail-count" aria-label={unread+' 个未读任务'}>{Math.min(99,unread)}</span>}
        </button>;
      })}
      <div className="rail-rule" />
      <div className="rail-workbench" aria-label="协同工具">
        {Object.entries(pages).filter(([key]) => key !== 'settings').map(([key, [name, Icon]]) => {
          const count = key === 'inbox' ? alerts : key === 'board' ? boardBadge : 0;
          return <button key={key} className={`rail-tool ${page === key ? 'current' : ''}`} title={name} aria-label={name}
            aria-current={page === key ? 'page' : undefined} onClick={() => onNav(key)}>
            <Icon size={18} />{count > 0 && <span className="rail-tool-badge">{Math.min(99, count)}</span>}
          </button>;
        })}
      </div>
      <div className="rail-bottom">
        <button className={`rail-tool ${page === 'settings' ? 'current' : ''}`} title="设置" aria-label="设置" onClick={() => onNav('settings')}><Settings2 size={18} /></button>
      </div>
    </aside>
    <div className={`sidebar-slot${leftCollapsing ? ' is-collapsing' : ''}`} inert={collapsed} id="workspace-sidebar">
    <aside className={`sidebar ${agentView ? `chat-sidebar engine-${page}` : ''}`}>
      <div className="sidebar-mobile-agents" role="navigation" aria-label="切换 Agent">
        {Object.entries(providers).map(([key, name]) => {
          const busy = snapshot.jobs.some(job => job.agent === key && inProgress.includes(job.state));
          const unread = unreadByAgent[key] || 0;
          return (
            <button
              key={key}
              type="button"
              className={`sidebar-mobile-agent${page === key ? ' is-active' : ''}`}
              aria-current={page === key ? 'page' : undefined}
              aria-label={`切换到 ${name}`}
              title={name}
              onClick={() => onNav(key)}
            >
              <Logo agent={key} />
              {busy && <i className="busy-dot" />}
              {unread > 0 && <span className="sidebar-mobile-agent-badge">{Math.min(99, unread)}</span>}
            </button>
          );
        })}
      </div>
      {agentView ? <>
        <div className="chat-sidebar-heading">
          <strong>{page === 'codex' ? 'Codex' : providers[page]}</strong>
          <div className="chat-sidebar-heading-actions">
            <button className="icon-button" title="搜索对话" aria-label="搜索最近对话" aria-expanded={searchOpen} onClick={() => { setSearchOpen(!searchOpen); setQuery(''); }}><Search size={16} /></button>
            {onClose && <button type="button" className="icon-button sidebar-mobile-close" title="收起侧栏" aria-label="收起侧栏" onClick={onClose}><X size={16} /></button>}
          </div>
        </div>
        <button className="native-new-btn" onClick={() => {
          changeAgentView({ taskId: null, changePreview: null });
          requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
        }}>
          {(page === 'claude' || page === 'codebuddy' || page === 'deepseek') && <><span className="new-icon-dot"><Plus size={14} strokeWidth={2.6} /></span><span>新建对话</span><kbd>Ctrl+N</kbd></>}
          {page === 'antigravity' && <><SquarePen size={14} /><span>新建对话</span><kbd>Ctrl+N</kbd></>}
          {page === 'codex' && <><SquarePen size={14} /><span>新对话</span><kbd>Ctrl+N</kbd></>}
          {page === 'opencode' && <><SquarePen size={14} /><span>新建会话</span><kbd>Ctrl+N</kbd></>}
        </button>
        {searchOpen && <label className="sidebar-search-always">
          <Search size={13} />
          <input autoFocus placeholder="搜索对话…" aria-label="搜索对话" value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (query) setQuery('');
                else setSearchOpen(false);
              }
            }} />
          {query && <button type="button" className="sidebar-search-clear" aria-label="清除搜索" onClick={() => setQuery('')}><X size={12} /></button>}
        </label>}
        {page === 'claude' && <>
          {snapshot.claudeImportedProjects.length > 0 && <select className="side-project" aria-label="Claude 导出的项目" value={nativeProject} onChange={event => setNativeProject(event.target.value)}>
            <option value="">所有对话</option>
            {snapshot.claudeImportedProjects.map(name => <option key={name} value={name}>{name}</option>)}
          </select>}
          {project?.knowledge?.length > 0 && <Knowledge workspace={project} perform={perform} />}
        </>}
        <ConversationSidebar agent={page} snapshot={snapshot} projectId={projectId} selectedId={agentView.taskId} query={query}
          cloudProject={nativeProject} choose={patch => { if (patch.workspaceId && !Object.hasOwn(patch, 'taskId')) setNativeProject(''); changeAgentView(patch); }}
          onMarkRead={thread => {
            const id = thread.latestId || thread.id;
            if (id && thread.updated && FINISHED_BADGE_STATES.has(thread.state)) {
              markJobRead(id, thread.updated, snapshot.preferences?.readMarkers);
            }
          }}
          pick={pick} perform={perform} />
      </> : <>
        <div className="wordmark">
          <div className="wordmark-text">TrioDock<span>工作台</span></div>
          {onClose && <button type="button" className="icon-button sidebar-mobile-close" title="收起侧栏" aria-label="收起侧栏" onClick={onClose}><X size={16} /></button>}
        </div>
        <nav aria-label="工作台页面">
          {Object.entries(pages).filter(([key]) => key !== 'settings').map(([key, meta]) => navItem(key, meta))}
          <button type="button" className={`nav-item sidebar-mobile-settings${page === 'settings' ? ' selected' : ''}`}
            aria-current={page === 'settings' ? 'page' : undefined} onClick={() => onNav('settings')}>
            <Settings2 size={17} />设置
          </button>
        </nav>
        <div className="workspace-header"><span>工作区</span><button className="icon-button tiny" title="添加工作区" aria-label="添加工作区" onClick={pick}><Plus size={16} /></button></div>
        <button className={`nav-item project ${!workspace ? 'selected-project' : ''}`} onClick={() => onNav(page === 'board' ? 'board' : 'flow', '')}><Layers3 size={15} />所有工作区</button>
        <div className="workspace-list">{snapshot.workspaces
          .filter(item => !isUtilityDirectory(item.path) || item.manualAgents?.length || item.id === workspace)
          .sort((a, b) => (b.nativeAgents?.length || 0) - (a.nativeAgents?.length || 0))
          .map(item => <button title={item.name + '\n' + item.path} className={`nav-item project ${workspace === item.id ? 'selected-project' : ''}`}
          key={item.id} onClick={() => onNav(page === 'board' ? 'board' : 'flow', item.id)}><Folder size={15} /><span>{displayProjectName(item, snapshot.workspaces)}</span></button>)}</div>
      </>}
      <div className="sidebar-footer">
        <span className={`system-dot${running ? ' running' : (agentView && page !== 'codex' && snapshot.connections[page]?.automatic ? ' ready' : '')}`} />
        {agentView
          ? (page === 'codex' ? 'Git worktree 隔离'
            : page === 'claude' ? (snapshot.connections.claude?.automatic ? 'Claude Code · 已连接' : 'Claude Desktop')
            : page === 'opencode' ? (snapshot.connections.opencode?.automatic ? 'OpenCode · 已就绪' : '待配置')
            : page === 'codebuddy' ? (snapshot.connections.codebuddy?.automatic ? 'CodeBuddy · 已就绪' : '待配置')
            : page === 'deepseek' ? (snapshot.connections.deepseek?.automatic ? 'DeepSeek · 已就绪' : '待配置')
            : (snapshot.connections.antigravity?.automatic ? 'Antigravity · 已就绪' : '待配置'))
          : (running ? `${running} 项任务进行中` : '本地工作台')}
        {agentView && page === 'claude' && snapshot.connections.claude?.desktop && (
          <button type="button" className="text-button ms-auto" title="打开官方 Claude Desktop" onClick={() => perform(() => api.openClaudeDesktop())}>桌面端</button>
        )}
      </div>
      {agentView && (
        <div className="sidebar-mobile-quick-pages" role="navigation" aria-label="快捷页面">
          <button type="button" onClick={() => onNav('board')}><LayoutGrid size={14} /><span>看板</span>{boardBadge > 0 && <em>{boardBadge}</em>}</button>
          <button type="button" onClick={() => onNav('stats')}><BarChart3 size={14} /><span>统计</span></button>
          <button type="button" onClick={() => onNav('inbox')}><Inbox size={14} /><span>收件箱</span>{alerts > 0 && <em>{alerts}</em>}</button>
          <button type="button" onClick={() => onNav('settings')}><Settings2 size={14} /><span>设置</span></button>
        </div>
      )}
    </aside>
    {!collapsed && (
      <div
        className="sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整项目侧栏宽度"
        title="按住左右拖动调整宽度，向左拖到底自动收起（双击重置）"
        onPointerDown={onStartResize}
        onDoubleClick={onResetWidth}
      />
    )}
    </div>
    {collapsed && (
      <div
        className="sidebar-edge-opener"
        role="separator"
        aria-orientation="vertical"
        aria-label="向右拖动或点击展开项目侧栏"
        title="向右拖动或点击展开项目侧栏"
        onPointerDown={onEdgeReopen}
      />
    )}
  </>;
}

function AgentCards({ snapshot, open, connect, openSettings, balances, simple = false }) {
  return <div className={`agent-grid ${simple ? 'compact' : ''}`}>
    {Object.entries(providers).map(([key, name]) => {
      const connection = snapshot.connections[key] || {};
      const job = snapshot.jobs.find(item => item.agent === key && canCancel.includes(item.state));
      return <article className="agent-card" key={key}>
        <div className="agent-card-heading"><Logo agent={key} /><div><h3>{name}</h3><span className="muted small-text">{agentHelp[key].mode}</span></div>
          <button title={`打开 ${name} 工作区`} aria-label={`打开 ${name} 工作区`} className="icon-button ms-auto" onClick={() => open(key)}><ArrowRight size={17} /></button></div>
        <div className="agent-card-bottom">
          <span className="connection-status"><i className={connection.automatic ? 'connected' : ''} />{connection.automatic ? '执行器已配置' : '待配置执行器'}</span>
          {job && <Status state={job.state} />}
        </div>
        <AgentBalanceSummary info={balances?.[key]} />
        {!simple && <><div className="agent-current"><span>{job ? '当前任务' : '当前空闲'}</span><strong>{job?.title}</strong></div>
          <div className="actions"><Button icon={Radio} onClick={() => connect(key)}>测试连接</Button><Button icon={Settings2} onClick={openSettings}>配置</Button></div>
          {connection.check && <p className="check-result" data-ok={connection.check.ok}>{connection.check.text}</p>}</>}
      </article>;
    })}
  </div>;
}

function Chain({ animated = false }) {
  return <div className={`chain ${animated ? 'animated' : ''}`} aria-label="Claude Desktop、Codex、Antigravity 依次协作">
    {['claude', 'codex', 'antigravity'].map((agent, index) => <React.Fragment key={agent}>
      {index > 0 && <span className="chain-link"><ChevronRight size={14} /></span>}
      <div className="chain-node"><Logo agent={agent} /><span>{agent === 'claude' ? 'Claude' : providers[agent]}</span></div>
    </React.Fragment>)}
  </div>;
}

function Rows({ jobs, onSelect }) {
  return <div className="task-rows">{jobs.map(job => <button className="task-row" type="button" onClick={() => onSelect(job.id)} key={job.id}>
  <Logo agent={job.agent} size="small" /><span className="task-name"><strong>{job.title}</strong><small>{job.workspaceName}{job.resumeSessionId ? ' · 继续会话' : job.parentId ? ' · 上游委派' : ''}</small></span>
    <Status state={job.state} /><span className="task-date">{readableTime(job.updated)}</span><ChevronRight size={16} />
  </button>)}</div>;
}

function handoffSource(job, jobsById) {
  const agent = jobsById.get(job.parentId)?.agent || job.source;
  return agent !== job.agent && Object.hasOwn(providers, agent) ? agent : null;
}

function FlowRuns({ jobs, jobsById, onSelect }) {
  const pipelines = Map.groupBy(jobs.filter(job => job.pipelineId).reverse(), job => job.pipelineId);
  const runs = jobs.filter(job => !job.pipelineId);
  const nested = runs.filter(job => {
    const parent = jobsById.get(job.parentId);
    return parent && !parent.pipelineId && handoffSource(job, jobsById);
  }).reverse();
  const children = Map.groupBy(nested, job => job.parentId);
  const childIds = new Set(nested.map(job => job.id));
  const roots = runs.filter(job => !childIds.has(job.id) && (job.followUp || children.has(job.id) || handoffSource(job, jobsById)));
  if (!roots.length && !pipelines.size) return <div className="empty"><span className="empty-icon"><GitBranch size={20} /></span><div><strong>暂无跨 Agent 工作流</strong><p>模板和跨 Agent 委派会在这里显示接力关系。</p></div></div>;
  function branch(job) {
    const from = handoffSource(job, jobsById);
    const route = from ? `${providers[from]} → ${providers[job.agent]}` : providers[job.agent];
    return <li key={job.id}><button className="flow-node" onClick={() => onSelect(job.id)}>
      <Logo agent={job.agent} size="small" /><span className="task-name"><strong title={job.title}>{job.title}</strong>
        <small>{[route, job.workspaceName].filter(Boolean).join(' · ')}</small></span><Status state={job.state} /><ChevronRight size={15} />
    </button>
      {children.has(job.id) && <ul>{children.get(job.id).map(branch)}</ul>}</li>;
  }
  return <>{[...pipelines].reverse().map(([id,nodes])=><PipelineMap key={id} nodes={nodes.map(j=>({id:j.id,engine:j.gate?null:j.agent,label:j.title,status:states[j.state]?.[0]}))} edges={nodes.flatMap(j=>(j.dependencies||[]).map(from=>({from,to:j.id})))} onSelect={onSelect}/>)}
    {roots.length > 0 && <ul className="flow-runs">{roots.map(branch)}</ul>}</>;
}

function WorkflowPage({ snapshot, workspace, balances, onCreate, onSelect, open, settings, perform }) {
  const [editing,setEditing]=useState(false);
  const jobs = snapshot.jobs.filter(job => !job.sideQuestion && (!workspace || job.workspaceId === workspace));
  const jobsById = new Map(jobs.map(job => [job.id, job]));
  const active = jobs.some(job => canCancel.includes(job.state) && (job.followUp || job.pipelineId || handoffSource(job, jobsById)));
  return <section className="page" key="workflow">
    <div className="page-heading"><div><h1>工作流</h1><p>在同一个地方派发任务、跟进进度和查看结果。</p></div><Button icon={Plus} variant="primary" onClick={() => onCreate()}>新建任务</Button></div>
    <div className="feature-card">
      <div className="feature-text"><span className="feature-tag"><GitBranch size={14} /> 协作模板</span><h2>让任务接着往下走</h2><p>内置 Claude → Codex → Antigravity 预设模板；点击「编辑流水线」也可编排 OpenCode 与 CodeBuddy。</p><Button icon={ArrowRight} onClick={() => onCreate('chain')}>Codex + 复核</Button> <Button icon={Workflow} onClick={() => onCreate('pipeline')}>预设流水线</Button> <Button aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? '收起编辑器' : '编辑流水线'}</Button></div>
      <Chain animated={active} />
    </div>
    {editing && <><div className="section-heading"><h2>流水线编辑器</h2></div><PipelineEditor {...{snapshot,workspace,perform}}/></>}
    <div className="section-heading"><h2>Agent 连接</h2><button className="text-button" onClick={settings}>管理连接 <ArrowUpRight size={14} /></button></div>
    <AgentCards snapshot={snapshot} open={open} balances={balances} simple />
    <div className="section-heading"><h2>接力任务</h2></div>
    <FlowRuns {...{ jobs, jobsById, onSelect }} />
  </section>;
}

function InboxPage({ jobs, archives, savedMarkers, onSelect, onOpenConversation, onMarkRead, onMarkAllRead }) {
  const readIds = useWorkbench(s => s.byContext.read || null);
  const { actions, issues } = useMemo(
    () => partitionInboxJobs(jobs, archives || {}, readIds, savedMarkers),
    [jobs, archives, readIds, savedMarkers],
  );
  const renderSection = (title, list, dismissible) => (
    <div className="inbox-section">
      <div className="section-heading"><h2>{title}（{list.length}）</h2></div>
      <div className="task-rows">
        {list.map(job => (
          <div className="task-row inbox-row" key={job.id}>
            <button type="button" className="inbox-row-main" onClick={() => onSelect(job.id)}>
              <Logo agent={job.agent} size="small" />
              <span className="task-name">
                <strong>{job.title}</strong>
                <small>{job.workspaceName}{job.resumeSessionId ? ' · 继续会话' : job.parentId ? ' · 上游委派' : ''}</small>
              </span>
              <Status state={job.state} />
              <span className="task-date">{readableTime(job.updated)}</span>
            </button>
            <div className="inbox-row-actions">
              <button type="button" className="icon-button tiny" title="打开对话" aria-label={`打开对话 ${job.title}`}
                onClick={() => onOpenConversation({ agent: job.agent, id: job.id, workspaceId: job.workspaceId })}>
                <ArrowUpRight size={14} />
              </button>
              {dismissible && (
                <button type="button" className="icon-button tiny" title="标为已读" aria-label={`标为已读 ${job.title}`}
                  onClick={() => onMarkRead(job)}>
                  <Check size={14} />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
  return <section className="page">
    <div className="page-heading">
      <div><h1>收件箱</h1><p>处理待审批请求与未读运行异常。</p></div>
      {issues.length > 0 && <Button icon={CheckCheck} onClick={() => onMarkAllRead(issues)}>全部异常标为已读</Button>}
    </div>
    {actions.length > 0 && renderSection('需要操作', actions, false)}
    {issues.length > 0 && renderSection('运行异常', issues, true)}
    {!actions.length && !issues.length && <div className="empty"><span className="empty-icon"><Bell size={20} /></span><div><strong>没有待处理事项</strong><p>需要你审批或关注的未读任务会出现在这里。</p></div></div>}
  </section>;
}

function ArchiveSettings({ threads, onBack, openConversation, perform }) {
  const [query, setQuery] = useState('');
  const [engine, setEngine] = useState('');
  const [restoring, setRestoring] = useState(null);
  const search = useRef(null);
  useEffect(() => { search.current.focus(); }, []);
  const term = query.trim().toLocaleLowerCase();
  const visible = threads.filter(thread => (!engine || thread.agent === engine) &&
    [thread.title, thread.workspaceName].some(value => value?.toLocaleLowerCase().includes(term)));

  return <section className="page archive-settings" aria-labelledby="archive-heading">
    <div className="page-heading"><h1 id="archive-heading">归档对话</h1><Button icon={ArrowLeft} onClick={onBack}>返回设置</Button></div>
    <div className="archive-filters">
      <input ref={search} type="search" aria-label="搜索归档对话" placeholder="按标题或项目搜索" value={query} onChange={event => setQuery(event.target.value)} />
      <select aria-label="按 Agent 筛选" value={engine} onChange={event => setEngine(event.target.value)}>
        <option value="">全部 Agent</option>
        {Object.entries(providers).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
    </div>
    {visible.length ? <div className="settings-group">{visible.map(thread => <div className="settings-row" key={thread.key}>
      <button type="button" className="archive-conversation" title={thread.title} onClick={() => openConversation(thread)}>
        <Logo agent={thread.agent} size="small" /><span className="task-name"><strong>{thread.title}</strong>
          <small>{[providers[thread.agent], thread.workspaceName, readableTime(thread.updated || thread.created)].filter(Boolean).join(' · ')}</small></span>
      </button>
      <Button icon={ArchiveRestore} aria-label={'恢复对话 ' + thread.title} disabled={restoring !== null} onClick={async () => {
        setRestoring(thread.key);
        try { await perform(() => api.setConversationArchive(thread.key, false), '对话已恢复'); }
        finally { setRestoring(null); }
      }}>{restoring === thread.key ? '恢复中…' : '恢复'}</Button>
    </div>)}</div> : <div className="empty" role="status"><span className="empty-icon"><Archive size={20} /></span>
      <strong>{threads.length ? '没有匹配的归档对话' : '暂无归档对话'}</strong>
    </div>}
  </section>;
}

function SettingsPage({ snapshot, perform, pick, connect, testing, openConversation, onOpenShortcuts }) {
  const [scanning, setScanning] = useState(false);
  const [scanSummary, setScanSummary] = useState('');
  const [requestingLogin, setRequestingLogin] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [configuringMcp, setConfiguringMcp] = useState(false);
  const [openSections, setOpenSections] = useState({
    codexProviders: false,
    claudeProviders: false,
    dshProviders: false,
    workspaces: false,
  });
  const toggleSection = key => setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));
  const openAndScroll = (key, elementId) => {
    setOpenSections(prev => ({ ...prev, [key]: true }));
    requestAnimationFrame(() => document.getElementById(elementId)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const missingWorkspaces = snapshot.workspaces.filter(item => item.missing).length;
  const titleMap = snapshot.preferences?.conversationTitles && typeof snapshot.preferences.conversationTitles === 'object'
    ? snapshot.preferences.conversationTitles
    : {};
  const archives = useMemo(() => Object.keys(providers).flatMap(agent =>
    conversationsFor(agent, snapshot.jobs, snapshot.nativeChats, snapshot.conversationArchives || {})
      .filter(thread => thread.archived)
      .map(thread => (titleMap[thread.key] ? { ...thread, rawTitle: thread.rawTitle || thread.title, title: titleMap[thread.key] } : thread)))
    .sort((left, right) => (right.updated || right.created || '').localeCompare(left.updated || left.created || '')),
  [snapshot.jobs, snapshot.nativeChats, snapshot.conversationArchives, snapshot.preferences?.conversationTitles]);
  const preferences = snapshot.preferences;
  const save = change => perform(() => api.preferences(change));
  const copyConfig = agent => perform(async () => { await api.copy(await api.mcpConfig(agent)); }, 'MCP 配置已复制');
  if (archiveOpen) return <ArchiveSettings threads={archives} onBack={() => setArchiveOpen(false)} {...{ perform, openConversation }} />;
  return <section className="page settings-page"><div className="page-heading"><div><h1>设置</h1><p>应用、项目授权和外观集中在这一页。</p></div></div>
    <div className="settings-group"><button type="button" className="settings-row archive-entry" onClick={() => setArchiveOpen(true)}>
      <Archive size={17} /><strong>归档对话</strong><span className="muted small-text">{archives.length} 条</span><ChevronRight size={15} />
    </button></div>
    <h2 className="settings-title"><Link2 size={17} />连接<Button icon={RotateCcw} disabled={scanning} onClick={async () => {
      setScanning(true);
      try {
        const installed = await perform(() => api.discover());
        if (installed) setScanSummary(`已找到 ${Object.values(installed).filter(item => item.cli).length} 个执行器`);
      } finally { setScanning(false); }
    }}>{scanning ? '正在扫描…' : '扫描并配置'}</Button></h2>
    {scanSummary && <p className="settings-scan-result muted" role="status">{scanSummary}</p>}
    <div className="settings-group">{Object.entries(providers).map(([agent, name]) => {
      const { cli, check, automatic, desktop, source, login, activeProviderName } = snapshot.connections[agent];
      const pendingLogin = login?.state === 'starting' || login?.state === 'waiting';
      return <div className="settings-row connection" key={agent}><Logo agent={agent} /><div className="settings-info">
        <strong className="settings-conn-name"><i className={`settings-conn-dot${automatic ? ' connected' : ''}`} aria-hidden="true" />{name}</strong>
        <span>{[cli ? automatic ? '执行器已配置' : '执行器已找到，待登录或填写密钥' : '未发现 CLI', (agent === 'claude' || agent === 'codex') && activeProviderName ? `当前供应商：${activeProviderName}` : '', desktop ? `已检测到 ${desktop}` : ''].filter(Boolean).join(' · ')}</span>
        {cli && <span className="connection-path" title={cli}>{source} · {cli}</span>}
        {testing[agent] ? <span role="status">正在检查执行器…</span> : check && <span className="check-result" role="status" data-ok={check.ok}>{check.text}</span>}
        {login && <span className="check-result" role="status" data-ok={login.state !== 'error'}>{login.text}</span>}
        {snapshot.mcpRegistration?.[agent] && <span>{({
          added: '接力 MCP 已登记，重启对应客户端后加载', registered: '接力 MCP 已登记',
          updated: '接力 MCP 已自动更新为当前路径，重启对应客户端后生效',
          conflict: '已有其他同名 MCP 配置', changed: '配置正在变更，请重试',
          unavailable: '未发现 MCP 客户端', error: '无法写入 MCP 配置，检查文件格式后重试',
        })[snapshot.mcpRegistration[agent]]}</span>}
        {agent === 'claude' && snapshot.mcpRegistration?.claudeCode && <span>Claude Code CLI：{({
          added: '已自动登记（重启后生效）', registered: '已登记',
          updated: '已自动更新路径（重启后生效）', conflict: '已有其他同名 MCP 配置',
          changed: '配置正在变更，请重试', unavailable: '未发现 CLI', error: '写入失败',
        })[snapshot.mcpRegistration.claudeCode]}</span>}
      </div><div className="actions">
        <Button disabled={testing[agent]} onClick={() => connect(agent)}>{testing[agent] ? '测试中…' : '测试'}</Button>
        <Button onClick={() => perform(() => api.pickExecutable(agent))}>选 CLI</Button>
        {source === '手动选择' && <Button onClick={() => perform(() => api.pickExecutable(agent, ''), `已恢复 ${name} 自动扫描`)}>恢复自动</Button>}
        {agent === 'deepseek' && <Button onClick={() => openAndScroll('dshProviders', 'dsh-providers-section')}>供应商</Button>}
        {agent === 'claude' && <Button onClick={() => openAndScroll('claudeProviders', 'claude-providers-section')}>供应商</Button>}
        {agent === 'codex' && <Button onClick={() => openAndScroll('codexProviders', 'codex-providers-section')}>供应商</Button>}
        {agent === 'codex' && cli && !automatic && (pendingLogin
          ? <Button onClick={() => perform(() => api.cancelCodexLogin())}>取消登录</Button>
          : <Button disabled={requestingLogin} onClick={async () => {
            setRequestingLogin(true);
            try { await perform(() => api.loginCodex()); }
            finally { setRequestingLogin(false); }
          }}>{requestingLogin ? '正在启动…' : '登录执行器'}</Button>)}
        <Button icon={Copy} onClick={() => copyConfig(agent)}>MCP</Button>
      </div></div>;
    })}</div>
    <div className="settings-collapse" id="codex-providers-section">
      <button type="button" className={`settings-collapse-head${openSections.codexProviders ? ' is-open' : ''}`}
        aria-expanded={openSections.codexProviders} onClick={() => toggleSection('codexProviders')}>
        <Cpu size={17} /><strong>Codex 供应商</strong>
        <span className="settings-collapse-meta">{openSections.codexProviders ? '收起' : '展开配置'}</span>
        <ChevronRight size={16} className="settings-collapse-chevron" aria-hidden="true" />
      </button>
      {openSections.codexProviders && <div className="settings-collapse-body"><CodexProvidersPanel perform={perform} /></div>}
    </div>
    <div className="settings-collapse" id="claude-providers-section">
      <button type="button" className={`settings-collapse-head${openSections.claudeProviders ? ' is-open' : ''}`}
        aria-expanded={openSections.claudeProviders} onClick={() => toggleSection('claudeProviders')}>
        <Cpu size={17} /><strong>Claude Code 供应商</strong>
        <span className="settings-collapse-meta">{openSections.claudeProviders ? '收起' : '展开配置'}</span>
        <ChevronRight size={16} className="settings-collapse-chevron" aria-hidden="true" />
      </button>
      {openSections.claudeProviders && <div className="settings-collapse-body"><ClaudeProvidersPanel perform={perform} /></div>}
    </div>
    <div className="settings-collapse" id="dsh-providers-section">
      <button type="button" className={`settings-collapse-head${openSections.dshProviders ? ' is-open' : ''}`}
        aria-expanded={openSections.dshProviders} onClick={() => toggleSection('dshProviders')}>
        <Cpu size={17} /><strong>DeepSeek Harness 供应商</strong>
        <span className="settings-collapse-meta">{openSections.dshProviders ? '收起' : '展开配置'}</span>
        <ChevronRight size={16} className="settings-collapse-chevron" aria-hidden="true" />
      </button>
      {openSections.dshProviders && <div className="settings-collapse-body"><DeepSeekProvidersPanel perform={perform} /></div>}
    </div>
    <RemoteAccessSection perform={perform} />
    <h2 className="settings-title"><Link2 size={17} />接力 MCP<Button icon={RotateCcw} disabled={configuringMcp} onClick={async () => {
      setConfiguringMcp(true);
      try { await perform(() => api.configureNativeMcp()); }
      finally { setConfiguringMcp(false); }
    }}>{configuringMcp ? '正在配置…' : '重新配置'}</Button></h2>
    <p className="muted small-text">启动时为本机客户端登记 TrioDock。重启相应客户端以加载工具，并在下方授权项目。</p>
    <h2 className="settings-title"><Clock3 size={17} />本机项目与对话</h2>
    <div className="settings-group">
      <div className="settings-row"><div className="settings-info">
        <strong>启动时自动导入</strong>
        <span role="status">{snapshot.nativeImport.running ? '正在读取本机记录…' :
          Object.entries(providers).map(([agent, name]) => name + ' ' + snapshot.nativeChats.filter(chat => chat.agent === agent).length + ' 条').join(' · ')}</span>
        {!snapshot.nativeImport.running && Object.keys(snapshot.nativeImport.errors).length > 0 &&
          <span>部分来源暂时无法读取，保留上次导入记录。</span>}
      </div><Button disabled={snapshot.nativeImport.running} onClick={() => perform(() => api.refreshNativeHistory())}>重新导入</Button></div>
      <div className="settings-row"><div className="settings-info"><strong>Claude Desktop 导出</strong><span>选择解压后的数据目录，之后启动时会自动刷新。</span></div>
        <Button onClick={() => perform(() => api.pickClaudeExport())}>选择导出目录</Button></div>
    </div>
    <div className="settings-collapse">
      <div className={`settings-collapse-head${openSections.workspaces ? ' is-open' : ''}`}>
        <button type="button" className="settings-collapse-trigger"
          aria-expanded={openSections.workspaces} onClick={() => toggleSection('workspaces')}>
          <Folder size={17} /><strong>工作区与共享权限</strong>
          <span className="settings-collapse-meta">
            {snapshot.workspaces.length} 个{missingWorkspaces > 0 ? ` · ${missingWorkspaces} 个失效` : ''}
          </span>
          <ChevronRight size={16} className="settings-collapse-chevron" aria-hidden="true" />
        </button>
        <Button icon={Plus} onClick={pick}>添加工作区</Button>
      </div>
      {openSections.workspaces && <div className="settings-group">{snapshot.workspaces.length ? snapshot.workspaces.map(item => <div className="settings-row workspace-settings" key={item.id}>
        <div className="settings-info"><strong>{item.name}{item.missing && <span className="workspace-missing-badge" style={{ marginLeft: 8, padding: '1px 6px', borderRadius: 6, fontSize: 11, fontWeight: 500, background: 'rgba(239,68,68,0.12)', color: 'var(--red, light-dark(#dc2626, #f87171))' }}>目录已失效</span>}</strong><span title={item.path}>{item.path}</span></div>
        <div className="sharing" aria-label={`${item.name} MCP 授权`}>{Object.entries(providers).map(([key, name]) => <label key={key}><input type="checkbox" checked={item.shared.includes(key)} onChange={event => perform(() => api.workspaceSharing(item.id, key, event.target.checked))} />{key === 'claude' ? 'Claude' : name}</label>)}</div>
        {item.missing && <Button onClick={() => perform(() => api.relocateWorkspace(item.id), '工作区目录已重新绑定')}>重新定位</Button>}
        <button aria-label={`移除 ${item.name}`} title="移除工作区" className="icon-button" onClick={() => perform(() => api.removeWorkspace(item.id), '工作区已移除')}><X size={16} /></button>
      </div>) : <div className="settings-row muted">添加工作区后，可按 Agent 授权 MCP 访问。</div>}</div>}
    </div>
    <h2 className="settings-title"><GitBranch size={17}/>对话与 MCP 接力方向</h2>
    <div className="settings-group">{Object.entries(providers).map(([from,name])=><div className="settings-row" key={from}><strong>{name} 委派给</strong><div className="sharing">{Object.entries(providers).filter(([to])=>to!==from).map(([to,label])=><label key={to}><input type="checkbox" checked={!preferences.disabledRoutes?.includes(from+'>'+to)} onChange={e=>perform(()=>api.route(from,to,e.target.checked))}/>{label}</label>)}</div></div>)}</div>
    <h2 className="settings-title"><Settings2 size={17} />外观与快捷键</h2>
    <div className="settings-group">
      <div className="settings-row"><strong>明暗模式</strong><select aria-label="主题" value={preferences.theme} onChange={event => save({ theme: event.target.value })}><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></div>
      <div className="settings-row settings-row-stack">
        <div className="theme-gallery-head">
          <strong>花语配色主题</strong>
          <small>柔和通透实拍花卉背景 · 参考 Antigravity 紫藤花</small>
        </div>
        <div className="theme-gallery" role="radiogroup" aria-label="花语配色主题">
          <button
            type="button"
            role="radio"
            aria-checked={(preferences.colorTheme || 'auto') === 'auto'}
            className={`theme-card${(preferences.colorTheme || 'auto') === 'auto' ? ' is-active' : ''}`}
            style={{ '--card-accent': '#7359B8' }}
            onClick={() => save({ colorTheme: 'auto' })}
          >
            <span className="theme-card-thumb is-auto" aria-hidden="true">
              {FLORAL_THEMES.map(item => (
                <span key={item.id} style={{ backgroundImage: `url(${item.wallpaper})` }} />
              ))}
              {(preferences.colorTheme || 'auto') === 'auto' && <i className="theme-card-badge"><Check size={11} /></i>}
            </span>
            <span className="theme-card-info">
              <span className="theme-card-title">
                <i className="theme-card-dot" />
                <span>随引擎切换</span>
                <span className="theme-card-flower">六色花语</span>
              </span>
              <small>按当前 Agent 自动切换专属花境</small>
            </span>
          </button>
          {FLORAL_THEMES.map(item => {
            const active = (preferences.colorTheme || 'auto') === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`theme-card${active ? ' is-active' : ''}`}
                style={{ '--card-accent': item.accent }}
                onClick={() => save({ colorTheme: item.id })}
              >
                <span className="theme-card-thumb" style={{ backgroundImage: `url(${item.wallpaper})` }} aria-hidden="true">
                  {active && <i className="theme-card-badge"><Check size={11} /></i>}
                </span>
                <span className="theme-card-info">
                  <span className="theme-card-title">
                    <i className="theme-card-dot" />
                    <span>{item.name}</span>
                    <span className="theme-card-flower">{item.flower}</span>
                  </span>
                  <small>{item.desc}</small>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="settings-row"><strong>网页打开方式</strong><select aria-label="网页打开方式" value={preferences.linkOpenMode || 'sidebar'} onChange={event => save({ linkOpenMode: event.target.value })}><option value="sidebar">在侧边栏内置浏览器打开（CLI 默认）</option><option value="external">在系统外部浏览器打开</option></select></div>
      <div className="settings-row"><strong>外部浏览器（未指定时默认 Chrome）</strong><select aria-label="外部浏览器" value={preferences.externalBrowser === 'edge' ? 'edge' : 'chrome'} onChange={event => save({ externalBrowser: event.target.value })}><option value="chrome">Google Chrome（默认）</option><option value="edge">Microsoft Edge</option></select></div>
      <label className="settings-row"><strong>AI 自动总结对话标题</strong><input type="checkbox" checked={preferences.autoTitle !== false} onChange={event => save({ autoTitle: event.target.checked })} /></label>
      <label className="settings-row"><strong>AI 预测下一句话</strong><input type="checkbox" checked={preferences.autoPredictPrompt !== false} onChange={event => save({ autoPredictPrompt: event.target.checked })} /></label>
      <div className="settings-row"><strong>花卉背景浓度</strong><select aria-label="花卉背景浓度" value={preferences.wallpaperStyle || 'soft'} onChange={event => save({ wallpaperStyle: event.target.value })}><option value="soft">标准（通透画意）</option><option value="subtle">轻柔（淡雅留白）</option><option value="off">关闭背景图</option></select></div>
      <label className="settings-row"><strong>界面动画</strong><input type="checkbox" checked={preferences.motion} onChange={event => save({ motion: event.target.checked })} /></label>
      <div className="settings-row"><strong>键盘快捷键</strong><Button onClick={onOpenShortcuts}>查看全部快捷键（Ctrl+/）</Button></div>
    </div>
  </section>;
}

function Detail({ job, jobs, events, perform, onClose, onSelect, onOpenConversation, allowManualOpen }) {
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  if (!job) return null;
  const runAction = async fn => {
    if (busy) return;
    setBusy(true);
    try { await perform(fn); }
    finally { setBusy(false); }
  };
  const parent = jobs.find(item => item.id === job.parentId);
  const children = jobs.filter(item => item.parentId === job.id);
  const approval = job.approval;
  return <Modal title={job.title} onClose={onClose}>
    <div className="detail-meta"><Logo agent={job.agent} size="small" /><span>{providers[job.agent]}</span><Status state={job.state} /><span className="muted">{readableTime(job.started || job.created)}</span></div>
    <div className="detail-path" title={job.cwd}><Folder size={14} />{job.cwd}</div>
    {(parent || children.length > 0) && <div className="handoff-panel"><strong>任务交接</strong>{parent && <button className="text-button" onClick={() => onSelect(parent.id)}><ArrowLeft size={14} />{parent.title}</button>}
      {children.map(item => <button className="text-button" key={item.id} onClick={() => onSelect(item.id)}><ArrowDownRight size={14} />{item.title}<Status state={item.state} /></button>)}</div>}
    {approval && <div className="approval-panel"><strong>{approval.method?.includes('command') ? '批准这条命令？' : approval.method?.includes('fileChange') ? '批准文件变更？' : '批准工具调用？'}</strong>
      {approval.command && <pre>{approval.command}</pre>}<span className="muted">{approval.cwd}</span>{approval.reason && <p>{approval.reason}</p>}
      <div className="actions"><Button disabled={busy} onClick={() => runAction(() => api.approve(job.id, false, approval.requestId))}>拒绝</Button><Button disabled={busy} icon={Check} variant="primary" onClick={() => runAction(() => api.approve(job.id, true, approval.requestId))}>仅批准本次</Button></div></div>}
    {job.state === 'gate' && <div className="approval-panel"><strong>确认上游方案并继续执行？</strong><pre>{job.prompt}</pre>
      <div className="actions"><Button disabled={busy} onClick={() => runAction(() => api.approve(job.id, false))}>拒绝</Button><Button disabled={busy} onClick={() => runAction(() => api.approve(job.id, true))}>确认并继续</Button></div></div>}
    {job.state === 'permission' && <div className="approval-panel"><strong>允许 {providers[job.agent]} 修改代码？</strong><p>{providers[job.source]} 请求在 {job.workspaceName} 的独立 Git worktree 中执行这项任务。</p>
      <div className="actions"><Button disabled={busy} onClick={() => runAction(() => api.approve(job.id, false))}>拒绝</Button><Button disabled={busy} icon={Check} variant="primary" onClick={() => runAction(() => api.approve(job.id, true))}>允许在隔离目录修改</Button></div></div>}
    {job.state === 'manual' && <form className="approval-panel" onSubmit={event => { event.preventDefault(); void runAction(() => api.manualComplete(job.id, result)); }}>
      <strong>等待在 Claude Desktop 发送</strong>{allowManualOpen && <Button type="button" disabled={busy} icon={ExternalLink} onClick={() => runAction(() => api.manualOpen(job.id))}>打开并预填</Button>}
      <textarea value={result} onChange={event => setResult(event.target.value)} placeholder="完成后粘贴 Claude 的结果" required maxLength={120000} />
      <Button type="submit" icon={Check} disabled={busy || !result.trim()}>登记结果</Button>
    </form>}
    <details className="detail-block" open={!job.output}><summary>任务说明</summary><pre>{job.prompt}</pre></details>
    {job.output && <div className="detail-block"><div className="block-heading"><strong>结果</strong><button className="text-button" onClick={() => perform(() => api.copy(job.output), '结果已复制')}><Copy size={14} />复制</button></div><pre>{job.output}</pre></div>}
    {job.error && <div className="inline-notice" role="status">{job.error}</div>}
    <ProtocolDetails job={job} />
    <details className="detail-block"><summary>执行记录（{events.length}）</summary><ol className="timeline">{events.map(event => <li key={event.seq}><time>{readableTime(event.time)}</time><span>{event.text}</span></li>)}</ol></details>
    <div className="actions detail-actions">
      {onOpenConversation && <Button icon={ArrowUpRight} onClick={() => { onClose(); onOpenConversation({ agent: job.agent, id: job.id, workspaceId: job.workspaceId }); }}>打开对话</Button>}
      <Button icon={FolderOpen} onClick={() => perform(() => api.openFolder(job.id))}>打开目录</Button>
      {job.sessionId && <Button icon={Copy} onClick={() => perform(() => api.copy(job.sessionId), '会话编号已复制')}>复制会话编号</Button>}
      {canCancel.includes(job.state) && job.state !== 'stopping' && <Button disabled={busy} onClick={() => runAction(() => api.cancel(job.id))}>取消任务</Button>}
      {canRetry.includes(job.state) && <Button disabled={busy} icon={RotateCcw} onClick={() => runAction(() => api.retry(job.id))}>重试</Button>}
    </div>
  </Modal>;
}

function TurnMetaLine({ turn, agent, running }) {
  const elapsed = useElapsed(turn.started, turn.updated, running);
  const c = (agent === 'codebuddy' || agent === 'claude' || agent === 'deepseek') ? turn.cost : null;
  if (!c && !elapsed) return null;
  const fmt = value => (Math.round(value * 10000) / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 4 });
  const fmtTokens = value => value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
    : value >= 10_000 ? `${(value / 1000).toFixed(1)}k` : value.toLocaleString('zh-CN');
  const parts = [];
  const tips = [];
  if (c) {
    if (agent === 'codebuddy') {
      if (typeof c.credits === 'number' && Number.isFinite(c.credits)) {
        parts.push(`消耗 ${fmt(c.credits)} 积分`);
        tips.push(`本轮积分：${fmt(c.credits)}`);
      } else {
        parts.push('积分暂不可用');
      }
      if (typeof c.sessionCredits === 'number' && Number.isFinite(c.sessionCredits)) tips.push(`会话累计：${fmt(c.sessionCredits)} 积分`);
    } else if (typeof c.costUsd === 'number' && Number.isFinite(c.costUsd)) {
      parts.push(`$${c.costUsd.toFixed(c.costUsd < 0.01 ? 4 : 3)}`);
      tips.push(`费用：$${c.costUsd.toFixed(5)}`);
    } else if (typeof c.sessionCostUsd === 'number' && Number.isFinite(c.sessionCostUsd)) {
      tips.push(`会话累计估算：$${c.sessionCostUsd.toFixed(3)}（未计入本轮）`);
    }
    if (Number.isFinite(c.inputTokens) || Number.isFinite(c.outputTokens)) {
      const inT = c.inputTokens ?? 0;
      const outT = c.outputTokens ?? 0;
      parts.push(`${fmtTokens(inT + outT)} tok`);
      tips.push(`输入 / 输出：${inT.toLocaleString('zh-CN')} / ${outT.toLocaleString('zh-CN')} tokens`);
    }
    if (Number.isFinite(c.cacheReadTokens) && c.cacheReadTokens > 0) tips.push(`缓存读取：${c.cacheReadTokens.toLocaleString('zh-CN')} tokens`);
    if (Number.isFinite(c.durationMs)) {
      parts.push(formatElapsed(c.durationMs));
      tips.push(`耗时：${(c.durationMs / 1000).toFixed(1)}s`);
    } else if (elapsed) {
      parts.push(running ? `已用时 ${elapsed}` : elapsed);
    }
    if (c.model) tips.push(`模型：${c.model}`);
  } else if (elapsed) {
    parts.push(running ? `已用时 ${elapsed}` : `用时 ${elapsed}`);
  }
  return <p className={'turn-cost-note' + (running ? ' is-running' : '')} title={tips.join('\n') || undefined}>
    {running && <i className="trace-live-dot" aria-hidden="true" />}
    {parts.join(' · ')}
  </p>;
}

function waitingStateLabel(state) {
  if (!state || state === 'running') return '';
  return states[state]?.[0] || '';
}

let draftCache = null;
let draftFlushTimer = null;

function loadDrafts() {
  if (draftCache) return draftCache;
  try {
    const parsed = JSON.parse(localStorage.getItem('triodock:drafts') || '{}');
    draftCache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    draftCache = {};
  }
  return draftCache;
}

function flushDraftsNow() {
  if (draftFlushTimer) {
    clearTimeout(draftFlushTimer);
    draftFlushTimer = null;
  }
  if (!draftCache) return;
  try {
    const entries = Object.entries(draftCache).slice(-40);
    draftCache = Object.fromEntries(entries);
    localStorage.setItem('triodock:drafts', JSON.stringify(draftCache));
  } catch {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushDraftsNow);
}

function saveDraft(key, text) {
  if (!key) return;
  const drafts = loadDrafts();
  if (text) drafts[key] = String(text).slice(0, 12000);
  else delete drafts[key];
  if (!draftFlushTimer) {
    draftFlushTimer = setTimeout(flushDraftsNow, 250);
  }
}

function markJobRead(id, updated, savedMarkers) {
  if (!id || !updated) return;
  try { localStorage.setItem('read/' + id, updated); } catch {}
  remember('read', { [id]: updated });
  if (savedMarkers?.[id] !== updated) {
    void api.preferences({ readMarker: { id, updated } }).catch(() => {});
  }
}

function AgentWorkspace({ agent, snapshot, view, change, perform, openSettings, onNav, onToggleTheme, onSelect, collapsed, toggleSidebar, balance, balanceLoading, refreshBalance, onOptimisticJob }) {
  const [saving, setSaving] = useState(false);
  const [handoffTarget, setHandoffTarget] = useState(null);
  const [handoffWrite, setHandoffWrite] = useState(false);
  const [handoffTitle, setHandoffTitle] = useState('');
  const [handoffFollowUp, setHandoffFollowUp] = useState(false);
  const [attachContext, setAttachContext] = useState(true);
  const [dismissedChoiceKey, setDismissedChoiceKey] = useState('');
  const [dismissedSelfDelegation, setDismissedSelfDelegation] = useState('');
  const [dshProvidersOpen, setDshProvidersOpen] = useState(false);
  const [claudeProvidersOpen, setClaudeProvidersOpen] = useState(false);
  const [codexProvidersOpen, setCodexProvidersOpen] = useState(false);
  const [promptTemplatesOpen, setPromptTemplatesOpen] = useState(false);
  const [predictedPrompt, setPredictedPrompt] = useState({ key: '', text: '' });
  const [dismissedPredictionKey, setDismissedPredictionKey] = useState('');
  const scrollBody = useRef(null);
  const changesToggle = useRef(null);
  const sentTurn = useRef(null);
  const followBottom = useRef(false);
  const resizerCleanup = useRef(null);
  const [nativeDiffs, setNativeDiffs] = useState({ id: '', turns: [], loading: false });
  const claudeWorkbench = useWorkbench(state => state.byContext['claude-destination']?.workbench);
  const savedPermission = snapshot.preferences.composerPermissions?.[agent];
  const EngineView = engineViews[agent];
  const { mode, intro, setup } = agentHelp[agent];
  const connection = snapshot.connections[agent];
  const selectedJob = snapshot.jobs.find(item => item.id === view.taskId && item.agent === agent);
  const threadId = selectedJob && conversationId(selectedJob);
  const turns = useMemo(
    () => (threadId ? snapshot.jobs.filter(item => item.agent === agent && conversationId(item) === threadId).reverse() : []),
    [snapshot.jobs, agent, threadId],
  );
  const { displayTurns, supersededIdsByTurn } = useMemo(() => {
    const out = [];
    const merged = new Map();
    let pendingIds = [];
    for (let i = 0; i < turns.length; i += 1) {
      const curr = turns[i];
      const next = turns[i + 1];
      const supersededDuplicate = Boolean(
        next &&
        ['interrupted', 'failed', 'canceled'].includes(curr.state) &&
        !String(curr.output || '').trim() &&
        String(curr.prompt || '').trim() &&
        String(curr.prompt || '').trim() === String(next.prompt || '').trim(),
      );
      if (supersededDuplicate) {
        pendingIds.push(curr.id);
        continue;
      }
      if (pendingIds.length) {
        merged.set(curr.id, pendingIds);
        pendingIds = [];
      }
      out.push(curr);
    }
    return { displayTurns: out, supersededIdsByTurn: merged };
  }, [turns]);
  const job = turns.at(-1);
  const latestTurnSessionId = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const candidate = turns[i]?.sessionId || turns[i]?.resumeSessionId;
      if (candidate) return candidate;
    }
    return '';
  }, [turns]);
  const importedId = turns[0]?.importedFrom || (!job && view.taskId);
  const native = snapshot.nativeChats.find(item => item.id === importedId && item.agent === agent);
  const sessionModelScope = threadId || native?.id || '';
  const modelPreferenceKey = sessionModelScope
    ? `session-model/${agent}:${sessionModelScope}`
    : `composer-model/${agent}`;
  const selectedModel = useWorkbench(state => state.byContext[modelPreferenceKey]);
  const savedAgentModel = snapshot.preferences.composerModels?.[agent];
  const savedSessionModel = sessionModelScope
    ? (selectedModel ?? snapshot.preferences.sessionModels?.[`${agent}:${sessionModelScope}`])
    : null;
  const savedModel = sessionModelScope
    ? (savedSessionModel ?? (job?.modelId ? { modelId: job.modelId, effort: job.effort || '', serviceTier: job.serviceTier } : null) ?? savedAgentModel)
    : (selectedModel ?? savedAgentModel);
  const activeContextSessionId = latestTurnSessionId || native?.sessionId || native?.id || job?.id || '';
  const predictionKey = job && job.state === 'done' && String(job.output || '').trim()
    ? `${job.id}:${job.updated || ''}`
    : '';
  const predictEnabled = snapshot.preferences?.autoPredictPrompt !== false;
  useEffect(() => {
    if (!predictEnabled || !predictionKey || !job?.id) return undefined;
    if (dismissedPredictionKey === predictionKey || predictedPrompt.key === predictionKey) return undefined;
    if (typeof api.predictNextPrompt !== 'function') return undefined;
    let canceled = false;
    const timer = setTimeout(() => {
      void api.predictNextPrompt({ jobId: job.id })
        .then(res => {
          if (canceled) return;
          const text = typeof res?.text === 'string' ? res.text.trim() : '';
          setPredictedPrompt({ key: predictionKey, text });
        })
        .catch(() => {
          if (!canceled) setPredictedPrompt({ key: predictionKey, text: '' });
        });
    }, 650);
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [predictEnabled, predictionKey, job?.id, dismissedPredictionKey, predictedPrompt.key]);
  const { blocks, error: timelineError } = useTimeline(threadId);
  const blocksByTurn = useMemo(() => Map.groupBy(blocks, block => block.turnId), [blocks]);
  const localChanges = useMemo(
    () => turns.map(turn => ({ id: turn.id, files: turnFiles(blocksByTurn.get(turn.id) || []) })),
    [turns, blocksByTurn],
  );
  const nativeTurns = nativeDiffs.id === native?.id ? nativeDiffs.turns : [];
  const changeTurns = [...nativeTurns, ...localChanges];
  const changeCount = changeTurns.reduce((count, turn) => count + turn.files.length, 0);
  const [isNarrow, setIsNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth <= 768);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(max-width: 768px)');
    const sync = () => setIsNarrow(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);
  const changesOpen = view.changesOpen ?? (!isNarrow && localChanges.some(turn => turn.files.length > 0));
  useEffect(() => {
    if (!native || agent !== 'codex') return;
    let canceled = false;
    setNativeDiffs({ id: native.id, turns: [], loading: true });
    api.readNativeCodexChanges(native.id).then(items => {
      if (!canceled) setNativeDiffs({ id: native.id, turns: items, loading: false });
    }).catch(() => { if (!canceled) setNativeDiffs({ id: native.id, turns: [], loading: false }); });
    return () => { canceled = true; };
  }, [native?.id, agent]);
  const turnsReadKey = turns.map(t => `${t.id}:${t.state}:${t.updated || ''}`).join('|');
  useEffect(() => {
    const syncRead = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const currentRead = recalled('read');
      const updates = {};
      for (const turn of turns) {
        if (turn?.id && turn.updated && FINISHED_BADGE_STATES.has(turn.state) && currentRead[turn.id] !== turn.updated) {
          try { localStorage.setItem('read/' + turn.id, turn.updated); } catch {}
          updates[turn.id] = turn.updated;
        }
      }
      if (Object.keys(updates).length) remember('read', updates);
      if (job?.updated && (FINISHED_BADGE_STATES.has(job.state) || PENDING_ACTION_STATES.has(job.state))) {
        if (currentRead[job.id] !== job.updated || snapshot.preferences.readMarkers?.[job.id] !== job.updated) {
          markJobRead(job.id, job.updated, snapshot.preferences.readMarkers);
        }
      }
    };
    syncRead();
    document.addEventListener('visibilitychange', syncRead);
    window.addEventListener('focus', syncRead);
    return () => {
      document.removeEventListener('visibilitychange', syncRead);
      window.removeEventListener('focus', syncRead);
    };
  }, [turnsReadKey, job?.id, job?.updated, job?.state, snapshot.preferences.readMarkers]);
  useEffect(() => {
    setHandoffTarget(null);
    setHandoffWrite(false);
    setHandoffTitle('');
    setHandoffFollowUp(false);
    setDismissedChoiceKey('');
    setDismissedSelfDelegation('');
  }, [agent, view.taskId, view.workspaceId]);
  useEffect(() => () => { resizerCleanup.current?.(); }, []);

  const sendingBlocked = turns.some(item => canCancel.includes(item.state));
  const boundWorkspaceId = job?.workspaceId || native?.workspaceId;
  const needsImportedWorkspace = native && !job && !native.workspaceId;
  const workspaceId = boundWorkspaceId || (needsImportedWorkspace ? view.importWorkspaceId : view.workspaceId);
  const scrollKey = 'scroll/' + agent + '/' + (native?.id || threadId || workspaceId);
  const pinningBottom = useRef(false);
  const lastPinnedTop = useRef(0);
  const suppressAutoScrollUntil = useRef(0);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [sideQuote, setSideQuote] = useState(null);
  const [composerQuotes, setComposerQuotes] = useState({});
  const [nativeOutlineTurns, setNativeOutlineTurns] = useState([]);
  const bookmarkKey = `triodock:bookmarks:${agent}:${threadId || native?.id || 'draft'}`;
  const [bookmarkedIds, setBookmarkedIds] = useState(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(bookmarkKey) || '[]');
      return new Set(Array.isArray(raw) ? raw : []);
    } catch { return new Set(); }
  });
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(bookmarkKey) || '[]');
      setBookmarkedIds(new Set(Array.isArray(raw) ? raw : []));
    } catch { setBookmarkedIds(new Set()); }
  }, [bookmarkKey]);
  const toggleBookmark = useCallback(turnId => {
    setBookmarkedIds(prev => {
      const next = new Set(prev);
      if (next.has(turnId)) next.delete(turnId);
      else next.add(turnId);
      try { localStorage.setItem(bookmarkKey, JSON.stringify([...next])); } catch {}
      return next;
    });
  }, [bookmarkKey]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);
  const pinToBottom = useCallback(() => {
    const node = scrollBody.current;
    if (!node) return;
    pinningBottom.current = true;
    node.scrollTop = node.scrollHeight;
    lastPinnedTop.current = node.scrollTop;
    setShowJumpBottom(false);
    requestAnimationFrame(() => {
      pinningBottom.current = false;
    });
  }, []);
  // Keep clicked <details><summary> pinned under cursor so expanding unfolds DOWNWARD
  // instead of ResizeObserver / overflow-anchor shoving the header up off-screen.
  const handleAccordionClickCapture = useCallback(event => {
    const summary = event.target?.closest?.('details > summary');
    if (!summary) return;
    const details = summary.parentElement;
    const scroller = scrollBody.current;
    if (!details || !scroller || !scroller.contains(details)) return;
    const wasOpen = details.open;
    const beforeTop = summary.getBoundingClientRect().top;
    const beforeScrollTop = scroller.scrollTop;
    followBottom.current = false;
    suppressAutoScrollUntil.current = Date.now() + 800;
    requestAnimationFrame(() => {
      const afterTop = summary.getBoundingClientRect().top;
      const drift = afterTop - beforeTop;
      if (Math.abs(drift) > 0.5) {
        scroller.scrollTop = Math.max(0, beforeScrollTop + drift);
      }
      const atBottom = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 80;
      if (wasOpen && atBottom) {
        followBottom.current = true;
        setShowJumpBottom(false);
      } else {
        setShowJumpBottom(!atBottom);
      }
    });
  }, []);
  const handleNativeScrollMode = useCallback(mode => {
    if (mode === 'prepend') {
      followBottom.current = false;
      setShowJumpBottom(true);
    } else {
      followBottom.current = true;
      setShowJumpBottom(false);
    }
  }, []);
  useEffect(() => {
    const onEscStop = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('dialog[open], .quick-switcher-backdrop, .composer-popover, .slash-menu, .mention-menu')) return;
      if (job && inProgress.includes(job.state) && job.state !== 'stopping') {
        event.preventDefault();
        void perform(() => api.cancel(job.id));
      }
    };
    window.addEventListener('keydown', onEscStop);
    return () => window.removeEventListener('keydown', onEscStop);
  }, [job, perform]);
  useLayoutEffect(() => {
    const node = scrollBody.current;
    if (!node) return;
    followBottom.current = true;
    pinToBottom();
  }, [scrollKey, pinToBottom]);
  const hasChatView = Boolean(turns[0]?.title || native);
  useEffect(() => {
    const node = scrollBody.current;
    if (!node) return;
    const content = node.firstElementChild;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (followBottom.current && Date.now() >= suppressAutoScrollUntil.current) pinToBottom();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [scrollKey, hasChatView, pinToBottom]);
  useEffect(() => {
    const node = scrollBody.current;
    if (!node) return;
    if (sentTurn.current && sentTurn.current === job?.id) {
      sentTurn.current = null;
      followBottom.current = true;
      suppressAutoScrollUntil.current = 0;
    }
    if (followBottom.current && Date.now() >= suppressAutoScrollUntil.current) pinToBottom();
  }, [job?.id, job?.output, job?.state, blocks.length, pinToBottom]);
  const activeWorkspace = snapshot.workspaces.find(item => item.id === workspaceId);
  const mention = /^@(claude|antigravity|codex|opencode|codebuddy|deepseek)\s+([\s\S]+)$/i.exec(view.prompt.trim());
  const mentionTarget = mention?.[1].toLowerCase();
  const target = handoffTarget || (mentionTarget && mentionTarget !== agent ? mentionTarget : null);
  const handoff = Boolean(target && target !== agent);
  const claudeDesktopAvailable = agent === 'claude' && Boolean(connection.desktop);
  const desktopTransfer = claudeDesktopAvailable && !connection.automatic && !handoff;
  const selfDelegation = useMemo(() => (
    !handoff && !desktopTransfer ? detectSelfDelegation(view.prompt, agent) : null
  ), [view.prompt, agent, handoff, desktopTransfer]);
  const selfDelegationActive = Boolean(selfDelegation && dismissedSelfDelegation !== view.prompt.trim());
  const desktopAutoSend = desktopTransfer && connection.desktopAutomation && native?.source !== 'claude-desktop';
  const attachments = view.attachments || [];
  const rawModelId = savedModel?.modelId ?? '';
  const rawEffort = savedModel?.effort ?? '';
  const serviceTier = savedModel?.serviceTier === 'fast' ? 'fast' : 'default';
  const catalog = snapshot.modelCatalogs?.[agent];
  const directCatalogModel = catalog?.models?.find(model => rawModelId ? model.id === rawModelId : model.isDefault);
  const variantCatalogModel = !directCatalogModel && rawModelId
    ? catalog?.models?.find(model => model.variantIds && Object.values(model.variantIds).includes(rawModelId))
    : null;
  const catalogModel = directCatalogModel || variantCatalogModel;
  const normalizedVariantEffort = variantCatalogModel
    ? Object.entries(variantCatalogModel.variantIds).find(([, vid]) => vid === rawModelId)?.[0] || ''
    : '';
  const modelId = variantCatalogModel ? variantCatalogModel.id : rawModelId;
  const effort = rawEffort || normalizedVariantEffort;
  const supportedEffort = agent === 'claude'
    ? ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)
    : (!catalog?.models || catalogModel?.efforts?.includes(effort));
  const previousWrite = job ? Boolean(job.write) : undefined;
  const write = view.write ?? previousWrite ?? savedPermission?.write ?? false;
  const previousReview = job?.review ?? job?.policy?.review;
  const review = write
    ? (view.review ?? (job?.write ? previousReview : undefined) ?? savedPermission?.review ?? 'request-review')
    : 'request-review';
  const followUp = view.followUp ?? savedPermission?.followUp ?? false;
  const useKnowledge = view.useKnowledge ?? savedPermission?.useKnowledge ?? false;
  const composerView = { ...view, modelId, effort, serviceTier, write, review, followUp, useKnowledge };
  const effectiveEffort = supportedEffort && effort ? effort : (catalogModel?.defaultEffort || '');
  const resolvedVariantId = catalogModel?.variantIds
    ? (catalogModel.variantIds[effectiveEffort] || catalogModel.variantIds[catalogModel.defaultEffort] || modelId)
    : null;
  const settings = resolvedVariantId
    ? { modelId: resolvedVariantId, effort: undefined, write, review: write ? review : 'request-review', followUp: write ? followUp : false }
    : { modelId: modelId || undefined, effort: supportedEffort && effort ? effort : undefined,
        ...(agent === 'codex' ? { serviceTier } : {}),
        write, review: write ? review : 'request-review', followUp: write ? followUp : false };
  const retryWithNewPermission = job?.prompt && (Boolean(job.write) !== write || (write && (previousReview ?? 'request-review') !== review));
  const canResend = Boolean((activeWorkspace || desktopTransfer) && !sendingBlocked && !saving
    && (connection.automatic || desktopTransfer)
    && (agent !== 'codex' || !followUp || !write || snapshot.connections.antigravity?.automatic));
  const canContinueFailed = Boolean(job && ['failed', 'interrupted'].includes(job.state) && job.sessionId
    && connection.automatic && !sendingBlocked
    && (agent !== 'codex' || !followUp || !write || snapshot.connections.antigravity?.automatic));
  const draftKey = `${agent}:${threadId || native?.id || workspaceId || 'new'}`;
  const pendingQuote = composerQuotes[draftKey] || '';
  const clearPendingQuote = useCallback(() => {
    setComposerQuotes(prev => {
      if (!prev[draftKey]) return prev;
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
  }, [draftKey]);
  const canSend = Boolean((activeWorkspace || desktopTransfer) && !sendingBlocked && (view.prompt.trim() || attachments.length || pendingQuote)
    && (handoff ? snapshot.connections[target]?.automatic : connection.automatic || desktopTransfer)
    && (handoff
      ? (target !== 'codex' || !handoffFollowUp || snapshot.connections.antigravity?.automatic)
      : (agent !== 'codex' || !followUp || !write || snapshot.connections.antigravity?.automatic)));

  function saveModel(patch) {
    const selection = { modelId, effort, ...(agent === 'codex' ? { serviceTier } : {}), ...patch };
    // Persist per conversation when inside an existing thread; only new unsaved drafts update the agent default.
    remember(modelPreferenceKey, selection);
    if (sessionModelScope) {
      void perform(() => api.preferences({ sessionModel: { agent, sessionId: sessionModelScope, ...selection } }));
    } else {
      void perform(() => api.preferences({ composerModel: { agent, ...selection } }));
    }
  }

  function savePermission(patch) {
    void api.preferences({ composerPermission: { agent, ...patch } }).catch(() => {});
  }

  async function submit(event, overridePrompt, submitOpts = {}) {
    event?.preventDefault?.();
    const isOverride = typeof overridePrompt === 'string' && overridePrompt.trim().length > 0;
    const includeAttachments = submitOpts.includeAttachments ?? !isOverride;
    const clearComposer = submitOpts.clearComposer ?? !isOverride;
    const allowHandoff = submitOpts.allowHandoff ?? !isOverride;
    if (!isOverride && selfDelegationActive) {
      ruiToast.warning(`当前已在 ${providers[agent]} 会话中，不能指派给自己；请点击输入框上方「由 ${providers[agent]} 直接执行」或「改派给其他引擎」。`);
      return false;
    }
    if (isOverride && !submitOpts.skipSelfDelegation && detectSelfDelegation(overridePrompt, agent)) {
      ruiToast.warning(`待发送内容包含指派给自身（${providers[agent]}）的指令，已拦截，请修改后再发送。`);
      return false;
    }
    const overrideMention = isOverride
      ? /^@(claude|antigravity|codex|opencode|codebuddy|deepseek)\s+([\s\S]+)$/i.exec(overridePrompt.trim())
      : null;
    const overrideMentionTarget = overrideMention?.[1].toLowerCase();
    const effectiveTarget = isOverride
      ? (overrideMentionTarget && overrideMentionTarget !== agent ? overrideMentionTarget : (allowHandoff ? handoffTarget : null))
      : target;
    const effectiveHandoff = Boolean(effectiveTarget && effectiveTarget !== agent);
    const codexFollowUpReady = agent !== 'codex' || !followUp || !write || snapshot.connections.antigravity?.automatic;
    const handoffFollowUpReady = effectiveTarget !== 'codex' || !handoffFollowUp || snapshot.connections.antigravity?.automatic;
    const canSubmitNow = isOverride
      ? Boolean((activeWorkspace || desktopTransfer) && !sendingBlocked
          && (effectiveHandoff ? snapshot.connections[effectiveTarget]?.automatic && handoffFollowUpReady : (connection.automatic || desktopTransfer) && codexFollowUpReady))
      : canSend;
    if (!canSubmitNow || saving) return false;
    const viewScope = { workspaceId: view.workspaceId, taskId: view.taskId };
    const files = activeWorkspace?.knowledge || [];
    const rawMessage = isOverride
      ? (effectiveHandoff && overrideMention && overrideMentionTarget === effectiveTarget ? overrideMention[2] : overridePrompt.trim())
      : (effectiveHandoff && mention && mentionTarget === effectiveTarget) ? mention[2] : view.prompt.trim();
    const quotePrefix = (!isOverride && pendingQuote)
      ? pendingQuote.split('\n').slice(0, 24).map(line => (line ? `> ${line}` : '>')).join('\n')
      : '';
    const message = quotePrefix
      ? `${quotePrefix}\n\n${rawMessage || '请继续说明以上内容。'}`
      : rawMessage;
    const knowledge = agent === 'claude' && useKnowledge && files.length && !effectiveHandoff && !desktopTransfer
      ? '\n\n请参考当前工程中的文件：\n' + files.join('\n') : '';
    const attached = includeAttachments
      ? attachments.map(item => (
          item.kind === 'image' && item.path
            ? `\n\n[图片 ${item.name}]\n路径: ${item.path}\n[图片结束]`
            : '\n\n[附件 ' + item.name + ']\n' + item.text + '\n[附件结束]'
        )).join('')
      : '';
    const prompt = message + knowledge + attached;
    const title = (message.split(/\r?\n/)[0] || (includeAttachments ? attachments[0]?.name : '') || '新对话').slice(0, 100);
    setSaving(true);
    try {
      if (prompt.trim().length > 12000) {
        await perform(() => { throw new Error('消息和附件合计超过 12,000 字符，请缩短后再次发送'); });
        return;
      }
      if (desktopTransfer) {
        const messages = {
          submitted: '已在 Claude Desktop 发送',
          clicked: '已在 Claude Desktop 点击发送，请查看结果',
          unverified: '发送状态待确认，请在 Claude Desktop 查看结果',
          'review-required': 'Claude Desktop 要求审阅外部提示，请查看草稿后手动发送',
          prefilled: '草稿已带到 Claude Desktop，请在那里点发送',
          copied: '草稿已复制，请在 Claude Desktop 粘贴发送',
        };
        const result = await perform(() => api.prefillClaudeDesktop(prompt, native?.source === 'claude-desktop' ? native.id : undefined, desktopAutoSend),
          state => messages[state]);
        if (result === 'submitted' && clearComposer) {
          clearPendingQuote();
          change({ prompt: '', attachments: [] });
        }
        return;
      }
      if (effectiveHandoff) {
        const importedContext = attachContext && !job && native ? '\n\n导入对话：' + native.title + '\n' + (native.preview || '') : '';
        const opts = {
          title: handoffTitle.trim() || undefined,
          write: handoffWrite,
          followUp: effectiveTarget === 'codex' ? handoffFollowUp : false,
          attachContext,
        };
        const child = await perform(() => job
          ? api.handoff(job.id, effectiveTarget, prompt, crypto.randomUUID(), undefined, opts)
          : api.startHandoff({
              agent, target: effectiveTarget, workspaceId,
              instruction: (prompt + importedContext).slice(0, 12000),
              requestId: crypto.randomUUID(),
              title: opts.title, write: opts.write, followUp: opts.followUp,
            }), `已委派给 ${providers[effectiveTarget]}`);
        if (child) {
          setHandoffTarget(null);
          setHandoffTitle('');
          setHandoffWrite(false);
          setHandoffFollowUp(false);
          if (clearComposer) {
            saveDraft(draftKey, '');
            clearPendingQuote();
            change({ prompt: '', attachments: [], taskId: job ? viewScope.taskId : child.parentId, ...(!job ? { carrySidebar: true } : {}) }, viewScope);
          } else if (!job) {
            change({ taskId: child.parentId, carrySidebar: true }, viewScope);
          }
          return true;
        }
        return false;
      }
      const submitted = await perform(() => job
        ? api.continueAgent(job.id, prompt, settings)
        : native
          ? api.continueImported(native.id, { workspaceId, prompt, ...settings })
          : api.submit({ agent, workspaceId, title, prompt, ...settings }));
      if (submitted) {
        sentTurn.current = submitted.id;
        onOptimisticJob?.(submitted);
        if (clearComposer) {
          saveDraft(draftKey, '');
          clearPendingQuote();
          change({ prompt: '', attachments: [], terminalTab: false, ...(job ? {} : { taskId: submitted.id, workspaceId: submitted.workspaceId, carrySidebar: true }) }, viewScope);
          requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
        } else {
          change({ terminalTab: false, ...(job ? {} : { taskId: submitted.id, workspaceId: submitted.workspaceId, carrySidebar: true }) }, viewScope);
        }
        return true;
      }
      return false;
    } finally { setSaving(false); }
  }

  async function continueFailedTurn() {
    if (saving || !canContinueFailed || !job) return;
    setSaving(true);
    try {
      const next = await perform(() => api.continueAgent(job.id, '请从上次中断处继续完成剩余步骤', settings));
      if (next) {
        sentTurn.current = next.id;
        onOptimisticJob?.(next);
        change({ terminalTab: false });
      }
    } finally { setSaving(false); }
  }

  async function retryTurn() {
    if (saving || !job) return;
    if (retryWithNewPermission && !connection.automatic) return;
    if (retryWithNewPermission && agent === 'codex' && followUp && write && !snapshot.connections.antigravity?.automatic) return;
    setSaving(true);
    try {
      const next = retryWithNewPermission
        ? await perform(() => api.continueAgent(job.id, job.prompt, settings))
        : await perform(() => api.retry(job.id));
      if (next) {
        sentTurn.current = next.id;
        onOptimisticJob?.(next);
        change({ terminalTab: false });
      }
    } finally { setSaving(false); }
  }

  const rawChatTitle = turns[0]?.title || native?.title;
  const activeConvKey = job ? conversationId(job) : native?.id;
  const chatTitle = (activeConvKey && snapshot.preferences?.conversationTitles?.[activeConvKey]) || rawChatTitle;
  const projectLabel = (activeWorkspace?.name || native?.workspaceName || mode) + (native ? ' · ' + sourceNames[native.source] : '');

  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const vpMax = typeof window !== 'undefined' ? Math.max(RIGHT_SIDEBAR_BOUNDS.minWidth, Math.round(window.innerWidth * 0.55)) : RIGHT_SIDEBAR_BOUNDS.maxWidth;
    const saved = snapshot.preferences.layout?.changesWidth;
    if (typeof saved === 'number' && saved >= RIGHT_SIDEBAR_BOUNDS.minWidth) {
      return clampSidebarWidth(saved, RIGHT_SIDEBAR_BOUNDS, vpMax);
    }
    try {
      const local = localStorage.getItem('triodock:sidebar-width');
      return local ? clampSidebarWidth(Number(local), RIGHT_SIDEBAR_BOUNDS, vpMax) : RIGHT_SIDEBAR_BOUNDS.defaultWidth;
    } catch {
      return RIGHT_SIDEBAR_BOUNDS.defaultWidth;
    }
  });
  const [changesCollapsing, setChangesCollapsing] = useState(false);

  const handleResetChangesWidth = useCallback(() => {
    setSidebarWidth(RIGHT_SIDEBAR_BOUNDS.defaultWidth);
    try { localStorage.setItem('triodock:sidebar-width', String(RIGHT_SIDEBAR_BOUNDS.defaultWidth)); } catch {}
    void api.preferences({ layout: { changesWidth: RIGHT_SIDEBAR_BOUNDS.defaultWidth } }).catch(() => {});
  }, []);

  const handleResizerPointerDown = useCallback((e) => {
    e.preventDefault();
    resizerCleanup.current?.();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const containerW = e.currentTarget?.closest?.('.conversation-content')?.getBoundingClientRect?.().width || window.innerWidth;
    let lastValidW = clampSidebarWidth(startW, RIGHT_SIDEBAR_BOUNDS);
    let latestW = lastValidW;
    let moved = false;
    let finished = false;
    document.body.classList.add('resizing');

    const cleanup = () => {
      if (finished) return;
      finished = true;
      document.body.classList.remove('resizing');
      setChangesCollapsing(false);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      resizerCleanup.current = null;
    };

    const onPointerMove = (ev) => {
      const delta = startX - ev.clientX;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      const viewportMax = Math.max(RIGHT_SIDEBAR_BOUNDS.minWidth, Math.min(Math.round(containerW - 320), RIGHT_SIDEBAR_BOUNDS.maxWidth));
      const res = resolveSidebarDrag(startW + delta, RIGHT_SIDEBAR_BOUNDS, viewportMax);
      if (res.shouldCollapse) {
        cleanup();
        setSidebarWidth(lastValidW);
        try { localStorage.setItem('triodock:sidebar-width', String(lastValidW)); } catch {}
        void api.preferences({ layout: { changesWidth: Math.round(lastValidW) } }).catch(() => {});
        change({ changesOpen: false });
        return;
      }
      setChangesCollapsing(res.collapsing);
      if (!res.collapsing) lastValidW = res.width;
      latestW = res.width;
      setSidebarWidth(res.width);
    };

    const onPointerUp = () => {
      cleanup();
      if (!moved) return;
      const finalW = latestW < RIGHT_SIDEBAR_BOUNDS.minWidth ? RIGHT_SIDEBAR_BOUNDS.minWidth : latestW;
      setSidebarWidth(finalW);
      try { localStorage.setItem('triodock:sidebar-width', String(finalW)); } catch {}
      void api.preferences({ layout: { changesWidth: Math.round(finalW) } }).catch(() => {});
    };

    resizerCleanup.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  }, [sidebarWidth, change]);

  useEffect(() => {
    const handleOpenPreview = (e) => {
      if (e.detail?.path) {
        change({
          changesOpen: true,
          rightSidebarTab: 'review',
          changeFile: undefined,
          changeMode: 'preview',
          changePreview: {
            path: e.detail.path,
            line: e.detail.line || null,
            content: e.detail.content,
            dataUrl: e.detail.dataUrl || '',
            virtual: Boolean(e.detail.virtual),
            nonce: Date.now(),
          },
        });
      }
    };
    window.addEventListener('triodock:open-preview', handleOpenPreview);
    return () => window.removeEventListener('triodock:open-preview', handleOpenPreview);
  }, [change]);

  useEffect(() => {
    const handleOpenBrowser = (e) => {
      if (e.detail?.focusOnly) {
        change({ changesOpen: true, rightSidebarTab: 'browser' });
        return;
      }
      if (!e.detail?.url) return;
      if (typeof window !== 'undefined' && window.__triodockLinkOpenMode === 'external') return;
      const ownerAgent = e.detail.agent || '';
      const ownerConv = e.detail.conversationId || e.detail.jobId || '';
      if (ownerAgent || ownerConv) {
        const matchesAgent = !ownerAgent || ownerAgent === agent;
        const matchesConv = !ownerConv || ownerConv === threadId || ownerConv === native?.id || ownerConv === job?.id;
        if (!matchesAgent || !matchesConv) {
          const targetKey = `${ownerAgent || agent}:${ownerConv || e.detail.workspaceId || 'new'}`;
          saveSessionBrowserUrl(targetKey, e.detail.url);
          return;
        }
      }
      change({
        changesOpen: true,
        rightSidebarTab: 'browser',
        browserUrl: e.detail.url,
        browserNonce: e.detail.nonce || Date.now(),
      });
    };
    window.addEventListener('triodock:open-browser', handleOpenBrowser);
    return () => window.removeEventListener('triodock:open-browser', handleOpenBrowser);
  }, [change, agent, threadId, native?.id, job?.id]);

  const showChanges = (turnId, filePath, mode = 'diff') => change({
    changesOpen: true,
    rightSidebarTab: 'review',
    changeTurn: turnId,
    changeFile: filePath,
    changeMode: mode,
    changeNonce: Date.now(),
    changePreview: null,
  });
  const copyResponse = useCallback(text => perform(() => api.copy(text), '结果已复制'), [perform]);
  const submitRef = useRef(null);
  submitRef.current = submit;
  const handleEditMessage = useCallback(text => {
    saveDraft(draftKey, text);
    change({ prompt: text });
    requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
  }, [draftKey, change]);
  const handleResendMessage = useCallback(text => {
    void submitRef.current?.(null, text);
  }, []);
  const insertIntoComposer = useCallback((snippet, { prefix = '', replace = false } = {}) => {
    const clean = String(snippet || '').trim();
    if (!clean && !prefix) return;
    const prev = replace ? '' : String(view.prompt || '').trimEnd();
    const body = prefix ? `${prefix}${clean}` : clean;
    const next = (prev ? `${prev}\n\n${body}` : body).slice(0, 12000);
    saveDraft(draftKey, next);
    change({ prompt: next });
    requestAnimationFrame(() => {
      const el = document.querySelector('.agent-composer textarea');
      if (el) {
        el.focus();
        try { el.setSelectionRange(next.length, next.length); } catch {}
      }
    });
  }, [draftKey, view.prompt, change]);
  const handleQuoteReply = useCallback(text => {
    const cleaned = String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, 2200);
    if (!cleaned) return;
    setComposerQuotes(prev => ({ ...prev, [draftKey]: cleaned }));
    requestAnimationFrame(() => {
      const el = document.querySelector('.agent-composer textarea');
      if (el) el.focus();
    });
  }, [draftKey]);
  const handleForkFromTurn = useCallback(turnIdx => {
    const slice = displayTurns.slice(0, turnIdx + 1).slice(-8);
    if (!slice.length) return;
    const body = slice.map((t, i) => {
      const u = String(t.prompt || '').trim().slice(0, 600);
      const a = String(t.output || '').trim().slice(0, 1200);
      return `### 轮次 ${turnIdx - slice.length + i + 2}\n**用户**：${u}\n\n**${providers[agent]}**：${a || '（无输出）'}`;
    }).join('\n\n');
    const header = `以下是从上一条对话分叉出的上下文摘要（保留原对话不变），请基于此继续我的新方向：\n\n${body}\n\n---\n\n`;
    const nextPrompt = header.slice(0, 10000);
    const nextWsId = workspaceId || view.workspaceId || '';
    const targetDraftKey = `${agent}:${nextWsId || 'new'}`;
    saveDraft(targetDraftKey, nextPrompt);
    change({ taskId: null, workspaceId: nextWsId, prompt: nextPrompt, changePreview: null });
    requestAnimationFrame(() => {
      const el = document.querySelector('.agent-composer textarea');
      if (el) {
        el.focus();
        try { el.setSelectionRange(nextPrompt.length, nextPrompt.length); } catch {}
      }
    });
  }, [displayTurns, agent, workspaceId, view.workspaceId, change]);
  const handleSideQuestion = useCallback(text => {
    const trimmed = String(text || '').trim().slice(0, 2200);
    if (!trimmed) return;
    setSideQuote({ text: trimmed, nonce: Date.now() });
    change({ changesOpen: true, rightSidebarTab: 'side' });
  }, [change]);
  const handleHandoffReply = useCallback((targetId, text) => {
    const trimmed = String(text || '').trim().slice(0, 2200);
    const quoted = trimmed
      ? trimmed.split(/\r?\n/).slice(0, 18).map(line => `> ${line}`).join('\n')
      : '';
    const next = `@${targetId} 请基于以下内容继续处理或复核：\n\n${quoted}\n\n`.slice(0, 12000);
    saveDraft(draftKey, next);
    change({ prompt: next });
    requestAnimationFrame(() => {
      const el = document.querySelector('.agent-composer textarea');
      if (el) {
        el.focus();
        try { el.setSelectionRange(next.length, next.length); } catch {}
      }
    });
  }, [draftKey, change]);
  const handoffTargets = useMemo(
    () => Object.entries(providers).filter(([id]) => id !== agent).map(([id, label]) => ({ id, label })),
    [agent],
  );
  useEffect(() => {
    const onInsert = e => {
      const text = e?.detail?.text;
      if (typeof text === 'string' && text.trim()) insertIntoComposer(text);
    };
    window.addEventListener('triodock:insert-composer', onInsert);
    return () => window.removeEventListener('triodock:insert-composer', onInsert);
  }, [insertIntoComposer]);
  const hasTranscript = Boolean(chatTitle || native);
  const lastAssistantText = job?.state === 'done' ? job.output : '';
  const choiceKey = job?.id && lastAssistantText ? `${job.id}:${lastAssistantText.length}` : '';
  const detectedChoice = useMemo(() => {
    if (!hasTranscript || sendingBlocked || handoff || desktopTransfer || !lastAssistantText) return null;
    return extractChoices(lastAssistantText);
  }, [hasTranscript, sendingBlocked, handoff, desktopTransfer, lastAssistantText]);
  const activeChoice = detectedChoice && dismissedChoiceKey !== choiceKey ? detectedChoice : null;
  const pickChoiceOption = option => {
    const draft = view.prompt.trim();
    const optionText = option.fullText || option.label;
    const composed = draft
      ? `选择 ${option.id}（${optionText}）\n\n${draft}`
      : `选择 ${option.id}（${optionText}）`;
    const readyToSend = Boolean((activeWorkspace || desktopTransfer) && !sendingBlocked && connection.automatic
      && (agent !== 'codex' || !followUp || !write || snapshot.connections.antigravity?.automatic));
    if (readyToSend) {
      void submit(null, composed, { includeAttachments: true, clearComposer: true, allowHandoff: false, skipSelfDelegation: true }).then(ok => {
        if (ok) setDismissedChoiceKey(choiceKey);
      });
    } else {
      change({ prompt: composed });
      requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
    }
  };
  const projectList = projectsFor(snapshot, agent);
  const selectNewChatProject = nextId => {
    const carry = {};
    if (view.prompt) {
      carry.prompt = view.prompt;
      const nextDraftKey = `${agent}:${nextId || 'new'}`;
      if (nextDraftKey !== draftKey) {
        saveDraft(draftKey, '');
        saveDraft(nextDraftKey, view.prompt);
      }
    }
    if (view.attachments?.length) carry.attachments = view.attachments;
    change({ workspaceId: nextId, taskId: null, ...carry });
    requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
  };
  const pickNewChatFolder = async () => {
    const created = await perform(() => api.pickWorkspace(agent));
    if (created?.id) selectNewChatProject(created.id);
  };
  const handleDropFiles = async event => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.length) return;
    await perform(async () => {
      const { items, errors: pickErrors } = await collectBrowserAttachments(
        files,
        payload => api.saveImageAttachment(payload),
      );
      const merged = mergeAttachments(attachments, items);
      if (merged.dropped.length && typeof api.removeAttachment === 'function') {
        for (const dropped of merged.dropped) {
          if (dropped?.kind === 'image' && dropped?.path) {
            void api.removeAttachment(dropped.path).catch(() => {});
          }
        }
      }
      if (merged.added.length) change({ attachments: merged.attachments });
      const allErrors = [...pickErrors, ...merged.errors];
      if (allErrors.length) {
        const msg = allErrors.length === 1
          ? allErrors[0]
          : `部分附件未添加（${allErrors.length} 项）：${allErrors.slice(0, 2).join('；')}${allErrors.length > 2 ? '…' : ''}`;
        if (merged.added.length) ruiToast.warning(msg, 5500);
        else throw new Error(msg);
      }
    });
  };
  const queuedBehindOther = Boolean(
    job?.state === 'queued'
    && snapshot.jobs.some(other => (
      other.id !== job.id
      && other.agent === agent
      && ['running', 'approval', 'permission', 'stopping'].includes(other.state)
    )),
  );
  const statusPillLabel = job?.state === 'stopping' ? '正在停止…'
    : (job?.state === 'queued' && queuedBehindOther) ? '排队等待执行…'
    : job?.state === 'approval' ? '等待你的审批…'
    : job?.state === 'permission' ? '等待写入授权…'
    : '';
  const sessionCredits = useMemo(() => {
    if (agent !== 'codebuddy') return null;
    for (let i = turns.length - 1; i >= 0; i--) {
      const sc = turns[i]?.cost?.sessionCredits;
      if (typeof sc === 'number' && Number.isFinite(sc)) return Math.round(sc * 10000) / 10000;
    }
    return null;
  }, [agent, turns]);
  const [nativeTelemetry, setNativeTelemetry] = useState(null);
  useEffect(() => { setNativeTelemetry(null); }, [native?.id]);
  const waitingFirstToken = Boolean(
    job && ['running', 'approval', 'stopping'].includes(job.state)
    && !Number.isFinite(job?.telemetry?.ttftMs),
  );
  const [liveNow, setLiveNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waitingFirstToken) return;
    setLiveNow(Date.now());
    const timer = setInterval(() => setLiveNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waitingFirstToken, job?.id]);
  const composerTelemetry = useMemo(
    () => computeSessionTelemetry({ agent, turns, nativeTelemetry, nowMs: liveNow }),
    [agent, turns, nativeTelemetry, liveNow],
  );
  const sessionUsage = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    let totalCache = 0;
    let totalPrompt = 0;
    let totalCostUsd = 0;
    let hasTokens = false;
    let hasCostUsd = false;
    for (const turn of turns) {
      const c = turn?.cost;
      if (!c) continue;
      if (Number.isFinite(c.inputTokens)) { totalIn += c.inputTokens; hasTokens = true; }
      if (Number.isFinite(c.outputTokens)) { totalOut += c.outputTokens; hasTokens = true; }
      if (Number.isFinite(c.cacheReadTokens)) totalCache += c.cacheReadTokens;
      const inc = typeof c.inputIncludesCache === 'boolean' ? c.inputIncludesCache : (agent === 'codebuddy' || agent === 'codex');
      const inT = Number.isFinite(c.inputTokens) ? c.inputTokens : 0;
      const cacheR = Number.isFinite(c.cacheReadTokens) ? c.cacheReadTokens : 0;
      const cacheW = Number.isFinite(c.cacheWriteTokens) ? c.cacheWriteTokens : 0;
      totalPrompt += inc ? Math.max(inT, cacheR) : (inT + cacheR + cacheW);
      if (typeof c.costUsd === 'number' && Number.isFinite(c.costUsd)) { totalCostUsd += c.costUsd; hasCostUsd = true; }
    }
    if (!hasTokens && !hasCostUsd) return null;
    const cacheHitPct = totalPrompt > 0 && totalCache > 0 ? Math.min(100, Math.round((totalCache / totalPrompt) * 100)) : null;
    return { totalIn, totalOut, totalCache, totalCostUsd, hasTokens, hasCostUsd, cacheHitPct };
  }, [turns, agent]);
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionState, setMentionState] = useState({ items: [], loading: false, index: 0 });
  const [mentionDismissed, setMentionDismissed] = useState(null);
  const queueSessionKey = threadId || native?.id || workspaceId || 'new';
  const queueKey = `${agent}:${queueSessionKey}`;
  const queuedPrompts = useMemo(
    () => (Array.isArray(snapshot.promptQueues) ? snapshot.promptQueues.filter(item => item.queueKey === queueKey) : []),
    [snapshot.promptQueues, queueKey],
  );
  const isPendingImmediate = sendingBlocked && queuedPrompts.some(item => item.urgent && item.status === 'pending');
  const queueFull = queuedPrompts.length >= 5;
  const prevDraftKeyRef = useRef(null);
  const MENTION_TRIGGER_RE = /(?:^|[^A-Za-z0-9._+-])(@([^\s@]*))$/;
  const mentionFileMatch = !handoff ? MENTION_TRIGGER_RE.exec(view.prompt || '') : null;
  const mentionFileQuery = mentionFileMatch ? mentionFileMatch[2] : null;
  const mentionIsStart = Boolean(mentionFileMatch && /^\s*@([^\s@]*)$/.test(view.prompt || ''));
  const mentionAgentItems = useMemo(() => {
    if (mentionFileQuery === null) return [];
    const q = mentionFileQuery.toLowerCase();
    return Object.entries(providers)
      .filter(([id, label]) => id !== agent && (!q || id.toLowerCase().includes(q) || label.toLowerCase().includes(q)))
      .map(([id, label]) => ({ kind: 'agent', id, label, name: `@${id}`, path: `@${id}`, isStart: mentionIsStart }));
  }, [mentionIsStart, mentionFileQuery, agent]);
  useEffect(() => {
    if (prevDraftKeyRef.current === draftKey) return;
    const isInitial = prevDraftKeyRef.current === null;
    prevDraftKeyRef.current = draftKey;
    const saved = loadDrafts()[draftKey] || '';
    if (isInitial) {
      if (!view.prompt && saved) change({ prompt: saved });
      return;
    }
    if ((view.prompt || '') !== saved) change({ prompt: saved });
  }, [draftKey]);
  useEffect(() => {
    if (mentionDismissed !== null && mentionFileQuery !== mentionDismissed) setMentionDismissed(null);
  }, [mentionFileQuery, mentionDismissed]);
  useEffect(() => {
    if (mentionFileQuery === null || mentionFileQuery === mentionDismissed || !activeWorkspace?.id || !api.listWorkspaceFiles) {
      setMentionState({ items: mentionAgentItems, loading: false, index: 0 });
      return;
    }
    let alive = true;
    setMentionState({ items: mentionAgentItems, loading: true, index: 0 });
    const timer = setTimeout(() => {
      Promise.resolve(api.listWorkspaceFiles(activeWorkspace.id, mentionFileQuery))
        .then(items => {
          if (alive) {
            const files = Array.isArray(items) ? items : [];
            setMentionState({ items: [...mentionAgentItems, ...files], loading: false, index: 0 });
          }
        })
        .catch(() => { if (alive) setMentionState({ items: mentionAgentItems, loading: false, index: 0 }); });
    }, 110);
    return () => { alive = false; clearTimeout(timer); };
  }, [mentionFileQuery, mentionDismissed, activeWorkspace?.id, mentionAgentItems]);
  const insertMentionFile = item => {
    const prompt = String(view.prompt || '');
    const m = MENTION_TRIGGER_RE.exec(prompt);
    if (!m) return;
    const prefixEnd = prompt.length - m[1].length;
    const next = item.kind === 'agent'
      ? `${prompt.slice(0, prefixEnd)}@${item.id} `
      : `${prompt.slice(0, prefixEnd)}@${item.path} `;
    saveDraft(draftKey, next);
    change({ prompt: next });
    setMentionState({ items: [], loading: false, index: 0 });
    requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
  };
  const cancelPendingImmediate = useCallback(async () => {
    const urgent = queuedPrompts.find(item => item.urgent);
    if (!urgent) return;
    await perform(() => api.promptQueue({ op: 'retry', id: urgent.id }));
  }, [queuedPrompts, perform]);
  const sendQueuedNow = async item => {
    if (!item?.id || saving) return;
    await perform(async () => {
      const res = await api.promptQueue({ op: 'send-now', id: item.id });
      if (res?.ok === false && res?.error) {
        ruiToast.error(res.error);
      }
    });
  };
  const retryQueuedItem = async item => {
    if (!item?.id || saving) return;
    await perform(async () => {
      const res = await api.promptQueue({ op: 'retry', id: item.id });
      if (res?.ok === false && res?.error) {
        ruiToast.error(res.error);
      }
    });
  };
  const editQueuedItem = async item => {
    if (!item?.id) return;
    const cur = String(view.prompt || '').trim();
    const merged = cur ? `${item.prompt}\n\n${cur}` : item.prompt;
    const nextAttachments = Array.isArray(item.attachments) && item.attachments.length
      ? [...attachments, ...item.attachments].slice(0, 8)
      : attachments;
    const removed = await perform(() => api.promptQueue({ op: 'remove', id: item.id }));
    if (!removed) return;
    saveDraft(draftKey, merged);
    change({ prompt: merged, attachments: nextAttachments });
    requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
  };
  useEffect(() => {
    const focusTurnId = view.focusTurnId;
    const focusTurnIndex = view.focusTurnIndex;
    const focusNonce = view.focusNonce;
    if (!focusNonce || (!focusTurnId && !Number.isInteger(focusTurnIndex))) return undefined;
    let alive = true;
    let attempts = 0;
    let highlightTimer;
    let retryTimer;
    const tryScroll = () => {
      if (!alive) return;
      const root = scrollBody.current;
      let el = null;
      if (root && focusTurnId) {
        el = root.querySelector(`[data-turn-id="${String(focusTurnId).replace(/"/g, '\\"')}"]`);
      } else if (root && Number.isInteger(focusTurnIndex) && focusTurnIndex >= 0) {
        const list = root.querySelectorAll('.chat-turn');
        el = list[focusTurnIndex] || null;
      }
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('is-search-hit');
        highlightTimer = setTimeout(() => { el.classList.remove('is-search-hit'); }, 2200);
        return;
      }
      if (++attempts < 18) retryTimer = setTimeout(tryScroll, 120);
    };
    requestAnimationFrame(tryScroll);
    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (highlightTimer) clearTimeout(highlightTimer);
    };
  }, [view.focusNonce, view.focusTurnId, view.focusTurnIndex]);
  const slashMatch = /^\/([^\s]*)$/.exec(view.prompt || '');
  const runningNow = Boolean(job && inProgress.includes(job.state) && job.state !== 'stopping');
  const lastReplyText = useMemo(() => {
    const source = turns.length ? turns : nativeOutlineTurns;
    for (let i = source.length - 1; i >= 0; i--) if (source[i]?.output) return source[i].output;
    return '';
  }, [turns, nativeOutlineTurns]);
  useEffect(() => {
    setFindOpen(false);
  }, [scrollKey]);
  useEffect(() => {
    const onFindShortcut = event => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
      if (!hasTranscript || document.querySelector('dialog[open], .quick-switcher-backdrop')) return;
      event.preventDefault();
      setFindOpen(true);
    };
    window.addEventListener('keydown', onFindShortcut);
    return () => window.removeEventListener('keydown', onFindShortcut);
  }, [hasTranscript]);
  const draftBudget = useMemo(() => {
    const promptText = view.prompt || '';
    const promptChars = promptText.length;
    const attachmentText = attachments.map(item => String(item.text || '')).join('\n');
    const attachmentChars = attachmentText.length;
    const chars = promptChars + attachmentChars;
    const tokens = chars > 0 ? estimateTokenCount(promptText) + (attachmentChars > 0 ? estimateTokenCount(attachmentText) : 0) : 0;
    return { chars, promptChars, attachmentChars, tokens, limit: 12000 };
  }, [view.prompt, attachments]);
  const slashItems = useMemo(() => {
    if (!slashMatch) return [];
    return filterSlashCommands(slashMatch[1], {
      agent,
      running: runningNow,
      canContinue: canContinueFailed,
      hasReply: Boolean(lastReplyText),
      hasTurns: hasTranscript,
    });
  }, [slashMatch?.[1], agent, runningNow, canContinueFailed, lastReplyText, hasTranscript]);
  useEffect(() => { setSlashIndex(0); }, [slashMatch?.[1]]);
  const buildMarkdownTranscript = useCallback(() => {
    const source = turns.length ? turns : nativeOutlineTurns;
    if (!source.length) return '';
    return source.map((t, i) => `## 第 ${i + 1} 轮 · 用户\n\n${t.prompt || ''}\n\n## ${providers[agent]}\n\n${t.output || t.error || ''}`).join('\n\n---\n\n');
  }, [turns, nativeOutlineTurns, agent]);
  const exportMarkdown = useCallback(() => {
    const md = buildMarkdownTranscript();
    if (!md) return;
    void perform(() => api.copy(md), '对话 Markdown 已复制');
  }, [buildMarkdownTranscript, perform]);
  const downloadMarkdown = useCallback(() => {
    const md = buildMarkdownTranscript();
    if (!md) return;
    const rawName = String(chatTitle || `${providers[agent]}-对话`).replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 60) || 'conversation';
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `${rawName}-${stamp}.md`;
    const blob = new Blob([`# ${chatTitle || providers[agent]}\n\n${md}\n`], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    void perform(async () => {}, `已导出 ${filename}`);
  }, [buildMarkdownTranscript, chatTitle, agent, perform]);
  useEffect(() => {
    const onOpenPrompts = () => setPromptTemplatesOpen(true);
    const onOpenProviders = () => { if (agent === 'deepseek') setDshProvidersOpen(true); };
    const onOpenClaudeProviders = () => { if (agent === 'claude') setClaudeProvidersOpen(true); };
    const onOpenCodexProviders = () => { if (agent === 'codex') setCodexProvidersOpen(true); };
    const onExportFile = () => downloadMarkdown();
    const onSideAskEvent = e => {
      const text = e?.detail?.text;
      if (typeof text === 'string' && text.trim()) handleSideQuestion(text);
    };
    const onCopyLatestShortcut = event => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || !event.shiftKey || event.altKey || event.key.toLowerCase() !== 'c') return;
      if (!lastReplyText) return;
      const sel = window.getSelection?.()?.toString();
      if (sel && sel.trim()) return;
      if (document.querySelector('dialog[open], .quick-switcher-backdrop, .dsh-modal-backdrop, .pt-modal-backdrop')) return;
      event.preventDefault();
      void perform(() => api.copy(lastReplyText), '已复制最新助手回复');
    };
    window.addEventListener('triodock:open-prompts', onOpenPrompts);
    window.addEventListener('triodock:open-dsh-providers', onOpenProviders);
    window.addEventListener('triodock:open-claude-providers', onOpenClaudeProviders);
    window.addEventListener('triodock:open-codex-providers', onOpenCodexProviders);
    window.addEventListener('triodock:export-md-file', onExportFile);
    window.addEventListener('triodock:side-question', onSideAskEvent);
    window.addEventListener('keydown', onCopyLatestShortcut);
    return () => {
      window.removeEventListener('triodock:open-prompts', onOpenPrompts);
      window.removeEventListener('triodock:open-dsh-providers', onOpenProviders);
      window.removeEventListener('triodock:open-claude-providers', onOpenClaudeProviders);
      window.removeEventListener('triodock:open-codex-providers', onOpenCodexProviders);
      window.removeEventListener('triodock:export-md-file', onExportFile);
      window.removeEventListener('triodock:side-question', onSideAskEvent);
      window.removeEventListener('keydown', onCopyLatestShortcut);
    };
  }, [agent, downloadMarkdown, handleSideQuestion, lastReplyText, perform]);
  const runSlashCommand = cmd => {
    if (cmd.isTemplate && cmd.prompt) {
      let selection = '';
      try { selection = window.getSelection?.()?.toString().trim() || ''; } catch {}
      const expanded = expandPromptTemplate(cmd.prompt, { workspace: activeWorkspace?.name, agent: providers[agent], selection });
      saveDraft(draftKey, expanded);
      change({ prompt: expanded });
      requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
      return;
    }
    saveDraft(draftKey, '');
    change({ prompt: '' });
    if (cmd.name === 'new') {
      change({ taskId: null });
      requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
    } else if (cmd.name === 'continue' && canContinueFailed) {
      void continueFailedTurn();
    } else if (cmd.name === 'stop' && job) {
      void perform(() => api.cancel(job.id));
    } else if (cmd.name === 'prompts') {
      setPromptTemplatesOpen(true);
    } else if (cmd.name === 'review') {
      const opening = !(changesOpen && (view.rightSidebarTab || 'review') === 'review');
      change({
        changesOpen: opening,
        rightSidebarTab: 'review',
        ...(opening ? { changeTurn: undefined, changeFile: undefined, changePreview: null } : {}),
      });
    } else if (cmd.name === 'files') {
      change({ changesOpen: true, rightSidebarTab: 'directory' });
    } else if (cmd.name === 'side') {
      change({ changesOpen: true, rightSidebarTab: 'side' });
    } else if (cmd.name === 'find' && hasTranscript) {
      setFindOpen(true);
    } else if (cmd.name === 'copy' && lastReplyText) {
      void perform(() => api.copy(lastReplyText), '结果已复制');
    } else if (cmd.name === 'export') {
      exportMarkdown();
    } else if (cmd.name === 'download') {
      downloadMarkdown();
    } else if (cmd.name === 'model') {
      requestAnimationFrame(() => document.querySelector('.agent-composer .model-trigger')?.click());
    } else if (cmd.name === 'perm') {
      requestAnimationFrame(() => document.querySelector('.agent-composer .permission-trigger')?.click());
    } else if (cmd.name === 'providers' && agent === 'deepseek') {
      setDshProvidersOpen(true);
    } else if (cmd.name === 'handoff') {
      saveDraft(draftKey, '@');
      change({ prompt: '@' });
      requestAnimationFrame(() => {
        const el = document.querySelector('.agent-composer textarea');
        if (el) {
          el.focus();
          try { el.setSelectionRange(1, 1); } catch {}
        }
      });
    } else if (cmd.name === 'balance') {
      void refreshBalance?.(agent);
    } else if (cmd.name === 'theme') {
      onToggleTheme?.();
    } else if (cmd.name === 'board') {
      onNav?.('board');
    } else if (cmd.name === 'settings') {
      openSettings?.();
    }
  };
  const composerElement = (
    <>
      {!connection.automatic && !desktopTransfer && !handoff && <div className="agent-setup" role="status">
        <span>{setup}</span>
        <div className="actions">
          {(agent === 'codex' || agent === 'claude') && connection.cli && (
            <Button onClick={() => agent === 'codex' ? setCodexProvidersOpen(true) : setClaudeProvidersOpen(true)}>切换供应商</Button>
          )}
          <Button icon={Settings2} onClick={openSettings}>打开设置</Button>
        </div>
      </div>}
      <form className={'agent-composer' + (draggingFiles ? ' is-dragging-files' : '')} onSubmit={submit}
        onDragEnter={event => {
          if (!event.dataTransfer?.types?.includes('Files')) return;
          event.preventDefault();
          dragDepthRef.current += 1;
          setDraggingFiles(true);
        }}
        onDragOver={event => {
          if (!event.dataTransfer?.types?.includes('Files')) return;
          event.preventDefault();
        }}
        onDragLeave={() => {
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDraggingFiles(false);
        }}
        onDrop={handleDropFiles}>
        {draggingFiles && <div className="composer-drop-overlay" aria-hidden="true">松开以添加文本附件</div>}
        {slashMatch && slashItems.length > 0 && (
          <SlashMenu
            items={slashItems}
            activeIndex={Math.min(slashIndex, slashItems.length - 1)}
            onHover={setSlashIndex}
            onSelect={runSlashCommand}
          />
        )}
        {!slashMatch && mentionFileQuery !== null && mentionFileQuery !== mentionDismissed && (mentionState.loading || mentionState.items.length > 0 || mentionFileQuery.length > 0) && (
          <MentionMenu
            items={mentionState.items}
            loading={mentionState.loading}
            query={mentionFileQuery}
            activeIndex={Math.min(mentionState.index, Math.max(0, mentionState.items.length - 1))}
            onHover={idx => setMentionState(prev => ({ ...prev, index: idx }))}
            onSelect={insertMentionFile}
          />
        )}
        {(queuedPrompts.length > 0 || isPendingImmediate) && (
          <div className="prompt-queue" aria-label="待发送队列">
            <span className={`prompt-queue-label${queueFull ? ' is-full' : ''}`}>
              {isPendingImmediate ? '正在中断并立即发送…' : `待发送 (${queuedPrompts.length}/5)${queueFull ? ' · 已满' : ''}`}
            </span>
            <div className="prompt-queue-items">
              {queuedPrompts.map((item, idx) => {
                const isPaused = item.status === 'paused';
                const attCount = Array.isArray(item.attachments) ? item.attachments.length : 0;
                const attNames = attCount ? item.attachments.map(att => att.name).join('、') : '';
                const chipTitle = [item.prompt, attCount ? `附件：${attNames}` : '', isPaused && item.error ? `已暂停：${item.error}` : ''].filter(Boolean).join('\n');
                return (
                <span key={item.id} className={`prompt-queue-chip${isPaused ? ' is-paused' : ''}`} title={chipTitle}>
                  {isPaused && <AlertTriangle size={11} aria-hidden="true" style={{ flexShrink: 0, color: 'var(--red, #dc2626)' }} />}
                  <span className="prompt-queue-text">{item.prompt || (attCount ? `[${attCount} 个附件]` : '')}</span>
                  {attCount > 0 && (
                    <span className="prompt-queue-meta" title={`保留 ${attCount} 个附件：${attNames}`}>
                      <Paperclip size={10} aria-hidden="true" style={{ verticalAlign: '-1px', marginRight: 2 }} />{attCount}
                    </span>
                  )}
                  {isPaused && (
                    <span className="prompt-queue-meta">{item.error ? '失败暂停' : '已暂停'}</span>
                  )}
                  <span className="prompt-queue-actions">
                    {isPaused ? (
                      <button
                        type="button"
                        className="prompt-queue-send"
                        disabled={saving}
                        aria-label="重试发送"
                        title={item.error ? `重试发送（上次原因：${item.error}）` : '重试发送'}
                        onClick={() => void retryQueuedItem(item)}
                      >
                        <RotateCcw size={10} strokeWidth={2.4} aria-hidden="true" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="prompt-queue-send"
                        disabled={saving || isPendingImmediate}
                        aria-label={sendingBlocked ? '中断当前任务并立即发送' : '立即发送'}
                        title={sendingBlocked ? '中断当前任务并立即发送此消息' : '立即发送此消息'}
                        onClick={() => void sendQueuedNow(item)}
                      >
                        <ArrowUp size={11} strokeWidth={2.4} aria-hidden="true" />
                      </button>
                    )}
                    {idx > 0 && (
                      <button
                        type="button"
                        className="prompt-queue-icon-btn"
                        aria-label="上移优先级"
                        title="提前一位发送"
                        onClick={() => void perform(() => api.promptQueue({ op: 'move', id: item.id, direction: 'up' }))}
                      >
                        <ChevronUp size={12} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="prompt-queue-icon-btn"
                      aria-label="编辑并放回输入框"
                      title="放回输入框编辑（含附件）"
                      onClick={() => void editQueuedItem(item)}
                    >
                      <Pencil size={11} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="prompt-queue-remove"
                      aria-label="移出队列"
                      title="移出队列"
                      onClick={() => void perform(() => api.promptQueue({ op: 'remove', id: item.id }))}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                </span>
                );
              })}
            </div>
            {isPendingImmediate && (
              <button type="button" className="prompt-queue-clear" onClick={() => void cancelPendingImmediate()}>取消等待</button>
            )}
            {queuedPrompts.length > 1 && !isPendingImmediate && (
              <button type="button" className="prompt-queue-clear" onClick={() => void perform(() => api.promptQueue({ op: 'clear', queueKey }))}>清空</button>
            )}
          </div>
        )}
        {handoff && (
          <div className="composer-handoff-active" role="status" aria-live="polite">
            <Logo agent={target} size="small" />
            <span className="composer-handoff-summary">
              即将接力委派给 <strong>{providers[target]}</strong>
              <small> · {handoffWrite ? '隔离写' : '只读'}</small>
              {handoffTitle.trim() && <small title={handoffTitle.trim()}> · {handoffTitle.trim()}</small>}
            </span>
            <button
              type="button"
              className="composer-handoff-btn"
              onClick={() => change({ changesOpen: true, rightSidebarTab: 'handoff' })}
            >
              配置
            </button>
            <button
              type="button"
              className="composer-handoff-btn is-cancel"
              onClick={() => {
                setHandoffTarget(null);
                if (mention && mentionTarget !== agent) {
                  saveDraft(draftKey, mention[2]);
                  change({ prompt: mention[2] });
                }
              }}
            >
              取消
            </button>
          </div>
        )}
        {selfDelegationActive && (
          <div className="self-delegation-banner" role="alert">
            <div className="self-delegation-head">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>当前已在 <strong>{providers[agent]}</strong> 会话中，无法将任务指派给自己</span>
              <button
                type="button"
                className="self-delegation-ignore"
                onClick={() => setDismissedSelfDelegation(view.prompt.trim())}
              >
                仍原样发送
              </button>
            </div>
            <div className="self-delegation-actions">
              <button
                type="button"
                className="self-delegation-direct"
                title={selfDelegation.strippedPrompt && selfDelegation.strippedPrompt !== view.prompt.trim()
                  ? `去掉自指派前缀，由 ${providers[agent]} 直接执行`
                  : `由 ${providers[agent]} 直接执行`}
                onClick={() => {
                  const cleaned = selfDelegation.strippedPrompt;
                  if (cleaned && cleaned !== view.prompt.trim()) {
                    saveDraft(draftKey, cleaned);
                    change({ prompt: cleaned });
                  } else {
                    setDismissedSelfDelegation(view.prompt.trim());
                  }
                  requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
                }}
              >
                由 {providers[agent]} 直接执行
              </button>
              <span className="self-delegation-sep">或改派给：</span>
              {Object.keys(providers).filter(key => key !== agent).map(other => {
                const ready = Boolean(snapshot.connections[other]?.automatic);
                return (
                  <button
                    key={other}
                    type="button"
                    disabled={!ready}
                    className={`handoff-pill${!ready ? ' offline' : ''}`}
                    title={ready ? `改派给 ${providers[other]}` : `${providers[other]} 尚未就绪`}
                    onClick={() => {
                      setHandoffTarget(other);
                      setHandoffFollowUp(false);
                      if (selfDelegation.strippedPrompt) {
                        saveDraft(draftKey, selfDelegation.strippedPrompt);
                        change({ prompt: selfDelegation.strippedPrompt });
                      }
                      requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
                    }}
                  >
                    <Logo agent={other} size="small" />
                    <span>{providers[other]}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {statusPillLabel && <div className="composer-status-pill" role="status"><i className="trace-live-dot" aria-hidden="true" />{statusPillLabel}</div>}
        {!hasTranscript && !desktopTransfer && (
          <ComposerProjectPicker
            agent={agent}
            name={providers[agent]}
            workspace={activeWorkspace}
            projectList={projectList}
            allWorkspaces={snapshot.workspaces}
            disabled={saving}
            onSelect={selectNewChatProject}
            onPickFolder={pickNewChatFolder}
          />
        )}
        {activeChoice && (
          <QuestionChoiceCard
            choice={activeChoice}
            disabled={saving || sendingBlocked}
            hasDraft={Boolean(view.prompt.trim())}
            onPick={pickChoiceOption}
            onDismiss={() => setDismissedChoiceKey(choiceKey)}
          />
        )}
        {desktopTransfer && <div className="continuing-label">{native?.source === 'claude-desktop' ? '打开这条桌面对话，在原会话粘贴并发送。' :
          desktopAutoSend ? '在 Claude Desktop 打开新对话，验证草稿后点击发送。' : '将草稿带到 Claude Desktop，在那里确认发送。'}</div>}
        {needsImportedWorkspace && !desktopTransfer ? <label className="continuing-label">接续所用项目
          <select aria-label="接续所用项目" value={view.importWorkspaceId || ''} onChange={event => change({ importWorkspaceId: event.target.value })}>
            <option value="">选择项目</option>
            {projectList.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </label> : hasTranscript && !activeWorkspace && !desktopTransfer && <div className="continuing-label">请先在左侧选择或添加项目。</div>}
        {pendingQuote && (
          <div className="composer-quote-card" role="region" aria-label="已引用内容">
            <Quote size={13} className="composer-quote-icon" aria-hidden="true" />
            <span className="composer-quote-text" title={pendingQuote}>{pendingQuote}</span>
            <button
              type="button"
              className="composer-quote-remove"
              aria-label="移除引用"
              title="移除引用"
              onClick={clearPendingQuote}
            >
              <X size={13} />
            </button>
          </div>
        )}
        <ComposerAttachments attachments={attachments} change={change} saving={saving} />
        {(() => {
          const activePrediction = (
            predictEnabled
            && predictionKey
            && dismissedPredictionKey !== predictionKey
            && predictedPrompt.key === predictionKey
            && predictedPrompt.text
            && !String(view.prompt || '').trim()
            && !pendingQuote
            && !sendingBlocked
            && !saving
          ) ? predictedPrompt.text : '';
          if (!activePrediction) return null;
          return (
            <div className="composer-prediction-bar" role="status" aria-live="polite">
              <button
                type="button"
                className="composer-prediction-chip"
                title="点击填入，或在空输入框按 Tab 采纳"
                onClick={() => {
                  saveDraft(draftKey, activePrediction);
                  change({ prompt: activePrediction });
                  setDismissedPredictionKey(predictionKey);
                  requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
                }}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span className="composer-prediction-text">{activePrediction}</span>
                <kbd className="composer-prediction-kbd">Tab</kbd>
              </button>
              <button
                type="button"
                className="icon-button tiny composer-prediction-dismiss"
                aria-label="忽略预测建议"
                title="忽略（Esc）"
                onClick={() => setDismissedPredictionKey(predictionKey)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })()}
        <textarea rows={hasTranscript ? 1 : 2} aria-label={providers[agent] + ' 任务说明'}
          placeholder={pendingQuote
            ? '针对以上引用继续追问…'
            : hasTranscript
            ? (agent === 'claude' ? '回复 Claude…'
              : agent === 'codex' ? '输入后续指令…'
              : agent === 'opencode' ? '继续在 OpenCode 中输入指令…'
              : agent === 'codebuddy' ? '回复 CodeBuddy…'
              : agent === 'deepseek' ? '回复 DeepSeek Harness…'
              : '向 Antigravity 提问，或输入 @ 引用上下文…')
            : (agent === 'claude' ? '今天我能帮你做什么？'
              : agent === 'codex' ? '让 Codex 帮你修改代码、调试或重构…'
              : agent === 'opencode' ? '输入命令或任务，由 OpenCode 直接分析与修改代码…'
              : agent === 'codebuddy' ? '让 CodeBuddy 帮你编写、解释或修复代码…'
              : agent === 'deepseek' ? '让 DeepSeek Harness 帮你编写、分析或修复代码…'
              : '描述任务，由 Antigravity 规划、实现与验证…')}
          value={view.prompt} maxLength={12000} onChange={event => { saveDraft(draftKey, event.target.value); change({ prompt: event.target.value }); }} onPaste={event => {
            const items = Array.from(event.clipboardData?.items || []);
            const imgFiles = items
              .filter(it => it.kind === 'file' && /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i.test(it.type))
              .map(it => it.getAsFile())
              .filter(Boolean);
            if (!imgFiles.length) return;
            event.preventDefault();
            void (async () => {
              const { items: saved, errors: pickErrors } = await collectBrowserAttachments(
                imgFiles,
                payload => api.saveImageAttachment(payload),
              );
              const merged = mergeAttachments(attachments, saved);
              if (merged.dropped.length && typeof api.removeAttachment === 'function') {
                for (const dropped of merged.dropped) {
                  if (dropped?.kind === 'image' && dropped?.path) {
                    void api.removeAttachment(dropped.path).catch(() => {});
                  }
                }
              }
              if (merged.added.length) change({ attachments: merged.attachments });
              const allErrors = [...pickErrors, ...merged.errors];
              if (allErrors.length) {
                const msg = allErrors.length === 1
                  ? allErrors[0]
                  : `部分图片未添加（${allErrors.length} 项）：${allErrors.slice(0, 2).join('；')}${allErrors.length > 2 ? '…' : ''}`;
                ruiToast.warning(msg, 5500);
              }
            })().catch(err => ruiToast.error(err?.message || '粘贴图片失败'));
          }} onKeyDown={event => {
            if (!event.nativeEvent.isComposing && event.keyCode !== 229 && !slashMatch && mentionFileQuery === null) {
              const hasPrediction = (
                predictEnabled
                && predictionKey
                && dismissedPredictionKey !== predictionKey
                && predictedPrompt.key === predictionKey
                && predictedPrompt.text
                && !String(view.prompt || '').trim()
                && !pendingQuote
                && !sendingBlocked
                && !saving
              );
              if (hasPrediction && event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault();
                saveDraft(draftKey, predictedPrompt.text);
                change({ prompt: predictedPrompt.text });
                setDismissedPredictionKey(predictionKey);
                return;
              }
              if (hasPrediction && event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setDismissedPredictionKey(predictionKey);
                return;
              }
            }
            if (slashMatch && slashItems.length > 0 && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              if (event.key === 'ArrowDown') { event.preventDefault(); setSlashIndex(i => (i + 1) % slashItems.length); return; }
              if (event.key === 'ArrowUp') { event.preventDefault(); setSlashIndex(i => (i - 1 + slashItems.length) % slashItems.length); return; }
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); saveDraft(draftKey, ''); change({ prompt: '' }); return; }
              if (event.key === 'Tab' || (event.key === 'Enter' && !event.altKey && !event.shiftKey)) {
                event.preventDefault();
                runSlashCommand(slashItems[Math.min(slashIndex, slashItems.length - 1)]);
                return;
              }
            }
            if (!slashMatch && mentionFileQuery !== null && mentionFileQuery !== mentionDismissed && (mentionState.items.length > 0 || mentionState.loading) && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              if (mentionState.items.length > 0 && event.key === 'ArrowDown') { event.preventDefault(); setMentionState(prev => ({ ...prev, index: (prev.index + 1) % prev.items.length })); return; }
              if (mentionState.items.length > 0 && event.key === 'ArrowUp') { event.preventDefault(); setMentionState(prev => ({ ...prev, index: (prev.index - 1 + prev.items.length) % prev.items.length })); return; }
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setMentionDismissed(mentionFileQuery); setMentionState({ items: [], loading: false, index: 0 }); return; }
              if (event.key === 'Tab' || (event.key === 'Enter' && !event.altKey && !event.shiftKey)) {
                event.preventDefault();
                // While a file search is still pending, swallow Enter/Tab instead of submitting raw "@query".
                if (!mentionState.items.length) return;
                insertMentionFile(mentionState.items[Math.min(mentionState.index, mentionState.items.length - 1)]);
                return;
              }
            }
            if (event.key === 'Enter' && !event.altKey && !event.shiftKey && !event.metaKey && !event.nativeEvent.isComposing && event.keyCode !== 229 && sendingBlocked && !handoff && !desktopTransfer) {
              const queuedText = view.prompt.trim();
              if (queuedText || attachments.length > 0) {
                event.preventDefault();
                if (selfDelegationActive) {
                  ruiToast.warning(`当前已在 ${providers[agent]} 会话中，不能指派给自己；请先点击上方「由 ${providers[agent]} 直接执行」或「改派给其他引擎」。`);
                  return;
                }
                if (queuedPrompts.length >= 5) {
                  ruiToast.warning('待发送队列已满（最多 5 条），已保留当前输入，请先发送、编辑或移出后再添加。');
                  return;
                }
                const savedAttachments = attachments.map(att => ({
                  name: att.name,
                  ...(att.kind ? { kind: att.kind } : {}),
                  ...(att.path ? { path: att.path } : {}),
                  ...(att.mimeType ? { mimeType: att.mimeType } : {}),
                  ...(typeof att.text === 'string' ? { text: att.text } : {}),
                }));
                const capturedDraftKey = draftKey;
                void (async () => {
                  try {
                    await api.promptQueue({
                      op: 'enqueue',
                      agent,
                      sessionKey: queueSessionKey,
                      workspaceId: workspaceId || '',
                      jobId: job?.id || '',
                      nativeId: native?.id || '',
                      prompt: queuedText,
                      attachments: savedAttachments,
                      settings: {
                        ...(typeof settings.write === 'boolean' ? { write: settings.write } : {}),
                        ...(settings.review ? { review: settings.review } : {}),
                        ...(typeof settings.followUp === 'boolean' ? { followUp: settings.followUp } : {}),
                        ...(settings.modelId ? { modelId: settings.modelId } : {}),
                        ...(settings.effort ? { effort: settings.effort } : {}),
                        ...(settings.serviceTier ? { serviceTier: settings.serviceTier } : {}),
                      },
                    });
                    saveDraft(capturedDraftKey, '');
                    if (prevDraftKeyRef.current === capturedDraftKey) {
                      change({ prompt: '', attachments: [] });
                    }
                  } catch (err) {
                    const raw = err?.message || String(err || '加入待发送队列失败');
                    ruiToast.warning(raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''));
                  }
                })();
              }
              return;
            }
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.altKey && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              const el = event.currentTarget;
              const start = el.selectionStart ?? el.value.length;
              const end = el.selectionEnd ?? el.value.length;
              const next = el.value.slice(0, start) + '\n' + el.value.slice(end);
              if (next.length <= 12000) {
                saveDraft(draftKey, next);
                change({ prompt: next });
                requestAnimationFrame(() => {
                  try {
                    if (el.isConnected && document.activeElement === el) el.setSelectionRange(start + 1, start + 1);
                  } catch {}
                });
              }
              return;
            }
            if (!event.shiftKey && !event.metaKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        <ComposerToolbar key={agent} agent={agent} name={providers[agent]} view={composerView} workspace={activeWorkspace}
          ready={connection.automatic} antigravityReady={snapshot.connections.antigravity.automatic}
          executor={connection.cli}
          telemetry={composerTelemetry}
          onOpenContext={() => change({ changesOpen: true, rightSidebarTab: 'context' })}
          draftBudget={draftBudget}
          running={Boolean(job && inProgress.includes(job.state) && job.state !== 'stopping')}
          stopping={job?.state === 'stopping'}
          onStop={() => job && perform(() => api.cancel(job.id))}
          onManageProviders={agent === 'deepseek' ? () => setDshProvidersOpen(true) : agent === 'claude' ? () => setClaudeProvidersOpen(true) : agent === 'codex' ? () => setCodexProvidersOpen(true) : undefined}
          activeProviderName={(agent === 'claude' || agent === 'codex') ? (snapshot.connections[agent]?.activeProviderName || '') : ''}
          {...{ change, saveModel, savePermission, handoff, handoffWrite, saving, canSend, perform, catalog, desktopTransfer, desktopAutoSend }} />
      </form>
      {agent === 'codex' && hasTranscript && <div className="codex-status-strip">
        <GitStatus workspaceId={activeWorkspace?.id} job={job} />
        {activeWorkspace && <span className="codex-status-repo">{activeWorkspace.name}</span>}
      </div>}
    </>
  );
  return <section className={`agent-workspace ${agent}-workspace`}>
    <header className="titlebar native-titlebar">
      <div className="native-titlebar-left">
        <button className="icon-button sidebar-toggle" aria-label="切换工程侧栏" aria-controls="workspace-sidebar" aria-expanded={!collapsed} onClick={toggleSidebar}><PanelLeft size={15}/></button>
        {agent === 'antigravity' && activeWorkspace && <><span className="native-titlebar-crumb">{activeWorkspace.name}</span><ChevronRight size={12} className="muted" /></>}
        <span className="native-titlebar-title" title={chatTitle}>{chatTitle || (agent === 'claude' || agent === 'codebuddy' || agent === 'codex' ? '新对话' : '新会话')}</span>
        {activeWorkspace && <GitStatus workspaceId={activeWorkspace.id} job={job} />}
      </div>
      <div className="native-titlebar-actions">
        {sessionUsage && (() => {
          const fmtTok = v => v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1000 ? `${Math.round(v / 1000)}k` : String(v);
          const totalTok = sessionUsage.totalIn + sessionUsage.totalOut;
          const parts = [];
          if (sessionUsage.hasCostUsd && sessionUsage.totalCostUsd > 0) {
            parts.push(`$${sessionUsage.totalCostUsd.toFixed(sessionUsage.totalCostUsd < 0.01 ? 4 : 3)}`);
          }
          if (sessionUsage.hasTokens) parts.push(`${fmtTok(totalTok)} tok`);
          const tipLines = [];
          if (sessionUsage.hasTokens) tipLines.push(`会话累计输入 ${sessionUsage.totalIn.toLocaleString('zh-CN')} / 输出 ${sessionUsage.totalOut.toLocaleString('zh-CN')} tokens`);
          if (sessionUsage.cacheHitPct !== null) tipLines.push(`缓存读取 ${sessionUsage.totalCache.toLocaleString('zh-CN')}（约 ${sessionUsage.cacheHitPct}%）`);
          if (sessionUsage.hasCostUsd) tipLines.push(`累计费用 $${sessionUsage.totalCostUsd.toFixed(5)}`);
          return (
            <span className="session-usage-pill" title={tipLines.join(' · ')}>
              {parts.join(' · ')}
            </span>
          );
        })()}
        {sessionCredits !== null && (
          <span className="session-credit-pill" title={`当前 CodeBuddy 会话累计消耗 ${sessionCredits.toLocaleString('zh-CN', { maximumFractionDigits: 4 })} 积分`}>
            会话 {sessionCredits.toLocaleString('zh-CN', { maximumFractionDigits: 4 })} 积分
          </span>
        )}
        <AgentBalanceBadge
          agent={agent}
          name={providers[agent]}
          info={balance}
          loading={balanceLoading}
          onRefresh={refreshBalance}
          onOpenLogin={url => {
            if (snapshot.preferences?.linkOpenMode === 'external') {
              void api.openExternal?.(url);
            } else {
              change({ changesOpen: true, rightSidebarTab: 'browser', browserUrl: url, browserNonce: Date.now() });
            }
          }}
        />
        <button
          ref={changesToggle}
          className={`native-header-btn sidebar-right-toggle${changesOpen ? ' active' : ''}${handoff ? ' has-handoff' : ''}${!handoff ? ' is-icon-only' : ''}`}
          type="button"
          aria-label={changesOpen ? '收起右侧边栏' : '打开右侧边栏'}
          aria-controls="conversation-changes-slot"
          aria-expanded={changesOpen}
          title={changesOpen ? '收起右侧边栏' : '打开右侧边栏（审阅 / 上下文 / 目录 / 侧问 / 网页）'}
          onClick={() => change({
            changesOpen: !changesOpen,
            ...(!changesOpen ? { changeTurn: undefined, changeFile: undefined, changePreview: null } : {}),
          })}
        >
          <PanelRight size={15} aria-hidden="true" />
          {handoff && <span className="sidebar-toggle-tag">@{providers[target]}</span>}
        </button>
        {!connection.automatic && !desktopTransfer && <button type="button" className="native-header-pill" onClick={openSettings}><i />待配置</button>}
        {isDesktop && <div className="window-actions"><button aria-label="最小化" onClick={() => api.chrome('min')}><Minus size={14} /></button><button aria-label="最大化或还原" onClick={() => api.chrome('max')}><Square size={12} /></button><button aria-label="关闭窗口" className="close" onClick={() => api.chrome('close')}><X size={16} /></button></div>}
      </div>
    </header>
    <div
      className={`conversation-content${hasTranscript ? ' has-transcript' : ' is-welcome'}${changesOpen ? ' with-changes' : ''}`}
      style={{ '--changes-width-user': `${sidebarWidth}px` }}
    >
      {hasTranscript ? <>
        <TranscriptFindBar
          open={findOpen}
          onClose={() => {
            setFindOpen(false);
            requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
          }}
          scrollBody={scrollBody}
          contentVersion={`${turns.length}:${job?.output?.length || 0}:${native?.updated || ''}`}
          onNavigateMatch={() => {
            followBottom.current = false;
            suppressAutoScrollUntil.current = Date.now() + 900;
          }}
        />
        <div className="agent-workspace-body" key={scrollKey} ref={scrollBody} tabIndex={0} role="region" aria-label="对话内容"
          onClickCapture={handleAccordionClickCapture}
          onWheel={event => {
            if (event.deltaY < 0) {
              followBottom.current = false;
              setShowJumpBottom(true);
            }
          }}
          onTouchMove={() => {
            followBottom.current = false;
            setShowJumpBottom(true);
          }}
          onScroll={event => {
            const node = event.currentTarget;
            if (pinningBottom.current && Math.abs(node.scrollTop - lastPinnedTop.current) <= 4) return;
            const atBottom = node.scrollHeight - node.clientHeight - node.scrollTop < 80;
            followBottom.current = atBottom;
            setShowJumpBottom(prev => prev === !atBottom ? prev : !atBottom);
          }}>
          {timelineError && <p role="alert">{timelineError}</p>}
          <EngineView job={job} blocks={blocksByTurn.get(job?.id) || []} artifactBlocks={blocks} view={view} change={change} perform={perform}
            defaultPanelWidth={snapshot.preferences.layout?.artifactWidth}
            onCommitPanelWidth={width => void api.preferences({ layout: { artifactWidth: Math.round(width) } }).catch(() => {})}>
            {native && <NativeMessages key={native.id} chat={native} name={providers[agent]} changes={nativeTurns}
              showChanges={(turnId, filePath, mode) => showChanges(turnId, filePath, mode)} copy={copyResponse}
              onQuote={handleQuoteReply} bookmarks={bookmarkedIds} onToggleBookmark={toggleBookmark}
              onTurnsLoaded={setNativeOutlineTurns} scrollBody={scrollBody}
              onScrollMode={handleNativeScrollMode} onTelemetry={setNativeTelemetry} />}
            {displayTurns.map((turn, idx) => {
              const priorTurnIds = supersededIdsByTurn.get(turn.id) || [];
              const turnBlocks = priorTurnIds.length
                ? [...priorTurnIds.flatMap(pid => blocksByTurn.get(pid) || []), ...(blocksByTurn.get(turn.id) || [])]
                : (blocksByTurn.get(turn.id) || []);
              const artifacts = agent === 'claude' ? turnBlocks.filter(block => block.kind === 'artifact') : [];
              const duplicateErrorOutput = Boolean(turn.error && String(turn.output || '').trim() === String(turn.error).trim());
              const isLatestTurn = idx === displayTurns.length - 1;
              let expandedUserText = '';
              const truncMatch = /^选择\s+([A-F0-9]+)[（(]([\s\S]+(?:…|\.{3}))[）)]([\s\S]*)$/i.exec(String(turn.prompt || '').trim());
              if (truncMatch && idx > 0) {
                const prevOutput = displayTurns[idx - 1]?.output || '';
                const prevChoice = prevOutput ? extractChoices(prevOutput) : null;
                const matchedOpt = prevChoice?.options?.find(opt => String(opt.id).toUpperCase() === truncMatch[1].toUpperCase());
                if (matchedOpt?.fullText && matchedOpt.fullText.length > truncMatch[2].length) {
                  expandedUserText = `选择 ${matchedOpt.id}（${matchedOpt.fullText}）${truncMatch[3] || ''}`;
                }
              }
              return <section className="chat-turn" key={turn.id} data-turn-id={turn.id}>
              <ChatMessage agent={agent} role="user" text={turn.prompt} expandedText={expandedUserText || undefined} copy={copyResponse}
                onEdit={handleEditMessage}
                onResend={canResend ? handleResendMessage : undefined} />
              <ChatMessage
                agent={agent}
                name={providers[agent]}
                text={duplicateErrorOutput ? '' : turn.output}
                topBar={<ExecutionTrace engine={agent} blocks={turnBlocks} started={turn.started} finished={turn.updated} running={inProgress.includes(turn.state)} />}
                copy={copyResponse}
                onQuote={handleQuoteReply}
                onRegenerate={isLatestTurn && canResend && turn.prompt ? () => handleResendMessage(turn.prompt) : undefined}
                onHandoffReply={handleHandoffReply}
                handoffTargets={handoffTargets}
                bookmarked={bookmarkedIds.has(turn.id)}
                onToggleBookmark={() => toggleBookmark(turn.id)}
                onFork={() => handleForkFromTurn(idx)}
                streaming={inProgress.includes(turn.state)}
              >
                {turn.permissionNotice && <p className="inline-notice" role="status">{turn.permissionNotice}</p>}
                {turn.error && <div className="inline-notice">
                  <p style={{ margin: 0 }}>{turn.error}</p>
                  {isLatestTurn && (agent === 'claude' || agent === 'deepseek' || agent === 'codex') && /not logged in|\/login|401|unauthorized|authentication|api.?key|429|rate[_ -]?limit|has no configured model|model_not_found|internal error|econnrefused|fetch failed|timeout|已从 dsh/i.test(turn.error) && (
                    <div className="dsh-inline-err-actions">
                      <Button onClick={() => agent === 'claude' ? setClaudeProvidersOpen(true) : agent === 'codex' ? setCodexProvidersOpen(true) : setDshProvidersOpen(true)}>切换供应商</Button>
                      {canResend && turn.prompt && <Button icon={RotateCcw} onClick={() => handleResendMessage(turn.prompt)}>重试</Button>}
                    </div>
                  )}
                </div>}
                {!turn.output && !turn.error && waitingStateLabel(turn.state) && <p className="muted">{waitingStateLabel(turn.state)}</p>}
              </ChatMessage>
              <TurnMetaLine turn={turn} agent={agent} running={inProgress.includes(turn.state)} />
              <RunBlocks engine={agent} blocks={artifacts} onArtifact={artifact => change({ artifact })} />
              <ChangeSummary
                files={localChanges.find(item => item.id === turn.id)?.files || []}
                showChanges={() => showChanges(turn.id, undefined, 'diff')}
                onPreviewFile={(filePath, mode) => showChanges(turn.id, filePath, mode || 'preview')}
              />
              {snapshot.jobs.filter(child => child.parentId === turn.id && child.agent !== agent).map(child =>
                <details className="detail-block" key={child.id}><summary>{providers[child.agent]} · {child.title} <Status state={child.state} /></summary>
                  <pre>{child.output || child.error || states[child.state]?.[0]}</pre><Button onClick={() => onSelect(child.id)}>查看接力任务</Button></details>)}
              </section>;
            })}
            {job && (() => {
              const needsApprovalBtn = job.state === 'approval' || job.state === 'permission';
              if (!needsApprovalBtn) return null;
              return <div className="actions chat-actions">
                <Button icon={ListTree} onClick={() => onSelect(job.id)}>查看审批</Button>
              </div>;
            })()}
          </EngineView>
        </div>
        <TurnOutlineRail
          turns={displayTurns.length ? displayTurns : nativeOutlineTurns}
          bookmarks={bookmarkedIds}
          onToggleBookmark={toggleBookmark}
          scrollBody={scrollBody}
          inProgressStates={inProgress}
          onNavigate={() => {
            followBottom.current = false;
            suppressAutoScrollUntil.current = Date.now() + 900;
          }}
        />
        {showJumpBottom && (
          <button
            type="button"
            className={'jump-bottom-btn' + (sendingBlocked ? ' is-streaming' : '')}
            onClick={() => {
              followBottom.current = true;
              setShowJumpBottom(false);
              scrollBody.current?.scrollTo({ top: scrollBody.current.scrollHeight, behavior: 'smooth' });
            }}
            aria-label={sendingBlocked ? '正在输出，回到底部' : '回到底部'}
            title={sendingBlocked ? '正在输出，回到底部' : '回到底部'}
          >
            {sendingBlocked && <i className="trace-live-dot jump-bottom-dot" aria-hidden="true" />}
            <ArrowDown size={15} aria-hidden="true" />
          </button>
        )}
        <div className="agent-composer-area">{composerElement}</div>
      </> : <div className="agent-workspace-body welcome-stage">
        <div className="welcome-hero">
          {agent === 'claude' && <div className="welcome-hero-row">
            <span className="welcome-hero-mark"><Asterisk size={38} strokeWidth={2.5} /></span>
            <h2>{welcomes.claude}</h2>
          </div>}
          {agent === 'antigravity' && <div className="agy-welcome-head">
            <span className="welcome-hero-mark"><svg viewBox="0 0 24 24" width="24" height="24" fill="none"><path d="M4 18 9.7 7.5c1.1-2 3.5-2 4.6 0L20 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"/><path d="M9.5 17.8c1.4-1.9 3.6-1.9 5 0" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"/></svg></span>
            <div>
              <h2>{welcomes.antigravity}</h2>
              <p>规划、构建与验证 — 你的独立工作台会话。</p>
            </div>
          </div>}
          {agent === 'codex' && <h2>{welcomes.codex}</h2>}
          {agent === 'opencode' && <div className="opencode-welcome-head">
            <span className="welcome-hero-mark opencode"><Code2 size={24} strokeWidth={2.2} /></span>
            <div>
              <h2>{welcomes.opencode}</h2>
              <p>终端原生编程会话 · 支持多供应商模型与本地历史导入。</p>
            </div>
          </div>}
          {agent === 'codebuddy' && <div className="codebuddy-welcome-head">
            <span className="welcome-hero-mark codebuddy"><Sparkles size={24} strokeWidth={2.1} /></span>
            <div>
              <h2>{welcomes.codebuddy}</h2>
              <p>Tencent CodeBuddy CLI · 自动衔接本机项目与会话记录。</p>
            </div>
          </div>}
          {agent === 'deepseek' && <div className="deepseek-welcome-head">
            <span className="welcome-hero-mark deepseek"><Cpu size={24} strokeWidth={2.1} /></span>
            <div>
              <h2>{welcomes.deepseek}</h2>
              <p>DeepSeek Harness ACP · 复用本机 DSH_HOME 配置与 MCP 协作。</p>
            </div>
          </div>}
        </div>
        <ContextHomeWidget engine={agent} onOpenOverview={() => onNav('stats')} />
        <div className="welcome-composer-wrap">
          {composerElement}
          {agent === 'codex' ? <div className="codex-quick-grid">
            {starters.codex.map(item => <button key={item.title} type="button" className="codex-quick-card" onClick={() => { saveDraft(draftKey, item.title); change({ prompt: item.title }); document.querySelector('.agent-composer textarea')?.focus(); }}>
              <strong>{item.title}</strong><small>{item.desc}</small>
            </button>)}
          </div> : agent === 'opencode' ? <div className="codex-quick-grid opencode-quick-grid">
            {starters.opencode.map(item => <button key={item.title} type="button" className="codex-quick-card" onClick={() => { saveDraft(draftKey, item.title); change({ prompt: item.title }); document.querySelector('.agent-composer textarea')?.focus(); }}>
              <strong>{item.title}</strong><small>{item.desc}</small>
            </button>)}
          </div> : agent === 'antigravity' ? <div className="agy-task-grid">
            {[
              { title: '检查最近改动', desc: '梳理变更与潜在回归', Icon: FileCode2 },
              { title: '审阅界面实现', desc: '定位布局与交互问题', Icon: LayoutGrid },
              { title: '排查当前报错', desc: '分析日志并给出修复', Icon: Terminal },
            ].map(({ title, desc, Icon }) => <button key={title} type="button" className="agy-task-card" onClick={() => { saveDraft(draftKey, title); change({ prompt: title }); document.querySelector('.agent-composer textarea')?.focus(); }}>
              <Icon size={15} /><span><strong>{title}</strong><small>{desc}</small></span>
            </button>)}
          </div> : <div className="welcome-pills">
            {(starters[agent] || starters.claude).map(text => <button key={text} type="button" className="welcome-pill" onClick={() => { saveDraft(draftKey, text); change({ prompt: text }); document.querySelector('.agent-composer textarea')?.focus(); }}>
              {text}
            </button>)}
          </div>}
        </div>
      </div>}
      {changesOpen && (
        <button
          type="button"
          className="mobile-backdrop"
          aria-label="收起右侧边栏"
          onClick={() => change({ changesOpen: false })}
        />
      )}
      <div className={`conversation-changes-slot${changesCollapsing ? ' is-collapsing' : ''}`} id="conversation-changes-slot" inert={!changesOpen}>
        {changesOpen && (
          <div
            className="changes-resizer"
            onPointerDown={handleResizerPointerDown}
            onDoubleClick={handleResetChangesWidth}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整右侧边栏宽度"
            title="按住左右拖动调整宽度，向右拖到底自动收起（双击重置）"
          />
        )}
        <ConversationChanges
          key={native?.id || threadId || activeWorkspace?.id || agent}
          turns={changeTurns}
          visible={changesOpen}
          selectedTurn={view.changeTurn}
          initialFile={view.changeFile}
          changeNonce={view.changeNonce}
          previewFile={view.changePreview}
          onClearPreview={() => change({ changePreview: null })}
          activeWorkspace={activeWorkspace}
          loading={nativeDiffs.id === native?.id && nativeDiffs.loading}
          section={view.rightSidebarTab || 'context'}
          onSectionChange={rightSidebarTab => change({
            rightSidebarTab,
            ...(rightSidebarTab === 'review' ? { changeTurn: undefined, changeFile: undefined, changePreview: null } : {}),
          })}
          changeCount={changeCount}
          onClose={() => change({ changesOpen: false })}
          contextProps={{
            engine: agent,
            sessionId: activeContextSessionId,
            busy: Boolean(job && inProgress.includes(job.state)),
            onOpenOverview: () => onNav('stats'),
            onPreviewFile: filePath => change({
              changesOpen: true,
              rightSidebarTab: 'review',
              changePreview: { path: filePath, nonce: Date.now() },
            }),
          }}
          browserProps={{
            url: view.browserUrl || '',
            nonce: view.browserNonce || 0,
            sessionKey: draftKey,
          }}
          handoffProps={{
            agent,
            target,
            onSelectTarget: next => {
              setHandoffTarget(next || null);
              if (next) setHandoffFollowUp(false);
              if (!next && mention && mentionTarget !== agent) {
                saveDraft(draftKey, mention[2]);
                change({ prompt: mention[2] });
              }
            },
            handoffWrite,
            setHandoffWrite,
            handoffTitle,
            setHandoffTitle,
            handoffFollowUp,
            setHandoffFollowUp,
            attachContext,
            setAttachContext,
            hasContext: Boolean(job || native),
            availableAgents: Object.keys(providers).filter(key => key !== agent),
            connections: snapshot.connections,
            providers,
            Logo,
            disabled: saving || sendingBlocked,
            desktopTransfer,
            onFocusComposer: () => requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus()),
          }}
          directoryProps={{
            workspace: activeWorkspace,
            canExport: turns.length > 0 || nativeOutlineTurns.length > 0,
            onOpenFolder: () => activeWorkspace?.path && perform(() => api.openPath(activeWorkspace.path)),
            onCopyPath: () => activeWorkspace?.path && perform(() => api.copy(activeWorkspace.path), '项目路径已复制'),
            onExportMarkdown: downloadMarkdown,
            onOpenFile: (relPath, opts) => change({
              changesOpen: true,
              rightSidebarTab: 'review',
              changeFile: undefined,
              changeMode: opts?.preferDiff ? 'diff' : 'preview',
              changePreview: {
                path: relPath,
                line: null,
                virtual: false,
                patch: opts?.patch || null,
                preferDiff: Boolean(opts?.preferDiff),
                nonce: Date.now(),
              },
            }),
          }}
          sideProps={{
            agent,
            engineLabel: providers[agent],
            workspace: activeWorkspace,
            parentKey: native?.id || threadId || '',
            jobs: snapshot.jobs,
            connection,
            modelId,
            effort: supportedEffort && effort ? effort : undefined,
            pendingQuote: sideQuote,
            onClearQuote: () => setSideQuote(null),
            onInsertToMain: text => insertIntoComposer(text),
            perform,
          }}
        />
      </div>
    </div>
    <AutoCompactToast
      agent={agent}
      sessionId={activeContextSessionId}
      modelKey={modelId || ''}
      modelLabel={catalogModel?.label || modelId || ''}
      busy={Boolean(job && inProgress.includes(job.state))}
      hasDraft={Boolean((view.prompt || '').trim())}
      compactSupported={agent === 'claude' || agent === 'codebuddy'}
      onRunCompact={() => submit(null, '/compact', { allowHandoff: false, includeAttachments: false, clearComposer: false })}
    />
    {dshProvidersOpen && agent === 'deepseek' && (
      <DeepSeekProvidersModal
        onClose={() => setDshProvidersOpen(false)}
        perform={perform}
        onChanged={() => { void api.deepseekModels(true).catch(() => {}); }}
      />
    )}
    {claudeProvidersOpen && agent === 'claude' && (
      <ClaudeProvidersModal
        onClose={() => setClaudeProvidersOpen(false)}
        perform={perform}
        onChanged={() => { void api.claudeModels(true).catch(() => {}); }}
      />
    )}
    {codexProvidersOpen && agent === 'codex' && (
      <CodexProvidersModal
        onClose={() => setCodexProvidersOpen(false)}
        perform={perform}
        onChanged={() => { void api.codexModels(true).catch(() => {}); }}
      />
    )}
    {promptTemplatesOpen && (
      <PromptTemplatesModal
        onClose={() => setPromptTemplatesOpen(false)}
        onInsert={text => {
          let selection = '';
          try { selection = window.getSelection?.()?.toString().trim() || ''; } catch {}
          insertIntoComposer(expandPromptTemplate(text, { workspace: activeWorkspace?.name, agent: providers[agent], selection }));
        }}
      />
    )}
    <SelectionToolbar
      containerRef={scrollBody}
      onQuote={handleQuoteReply}
      onSideQuestion={handleSideQuestion}
      disabled={!hasTranscript}
    />
  </section>;
}

function App() {
  const [snapshot, setSnapshot] = useState(null);
  const [authNeeded, setAuthNeeded] = useState(false);
  const [webTokenInput, setWebTokenInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [page, setPage] = useState('flow');
  const [workspace, setWorkspace] = useState('');
  const [notice, setNotice] = useState(null);
  const [testing, setTesting] = useState({});
  const [balances, setBalances] = useState({});
  const [balanceLoading, setBalanceLoading] = useState({});
  const [form, setForm] = useState(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [selected, setSelected] = useState(null);
  const [events, setEvents] = useState([]);
  const [collapsed,setCollapsed]=useState(() => typeof window !== 'undefined' && window.innerWidth <= 768);
  const [kbOpen, setKbOpen] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const isEditable = el => Boolean(
      el && el.matches?.('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"]), [contenteditable="true"]'),
    );
    const computeKb = () => {
      if (window.innerWidth > 768) { setKbOpen(false); return; }
      const focused = isEditable(document.activeElement);
      const vv = window.visualViewport;
      const viewportShrunk = Boolean(vv && window.innerHeight - vv.height > 110);
      const coarse = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
      setKbOpen(focused && (viewportShrunk || coarse));
    };
    let focusRaf = 0;
    let blurTimer = 0;
    const onFocusIn = () => {
      cancelAnimationFrame(focusRaf);
      focusRaf = requestAnimationFrame(computeKb);
    };
    const onFocusOut = () => {
      clearTimeout(blurTimer);
      blurTimer = setTimeout(computeKb, 80);
    };
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    window.visualViewport?.addEventListener('resize', computeKb);
    window.addEventListener('resize', computeKb);
    return () => {
      cancelAnimationFrame(focusRaf);
      clearTimeout(blurTimer);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      window.visualViewport?.removeEventListener('resize', computeKb);
      window.removeEventListener('resize', computeKb);
    };
  }, []);
  const [leftSidebarWidth, setLeftSidebarWidth] = useState(() => {
    const vpMax = typeof window !== 'undefined' ? Math.max(LEFT_SIDEBAR_BOUNDS.minWidth, Math.min(window.innerWidth - 360, LEFT_SIDEBAR_BOUNDS.maxWidth)) : LEFT_SIDEBAR_BOUNDS.maxWidth;
    try {
      const local = localStorage.getItem('triodock:left-sidebar-width');
      return local ? clampSidebarWidth(Number(local), LEFT_SIDEBAR_BOUNDS, vpMax) : LEFT_SIDEBAR_BOUNDS.defaultWidth;
    } catch {
      return LEFT_SIDEBAR_BOUNDS.defaultWidth;
    }
  });
  const [leftCollapsing, setLeftCollapsing] = useState(false);
  const leftResizerCleanup = useRef(null);
  const hydratedPrefs = useRef(false);
  const pendingOptimisticJobs = useRef(new Map());
  const agent=Object.hasOwn(providers,page)?page:null;
  const rememberedProject = useWorkbench(s => s.byContext['project/' + page]?.id);
  const availableProjects = projectsFor(snapshot, agent);
  const projectKey = availableProjects.find(item => item.id === rememberedProject)?.id
    || snapshot?.workspaces?.find(item => item.id === rememberedProject)?.id
    || availableProjects[0]?.id
    || '';
  const workspaceKey=page+'/'+projectKey;
  const rawCurrentTask=useWorkbench(s=>s.byContext[workspaceKey]?.taskId);
  const persistedTask = rawCurrentTask === undefined && agent ? readLastTask(workspaceKey) : null;
  const currentTask = rawCurrentTask !== undefined
    ? (rawCurrentTask || null)
    : (persistedTask && isExistingTask(agent, persistedTask, snapshot) ? persistedTask : null);
  const contextKey=workspaceKey+'/'+(currentTask||'new');
  const context=useWorkbench(s=>s.byContext[contextKey]);
  const isMobileVp = typeof window !== 'undefined' && window.innerWidth <= 768;
  const rightSidebarKey = agent ? resolveRightSidebarKey(agent, snapshot, projectKey, currentTask) : '';
  const savedRightSidebar = rightSidebarKey ? readSavedRightSidebarState(rightSidebarKey) : null;
  const agentView=agent?{
    ...agentDefaults,
    ...(savedRightSidebar?.rightSidebarTab ? { rightSidebarTab: savedRightSidebar.rightSidebarTab } : {}),
    ...(typeof savedRightSidebar?.changesOpen === 'boolean' && !isMobileVp ? { changesOpen: savedRightSidebar.changesOpen } : {}),
    ...context,
    taskId:currentTask,
    workspaceId:projectKey,
  }:null;
  const changeAgentView=useCallback((target,patch,scope)=>{
    const resolveCurrentTask = (wk) => {
      const raw = recalled(wk).taskId;
      if (raw !== undefined) return raw || null;
      const saved = readLastTask(wk);
      return saved && isExistingTask(target, saved, snapshot) ? saved : null;
    };
    const options = projectsFor(snapshot, target);
    const remembered = recalled('project/' + target).id;
    const prevProject = options.find(item => item.id === remembered)?.id
      || snapshot?.workspaces?.find(item => item.id === remembered)?.id
      || options[0]?.id
      || '';
    const originProject = scope?.workspaceId ?? prevProject;
    const nextProject=patch.workspaceId??originProject;
    const key=target+'/'+nextProject;
    const current=resolveCurrentTask(key);
    const fromKey = target + '/' + originProject;
    const fromTask = scope ? (scope.taskId || 'new') : (resolveCurrentTask(fromKey) || 'new');
    const stillOnOrigin = !scope || (prevProject === originProject && (resolveCurrentTask(fromKey) || null) === (scope.taskId || null));
    const {taskId,workspaceId,carrySidebar,...rest}=patch;
    if(workspaceId!==undefined && stillOnOrigin){
      remember('project/'+target,{id:workspaceId});
      void api.preferences({ agentProject: { agent: target, workspaceId } }).catch(() => {});
    }
    const destTaskId = taskId === undefined
      ? (stillOnOrigin ? current : (fromTask === 'new' ? null : fromTask))
      : (taskId || null);
    if(taskId!==undefined && stillOnOrigin){
      remember(key,{taskId});
      writeLastTask(key, taskId || null);
    }
    let finalRest = rest;
    const originTaskId = fromTask === 'new' ? null : fromTask;
    if (stillOnOrigin && taskId && destTaskId !== originTaskId && carrySidebar) {
      const originKey = resolveRightSidebarKey(target, snapshot, originProject, originTaskId);
      const originMem = recalled(fromKey + '/' + fromTask);
      const originSaved = readSavedRightSidebarState(originKey);
      finalRest = resolveCarriedRightSidebarPatch(originMem, originSaved, rest);
    }
    remember(key+'/'+(destTaskId||'new'),finalRest);
    if (typeof finalRest.changesOpen === 'boolean' || typeof finalRest.rightSidebarTab === 'string') {
      const rsKey = resolveRightSidebarKey(target, snapshot, nextProject, destTaskId);
      const persistPatch = {};
      if (typeof finalRest.changesOpen === 'boolean' && !(typeof window !== 'undefined' && window.innerWidth <= 768)) {
        persistPatch.changesOpen = finalRest.changesOpen;
      }
      if (typeof finalRest.rightSidebarTab === 'string') {
        persistPatch.rightSidebarTab = finalRest.rightSidebarTab;
      }
      if (Object.keys(persistPatch).length) writeRightSidebarState(rsKey, persistPatch);
    }
    if(taskId && rest.prompt==='')remember(fromKey+'/'+fromTask,{prompt:'',attachments:[]});
    if (patch.changesOpen === true && typeof window !== 'undefined' && window.innerWidth <= 768) {
      setCollapsed(true);
      setQuickOpen(false);
      setShortcutsOpen(false);
    }
  },[snapshot]);
  const onNav = useCallback((next, project) => {
    if (project !== undefined) setWorkspace(project);
    setPage(next);
    setSelected(null);
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      setCollapsed(true);
      setQuickOpen(false);
      setShortcutsOpen(false);
    }
    void api.preferences({ lastPage: next, ...(project !== undefined ? { lastWorkspace: project } : {}) }).catch(() => {});
  }, []);
  const toggleSidebar = useCallback(() => {
    setCollapsed(prev => {
      const next = !prev;
      if (!next && typeof window !== 'undefined' && window.innerWidth <= 768) {
        setQuickOpen(false);
        setShortcutsOpen(false);
        if (agent) changeAgentView(agent, { changesOpen: false });
      }
      if (typeof window === 'undefined' || window.innerWidth > 768) {
        void api.preferences({ sidebarCollapsed: next }).catch(() => {});
      }
      return next;
    });
  }, [agent, changeAgentView]);
  useEffect(() => () => {
    leftResizerCleanup.current?.();
  }, []);
  const resetLeftSidebarWidth = useCallback(() => {
    setLeftSidebarWidth(LEFT_SIDEBAR_BOUNDS.defaultWidth);
    try { localStorage.setItem('triodock:left-sidebar-width', String(LEFT_SIDEBAR_BOUNDS.defaultWidth)); } catch {}
    void api.preferences({ layout: { sidebarWidth: LEFT_SIDEBAR_BOUNDS.defaultWidth } }).catch(() => {});
  }, []);
  const handleLeftResizerPointerDown = useCallback((e) => {
    e.preventDefault();
    leftResizerCleanup.current?.();
    const startX = e.clientX;
    const startW = leftSidebarWidth;
    let lastValidW = clampSidebarWidth(startW, LEFT_SIDEBAR_BOUNDS);
    let latestW = lastValidW;
    let moved = false;
    let finished = false;
    document.body.classList.add('resizing');

    const cleanup = () => {
      if (finished) return;
      finished = true;
      document.body.classList.remove('resizing');
      setLeftCollapsing(false);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      leftResizerCleanup.current = null;
    };

    const onPointerMove = (ev) => {
      const delta = ev.clientX - startX;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      const viewportMax = Math.max(LEFT_SIDEBAR_BOUNDS.minWidth, Math.min(window.innerWidth - 360, LEFT_SIDEBAR_BOUNDS.maxWidth));
      const res = resolveSidebarDrag(startW + delta, LEFT_SIDEBAR_BOUNDS, viewportMax);
      if (res.shouldCollapse) {
        cleanup();
        setLeftSidebarWidth(lastValidW);
        try { localStorage.setItem('triodock:left-sidebar-width', String(lastValidW)); } catch {}
        setCollapsed(true);
        void api.preferences({ sidebarCollapsed: true, layout: { sidebarWidth: Math.round(lastValidW) } }).catch(() => {});
        return;
      }
      setLeftCollapsing(res.collapsing);
      if (!res.collapsing) lastValidW = res.width;
      latestW = res.width;
      setLeftSidebarWidth(res.width);
    };

    const onPointerUp = () => {
      cleanup();
      if (!moved) return;
      const finalW = latestW < LEFT_SIDEBAR_BOUNDS.minWidth ? LEFT_SIDEBAR_BOUNDS.minWidth : latestW;
      setLeftSidebarWidth(finalW);
      try { localStorage.setItem('triodock:left-sidebar-width', String(finalW)); } catch {}
      void api.preferences({ layout: { sidebarWidth: Math.round(finalW) } }).catch(() => {});
    };

    leftResizerCleanup.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  }, [leftSidebarWidth]);
  const handleLeftEdgeReopen = useCallback((e) => {
    e.preventDefault();
    leftResizerCleanup.current?.();
    const startX = e.clientX;
    let opened = false;
    let cleaned = false;
    document.body.classList.add('resizing');
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.body.classList.remove('resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      leftResizerCleanup.current = null;
    };
    const finish = (openNow) => {
      cleanup();
      if (openNow && !opened) {
        opened = true;
        setCollapsed(false);
        void api.preferences({ sidebarCollapsed: false }).catch(() => {});
      }
    };
    const onMove = (ev) => {
      if (ev.clientX - startX >= 28) finish(true);
    };
    const onUp = (ev) => {
      finish(Math.abs(ev.clientX - startX) < 6);
    };
    leftResizerCleanup.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, []);
  const showNotice = useCallback((text, error = false) => {
    setNotice({ text, error });
    if (error) ruiToast.error(text, 6500);
    else ruiToast.success(text, 3500);
  }, []);
  const upsertJob = useCallback(nextJob => {
    if (!nextJob?.id) return;
    pendingOptimisticJobs.current.set(nextJob.id, { job: nextJob, at: Date.now(), updated: nextJob.updated || '' });
    setSnapshot(prev => {
      if (!prev) return prev;
      const exists = prev.jobs.some(item => item.id === nextJob.id);
      const jobs = exists
        ? prev.jobs.map(item => item.id === nextJob.id ? { ...item, ...nextJob } : item)
        : [nextJob, ...prev.jobs];
      return { ...prev, jobs };
    });
  }, []);
  const perform = useCallback(async (fn, message) => {
    try { const outcome = await fn(); if (message) showNotice(typeof message === 'function' ? message(outcome) : message); return outcome; }
    catch (error) {
      const raw = error?.message || String(error || '操作失败');
      showNotice(raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''), true);
    }
  }, []);

  const hydratePreferences = useCallback((p) => {
    if (!p || hydratedPrefs.current) return;
    hydratedPrefs.current = true;
    if (p.lastPage && (Object.hasOwn(pages, p.lastPage) || Object.hasOwn(providers, p.lastPage))) setPage(p.lastPage);
    if (typeof p.lastWorkspace === 'string') setWorkspace(p.lastWorkspace);
    if (typeof p.sidebarCollapsed === 'boolean' && !(typeof window !== 'undefined' && window.innerWidth <= 768)) {
      setCollapsed(p.sidebarCollapsed);
    }
    if (typeof p.layout?.sidebarWidth === 'number') {
      const vpMax = typeof window !== 'undefined' ? Math.max(LEFT_SIDEBAR_BOUNDS.minWidth, Math.min(window.innerWidth - 360, LEFT_SIDEBAR_BOUNDS.maxWidth)) : LEFT_SIDEBAR_BOUNDS.maxWidth;
      const w = clampSidebarWidth(p.layout.sidebarWidth, LEFT_SIDEBAR_BOUNDS, vpMax);
      setLeftSidebarWidth(w);
      try { localStorage.setItem('triodock:left-sidebar-width', String(w)); } catch {}
    }
    if (p.agentProjects && typeof p.agentProjects === 'object') {
      for (const [k, wsId] of Object.entries(p.agentProjects)) {
        if (typeof wsId === 'string' && wsId) remember('project/' + k, { id: wsId });
      }
    }
    if (p.readMarkers && typeof p.readMarkers === 'object') remember('read', p.readMarkers);
  }, []);

  useEffect(() => {
    let busy = false;
    let dirty = false;
    let disposed = false;
    let retryTimer = null;
    let retryAttempt = 0;
    let lastFailureNoticeAt = 0;
    let needsResync = false;
    const clearRetryTimer = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };
    const onUnauthorized = () => {
      clearRetryTimer();
      setAuthNeeded(true);
    };
    window.addEventListener('triodock:unauthorized', onUnauthorized);
    const runRefresh = async () => {
      if (busy) { dirty = true; return; }
      busy = true;
      try {
        do {
          dirty = false;
          let next = null;
          try {
            next = await api.snapshot();
            retryAttempt = 0;
            needsResync = false;
            clearRetryTimer();
          } catch (error) {
            const raw = error?.message || String(error || '加载失败');
            if (!isDesktop && /未授权|unauthorized|401/i.test(raw)) {
              clearRetryTimer();
              setAuthNeeded(true);
              continue;
            }
            needsResync = true;
            const now = Date.now();
            if (now - lastFailureNoticeAt > 15_000) {
              lastFailureNoticeAt = now;
              showNotice(raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''), true);
            }
            if (!disposed && !retryTimer) {
              const delay = Math.min(15_000, 1500 * Math.pow(1.5, Math.min(retryAttempt++, 6)));
              retryTimer = setTimeout(() => {
                retryTimer = null;
                if (!disposed) void runRefresh();
              }, delay);
            }
            continue;
          }
          if (disposed || !next) continue;
          hydratePreferences(next.preferences);
          setAuthNeeded(false);
          const pending = pendingOptimisticJobs.current;
          if (pending.size > 0 && Array.isArray(next?.jobs)) {
            const now = Date.now();
            const serverMap = new Map(next.jobs.map(item => [item.id, item]));
            const patched = [...next.jobs];
            for (const [id, entry] of pending.entries()) {
              const srv = serverMap.get(id);
              if (now - entry.at > 10_000) {
                pending.delete(id);
                continue;
              }
              if (!srv) {
                patched.unshift(entry.job);
              } else if (entry.updated && (!srv.updated || srv.updated < entry.updated)) {
                const idx = patched.findIndex(item => item.id === id);
                if (idx >= 0) patched[idx] = { ...srv, ...entry.job };
              } else {
                pending.delete(id);
              }
            }
            setSnapshot({ ...next, jobs: patched });
          } else {
            setSnapshot(next);
          }
        } while (dirty && !disposed);
      } finally {
        busy = false;
      }
    };
    const refresh = () => { void runRefresh(); };
    const onNetworkRecover = () => {
      retryAttempt = 0;
      clearRetryTimer();
      refresh();
    };
    const onVisibilityRecover = () => {
      if (document.visibilityState === 'visible' && needsResync) {
        onNetworkRecover();
      }
    };
    window.addEventListener('online', onNetworkRecover);
    window.addEventListener('pageshow', onNetworkRecover);
    document.addEventListener('visibilitychange', onVisibilityRecover);
    const detach = api.subscribe(refresh);
    refresh();
    return () => {
      disposed = true;
      clearRetryTimer();
      window.removeEventListener('triodock:unauthorized', onUnauthorized);
      window.removeEventListener('online', onNetworkRecover);
      window.removeEventListener('pageshow', onNetworkRecover);
      document.removeEventListener('visibilitychange', onVisibilityRecover);
      detach();
    };
  }, [perform, hydratePreferences]);
  useEffect(() => {
    setEvents([]);
    if (!selected) return undefined;
    let current = true;
    let seq = 0;
    const refresh = () => perform(async () => {
      const currentSeq = ++seq;
      const rows = await api.events(selected);
      if (current && currentSeq === seq) setEvents(rows);
    });
    const detach = api.subscribe(refresh);
    refresh();
    return () => { current = false; detach(); };
  }, [selected, perform]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(null), notice.error ? 6500 : 3500);
    return () => clearTimeout(timeout);
  }, [notice]);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  useEffect(() => {
    if (!isDesktop || !api.onOpenBrowser) return undefined;
    return api.onOpenBrowser(payload => {
      if (payload?.url) {
        window.dispatchEvent(new CustomEvent('triodock:open-browser', {
          detail: {
            url: payload.url,
            nonce: payload.nonce || Date.now(),
            ...(payload.agent ? { agent: payload.agent } : {}),
            ...(payload.jobId ? { jobId: payload.jobId } : {}),
            ...(payload.conversationId ? { conversationId: payload.conversationId } : {}),
            ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
          },
        }));
      }
    });
  }, []);
  useEffect(() => {
    if (!api.onNavigateJob) return undefined;
    return api.onNavigateJob(payload => {
      if (!payload?.jobId || !payload?.agent) return;
      const snap = snapshotRef.current;
      const hasProject = snap ? projectsFor(snap, payload.agent).some(project => project.id === payload.workspaceId) : false;
      changeAgentView(payload.agent, {
        taskId: payload.jobId,
        workspaceId: hasProject ? payload.workspaceId : undefined,
        focusTurnId: payload.jobId,
        focusTurnIndex: undefined,
        focusNonce: payload.nonce || Date.now(),
      });
      onNav(payload.agent);
      if (payload.openApproval) {
        setEvents([]);
        setSelected(payload.jobId);
      }
    });
  }, [changeAgentView, onNav]);

  useEffect(() => {
    const shortcut = event => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey || event.repeat) return;
      const lower = event.key.toLowerCase();
      if (!event.shiftKey && lower === 'k') {
        event.preventDefault();
        setShortcutsOpen(false);
        setQuickOpen(prev => {
          const next = !prev;
          if (next && typeof window !== 'undefined' && window.innerWidth <= 768) {
            setCollapsed(true);
            if (agent) changeAgentView(agent, { changesOpen: false });
          }
          return next;
        });
        return;
      }
      if (event.key === '/' || event.key === '?') {
        event.preventDefault();
        setQuickOpen(false);
        setShortcutsOpen(prev => {
          const next = !prev;
          if (next && typeof window !== 'undefined' && window.innerWidth <= 768) {
            setCollapsed(true);
            if (agent) changeAgentView(agent, { changesOpen: false });
          }
          return next;
        });
        return;
      }
      if (event.shiftKey) return;
      if (form || selected || quickOpen || shortcutsOpen) return;
      if (lower === 'b') {
        event.preventDefault();
        toggleSidebar();
        return;
      }
      if (event.key === '\\' && agent) {
        event.preventDefault();
        changeAgentView(agent, {
          changesOpen: !agentView?.changesOpen,
          ...(!agentView?.changesOpen ? { changeTurn: undefined, changeFile: undefined, changePreview: null } : {}),
        });
        return;
      }
      if (lower === 'n') {
        const tag = event.target?.tagName;
        const inComposer = Boolean(event.target?.closest?.('.agent-composer'));
        if (!inComposer && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable)) return;
        event.preventDefault();
        if (agent) {
          changeAgentView(agent, { taskId: null });
          requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
        } else setForm({});
        return;
      }
      const target = Object.keys(providers)[Number(event.key) - 1];
      if (target) { event.preventDefault(); onNav(target); }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [agent, agentView?.changesOpen, form, selected, quickOpen, shortcutsOpen, onNav, changeAgentView, toggleSidebar]);

  const loadBalances = useCallback(async (force = false) => {
    setBalanceLoading(prev => ({ ...prev, all: true }));
    try {
      const next = await api.balances({ force });
      if (next && typeof next === 'object') setBalances(next);
    } catch {
      // keep previous balance snapshot on transient errors
    } finally {
      setBalanceLoading(prev => ({ ...prev, all: false }));
    }
  }, []);
  const refreshBalance = useCallback(async target => {
    setBalanceLoading(prev => ({ ...prev, [target]: true }));
    try {
      const next = await api.balance(target, true);
      if (next) setBalances(prev => ({ ...prev, [target]: next }));
    } catch (err) {
      setBalances(prev => (prev[target]?.ok ? prev : {
        ...prev,
        [target]: {
          agent: target,
          ok: false,
          needsLogin: true,
          badge: '去登录',
          status: 'muted',
          error: String(err?.message || '暂无法获取额度信息'),
          hint: '点击「前往登录」打开对应平台查看余额。',
          fetchedAt: new Date().toISOString(),
        },
      }));
    } finally {
      setBalanceLoading(prev => ({ ...prev, [target]: false }));
    }
  }, []);
  const hasSnapshot = Boolean(snapshot);
  const prevJobStatesRef = useRef(new Map());
  const balanceRefreshTimersRef = useRef(new Map());
  const balancesRef = useRef(balances);
  balancesRef.current = balances;

  useEffect(() => {
    if (!hasSnapshot) return;
    void loadBalances(false);
    const timer = setInterval(() => { void loadBalances(false); }, 300_000);
    return () => clearInterval(timer);
  }, [hasSnapshot, loadBalances]);

  // Auto-refresh an agent's balance shortly after any of its jobs finishes
  useEffect(() => {
    const jobs = snapshot?.jobs;
    if (!Array.isArray(jobs)) return;
    const prevMap = prevJobStatesRef.current;
    const terminal = new Set(['done', 'failed', 'interrupted']);
    const agentsToRefresh = new Set();
    const nextMap = new Map();
    for (const job of jobs) {
      nextMap.set(job.id, job.state);
      const prevState = prevMap.get(job.id);
      if (prevState && !terminal.has(prevState) && terminal.has(job.state) && job.agent) {
        agentsToRefresh.add(job.agent);
      }
    }
    prevJobStatesRef.current = nextMap;
    for (const target of agentsToRefresh) {
      const existing = balanceRefreshTimersRef.current.get(target);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        balanceRefreshTimersRef.current.delete(target);
        void refreshBalance(target);
      }, 1200);
      balanceRefreshTimersRef.current.set(target, timer);
    }
  }, [snapshot?.jobs, refreshBalance]);

  // Refresh active agent balance when switching tabs if older than 60s
  useEffect(() => {
    if (!hasSnapshot || !agent) return;
    const current = balancesRef.current?.[agent];
    const fetchedMs = current?.fetchedAt ? Date.parse(current.fetchedAt) : 0;
    if (!Number.isFinite(fetchedMs) || Date.now() - fetchedMs > 60_000) {
      void refreshBalance(agent);
    }
  }, [hasSnapshot, agent, refreshBalance]);

  useEffect(() => () => {
    for (const timer of balanceRefreshTimersRef.current.values()) clearTimeout(timer);
    balanceRefreshTimersRef.current.clear();
  }, []);

  const currentTheme = snapshot?.preferences?.theme || 'system';
  const toggleTheme = useCallback(() => {
    const prefersDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const effective = currentTheme === 'system' ? (prefersDark ? 'dark' : 'light') : currentTheme;
    const next = effective === 'dark' ? 'light' : 'dark';
    void perform(() => api.preferences({ theme: next }), next === 'dark' ? '已切换至深色模式' : '已切换至浅色模式');
  }, [currentTheme, perform]);

  if (authNeeded && !isDesktop) return <div className="app-shell" data-engine="claude" data-theme={currentTheme || 'system'}><div className="web-auth-screen">
    <Layers3 size={32} />
    <strong>TrioDock 网页控制台</strong>
    <p className="muted">请输入本地后端启动时打印（或桌面端设置页中复制）的 64 位访问令牌。</p>
    <form className="web-auth-form" onSubmit={async event => {
      event.preventDefault();
      setAuthError('');
      try {
        await authenticateWeb(webTokenInput);
        setAuthNeeded(false);
        setWebTokenInput('');
        const next = await api.snapshot();
        hydratePreferences(next?.preferences);
        setSnapshot(next);
      } catch (error) {
        setAuthError(error.message || '令牌无效');
      }
    }}>
      <input type="password" placeholder="粘贴访问令牌…" value={webTokenInput} onChange={event => setWebTokenInput(event.target.value)} required autoFocus />
      <Button variant="primary">进入看板</Button>
    </form>
    {authError && <p className="inline-notice" role="alert">{authError}</p>}
  </div></div>;
  if (!snapshot) return <div className="loading" data-theme={currentTheme || 'system'}><Layers3 size={30} /><strong>TrioDock</strong><p>{isDesktop ? '正在加载工作台…' : '正在连接本地后端服务…'}</p></div>;
  const pick = scope => perform(() => api.pickWorkspace(typeof scope === 'string' ? scope : undefined));
  const select = id => { setEvents([]); setSelected(id); };
  const openConversation = thread => {
    const hasProject = projectsFor(snapshot, thread.agent).some(project => project.id === thread.workspaceId);
    changeAgentView(thread.agent, {
      taskId: thread.id,
      workspaceId: hasProject ? thread.workspaceId : undefined,
      ...(thread.focusTurnId || Number.isInteger(thread.focusTurnIndex) ? {
        focusTurnId: thread.focusTurnId || '',
        focusTurnIndex: Number.isInteger(thread.focusTurnIndex) ? thread.focusTurnIndex : undefined,
        focusNonce: Date.now(),
      } : {}),
    });
    onNav(thread.agent);
  };
  const assignTaskToAgent = (targetAgent, task) => {
    const cleanTarget = String(task?.workspace || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
    const matchedWs = cleanTarget
      ? snapshot.workspaces.find(w => {
        const wp = String(w.path || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
        return wp && (cleanTarget === wp || cleanTarget.startsWith(wp + '/'));
      })
      : null;
    const title = String(task?.title || '').trim();
    const desc = String(task?.description || '').trim();
    const promptLines = [
      title,
      desc && desc !== title ? `补充说明：${desc}` : '',
      task?.handoffTo ? `后续要求：${task.handoffTo}` : '',
    ].filter(Boolean);
    const promptText = promptLines.join('\n').trim();
    const wsId = matchedWs?.id || '';
    saveDraft(`${targetAgent}:${wsId || 'new'}`, promptText);
    changeAgentView(targetAgent, { taskId: '', workspaceId: wsId || undefined, prompt: promptText });
    onNav(targetAgent);
    showNotice(`已指派给 ${providers[targetAgent] || targetAgent}，确认后发送`);
  };
  const connect = async agent => {
    if (testing[agent]) return;
    setTesting(previous => ({ ...previous, [agent]: true }));
    try {
      await perform(async () => {
        const check = await api.connect(agent);
        showNotice(check.text, !check.ok);
      });
    } finally {
      setTesting(previous => ({ ...previous, [agent]: false }));
    }
  };
  const agentTask = snapshot.jobs.find(job => job.id === selected);
  const theme = snapshot.preferences.theme;
  const colorTheme = snapshot.preferences.colorTheme || 'auto';
  const wallpaperStyle = snapshot.preferences.wallpaperStyle || 'soft';
  const linkOpenMode = snapshot.preferences.linkOpenMode === 'external' ? 'external' : 'sidebar';
  if (typeof window !== 'undefined') window.__triodockLinkOpenMode = linkOpenMode;
  const activeFloral = resolveFloralTheme(colorTheme, agent);
  const selectedBoardWorkspace = workspace ? snapshot.workspaces.find(item => item.id === workspace) : null;

  return <NoticeContext.Provider value={notice}><div className="app-shell" data-engine={agent||"workbench"} data-floral={activeFloral.id} data-wallpaper={wallpaperStyle} data-collapsed={collapsed} data-kb-open={kbOpen ? 'true' : undefined} data-theme={theme} data-motion={snapshot.preferences.motion} style={{ '--sidebar-width': `${leftSidebarWidth}px` }}>
    <div className="floral-backdrop" aria-hidden="true" style={wallpaperStyle !== 'off' ? { backgroundImage: `url(${activeFloral.wallpaper})` } : undefined} />
    <Sidebar key={page} {...{ perform, snapshot, page, workspace, onNav, pick, agentView, collapsed, leftCollapsing }} onClose={() => setCollapsed(true)} onStartResize={handleLeftResizerPointerDown} onResetWidth={resetLeftSidebarWidth} onEdgeReopen={handleLeftEdgeReopen} changeAgentView={patch => { changeAgentView(agent, patch); if (patch.taskId !== undefined && typeof window !== 'undefined' && window.innerWidth <= 768) setCollapsed(true); }} />
    {!collapsed && (
      <button
        type="button"
        className="mobile-backdrop"
        aria-label="收起侧边栏"
        onClick={() => setCollapsed(true)}
      />
    )}
    <div className={`main-shell${agent ? ' is-native' : ''}`}>
      {!agent && <header className="titlebar"><div className="breadcrumbs"><button className="icon-button sidebar-toggle" aria-label="切换工程侧栏" aria-controls="workspace-sidebar" aria-expanded={!collapsed} onClick={toggleSidebar}><PanelLeft size={15}/></button><span className="workbench-crumb-root">工作台</span><ChevronRight size={13} className="workbench-crumb-sep" /><strong>{pages[page][0]}</strong>{(page === 'board' || page === 'flow') && selectedBoardWorkspace && <><ChevronRight size={13} /><span className="breadcrumb-filter" title={selectedBoardWorkspace.path}><span>{selectedBoardWorkspace.name}</span><button type="button" className="breadcrumb-filter-clear" aria-label="清除工作区筛选" title="切换为所有工作区" onClick={() => onNav(page, '')}><X size={11} /></button></span></>}</div>
        {isDesktop && <div className="window-actions"><button aria-label="最小化" onClick={() => api.chrome('min')}><Minus size={14} /></button><button aria-label="最大化或还原" onClick={() => api.chrome('max')}><Square size={12} /></button><button aria-label="关闭窗口" className="close" onClick={() => api.chrome('close')}><X size={16} /></button></div>}
      </header>}
      <main key={page}>
        {agent && <AgentWorkspace agent={agent} snapshot={snapshot} view={agentView} change={(patch, scope) => changeAgentView(agent, patch, scope)} perform={perform} openSettings={() => onNav('settings')} onNav={onNav} onToggleTheme={toggleTheme} onSelect={select} collapsed={collapsed} toggleSidebar={toggleSidebar} balance={balances[agent]} balanceLoading={Boolean(balanceLoading[agent] || balanceLoading.all)} refreshBalance={refreshBalance} onOptimisticJob={upsertJob} />}
        {page === 'board' && <ProgressBoard snapshot={snapshot} workspace={workspace} perform={perform} onClearWorkspace={() => onNav('board', '')} onAssignTask={assignTaskToAgent} />}
        {page === 'extensions' && <ExtensionsPage onNotice={msg => showNotice(msg)} />}
        {page === 'stats' && <ContextOverview snapshot={snapshot} onOpenConversation={openConversation} />}
        {page === 'flow' && <WorkflowPage {...{ snapshot, workspace, perform, balances }} onCreate={initial => setForm({ initial })} onSelect={select} open={onNav} settings={() => onNav('settings')} />}
        {page === 'agents' && <section className="page"><div className="page-heading"><div><h1>Agent</h1><p>查看各 Agent 的连接、余额额度与当前执行情况。</p></div><Button icon={RotateCcw} disabled={Boolean(balanceLoading.all)} onClick={() => loadBalances(true)}>{balanceLoading.all ? '刷新中…' : '刷新全部余额'}</Button></div><AgentCards snapshot={snapshot} open={onNav} connect={connect} openSettings={() => onNav('settings')} balances={balances} />
          <div className="section-heading"><h2><Clock3 size={17} /> 最近任务</h2></div>{snapshot.jobs.length > 0 ? <Rows jobs={snapshot.jobs.slice(0, 30)} onSelect={select} /> : <div className="empty">暂无运行记录</div>}</section>}
        {page === 'inbox' && <InboxPage
          jobs={snapshot.jobs}
          archives={snapshot.conversationArchives}
          savedMarkers={snapshot.preferences?.readMarkers}
          onSelect={select}
          onOpenConversation={openConversation}
          onMarkRead={job => markJobRead(job.id, job.updated, snapshot.preferences?.readMarkers)}
          onMarkAllRead={list => {
            for (const job of list) markJobRead(job.id, job.updated, snapshot.preferences?.readMarkers);
            showNotice(`已将 ${list.length} 条异常标为已读`);
          }}
        />}
        {page === 'settings' && <SettingsPage {...{ snapshot, perform, pick, connect, testing, openConversation }} onOpenShortcuts={() => setShortcutsOpen(true)} />}
      </main>
    </div>
    {form && <CreateTask snapshot={snapshot} initial={form.initial} workspace={workspace} onClose={() => setForm(null)} perform={perform}
      onSubmit={job => { setForm(null); setPage('flow'); if (job) select(job.id); }} />}
    {agentTask && <Detail key={selected} job={agentTask} jobs={snapshot.jobs} events={events} perform={perform} onSelect={select} onOpenConversation={openConversation} onClose={() => setSelected(null)} allowManualOpen={!agent} />}
    <QuickSwitcher
      open={quickOpen}
      onClose={() => setQuickOpen(false)}
      snapshot={snapshot}
      agent={agent}
      onOpenConversation={openConversation}
      onNewChat={() => {
        if (agent) {
          changeAgentView(agent, { taskId: null });
          requestAnimationFrame(() => document.querySelector('.agent-composer textarea')?.focus());
        } else setForm({});
      }}
      onNav={onNav}
      onOpenSidebarTab={tab => {
        if (!agent) return;
        changeAgentView(agent, {
          changesOpen: true,
          rightSidebarTab: tab,
          ...(tab === 'review' ? { changeTurn: undefined, changeFile: undefined, changePreview: null } : {}),
        });
      }}
      onToggleTheme={toggleTheme}
      onSelectFloralTheme={id => {
        const label = id === 'auto' ? '已切换为随引擎六色花语' : `已切换至「${FLORAL_THEMES.find(item => item.id === id)?.name || id}」主题`;
        void perform(() => api.preferences({ colorTheme: id }), label);
      }}
      onRefreshBalances={() => void loadBalances(true)}
      onOpenShortcuts={() => setShortcutsOpen(true)}
    />
    <ShortcutSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
  </div></NoticeContext.Provider>;
}

createRoot(document.getElementById('root')).render(
  <RuiTooltipProvider selector="[data-tooltip]">
    <App />
  </RuiTooltipProvider>,
);

if (
  !isDesktop
  && typeof window !== 'undefined'
  && 'serviceWorker' in navigator
  && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  });
}
