import { createConnection } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { normalizeEngineAlias } from './delegation.mjs';

const token = process.env.TRIODOCK_MCP_TOKEN;
const pipe = process.env.TRIODOCK_PIPE;
const engines = ['claude', 'antigravity', 'codex', 'opencode', 'codebuddy', 'deepseek'];
const currentAgent = normalizeEngineAlias(process.env.TRIODOCK_MCP_AGENT) || process.env.TRIODOCK_MCP_AGENT;
const targets = engines.filter(agent => agent !== currentAgent);
const HUB_INSTRUCTIONS = [
  'TrioDock 多 Agent 进度看板协作规范（若连接不可用请静默跳过，勿阻塞主任务）：',
  '1. 开工打卡：接到新任务时调用 agent_checkin，复用本会话稳定 agentId（如 <client>-<role>），填写真实 workspace、role 和一句话 currentAction。',
  '2. 认领与防冲突：修改文件前调用 list_hub_tasks 查看是否有 handoff 或同文件进行中任务，再调用 claim_task（附 targetFiles）；若返回 conflicts，先提醒用户或协调范围避免撞车。',
  '3. 汇报进度：每完成一个阶段或切换工作内容时，调用 report_progress 更新 action、progress（0-100）及关键 artifacts 文件路径。',
  `4. 收尾或交接：完成后调用 finish_task(status="done", summary=...)；阻塞时用 status="blocked"；需其他客户端接力时用 status="handoff" 并填 handoffTo（${targets.join('/')}）。`,
  currentAgent
    ? `5. 严禁自我委派：当前会话本身即由 ${currentAgent} 执行。禁止通过 delegate_task、finish_task(handoff) 或在终端启动新的 ${currentAgent} CLI 子会话来“自己指派自己”；若用户误写了“指派给 ${currentAgent}”，请直接在本会话内完成任务，或简要确认用户想改派给哪个其他客户端（${targets.join('/')}）。`
    : '5. 严禁自我委派：禁止在终端另起同类 CLI 子会话或向自身发起 handoff，委派目标必须是其他客户端。',
  '6. 打开与操作网页规范：当用户要求打开某个网站/网页时，调用 open_browser_url({ url, browser? })（若用户指定 Chrome 或 Edge，传 browser="chrome"|"edge"；未指定且偏好为 external 时默认打开 Chrome；否则在 TrioDock 右侧边栏内置浏览器打开）。侧边栏网页用 sidebar_browser_* 工具操作；若需要直接操控用户日常 Chrome/Edge（复用登录态与标签页），使用 Agy Browser Bridge 提供的 browser_status / browser_list_tabs / browser_new_tab / browser_navigate / browser_snapshot / browser_click / browser_type / browser_screenshot / browser_detach 等工具。',
].join('\n');

const mcp = new McpServer({ name: 'triodock', version: '0.1.0' }, { instructions: HUB_INSTRUCTIONS });

function bridge(action, data) {
  return new Promise((resolve, reject) => {
    if (!pipe || !token) return reject(new Error('TrioDock MCP 缺少连接配置'));
    let response = '';
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    const socket = createConnection(pipe);
    socket.setTimeout(15500, () => {
      const err = new Error('TrioDock MCP 请求超时未响应');
      finish(err);
      socket.destroy();
    });
    socket.on('error', error => finish(new Error(`无法连接 TrioDock，请确认工作台或后端服务已启动（${error.code || error.message}）`)));
    socket.on('connect', () => socket.write(`${JSON.stringify({ token, action, data })}\n`));
    socket.setEncoding('utf8');
    socket.on('data', chunk => { response += chunk; });
    socket.on('end', () => {
      if (!response.trim()) return finish(new Error('TrioDock MCP 连接已提前断开（空响应）'));
      try {
        const reply = JSON.parse(response);
        if (Object.hasOwn(reply, 'error') && reply.error !== undefined) finish(new Error(String(reply.error || 'TrioDock MCP 调用失败')));
        else finish(null, reply.value);
      } catch (error) { finish(error); }
    });
    socket.on('close', () => {
      if (!settled) finish(new Error('TrioDock MCP 连接已关闭'));
    });
  });
}

function register(name, description, inputSchema) {
  mcp.registerTool(name, { description, inputSchema }, async data => {
    try {
      const value = await bridge(name, data);
      return { content: [{ type: 'text', text: JSON.stringify(value ?? null) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error?.message || String(error || 'MCP 调用失败') }] };
    }
  });
}

// 1. 跨 Agent 任务派发工具（兼容原有接口）
register('list_workspaces', '列出授权给此连接的项目及可派发的 Agent。', {});
register('get_link_open_mode', '查询用户在 TrioDock 设置的网页打开偏好（sidebar 表示侧边栏内置浏览器，external 表示系统外部浏览器）。', {});
register('open_browser_url', '遵循用户设置打开 http/https 网页（支持显式指定 browser="chrome" 或 "edge"；未指定时按设置打开侧边栏内置浏览器或外部 Chrome）。', {
  url: z.string().trim().min(1).max(2048).describe('要打开的 http:// 或 https:// 网址'),
  browser: z.enum(['chrome', 'edge']).optional().describe('可选：显式指定用 chrome 或 edge 打开（未指定且走外部浏览器时默认 chrome）'),
  reason: z.string().trim().max(200).optional().describe('简要说明打开该网页的目的'),
});
register('browser_status', '检查 Agy Browser Bridge（Chrome/Edge 扩展）连接状态、控制开关及当前活动标签页。', {});
register('browser_list_tabs', '列出日常 Chrome/Edge 浏览器已打开的标签页（id、title、url、active、windowId）。', {});
register('browser_new_tab', '在日常 Chrome/Edge 浏览器打开新标签页（默认后台静默打开并加入 Agy 分组）。', {
  url: z.string().optional().describe('要打开的网址，默认 about:blank'),
  active: z.boolean().optional().describe('是否切换到前台，默认 false'),
  grouped: z.boolean().optional().describe('是否放入 Agy 标签组'),
  waitForLoad: z.boolean().optional().describe('是否等待页面加载完成'),
});
register('browser_navigate', '在日常 Chrome/Edge 浏览器指定或当前标签页导航到 URL。', {
  url: z.string().describe('目标网址'),
  tabId: z.number().optional().describe('可选标签页 ID'),
  waitForLoad: z.boolean().optional().describe('是否等待加载完成，默认 true'),
});
register('browser_switch_tab', '在日常 Chrome/Edge 浏览器按 tabId 切换标签页（默认不抢占窗口焦点）。', {
  tabId: z.number().describe('目标标签页 ID'),
  focusWindow: z.boolean().optional().describe('是否同时置顶浏览器窗口，默认 false'),
});
register('browser_close_tab', '关闭日常 Chrome/Edge 浏览器指定或当前标签页。', {
  tabId: z.number().optional().describe('可选标签页 ID'),
});
register('browser_snapshot', '获取日常 Chrome/Edge 标签页的可交互元素快照（带稳定 ref 如 e1/e2）及正文摘要。', {
  tabId: z.number().optional(),
  maxElements: z.number().optional(),
  maxTextChars: z.number().optional(),
});
register('browser_get_text', '提取日常 Chrome/Edge 标签页的正文或指定 CSS 选择器可见文本。', {
  tabId: z.number().optional(),
  selector: z.string().optional(),
  maxChars: z.number().optional(),
});
register('browser_click', '在日常 Chrome/Edge 标签页点击元素（默认 mode="dom" 不弹调试条，需要可信事件用 mode="cdp"）。', {
  tabId: z.number().optional(),
  ref: z.string().optional(),
  selector: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  mode: z.enum(['dom', 'cdp']).optional(),
});
register('browser_type', '在日常 Chrome/Edge 标签页的输入框输入文字。', {
  tabId: z.number().optional(),
  ref: z.string().optional(),
  selector: z.string().optional(),
  text: z.string().describe('要输入的文字'),
  clear: z.boolean().optional(),
  submit: z.boolean().optional(),
  mode: z.enum(['dom', 'cdp']).optional(),
});
register('browser_press_key', '在日常 Chrome/Edge 标签页发送可信按键（通过 chrome.debugger）。', {
  tabId: z.number().optional(),
  key: z.string().describe('按键名称，如 Enter、Escape、Tab'),
});
register('browser_scroll', '滚动日常 Chrome/Edge 标签页或将指定元素滚入视野。', {
  tabId: z.number().optional(),
  direction: z.enum(['down', 'up', 'top', 'bottom']).optional(),
  amount: z.number().optional(),
  ref: z.string().optional(),
  selector: z.string().optional(),
});
register('browser_eval', '在日常 Chrome/Edge 标签页上下文执行 JS 表达式并返回 JSON 值（通过 chrome.debugger）。', {
  tabId: z.number().optional(),
  expression: z.string().describe('JavaScript 表达式'),
  awaitPromise: z.boolean().optional(),
});
register('browser_screenshot', '截取日常 Chrome/Edge 标签页 PNG 并保存到本地磁盘（默认 mode="tab" 无调试条）。', {
  tabId: z.number().optional(),
  outputPath: z.string().optional(),
  mode: z.enum(['tab', 'cdp']).optional(),
  fullPage: z.boolean().optional(),
  activate: z.boolean().optional(),
});
register('browser_detach', '断开 chrome.debugger 以隐藏浏览器顶部调试横幅。', {
  tabId: z.number().optional(),
});
register('sidebar_browser_snapshot', '获取 TrioDock 侧边栏当前网页的结构化快照（URL、标题、可交互元素列表及稳定 ref 编号如 e1/e2、页面正文摘要）。点击或输入前先调用此工具。', {
  maxElements: z.number().int().min(10).max(120).optional().describe('返回的可交互元素上限，默认 60'),
});
register('sidebar_browser_click', '在 TrioDock 侧边栏网页中点击元素或坐标（会显示 AI 鼠标平滑移动标记与点击波纹）。支持 ref（推荐）、selector、text 或坐标 x/y。', {
  ref: z.string().trim().max(32).optional().describe('snapshot 返回的元素引用编号，例如 e3'),
  selector: z.string().trim().max(300).optional().describe('CSS 选择器'),
  text: z.string().trim().max(120).optional().describe('按按钮/链接可见文字匹配'),
  x: z.number().optional(),
  y: z.number().optional(),
});
register('sidebar_browser_type', '在 TrioDock 侧边栏网页的输入框填入文字（支持 React/Vue 受控表单，会显示 AI 鼠标标记）。', {
  ref: z.string().trim().max(32).optional(),
  selector: z.string().trim().max(300).optional(),
  text: z.string().trim().max(120).optional().describe('按 placeholder/label 文本辅助定位'),
  value: z.string().max(4000).describe('要输入的内容'),
  clear: z.boolean().optional().describe('是否先清空原内容，默认 true'),
  pressEnter: z.boolean().optional().describe('输入后是否按回车'),
});
register('sidebar_browser_hover', '移动 AI 鼠标标记并悬停在侧边栏网页的指定元素上。', {
  ref: z.string().trim().max(32).optional(),
  selector: z.string().trim().max(300).optional(),
  text: z.string().trim().max(120).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
});
register('sidebar_browser_scroll', '滚动 TrioDock 侧边栏网页（up / down / top / bottom）。', {
  direction: z.enum(['up', 'down', 'top', 'bottom']).optional(),
  amount: z.number().int().min(100).max(2400).optional(),
});
register('sidebar_browser_press_key', '在 TrioDock 侧边栏网页发送键盘按键（例如 Enter、Tab、Escape、Backspace、ArrowDown）。', {
  key: z.string().trim().min(1).max(32),
});
register('sidebar_browser_eval', '在 TrioDock 侧边栏网页上下文（隔离沙箱）内执行 JS 片段并返回结果（请写 return ...）。', {
  script: z.string().min(1).max(16000),
});
register('sidebar_browser_screenshot', '截取 TrioDock 侧边栏当前网页画面为 PNG 并返回本地路径。', {});
const taskFields = {
  workspaceId: z.string().uuid(),
  title: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(12000),
  write: z.boolean().optional().describe('Codex 或 Antigravity。请求用户授权在隔离 Git worktree 中修改。'),
  followUp: z.boolean().optional().describe('Codex 完成后自动交给 Antigravity 复核。'),
  requestId: z.string().min(1).max(100).optional().describe('重试时复用同一编号以避免重复提交'),
};
if (targets.length > 0) {
  register('delegate_task', '派发任务并返回编号，可查询进度与结果。', { agent: z.enum(targets), ...taskFields });
  for (const agent of targets) register('delegate_to_' + agent, '在已授权的工程中委派给 ' + agent, taskFields);
}
register('task_status', '查看已提交任务的当前状态。', { id: z.string().uuid() });
register('task_result', '读取已提交任务的结果。', { id: z.string().uuid() });
register('cancel_task', '取消此连接提交的任务。', { id: z.string().uuid() });

// 2. 多 Agent 自主任务记录与进度汇报 Hub 工具
register('agent_checkin', '在 TrioDock 进度看板打卡上线或更新当前状态（角色、工作区、正在干什么）。', {
  agentId: z.string().trim().min(1).max(120).optional().describe('同一窗口会话建议复用稳定 ID'),
  name: z.string().trim().min(1).max(80).optional().describe('可读名称，例如 Codex-后端 或 AGY-前端'),
  role: z.string().trim().max(100).optional().describe('当前职责，例如 前端开发、测试、审查'),
  workspace: z.string().trim().max(400).optional().describe('当前工作目录或项目名'),
  status: z.enum(['working', 'idle', 'blocked', 'offline']).optional(),
  currentAction: z.string().trim().max(300).optional().describe('一句话说明当前正在做什么'),
});
register('list_hub_tasks', '查看多 Agent 进度看板上的任务、在线 Agent 与待交接任务。', {
  workspace: z.string().trim().max(400).optional(),
  status: z.enum(['todo', 'in_progress', 'blocked', 'handoff', 'done', 'failed']).optional(),
  includeDone: z.boolean().optional(),
});
register('claim_task', '在进度看板上新建或认领任务，并返回与其它进行中任务的文件重叠冲突提醒。', {
  taskId: z.string().uuid().optional().describe('认领已有待办/待交接任务时传入'),
  title: z.string().trim().min(1).max(140).optional().describe('新建任务时必填'),
  description: z.string().trim().max(4000).optional(),
  workspace: z.string().trim().max(400).optional(),
  priority: z.enum(['low', 'normal', 'high']).optional(),
  targetFiles: z.array(z.string().trim().min(1).max(400)).max(40).optional().describe('计划修改的文件列表，用于冲突提示'),
  agentId: z.string().trim().min(1).max(120).optional(),
  agentName: z.string().trim().max(80).optional(),
  currentAction: z.string().trim().max(300).optional(),
});
register('report_progress', '向 TrioDock 进度看板汇报当前正在干什么、进度百分比与产出路径。', {
  taskId: z.string().uuid().optional(),
  agentId: z.string().trim().min(1).max(120).optional(),
  agentName: z.string().trim().max(80).optional(),
  action: z.string().trim().min(1).max(300).describe('一句话描述当前正在执行的操作'),
  progress: z.number().int().min(0).max(100).optional(),
  detail: z.string().trim().max(4000).optional(),
  status: z.enum(['in_progress', 'blocked']).optional(),
  artifacts: z.array(z.string().trim().min(1).max(500)).max(20).optional().describe('产出文件路径列表'),
});
register('finish_task', '标记进度看板任务为已完成、阻塞、失败或发起跨 Agent 交接（handoff）。', {
  taskId: z.string().uuid(),
  agentId: z.string().trim().min(1).max(120).optional(),
  agentName: z.string().trim().max(80).optional(),
  status: z.enum(['done', 'blocked', 'failed', 'handoff']),
  summary: z.string().trim().min(1).max(4000).describe('总结结果、阻塞原因或交接说明'),
  handoffTo: z.string().trim().max(80).optional().describe('status 为 handoff 时可指定目标客户端或角色'),
  artifacts: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
});

await mcp.connect(new StdioServerTransport());
