import { createConnection } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const token = process.env.TRIODOCK_MCP_TOKEN;
const pipe = process.env.TRIODOCK_PIPE;
const HUB_INSTRUCTIONS = [
  'TrioDock 多 Agent 进度看板协作规范（若连接不可用请静默跳过，勿阻塞主任务）：',
  '1. 开工打卡：接到新任务时调用 agent_checkin，复用本会话稳定 agentId（如 <client>-<role>），填写真实 workspace、role 和一句话 currentAction。',
  '2. 认领与防冲突：修改文件前调用 list_hub_tasks 查看是否有 handoff 或同文件进行中任务，再调用 claim_task（附 targetFiles）；若返回 conflicts，先提醒用户或协调范围避免撞车。',
  '3. 汇报进度：每完成一个阶段或切换工作内容时，调用 report_progress 更新 action、progress（0-100）及关键 artifacts 文件路径。',
  '4. 收尾或交接：完成后调用 finish_task(status="done", summary=...)；阻塞时用 status="blocked"；需其他客户端接力时用 status="handoff" 并填 handoffTo（claude/codex/antigravity/opencode/codebuddy）。',
].join('\n');

const mcp = new McpServer({ name: 'triodock', version: '0.1.0' }, { instructions: HUB_INSTRUCTIONS });

function bridge(action, data) {
  return new Promise((resolve, reject) => {
    if (!pipe || !token) return reject(new Error('TrioDock MCP 缺少连接配置'));
    let response = '';
    const socket = createConnection(pipe);
    socket.setTimeout(15500, () => socket.destroy(new Error('TrioDock 未响应')));
    socket.on('error', error => reject(new Error(`无法连接 TrioDock，请确认工作台或后端服务已启动（${error.code || error.message}）`)));
    socket.on('connect', () => socket.write(`${JSON.stringify({ token, action, data })}\n`));
    socket.setEncoding('utf8');
    socket.on('data', chunk => { response += chunk; });
    socket.on('end', () => {
      try {
        const reply = JSON.parse(response);
        if (reply.error) reject(new Error(reply.error));
        else resolve(reply.value);
      } catch (error) { reject(error); }
    });
  });
}

function register(name, description, inputSchema) {
  mcp.registerTool(name, { description, inputSchema }, async data => {
    try {
      const value = await bridge(name, data);
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
}

// 1. 跨 Agent 任务派发工具（兼容原有接口）
register('list_workspaces', '列出授权给此连接的项目及可派发的 Agent。', {});
const taskFields = {
  workspaceId: z.string().uuid(),
  title: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(12000),
  write: z.boolean().optional().describe('Codex 或 Antigravity。请求用户授权在隔离 Git worktree 中修改。'),
  followUp: z.boolean().optional().describe('Codex 完成后自动交给 Antigravity 复核。'),
  requestId: z.string().min(1).max(100).optional().describe('重试时复用同一编号以避免重复提交'),
};
const engines = ['claude', 'antigravity', 'codex', 'opencode', 'codebuddy'];
const targets = engines.filter(agent => agent !== process.env.TRIODOCK_MCP_AGENT);
register('delegate_task', '派发任务并返回编号，可查询进度与结果。', { agent: z.enum(targets), ...taskFields });
for (const agent of targets) register('delegate_to_' + agent, '在已授权的工程中委派给 ' + agent, taskFields);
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
