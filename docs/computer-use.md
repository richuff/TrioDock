# Computer Use（trycua/cua / Cua Driver）集成说明

TrioDock 通过开源项目 [trycua/cua](https://github.com/trycua/cua) 的 **Cua Driver** 获得本机桌面操控能力。
所有接入 TrioDock 的 Agent（Claude / Codex / Antigravity / OpenCode / CodeBuddy / DeepSeek）都会自动拿到一组 `computer_*` MCP 工具，无需再手工配置 MCP。

## 架构

```text
Agent (TrioDock 内会话)
   │  MCP stdio: triodock 服务（已有）
   ▼
desktop/mcp.mjs  ── computer_* 工具定义（Zod 参数校验、截图内联）
   │  named pipe（已有桥接）
   ▼
server/service.mjs  dispatchMcp → cuaComputer.handle(action, input)
   │
   ▼
desktop/cua.mjs  createCuaComputer()
   │  spawn: cua-driver call <tool> [--screenshot-out-file <png>]，参数 JSON 经 stdin 传入
   ▼
Cua Driver 守护进程（\\.\pipe\cua-driver，0.91.0+）
   │  UIA / Win32 后台投递 / 截图
   ▼
本机桌面应用（计算器、记事本、设置、Office…）
```

- **零 Electron 依赖**：`desktop/cua.mjs` 只用 Node 内置模块，Electron 桌面端与 `npm run start:server` 独立后端模式都可用。
- **守护进程**：安装器会注册登录自启动任务 `cua-driver-serve`；若调用时守护进程未运行，`desktop/cua.mjs` 会先尝试 `cua-driver autostart kick`，再回退到后台启动 `cua-driver serve`。
- **可注入**：`createTrioDockService({ platform: { computerUse } })` 可注入自定义/模拟实现（测试用）。
- **截图**：`computer_get_desktop_state` / `computer_get_window_state` 的 PNG 保存到 `<dataDir>/computer-shots/`（最多保留最近 60 张），并通过 MCP 以图片内容返回给模型。

## 前置条件：安装 Cua Driver

```powershell
irm https://cua.ai/driver/install.ps1 | iex
```

- 安装位置：`%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe`（目录联接指向 `%USERPROFILE%\.cua-driver\packages\releases\<version>`）
- 自动加入用户 PATH，并注册计划任务 `cua-driver-serve`（登录自启动，`RunLevel=Highest`）
- 可选环境变量：
  - `CUA_DRIVER_PATH`：显式指定 `cua-driver.exe` 路径（优先级最高）
  - `CUA_DRIVER_RS_INSTALL_DIR`：显式指定安装 bin 目录
- 自检：

```powershell
cua-driver status         # Cua Driver daemon is running
cua-driver doctor         # 权限 / 交互桌面 / UIA 自检
cua-driver list-tools     # 查看全部驱动工具
cua-driver autostart status
```

未安装时 `computer_status` 会返回 `installed: false` 与安装提示，其它 `computer_*` 工具会返回清晰的“未找到 Cua Driver”错误，不影响 TrioDock 其它功能。

## 内置 MCP 工具（`computer_*`）

| 工具 | 说明 | 只读 |
| :--- | :--- | :---: |
| `computer_status` | 安装状态、版本、守护进程与自启动状态 | 是 |
| `computer_list_apps` | 运行中/已安装应用（pid、launch_path） | 是 |
| `computer_list_windows` | 顶层窗口（pid、window_id、标题、位置） | 是 |
| `computer_active_context` | 当前前台应用与窗口 | 是 |
| `computer_get_desktop_state` | 全屏截图 + 屏幕/截图尺寸与坐标信息 | 是 |
| `computer_get_window_state` | 窗口 UIA 元素树（`tree_markdown`，含 `element_token`）+ 截图 | 是 |
| `computer_launch_app` | 后台启动应用 / 打开 URL | 否 |
| `computer_click` | 点击元素（`element_token`）、窗口坐标或桌面坐标 | 否 |
| `computer_type_text` | 输入文字（支持中文） | 否 |
| `computer_press_key` | 按键 / 组合键 | 否 |
| `computer_scroll` | 滚动 | 否 |
| `computer_set_value` | 用 UIA ValuePattern 直接赋值的输入框 | 否 |
| `computer_drag` / `computer_hover` | 拖拽 / 悬停 | 否 |
| `computer_bring_to_front` | 将窗口切到前台（会抢焦点，仅后台不可用时使用） | 否 |
| `computer_call` | 调用其它已注册 Cua Driver 工具的高级通道 | 视工具而定 |

### 关键实现细节

- **会话标签（session）**：每次 `cua-driver call` 都是一个独立 CLI 进程。为了让 `computer_get_window_state` 生成的 `element_token` 能在后续 `computer_click` / `computer_type_text` 调用中继续有效，`desktop/cua.mjs` 默认附带 `session: "triodock"`；`server/service.mjs` 进一步按 Agent 使用 `session: "triodock-<agent>"`，避免多个 Agent 的快照 token 互相干扰。
- **错误脱敏**：`cua-driver` 失败时会把退出码与 stderr/stdout 摘要透传给 Agent（例如 `stale_element_token`、`background_unavailable`）。
- **`computer_call` 黑名单**：`kill_app`、`clipboard_read`、`set_config`、录制类工具不允许通过通用通道调用。
- **安全引导**：`desktop/mcp.mjs` 的 MCP instructions 第 7 条、插件 `rules/default.md` 与 `SKILL.md` 均要求“先读后动、操作后验证、默认后台不抢焦点、高风险动作先确认”。
- **隐藏虚拟光标**：Cua Driver 会为每个会话绘制一个在元素间跳动的 `agent_cursor` 叠层，看起来生硬。TrioDock 在每个会话首次工具调用前自动执行 `set_agent_cursor { session, enabled: false }`（每个会话只调用一次；若守护进程刚被拉起会在重试前补一次），把它隐藏。想重新看到光标排查问题时，设置环境变量 `CUA_AGENT_CURSOR=show`（也支持 `1/true/on/visible`）后重启 TrioDock 即可；该开关只影响虚拟光标叠层，不影响真实后台操作。

## 插件与技能

插件源码在 `plugins/cua-computer-use/`，包含：

- `plugin.json`：capabilities = `mcp`、`skills`、`rules`
- `mcp.json`：声明外部 `cua-driver mcp` 服务（供其它 MCP 客户端参考；TrioDock 内置工具不依赖它）
- `skills/cua-computer-use/SKILL.md`：完整使用指南与示例
- `rules/default.md`：行为护栏

安装到 TrioDock 用户插件目录：

```powershell
Copy-Item -Recurse -Force "plugins\cua-computer-use" "$env:APPDATA\TrioDock\plugins\"
```

重启 TrioDock 后，在「扩展与知识库 → 插件」刷新即可看到卡片（`已校验`，带 `MCP`/`Skills`/`Rules` 徽章），在「Skills」页签可预览 `cua-computer-use`。

> 说明：TrioDock 的插件 `mcp.json` 当前仅做声明/展示；真正让 Agent 获得桌面操控能力的是内置在 `triodock` MCP 服务里的 `computer_*` 工具，因此插件被禁用时工具仍可使用（可通过不安装 Cua Driver 或设置 `CUA_DRIVER_PATH` 指向无效路径来关闭）。

## 验证示例

对 Agent 说：

> 用 Cua Driver 打开计算器，计算 6 × 7，并把界面上显示的结果读回来。

预期流程：`computer_launch_app({ name: "Calculator" })` → `computer_get_window_state` → 依次对 `Six`、`Multiply by`、`Seven`、`Equals` 调 `computer_click({ element_token })`（每次刷新快照）→ 重新读取窗口，看到 `Display is 42`。
整个流程默认走 UIA 后台调用，不移动真实鼠标、不抢占前台焦点。

## 安全与风险

Computer use 会真实操作本机桌面。建议：

- 只在你信任的任务中让 Agent 使用，不要在无人值守时执行涉及付款、删除、发送消息的任务。
- 不要主动调用 `computer_bring_to_front`；它会把目标窗口切到前台。
- 日常浏览器网页操作优先用现有的 `browser_*` / `open_browser_url` 工具。
- 卸载 Cua Driver：停止守护进程 `cua-driver stop`，删除 `%USERPROFILE%\.cua-driver` 与 `%LOCALAPPDATA%\Programs\Cua`，并从用户 PATH 中移除对应 bin 目录；取消计划任务 `cua-driver autostart disable`。

## 测试

- `test/cua.test.mjs`：`cua.mjs` 动作映射、会话注入、截图落盘与内联、daemon 自动拉起、`computer_call` 黑名单、经 TrioDock MCP 管道的端到端调用（注入模拟驱动）。
- `test/core.test.mjs`：校验 `desktop/mcp.mjs` 工具清单包含全部 `computer_*` 工具。
- 手工验证（本机已通过）：启动计算器 → 读取 UIA 树 → 后台点击 `6 × 7 =` → 重新读取显示 `Display is 42`。
