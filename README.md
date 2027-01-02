# TrioDock 三栈

Windows 桌面工作台。左侧在同一个 TrioDock 窗口里切换 Claude、Antigravity 和 Codex 工作区。每个工作区有自己的输入框、草稿、任务历史和结果。工作流页汇总跨 Agent 任务与审批。

## 启动

便携版解压后双击 `TrioDock.cmd`，并保留旁边的 `app` 和 `runtime` 文件夹。也可以在项目目录从源码启动，源码启动需要 Node.js 24。

```powershell
npm.cmd ci
npm.cmd start
```

`npm.cmd test` 运行本地集成测试。`npm.cmd run package:portable` 生成 x64 Windows 便携版。

## 三层解耦架构（后端 / 桌面端 / 网页前端）

- **后端（`server/`）**：纯 Node.js 服务层（零 Electron 依赖）。
  - `server/service.mjs`：核心业务逻辑（`Store`、`Scheduler`、`ModelCatalog`、原生历史、MCP 管道与 `ProgressHub`），支持注入可选桌面能力适配器。
  - `server/hub.mjs`：多 Agent 自主任务与实时进度汇报 Hub（SQLite 表：`hub_agents`、`hub_tasks`、`hub_reports`），支持心跳超时降级、文件重叠冲突提醒与跨 Agent 交接（`handoff`）。
  - `server/http.mjs`：独立 HTTP + SSE + 静态托管服务（默认 `http://127.0.0.1:3777`，带 64 位访问令牌与同源校验），提供 `/api/invoke`、`/api/events`、`/api/hub/*` 及隔离预览端点 `/preview/:token`。
  - `server/preview-builder.mjs`：Electron `triodock-artifact://` 与 Web `/preview/:token` 共用的沙箱预览文档生成器。
  - `server/index.mjs`：独立后端启动入口（`npm.cmd run start:server`）。
- **桌面端（`desktop/`）**：精简后的 Electron 薄壳（`desktop/main.mjs`），仅负责窗口生命周期、`safeStorage`、`dialog`、`shell`、`clipboard`、`triodock-artifact://` 协议与 IPC 转发；启动时会尝试在 `127.0.0.1:3777` 内嵌启动 HTTP 服务供浏览器实时访问（可通过 `TRIODOCK_DISABLE_HTTP=1` 关闭）。`desktop/mcp.mjs` 路径保持不变，新增 5 个主动汇报 MCP 工具：
  - `agent_checkin`、`list_hub_tasks`、`claim_task`、`report_progress`、`finish_task`
- **网页前端（`src/`）**：通过 `src/client/api.ts` 统一封装传输层（桌面端自动走 Electron IPC，纯浏览器自动走 HTTP + SSE `/api/invoke` 与 `/api/events`），并新增「进度看板」视图（`src/components/ProgressBoard.tsx`）。

### 独立运行方式

```powershell
# 1) 独立启动后端 + 网页控制台（启动日志打印带 token 的访问地址）
npm.cmd run start:server

# 2) 前端开发热更新（自动代理 /api 和 /preview 到 127.0.0.1:3777）
npm.cmd run dev:web

# 3) 桌面端（内置启动后端 + 可选 HTTP 网页访问）
npm.cmd run start:desktop
```

## 第一次使用

1. TrioDock 启动时自动检查当前 PATH、Windows 用户和系统 PATH、常见 CLI 安装目录及 ChatGPT 桌面端附带的 Codex CLI。安装新组件后，打开设置点「扫描并配置」。也可以点「选 CLI」指定文件。
   Codex 使用 TrioDock 自己的本地会话和凭据目录，首次执行前点「登录执行器」。Claude 需要填写 Console API Key。Antigravity 使用已安装 `agy` 的登录状态。
2. 添加一个项目目录。需要让 Codex 修改代码时，选择具有至少一个提交的 Git 仓库根目录。默认从当前 `HEAD` 创建独立 worktree，连同任务结果保留，便于检查变更。
3. 点击左侧图标，选择工作区并发送任务。在工作流页也可以创建任务，或选择「使用模板」让 Codex 执行，再把同一个工作目录交给 Antigravity 只读复核。
4. 在任务详情查看输出、变更摘要和执行记录。收件箱显示待授权、待发送和失败的任务。
5. 在项目列表打开一段对话后，直接在原输入框发送下一条消息即可接续上下文。修改权限在每轮发送前选择，需要写入时使用该项目的独立 Git 工作树。

### 连接 MCP

TrioDock 启动时会向检测到的客户端添加 `triodock`，首次修改已有配置前保留 `.triodock.bak`。重启对应客户端加载配置。设置中可以重新配置、查看同名冲突，或点击「MCP」复制供手动合并的配置。配置包含本地连接凭据。

| 客户端 | 配置位置 |
| --- | --- |
| Claude Desktop | 设置中的开发者配置，将 `triodock` 加入 `mcpServers`。 |
| Codex | 把 `mcp_servers.triodock` 及其 `env` 合并到 `config.toml`。 |
| Antigravity | 在 MCP 管理里打开原始配置，将 `triodock` 加入 `mcpServers`。 |

回到 TrioDock，在「工作区与共享权限」里勾选可以用该项目的客户端，并保持 TrioDock 打开。可以向 Claude Desktop 发送以下请求。

> 用 TrioDock 的 `list_workspaces` 找到这个项目，让 Codex 检查导出按钮。需要修改时请求 `write` 权限，把 `followUp` 设为 true，让 Antigravity 做后续复核。把任务编号告诉我。

通过 MCP 派发的写任务必须在收件箱里批准。派发立即返回任务编号，可用 `task_status`、`task_result` 和 `cancel_task` 操作自己派发的任务。

### Computer Use（桌面操控，trycua/cua）

TrioDock 内置了基于开源 [trycua/cua](https://github.com/trycua/cua) **Cua Driver** 的 `computer_*` MCP 工具，让工作台内的 Agent 可以查看并操作本机桌面应用（计算器、记事本、设置、Office 等），无需单独配置 MCP。

1. 一次性安装 Cua Driver（PowerShell）：`irm https://cua.ai/driver/install.ps1 | iex`。安装器会注册登录自启动任务 `cua-driver-serve`，并自动拉起守护进程。
2. 重启 TrioDock 后，对任意工作区的 Agent 说：“用 Cua Driver 打开计算器，计算 6 × 7，并把界面上显示的结果读回来。”
3. 工具列表：`computer_status`、`computer_list_apps`、`computer_list_windows`、`computer_active_context`、`computer_get_desktop_state`、`computer_get_window_state`、`computer_launch_app`、`computer_click`、`computer_type_text`、`computer_press_key`、`computer_scroll`、`computer_set_value`、`computer_drag`、`computer_hover`、`computer_bring_to_front`、`computer_call`。虚拟代理光标叠层默认隐藏，如需显示可设置环境变量 `CUA_AGENT_CURSOR=show`。
4. 插件源码在 `plugins/cua-computer-use/`（Skill + Rules），复制到 `%APPDATA%\TrioDock\plugins\` 后可在「扩展与知识库」查看；详细说明见 [`docs/computer-use.md`](docs/computer-use.md)。

### Claude 自动执行

在设置中配置支持 `--restricted` 的 Claude Code CLI 和 Claude Console API Key 后，即可从 Claude 工作区发送任务。密钥由 Windows 加密保存。执行走 Claude Console 计费，并限制为工作区读取和已授权的 TrioDock 工具。未配置自动执行时，其他客户端经 MCP 委派给 Claude 的任务会进入收件箱，等待手动处理。

Claude 工作区默认打开聊天输入框。检测到 Claude Desktop 后，「打开草稿」通过官方链接把文字预填到新对话。Windows 上若同时检测到 agent-desktop，「发送到桌面端」会读取草稿，并在能唯一定位同一页面的发送按钮时通过辅助功能点击一次。遇到未识别的界面时可直接在桌面端发送。较长草稿和导入的原生对话可在目标窗口粘贴发送。已配置工作台执行器时，可从标题栏切换发送方式。

## 第二阶段执行与编排

- 从「工作流 → 三引擎流水线」提交需求。Claude 的方案进入收件箱，确认后 Codex 在独立 Git worktree 实施，Antigravity 在同一目录复核。拒绝方案会跳过后继节点。
- 在任意 Agent 输入框以 `@Claude`、`@Codex` 或 `@Antigravity` 加空格开始接力。打开已有任务时会带上当前上下文，子任务结果可以在源任务中展开。
- 任务详情的「工具、补丁与产物」按 SQLite 游标读取新增的结构化记录。已安装旧版产生的纯文本日志仍可在「执行记录」中查看。
- MCP 保留原有工具，另提供 `delegate_to_claude`、`delegate_to_codex`、`delegate_to_antigravity`。写任务仍需用户授权。在相同工程争用写权限时，子任务等待父回合结束再运行。
- 后台通过受限 preload 提供 `startPipeline({workspaceId, requestId, prompt, definition})`。省略 definition 使用内置模板；自定义定义含版本、Agent/审批节点和依赖边。调用方重试使用同一 requestId。工作流页的「编辑流水线」支持设置依赖、保存新版本和启动自定义模板。
- `codexModels()` 返回独立 App Server 的实际模型和推理档位；`terminal(jobId, action)` 支持运行中的 Codex 任务打开沙箱 PTY、输入、调整尺寸和关闭。Codex 页已接入模型、推理力度、沙箱终端与 Git 状态。
- `npm.cmd test` 编译后台并在临时目录中启动协议测试子进程。夹具不使用厂商账号。源码和便携版构建都包含编译后的事件解析器。

## 第三阶段工作台

使用左侧图标或 Ctrl+1 至 Ctrl+3 切换引擎，标题栏的侧栏按钮可收起工程列表。草稿、当前任务与预览面板在本次打开的工作台内按工程及引擎分别保留。

- **Claude**：在工程侧栏添加项目内的参考文件，发送时勾选「引用项目知识」。在任务的产物卡片打开 HTML、React、Markdown 或代码预览，可切换源码及调整面板宽度。React 预览支持本地 React、默认导出或 App 组件；额外 npm 包需要先打包成单文件。
- **Antigravity**：可以选择只读 Plan、Request Review 或 Auto。公开摘要、工具输出及文件补丁可单独展开。写模式使用独立 Git worktree。
- **Codex**：独立执行器就绪后读取实际模型列表，选择模型后可调整其支持的推理档位。运行中的任务可以从「终端」打开 PowerShell，命令在该任务的沙箱和工作树中执行。当前回合结束时关闭终端。
- **工作流**：在「编辑流水线」中增删 Agent 或审批节点、选择上游、查看依赖图，再保存版本。选择工程、填写需求后可从编辑器启动该版本。在设置页可以逐个设置对话与 MCP 的接力方向。

便携包的离线界面检查使用临时 SQLite 数据和独立 Electron 进程。Windows 可运行 `node test/portable-smoke.mjs <便携版目录> --stage3 --with-runner`，该测试还需要 Git 和 Windows .NET Framework 的 C# 编译器。测试运行器模拟 Codex 协议，覆盖模型选择、PTY 输入回显和文件审批。

## 任务历史

- 三套引擎都在项目下列出未归档的对话。「最近」显示归档对话，从这里可以恢复到原项目。
- 启动时会读取本机项目和对话记录。第一次接续导入的对话时，TrioDock 会读取可用的近期正文并创建自己的执行会话。Claude Desktop 云端记录可从设置添加官方导出目录。
- 会话标题栏的「变更」打开右侧文件列表，可以按轮次切换并查看可读取的补丁。
- 退出 TrioDock 会中断托管任务，历史和 worktree 保留。重开后可以手动重试，避免重复执行或覆盖现有改动。
