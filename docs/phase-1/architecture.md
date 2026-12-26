# TrioDock 第一阶段设计

本稿基于 0.1.0 源码。交付物是目标架构、目录迁移图、数据模型和可类型检查的接口声明 [contracts.d.ts](./contracts.d.ts)。第二至四阶段在确认后实施。

## 1. 工程现状

| 入口 | 已有行为 | 重构起点 |
| --- | --- | --- |
| `package.json`、`vite.config.js` | Electron 45、React 19、Vite 8、Zod 4、Node SQLite、MCP SDK，Windows NSIS 和便携构建脚本 | 当前是 JSX/MJS 和普通 CSS。增量引入 TypeScript、Tailwind、Zustand、xterm.js 和按需加载的 Monaco Diff |
| `desktop/main.mjs`、`preload.cjs` | 一个沙箱 BrowserWindow，IPC 白名单与主 frame 校验，自动发现 CLI、加密保存 Claude Key、选择项目目录 | 保留应用入口与登录流程，拆出工作区服务、历史服务、事件订阅 |
| `desktop/discovery.mjs`、`codex-profile.mjs`、`process.mjs` | Windows PATH、AppX、开始菜单检测，Codex 独立执行目录，按行解析子进程 JSON | 保留发现结果来源，分别报告已安装、已配置、已认证、协议能力；区分诊断和协议错误 |
| `desktop/adapters.mjs` | Codex 建线程、续聊、发起回合、审批、取消；Claude 只读工具及可选 MCP；agy 只读 plan | 现有统一回调只有日志、累计文本、会话 ID 和审批。拆分三种协议，保留厂商回合与工具 ID |
| `desktop/scheduler.mjs`、`bridge.mjs`、`mcp.mjs` | 队列、审批、固定的 Codex → Antigravity 交接、令牌作用域、重复提交检测、重启中断标记 | 用同一个调度器承接 @、MCP 和自定义流水线。保留现有五个 MCP 工具与调用格式 |
| `desktop/store.mjs` | WAL；settings 存工作区列表，jobs 存 JSON，events 存文本；单条日志截到 8,000 字符，查询最近 250 条；适配器输出上限 120,000 字符 | 建立有序事件和附件库。已丢失的旧内容只能标记为未知 |
| `src/main.jsx`、`theme.css` | 76 / 210 px 三栏、快捷键、各 Agent 草稿、工作流、收件箱、设置；更新通知触发全量快照 | 调整为 56 / 240 px，独立引擎视图消费同一时间线；列表摘要和当前会话增量分别加载 |
| `test/core.test.mjs` | 八个用例覆盖发现、隔离、MCP、审批、续聊、交接与恢复 | 保留现有用例，增加协议回放、迁移、并发和同窗端到端验收 |

## 2. 目标目录与构建

下面是第四阶段结束时的完整计划源码树。括号列出同一目录的文件。构建缓存、依赖与厂商二进制不逐文件展开。

```text
TrioDock/
├─ .gitignore, README.md, package.json, package-lock.json, index.html
├─ vite.config.js, tsconfig.json, tsconfig.desktop.json
├─ docs/phase-1/
│  ├─ architecture.md
│  └─ contracts.d.ts
├─ shared/
│  ├─ contracts.ts                 # 从评审声明迁入的领域类型
│  ├─ validation.ts                # IPC、事件、导入和 MCP 的 Zod 边界
│  └─ ipc.ts                       # 请求、回复、订阅消息类型
├─ desktop/
│  ├─ main.mjs, preload.cjs, mcp.mjs  # 保持启动入口、preload 和已登记的 MCP 路径
│  ├─ discovery.mjs, codex-profile.mjs, process.mjs, bridge.mjs
│  ├─ adapters/ (codex.ts, claude.ts, antigravity.ts, registry.ts)
│  ├─ runtime/ (json-rpc.ts, json-lines.ts, terminals.ts, capabilities.ts)
│  ├─ orchestration/ (scheduler.ts, handoff.ts, pipeline.ts, policy.ts)
│  ├─ storage/ (store.ts, migrations.ts, timeline.ts, blobs.ts, search.ts)
│  ├─ history/ (indexer.ts, codex.ts, claude.ts, antigravity.ts, export.ts)
│  ├─ projects/ (workspaces.ts, worktrees.ts, knowledge.ts)
│  └─ ipc/ (sessions.ts, runs.ts, projects.ts, workflows.ts, settings.ts)
├─ src/
│  ├─ main.tsx, theme.css
│  ├─ shell/ (App.tsx, AppRail.tsx, ContextSidebar.tsx, Titlebar.tsx)
│  ├─ state/ (workspace.ts, sessions.ts, composer.ts)
│  ├─ views/ (ClaudeView.tsx, AntigravityView.tsx, CodexView.tsx)
│  ├─ pages/ (Workflows.tsx, Agents.tsx, Inbox.tsx, History.tsx, Settings.tsx)
│  ├─ components/ (Composer.tsx, Timeline.tsx, ToolCard.tsx, ApprovalCard.tsx,
│  │               ArtifactPanel.tsx, DiffViewer.tsx, Terminal.tsx, PipelineEditor.tsx)
│  └─ themes/ (claude.css, antigravity.css, codex.css)
├─ build/ (icon.ico, package-portable.mjs)
├─ test/
│  ├─ core.test.mjs, adapters.test.mjs, migration.test.mjs, history.test.mjs
│  ├─ orchestration.test.mjs, desktop.e2e.mjs
│  └─ fixtures/ (codex.jsonl, claude.jsonl, antigravity.jsonl, legacy.sql)
└─ 生成目录：node_modules/, dist/, desktop/out/, release/
```

用 NodeNext 把新增后台 TS 编译到 `desktop/out/`，现有 MJS 入口加载编译后的 JS；编译时保留 desktop/shared 的相对层级。dev、test、打包都先编译后台。Vite 只构建 renderer，preload 保持 sandbox 兼容的 CJS。electron-builder 继续收录 `desktop/**/*` 和 `dist/**/*`。逐模块替换期间保留 `adapters.mjs`、`scheduler.mjs`、`store.mjs` 三处转接，迁完生产和测试调用再移除。便携版验收包含从任意工作目录启动 MCP。

## 3. 运行边界与三种执行器

```text
React 视图 → preload 类型化 IPC → Electron 主进程（认证、权限、调度）
外部 Agent → MCP stdio → 已有本机命名管道 ────────┘
调度器 → 引擎适配器 → TrioDock 启动的 CLI 子进程
子进程协议事件 → 规范化 → SQLite 提交 → 会话游标通知 → React 时间线
原生接口或用户选定的历史来源 → 历史索引器 ────────┘
```

切换引擎只改变当前视图订阅。CLI 生命周期由 run 管理，与 React 挂载解耦。主进程是 SQLite 的唯一写入者；大文件索引、长事务分批，解析及附件计算交给后台线程。preload 不暴露 spawn、任意路径读写、任意 IPC 通道或 API Key。权限由主进程按实际 sender、MCP 身份、工作区及当前任务求交，权限预设和自动模式均在此生效。

| 引擎 | 执行及交互 | 历史与界面依据 |
| --- | --- | --- |
| Codex | 保留私有 CODEX_HOME、App Server stdio、thread/start、thread/resume、turn/start、interrupt。用 model/list 获取模型及 effort，下一回合生效。命令输出增量与真正 PTY 分开；交互终端优先使用沙箱 command/exec 的 tty、write、resize 和 terminate。收到 fileChange 或命令审批时保存请求 ID、路径、可用补丁和决定 | 私有 profile 优先经 thread/list、read、turns/list、items/list 分页。既有官方 profile 下的 sessions 和 archived_sessions 作独立只读来源。更名、归档优先走受支持 profile 的官方方法。发送到新私有会话时展示来源。 [Codex App Server](https://learn.chatgpt.com/docs/app-server) |
| Claude | 保留 Claude Code CLI 的 stream-json、工具调用和现有凭据通道。关联 tool_use/tool_result 与子代理父调用；受管多轮切换至可持久化的独立会话配置后再启用恢复。按所装版本验证权限回调。MCP 名称、作用域、启用状态可见，设置读取配置时不向 renderer 传 env 或由扫描触发命令 | 分别标识 Claude Code 本地记录、用户提供的 Desktop 导出和 TrioDock 受管历史。项目知识库是工作区文件的显式绑定，保存版本并在上下文预算中引用。结构化产物或明确标注语言的代码块可进入预览，保留来源和版本。 [Claude Code 非交互接口](https://code.claude.com/docs/en/headless) · [Desktop 本地 MCP](https://modelcontextprotocol.io/docs/develop/connect-local-servers) |
| Antigravity | 现有 agy headless 协议为 NDJSON。按 conversation_id、step_index、工具状态关联增量；预授权操作从工作区策略生成。交互 Request Review 优先探测 ACP 权限请求和回复，headless 遭遇 soft-deny 时记录被拒操作，即使退出码为 0。Auto 只放行策略已允许的动作。SSE 仅在将来有已验证的服务端传输时适配 | 优先用本机支持的会话清单、加载和指定 ID 恢复。对有版本样本的本地格式建立读取器，无法解析时记录来源、版本与原因。界面中 Thinking 只渲染引擎公开的摘要；Created、Edited、Ran 来自实际事件。 [agy headless](https://antigravity.google/docs/cli/headless/) · [agy ACP](https://antigravity.google/docs/cli/acp/) |

运行流程为发现 → 能力探测 → 创建队列记录 → 领取运行租约 → 拉起进程和握手 → 追加事件 → 结算。版本未知、登录待验证、已确认可用分别显示。协议错误携带引擎、协议版本与脱敏诊断，解析不到的事件只记录种类和计数。中止先走引擎协议，再按本次创建的进程句柄收尾。历史扫描只打开所选数据来源，测试夹具使用临时 profile。官方桌面窗口和正在运行的聊天不参与测试。

## 4. 数据 Schema 与同步

领域类型和事件联合完整定义在同目录的声明文件。一个工程有多段会话，一个会话有多个回合，一个回合可有多次运行尝试，导入的回合可以没有执行记录。厂商的 thread ID、TrioDock 的 session ID、工具 call ID 分别建模。以下为逻辑表设计；JSON 列均带判别字段，由主进程校验。

| 表 | 主字段与关键约束 |
| --- | --- |
| workspaces / worktrees | 工程 id、显示名、canonical_root、路径比对键、共享策略；worktree id、工程 FK、root、base_commit、branch。解绑保留工程标识 |
| sessions / turns | Session 的来源、标题覆盖、置顶、墓碑、来源 profile、native_id、last_read_seq、父会话；唯一 (engine, profile_id, native_id)。turns 保存 ordinal、native_turn_id；唯一 (session_id, ordinal) |
| runs | Run 的 session、turn、工程与 worktree、父运行、调用主体、状态、attempt、policy、model、effort、租约、错误、时间戳。唯一 (turn_id, attempt)，委派按 (principal_id, request_id) 幂等 |
| timeline_events | seq 整数主键，event_id 唯一，schema_version、session_id、turn_id、run_id、source_key、time、op_json。唯一 (session_id, source_key)，索引 (session_id, seq) |
| blocks / blobs | blocks 用 (session_id, block_id) 定位当前投影，保存 ordinal、kind、内容和 sealed_seq；blobs 存 hash、长度、类型及内容地址。完整补丁、大段日志和产物按块落盘，写临时文件并原子发布后提交引用；孤立块可回收 |
| approvals / handoffs | request_id、作用域、有效运行尝试或节点、payload、状态、决定时间；handoffs 记录父块、子运行、上下文快照、结果引用。唯一 (parent_run_id, request_id) |
| pipelines / pipeline_runs / node_runs | 定义按 (id, version) 不可变；实例保存固定版本、输入和工程；节点保存依赖、执行 ID 与断点决定。唯一 (pipeline_run_id, node_id, attempt) |
| sources / sync_cursors / sync_outbox | 来源类型、profile、格式版本、扫描权限；游标记录来源修订、文件标识、字节偏移和未完成尾行；出站变更记录期望版本、幂等键与冲突状态 |
| workspace_files / session_search / settings | 项目知识文件绑定和内容 hash；FTS5 索引标题、消息和可检索输出，Windows 中文搜索优先 trigram、短词用范围内子串匹配；已有偏好及加密凭据沿用 settings |

**实时与重放。** `put → append* → seal` 记录稳定块 ID。工具的开始、结果和审批决定可以通过完整的 `put` 更新同一块。来源事件先去重，再在同一事务提交状态、时间线和投影；已提交的最大 seq 才可通知 UI。按 seq 补读，断线、视图切换和重新打开都可接续。重复终帧按语义覆盖累计结果；处理乱序时用来源序列或暂存未配对的工具结果。终端字节独立保存，解码器保留分块 UTF-8/ANSI 状态。每个引擎未读数由未读的会话或待办计算并标明单位。历史页默认分页，用户可以向前翻完整记录。

**原生同步。** 每个来源按“能读取、能续聊、能原生更名、能归档”单独探测。监看只作通知，重启以修订号或文件标识/游标复扫。原生来源与实时流使用相同 provider item/turn 标识去重；无稳定 ID 的导入以来源版本、记录位置和内容指纹建键，遇到截断或轮转按修订重建投影。先比较版本再执行写回，收到厂商确认后结算 outbox；若协议不支持原子条件写，注明并发限制并二次读取核对。两端同时改名时保留两种标题，请用户选定。无写接口时，更名、置顶和移除都保存为本地覆盖。移除历史保留墓碑，避免下一次扫描把它重新导入。“删除原生记录”是独立操作，显示实际影响范围，只有实现且确认影响范围的适配器才能启用。TrioDock 可以导出版本化 JSON（含附件清单和内容）或自包含 Markdown（文字、代码、补丁及产物说明）。来源缺少正文、Diff 或摘要时显示缺口。

**迁移。** 从现有数据库取 SQLite 一致性备份，用 user_version 和单写事务迁移，按原 workspaceId 回填，已解绑工程保留名称与空路径。Codex 已续聊任务按 profile + 原生 ID 合并成会话，每项旧 job 成为独立 turn；跨引擎 parentId 恢复为 handoff。旧事件按旧 seq 回放，旧手动任务及失败、取消、重试状态保留。旧表在迁移验证期间保留，失败回滚。检查 job 数、输出文本、父子关系及同会话回合数；重跑不得增加记录。恢复时旧进程审批失效；纯工作流人工节点可以继续等待。

## 5. 三种联动共用一条调度路径

1. **输入框 @ 接力。** 选择目标芯片后，输入框显示要发送的指令和所引用的消息、日志范围或补丁。默认同工程与同一 worktree，冻结源 turn、事件高水位和选中块，按预算裁剪并标明省略范围。发送落一个子 run；源对话原位出现可展开的执行卡，回填终态、输出和产物引用。行内邮箱、代码块里的 @ 不触发委派。
2. **MCP 互调。** 现有 delegate_task 继续工作，新增 delegate_to_claude、delegate_to_codex、delegate_to_antigravity 作为同一总线的定向入口。可信主体由传输令牌得出；外部客户端可发送独立任务，内部 run 另可引用已授权块。受管进程只注入本次运行有权使用的工具。配置原客户端时先展示要合并的单条配置，显式保存、校验、备份、原子替换并处理并发修改。保留其他条目和敏感值。任务立即返回编号，结果可轮询或由宿主回填。
3. **工作流。** 画布保存版本化有向无环图。预设为 Claude 需求拆解 → 人工确认方案 → Codex 实现与测试 → Antigravity 审查。自定义节点选择引擎、指令、权限和输入引用。拓扑校验通过后冻结版本；同一节点所有依赖成功才排队。审批拒绝停止后继；失败可单独重试，替代已被消费的上游结果必须显式重新运行下游。一个事务保存节点结果和下一批待派发项，幂等领取可防崩溃后重复启动。

沿用现有调度上限作为初始默认值：全局最多 3 个 worker、Codex 独立 profile 串行、对同一工程涉及写入时互斥，内部委派深度 2、每个父任务最多 3 个直接子任务。运行间的返回结果经挂起/恢复调度或异步回填；等待子任务时先结束或让出占用同一工作树的执行阶段，保留对外的工作流所有权。拒绝重复祖先目标形成的循环；工作流显式的同引擎后续节点单独按 DAG 检验。重试复用交接幂等键与已提交产物；旧尝试的审批不能提交到新进程。

## 6. 三栏与三套视图

| 部分 | 视觉与正常使用路径 |
| --- | --- |
| 56 px 全局轨、240 px 上下文栏 | 顶部 TrioDock 标识，中间三引擎图标，底部设置。选中、运行、未读分别用描边、灯和数字表达。上下文栏放当前引擎、工程切换和导入、新任务、最近会话及固定导航。窄窗口可折叠上下文栏，恢复原状态 |
| ClaudeView | #FAF9F5 / #F5F3EE 暖底色，标题和长文衬线，操作控件无衬线。工具卡与交付物锚定到具体消息；点击产物打开右侧可调宽面板并可切历史版本。HTML/React 使用无宿主权限的隔离预览、限制网络、禁导航，React 由本地受限构建器生成。Markdown 禁危险 HTML，代码可切源码。项目知识从当前工程侧栏选择 |
| AntigravityView | 浅蓝图标、亮底卡片、面包屑及执行器状态胶囊。摘要和工具步骤可单独收起。文件步骤展示路径与真实补丁；命令展示输出和退出状态。底部悬浮输入框内选择/添加工程、模式、模型及支持的力度。等待审批与工具已被拒分别显示 |
| CodexView | 深靛色标识、高密度列表、等宽代码、键盘优先。底部动态模型与离散 effort 档位，状态栏显示仓库、branch 或 detached HEAD、worktree。命令日志与可输入 PTY 分页；文件审批卡显示实际请求范围和已有补丁，缺少 patch 时只能按公开的请求范围决定。应用后的 Diff 标为结果，单独处理，避免把已发生的写入显示为待批准 |
| 工作流、收件箱、设置 | 流程图显示每个节点负责人、状态、输入、结果和审批。收件箱汇总待办。设置为单页四个可定位区：执行器与账号、工程权限、MCP、路由。公共工作台延续暖米色 |

Zustand 保存 (engine, workspace, session) 对应的草稿、选择、滚动位置、展开状态与检查面板宽度；SQLite 保存业务真相。引擎切换保留键盘焦点位置，流式输出尊重用户手动向上滚动。主题以 data-engine 加 CSS 变量调色，Tailwind 处理布局。切页淡入约 140 ms、侧栏滑入约 180 ms，系统 reduced-motion 或现有「减少动效」偏好均可关停。像素验收使用用户选定的原生版本、同 DPI、同窗口尺寸的截图，在 100%、125%、150% 下逐视图对照布局、字号、间距、滚动区与交互热区；尚无版本化对照图，当前以仓库 CSS 为视觉基线。

## 7. 覆盖率及交付门槛

以每个引擎的 **20 个固定用户场景** 为分母，每项等权。每个引擎至少 19/20 才超过 90%；同时报告合计、各项缺口、对应产品/版本及证据。每项必须从应用正常入口在指定版本上通过端到端验收，适配器单测和截图不独立计分。这个指标描述下列约定范围，原客户端的全部产品功能占比另需完整厂商清单。

| 范围 | 场景（分号划分计数） |
| --- | --- |
| 每端共用 12 项 | 发现及账号就绪；工程绑定/切换；新对话与流式回复；原生多轮续聊；取消与失败反馈；工具调用及结果配对；读取已有原生历史；按工程搜索/重命名/置顶/删除/导出；工具日志与可用附件回放；行内 @ 接力及结果回填；作为 MCP 调用方和目标；参与可审批的多节点流水线 |
| Codex 专属 8 项 | 实际模型清单切换；模型允许的推理档位；隔离 worktree 与分支；沙箱命令输出；交互 PTY 输入及 resize；真实补丁预览；文件/命令允许与拒绝；受支持原生元数据双向同步 |
| Claude 专属 8 项 | Desktop 来源历史可用范围及恢复；项目知识文件引用；MCP 配置读取与合并；原生子代理调用及结果；代码/Markdown 产物；HTML/React 隔离预览；产物迭代与分屏；受支持原生元数据双向同步 |
| Antigravity 专属 8 项 | Request Review 明确应答；范围内 Auto；工作区文件写入；沙箱命令及退出状态；原生公开摘要折叠；Created/Edited/Ran 与 Diff；模型/模式及力度；受支持原生元数据双向同步 |

原生要求按原生行为计分。仅有本地更名覆盖、导入副本、只读终端，或读不到 Desktop 原始会话的情况，均不能为对应的原生能力赚分。绑定版本后逐项修改验收状态；如果公开协议限制导致目标不可达，保留失败或未验证项，报告真实比例。

- **第二阶段**交付真实进程桥接、结构化事件和 SQLite 追加事务、权限策略、MCP 与流水线执行。先跑独立 profile 和协议夹具，验证分包、重复事件、CLI 提前退出、取消、审批失效、故障恢复和父子任务调度，再在专用测试账号核验真实能力。
- **第三阶段**交付三套视图、设置、流水线编辑和工程侧栏；验收同窗切换不丢输入，Diff、PTY 和 Artifact 可从对应事件操作，屏幕阅读器和快捷键可访问。
- **第四阶段**交付原生历史读取器、冲突处理、工程创建与解绑、搜索和导出；使用不可变来源副本和有缺失数据的旧库做迁移回放，然后验收安装版、便携版并发布逐项能力报告。
