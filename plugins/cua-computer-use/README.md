# Cua Computer Use (trycua/cua)

让 TrioDock 内的所有 Agent 获得桌面操控（computer use）能力的原生插件。

- **底层驱动**：[trycua/cua](https://github.com/trycua/cua) 的 Cua Driver（MIT，Windows / macOS / Linux）
- **能力**：`computer_*` 原生 MCP 工具（已内置于 TrioDock 的 `triodock` MCP 服务），本插件提供 Skill 与 Rules 引导 Agent 正确使用
- **兼容引擎**：Claude、Codex、Antigravity、OpenCode、CodeBuddy、DeepSeek（以及任意连接 TrioDock MCP 的客户端）

## 安装 Cua Driver（一次性）

在 PowerShell 中执行：

```powershell
irm https://cua.ai/driver/install.ps1 | iex
```

安装脚本会下载 `cua-driver` 到 `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin`、加入用户 PATH，并注册登录自启动任务 `cua-driver-serve`。
验证：

```powershell
cua-driver status
cua-driver list-tools
```

## 启用插件

本插件位于仓库 `plugins/cua-computer-use/`，复制到 TrioDock 插件目录后即可在「扩展与知识库 → 插件」看到：

```powershell
Copy-Item -Recurse -Force "plugins\cua-computer-use" "$env:APPDATA\TrioDock\plugins\"
```

## 使用

在 TrioDock 任意工作区对 Agent 说：

> 用 Cua Driver 打开计算器，计算 6 × 7，并把界面上显示的结果读回来。

Agent 会自动调用 `computer_status`、`computer_launch_app`、`computer_get_window_state`、`computer_click` 等工具，并在操作后重新读取界面验证。

## 说明

- 本插件的 `mcp.json` 声明外部 `cua-driver mcp` 服务，供其它 MCP 客户端参考；TrioDock 内置的 `computer_*` 工具无需该配置即可工作。
- TrioDock 默认隐藏 Cua Driver 的虚拟代理光标叠层（自动为每个会话设置 `agent_cursor.enabled=false`）；调试时设置环境变量 `CUA_AGENT_CURSOR=show` 可恢复显示。
- 详细工具说明与安全边界见 `skills/cua-computer-use/SKILL.md` 与 `rules/default.md`。
