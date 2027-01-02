import { existsSync, readFileSync, statSync } from 'node:fs';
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
  '6. 打开与操作网页规范：当用户要求打开某个网站/网页时，调用 open_browser_url({ url, browser? })（若用户指定 Chrome 或 Edge，传 browser="chrome"|"edge"；未指定且偏好为 external 时默认打开 Chrome；否则在 TrioDock 右侧边栏内置浏览器打开）。操控日常 Chrome/Edge 时：支持通过 browser_list_tabs() 同时列出已连接的 Chrome 和 Edge 标签页（每条带 browser 字段），调用其它 browser_* 工具时可显式传 browser="chrome"|"edge" 或传入 tabId 自动路由到对应浏览器，避免搞混 Chrome/Edge。同时必须遵循静默不抢焦点原则：默认保持 active=false（后台打开到 Agy 分组）、focusWindow=false、activate=false；使用 mode="cdp"/browser_press_key/browser_eval 后必须调用 browser_detach 隐藏黄色调试条；严禁模拟桌面鼠标键盘点击浏览器界面。',
  '7. 桌面操控（Cua Driver / trycua/cua）：当用户要求操作本机桌面应用或窗口（非网页）时，先调用 computer_status；用 computer_list_windows / computer_list_apps 找到目标，再用 computer_get_window_state 读取最新 UI 元素树（element_token 形如 s0000001:12）与截图；点击/输入优先用 element_token，其次用截图坐标。每次操作后重新读取状态验证结果，不要凭记忆断言成功。默认后台投递不抢焦点，仅在后台方式不可用时才使用 computer_bring_to_front；不要用 computer_* 操作用户的日常浏览器标签页（用 browser_*）。涉及删除、付款、发送消息、修改账号或输入密码等高风险动作前必须先征得用户确认。',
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
    socket.setTimeout(50000, () => {
      const err = new Error(`TrioDock MCP 请求超时未响应（${action}，50s）；后台操作可能仍在执行，请先检查状态再决定是否重试。`);
      finish(err);
      socket.destroy();
    });
    socket.on('error', error => finish(new Error(`无法连接 TrioDock，请确认工作台或后端服务已启动（${error.code || error.message}）`)));
    socket.on('connect', () => socket.write(`${JSON.stringify({ token, action, data })}\n`));
    socket.setEncoding('utf8');
    socket.on('data', chunk => { response += chunk; });
    socket.on('end', () => {
      if (!response.trim()) return finish(new Error(`TrioDock MCP 连接已提前断开（空响应，${action}）`));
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

const MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024;
const SCREENSHOT_TOOLS = new Set([
  'browser_screenshot', 'sidebar_browser_screenshot',
  'computer_get_desktop_state', 'computer_get_window_state', 'computer_call',
]);

function buildMcpContent(name, value) {
  const content = [{ type: 'text', text: JSON.stringify(value ?? null) }];
  if (SCREENSHOT_TOOLS.has(name)) {
    const filePath = typeof value?.savedPath === 'string' ? value.savedPath : (typeof value?.path === 'string' ? value.path : '');
    if (filePath && existsSync(filePath)) {
      try {
        const size = statSync(filePath).size;
        if (size > 0 && size <= MAX_INLINE_IMAGE_BYTES) {
          content.push({
            type: 'image',
            data: readFileSync(filePath).toString('base64'),
            mimeType: 'image/png',
          });
        }
      } catch {}
    }
  }
  return { content };
}

function register(name, description, inputSchema) {
  mcp.registerTool(name, { description, inputSchema }, async data => {
    try {
      const value = await bridge(name, data);
      return buildMcpContent(name, value);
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
const browserOpt = { browser: z.enum(['chrome', 'edge']).optional().describe('可选：指定 chrome 或 edge；省略时按 tabId 自动匹配，list_tabs/status 会汇总全部已连接浏览器') };
register('browser_status', '检查 Agy Browser Bridge（Chrome/Edge 扩展）连接状态、控制开关及当前活动标签页。', { ...browserOpt });
register('browser_list_tabs', '列出日常 Chrome/Edge 浏览器已打开的标签页（id、title、url、active、windowId、browser）。', { ...browserOpt });
register('browser_new_tab', '在日常 Chrome/Edge 浏览器打开新标签页（默认后台静默打开并加入 Agy 分组）。', {
  ...browserOpt,
  url: z.string().optional().describe('要打开的网址，默认 about:blank'),
  active: z.boolean().optional().describe('是否切换到前台，默认 false'),
  grouped: z.boolean().optional().describe('是否放入 Agy 标签组'),
  waitForLoad: z.boolean().optional().describe('是否等待页面加载完成'),
});
register('browser_navigate', '在日常 Chrome/Edge 浏览器指定或当前标签页导航到 URL。', {
  ...browserOpt,
  url: z.string().describe('目标网址'),
  tabId: z.number().optional().describe('可选标签页 ID'),
  waitForLoad: z.boolean().optional().describe('是否等待加载完成，默认 true'),
});
register('browser_switch_tab', '在日常 Chrome/Edge 浏览器按 tabId 切换标签页（默认不抢占窗口焦点）。', {
  ...browserOpt,
  tabId: z.number().describe('目标标签页 ID'),
  focusWindow: z.boolean().optional().describe('是否同时置顶浏览器窗口，默认 false'),
});
register('browser_close_tab', '关闭日常 Chrome/Edge 浏览器指定或当前标签页。', {
  ...browserOpt,
  tabId: z.number().optional().describe('可选标签页 ID'),
});
register('browser_snapshot', '获取日常 Chrome/Edge 标签页的可交互元素快照（带稳定 ref 如 e1/e2）及正文摘要。', {
  ...browserOpt,
  tabId: z.number().optional(),
  maxElements: z.number().optional(),
  maxTextChars: z.number().optional(),
});
register('browser_get_text', '提取日常 Chrome/Edge 标签页的正文或指定 CSS 选择器可见文本。', {
  ...browserOpt,
  tabId: z.number().optional(),
  selector: z.string().optional(),
  maxChars: z.number().optional(),
});
register('browser_click', '在日常 Chrome/Edge 标签页点击元素（默认 mode="dom" 不弹调试条，需要可信事件用 mode="cdp"）。', {
  ...browserOpt,
  tabId: z.number().optional(),
  ref: z.string().optional(),
  selector: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  mode: z.enum(['dom', 'cdp']).optional(),
});
register('browser_type', '在日常 Chrome/Edge 标签页的输入框输入文字。', {
  ...browserOpt,
  tabId: z.number().optional(),
  ref: z.string().optional(),
  selector: z.string().optional(),
  text: z.string().describe('要输入的文字'),
  clear: z.boolean().optional(),
  submit: z.boolean().optional(),
  mode: z.enum(['dom', 'cdp']).optional(),
});
register('browser_press_key', '在日常 Chrome/Edge 标签页发送可信按键（通过 chrome.debugger）。', {
  ...browserOpt,
  tabId: z.number().optional(),
  key: z.string().describe('按键名称，如 Enter、Escape、Tab'),
});
register('browser_scroll', '滚动日常 Chrome/Edge 标签页或将指定元素滚入视野。', {
  ...browserOpt,
  tabId: z.number().optional(),
  direction: z.enum(['down', 'up', 'top', 'bottom']).optional(),
  amount: z.number().optional(),
  ref: z.string().optional(),
  selector: z.string().optional(),
});
register('browser_eval', '在日常 Chrome/Edge 标签页上下文执行 JS 表达式并返回 JSON 值（通过 chrome.debugger）。', {
  ...browserOpt,
  tabId: z.number().optional(),
  expression: z.string().describe('JavaScript 表达式'),
  awaitPromise: z.boolean().optional(),
});
register('browser_screenshot', '截取日常 Chrome/Edge 标签页 PNG（支持后台静默截取 mode="cdp"，不抢焦点），保存本地并直接返回图片内容供模型查看缩略图与画面。', {
  ...browserOpt,
  tabId: z.number().optional(),
  outputPath: z.string().optional(),
  mode: z.enum(['tab', 'cdp']).optional(),
  fullPage: z.boolean().optional(),
  activate: z.boolean().optional(),
});
register('browser_detach', '断开 chrome.debugger 以隐藏浏览器顶部调试横幅。', {
  ...browserOpt,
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
register('sidebar_browser_screenshot', '截取 TrioDock 侧边栏当前网页 PNG，保存本地并直接返回图片内容供模型查看画面。', {});

// 2.5 RelaySSH 远程服务器 MCP 工具（通过本机 RelaySSH 后端执行，支持按需自动启动）
register('ssh_status', '查看 RelaySSH 后端运行状态、已配置服务器列表、活跃持久会话及 MCP 接入状态。', {});
register('ssh_list_servers', '列出 RelaySSH 中已配置的 SSH 服务器（名称、主机、用户、端口等，不含密码/私钥）和当前活跃会话。', {});
register('ssh_test', '测试指定 SSH 服务器的连通性（后端未运行时自动启动）。', {
  server: z.string().trim().min(1).max(160).describe('服务器名称或标识（来自 ssh_list_servers）'),
});
register('ssh_health_check', '对指定 SSH 服务器执行健康体检（运行时间、内存、磁盘等）。', {
  server: z.string().trim().min(1).max(160).describe('服务器名称或标识'),
  detailed: z.boolean().optional().describe('是否采集更详细的体检信息'),
});
register('ssh_session_start', '在指定 SSH 服务器开启持久会话（保留 cwd 与环境变量）。', {
  server: z.string().trim().min(1).max(160).describe('服务器名称或标识'),
  name: z.string().trim().max(80).optional().describe('可选会话名称'),
});
register('ssh_session_close', '关闭指定持久 SSH 会话。', {
  session: z.string().trim().min(1).max(160).describe('会话 ID'),
});
register('ssh_exec', '通过 RelaySSH 在远端服务器或指定持久会话中执行命令。', {
  server: z.string().trim().max(160).optional().describe('目标服务器名称（未传 session 时必填）'),
  session: z.string().trim().max(160).optional().describe('持久会话 ID（传了可保留 cwd 与环境变量）'),
  command: z.string().min(1).max(12000).describe('要执行的远端命令'),
  timeout: z.number().int().min(1000).max(40_000).optional().describe('超时毫秒数（默认 15000，上限 40000）'),
});
register('ssh_history', '查看 RelaySSH 最近的 SSH 命令执行历史。', {
  server: z.string().trim().max(160).optional().describe('可选：按服务器名称筛选'),
  limit: z.number().int().min(1).max(50).optional().describe('返回条数上限（默认 12）'),
});

// 3. 桌面操控工具（基于开源 Cua Driver / trycua/cua，通过本机 cua-driver 守护进程执行）
const cuaWindowFields = {
  pid: z.number().int().describe('目标进程 ID（来自 computer_list_windows / computer_list_apps）'),
  window_id: z.number().int().describe('目标窗口 HWND（来自 computer_list_windows 或 launch_app 返回值）'),
  session: z.string().optional().describe('可选会话标签，多次调用保持一致可复用驱动侧快照状态'),
};
const cuaOptionalTarget = {
  pid: z.number().int().optional(),
  window_id: z.number().int().optional(),
  element_token: z.string().optional().describe('来自最近一次 computer_get_window_state 的元素引用，形如 s0000001:12'),
  x: z.number().optional().describe('窗口截图内 X 坐标（与 y 同时提供）'),
  y: z.number().optional().describe('窗口截图内 Y 坐标（与 x 同时提供）'),
  scope: z.enum(['window', 'desktop']).optional().describe('坐标范围：window 为窗口局部（默认），desktop 为整个屏幕'),
  session: z.string().optional(),
};
register('computer_status', '检查本机 Cua Driver（trycua/cua）是否已安装、版本、守护进程与自启动状态；使用任何桌面操控工具前先调用。', {});
register('computer_list_apps', '列出本机正在运行与已安装的 Windows 应用（pid、窗口、launch_path 等），用于确定要操作的应用。只读操作。', {
  defaults_only: z.boolean().optional().describe('仅返回默认应用摘要，跳过完整清单'),
  session: z.string().optional(),
});
register('computer_list_windows', '列出当前顶层窗口（pid、window_id、标题、应用名、位置、是否最小化/在屏），用于确定要操作的目标窗口。只读操作。', {
  app: z.string().optional().describe('按应用名包含匹配过滤（不区分大小写）'),
  pid: z.number().int().optional(),
  on_screen_only: z.boolean().optional(),
  session: z.string().optional(),
});
register('computer_active_context', '读取当前前台应用与窗口（不抓取界面树）。只读操作。', {
  session: z.string().optional(),
});
register('computer_get_desktop_state', '截取整个桌面屏幕并返回 PNG 图片、屏幕与截图尺寸等坐标信息（max_image_dimension 可限制长边像素）。只读操作，不抢焦点。', {
  display_id: z.string().optional().describe('显示器名称，默认 primary'),
  max_image_dimension: z.number().int().optional().describe('截图长边像素上限，0 为原始分辨率'),
  metadata_only: z.enum(['display', 'pointer']).optional().describe('只读取屏幕尺寸或指针位置，不截图'),
  region: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional().describe('按原始分辨率裁剪区域'),
  session: z.string().optional(),
});
register('computer_get_window_state', '读取指定窗口的 UI 自动化元素树（tree_markdown，含 <snapshot_id>:N 形式的 element_token）与 PNG 截图。点击/输入前先读取；每次操作后重新读取以验证结果。', {
  ...cuaWindowFields,
  query: z.string().optional().describe('仅返回匹配行及祖先（不区分大小写，a|b 表示任一）'),
  max_elements: z.number().int().optional(),
  include_screenshot: z.boolean().optional().describe('是否包含截图，默认 true'),
  include_accessibility_tree: z.boolean().optional().describe('是否包含 UI 元素树，默认 true'),
  max_image_dimension: z.number().int().optional(),
  since: z.string().optional().describe('传入上次 snapshot_id 或 "latest" 仅返回差异'),
  tree_format: z.enum(['markdown', 'elements']).optional(),
  max_depth: z.number().int().optional(),
  timeout_ms: z.number().int().optional(),
});
register('computer_launch_app', '启动本机应用（默认后台启动、不抢焦点）。可用 name（开始菜单应用名）、path（exe 路径）、launch_path（list_apps 返回值）、bundle_id/aumid 或 urls 打开链接。', {
  name: z.string().optional(),
  path: z.string().optional(),
  launch_path: z.string().optional(),
  bundle_id: z.string().optional(),
  aumid: z.string().optional(),
  urls: z.array(z.string()).optional().describe('用默认浏览器打开的 URL 列表'),
  additional_arguments: z.array(z.string()).optional(),
  start_minimized: z.boolean().optional(),
  creates_new_application_instance: z.boolean().optional(),
  session: z.string().optional(),
});
register('computer_click', '点击窗口元素或坐标。优先用 element_token（UIA 操作，可后台/最小化窗口生效）；否则提供 pid/window_id + x/y，或 scope="desktop" 加屏幕坐标。', {
  ...cuaOptionalTarget,
  button: z.enum(['left', 'right', 'middle']).optional().describe('鼠标按键，默认 left'),
  count: z.number().int().min(1).max(3).optional().describe('点击次数：1 单击、2 双击、3 三击'),
  action: z.enum(['select', 'expand', 'collapse', 'toggle', 'invoke']).optional().describe('element_token 的 UIA 动作'),
  modifier: z.array(z.string()).optional().describe('按住修饰键：ctrl / shift / alt / win'),
  delivery_mode: z.string().optional().describe('默认 background（后台优先）；必要时可用 foreground'),
});
register('computer_type_text', '在已聚焦控件或指定 element_token / 坐标输入文字（支持中文，自动处理特殊字符）。输入后用 computer_get_window_state 验证。', {
  ...cuaOptionalTarget,
  text: z.string().describe('要输入的文字'),
  literal: z.boolean().optional().describe('按字面输入，不修剪末尾类似标签的文本'),
  delay_ms: z.number().int().optional().describe('逐字符输入间隔毫秒，默认 0'),
  delivery_mode: z.string().optional(),
});
register('computer_press_key', '按下并释放单个按键或组合键（如 key="enter"、key="c" + modifiers=["ctrl"]），可带 element_token 或坐标先聚焦，或 scope="desktop" 发给前台应用。', {
  ...cuaOptionalTarget,
  key: z.string().describe('按键名：enter/return、tab、escape、backspace、up/down/left/right、space、delete、home、end、pageup、pagedown、f1-f12 或单字符'),
  modifiers: z.array(z.string()).optional().describe('ctrl / shift / alt / win'),
  delivery_mode: z.string().optional(),
});
register('computer_scroll', '滚动目标窗口或控件（direction: up/down/left/right，amount 为滚动格数，默认 3）。', {
  ...cuaOptionalTarget,
  direction: z.enum(['up', 'down', 'left', 'right']),
  amount: z.number().int().optional(),
  by: z.string().optional().describe('滚动粒度，默认 line'),
  delivery_mode: z.string().optional(),
});
register('computer_set_value', '通过 UIA ValuePattern 直接设置输入框/下拉框元素的文本值（需 element_token）。不抢焦点，适合原生 Win32 编辑框。', {
  element_token: z.string().describe('来自最近一次 computer_get_window_state 的元素引用'),
  pid: z.number().int().optional(),
  window_id: z.number().int().optional(),
  value: z.string().describe('新值'),
  session: z.string().optional(),
});
register('computer_drag', '在窗口截图坐标或桌面坐标间拖拽（from_x/from_y → to_x/to_y，或 path 经过多个航点），用于拖动、框选、调整窗口。', {
  ...cuaOptionalTarget,
  from_x: z.number(),
  from_y: z.number(),
  to_x: z.number(),
  to_y: z.number(),
  path: z.array(z.array(z.number())).optional().describe('[[x,y], ...] 连续路径航点（2-400 个）'),
  duration_ms: z.number().int().optional(),
  button: z.enum(['left', 'right', 'middle']).optional(),
  modifier: z.array(z.string()).optional(),
  delivery_mode: z.string().optional(),
});
register('computer_hover', '将（代理）指针移动到指定窗口坐标或桌面坐标并悬停，用于显示悬停工具栏/提示。', {
  ...cuaOptionalTarget,
  x: z.number(),
  y: z.number(),
  delivery_mode: z.string().optional(),
});
register('computer_bring_to_front', '把指定进程/窗口切到系统前台（会抢占焦点，破坏后台静默原则）。仅在后台投递返回 background_unavailable 且重试无效时使用。', {
  pid: z.number().int().describe('目标进程 ID'),
  window_id: z.number().int().optional(),
  session: z.string().optional(),
});
register('computer_call', '调用其它已注册的 Cua Driver 工具（高级逃生通道，如 run_steps、invoke_menu、clipboard_write、drag、browser_window_tabs 等）；tool 名称可通过 cua-driver list-tools 查看，args 为工具的 JSON 参数。禁止调用 kill_app、clipboard_read、set_config 等高风险工具。', {
  tool: z.string().describe('Cua Driver 工具名称（snake_case）'),
  args: z.record(z.string(), z.unknown()).optional().describe('传给该工具的 JSON 参数对象'),
});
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
