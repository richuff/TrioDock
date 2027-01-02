---
name: cua-computer-use
description: 通过 TrioDock 内置的 computer_* MCP 工具（底层为开源 Cua Driver / trycua/cua）操控 Windows 桌面应用：发现窗口、读取 UI 元素树与截图、点击、输入、按键、拖拽并验证结果。当用户要求操作本机桌面软件（计算器、记事本、设置、Office、资源管理器等）时使用。
---

# Cua Computer Use（TrioDock 桌面操控）

TrioDock 已把 [trycua/cua](https://github.com/trycua/cua) 的 Cua Driver 封装为一组 `computer_*` MCP 工具，所有接入 TrioDock 的 Agent 都可直接调用，无需再单独配置 MCP。

## 工具速查

| 工具 | 用途 | 只读 |
| :--- | :--- | :---: |
| `computer_status` | 检查 Cua Driver 是否已安装、版本、守护进程状态 | 是 |
| `computer_list_apps` | 列出运行中/已安装应用（pid、launch_path） | 是 |
| `computer_list_windows` | 列出顶层窗口（pid、window_id、标题、位置） | 是 |
| `computer_active_context` | 读取当前前台应用与窗口 | 是 |
| `computer_get_desktop_state` | 截取整个桌面屏幕 PNG + 屏幕/截图坐标信息 | 是 |
| `computer_get_window_state` | 读取指定窗口的 UIA 元素树 + 截图 | 是 |
| `computer_launch_app` | 后台启动应用 / 用默认浏览器打开 URL | 否 |
| `computer_click` | 点击元素（`element_token`）、窗口坐标或桌面坐标 | 否 |
| `computer_type_text` | 向元素、坐标或已聚焦控件输入文字 | 否 |
| `computer_press_key` | 按键或组合键（如 `key="c"` + `modifiers=["ctrl"]`） | 否 |
| `computer_scroll` | 滚动窗口/控件 | 否 |
| `computer_set_value` | 用 UIA ValuePattern 直接设置输入框文本 | 否 |
| `computer_drag` / `computer_hover` | 拖拽 / 悬停 | 否 |
| `computer_bring_to_front` | 把窗口切到前台（会抢焦点，谨慎使用） | 否 |
| `computer_call` | 调用其它 Cua Driver 工具的高级通道（`run_steps`、`invoke_menu`、`clipboard_write` 等） | 视工具而定 |

## 标准工作流

1. **确认环境**：先调用 `computer_status`。`ready: true` 表示驱动与守护进程均可用；未安装时按返回的 `hint` 安装。
2. **定位目标**：`computer_list_windows`（或 `computer_list_apps`）找到 `pid` 与 `window_id`。窗口标题会变化，不要硬编码旧的 `window_id`。
3. **先读后动**：调用 `computer_get_window_state({ pid, window_id })`，拿到：
   - `snapshot_id` 与 `tree_markdown`：元素行如 `- [34] Button "Six"`，其 `element_token` 为 `<snapshot_id>:34`（例如 `s00000004:34`）。
   - 截图与 `screenshot_width` / `screenshot_height`：坐标以此为基准（需看画面时工具会自动附带图片内容）。
   - 只看部分内容时可传 `query: "Save|OK"` 或 `since: "latest"` 做差异读取。
4. **执行动作**：优先用 `computer_click({ element_token })` / `computer_set_value({ element_token, value })` / `computer_type_text`。没有可用的 `element_token` 时再用窗口截图坐标 `x/y`；整个屏幕坐标用 `scope: "desktop"` + `computer_get_desktop_state` 的坐标。
5. **重新读取验证**：每次动作后再调用 `computer_get_window_state`（可带 `query`），确认界面真的变化后再继续或汇报。不要凭记忆断言成功。

## 关键细节

- **element_token 会过期**：每次 `computer_get_window_state` 产生新的快照，旧 token 可能返回 `stale_element_token` 或 `stale_revision`。遇到时重新读取窗口状态，用新 token 重试，不要盲目重复原调用。
- **会话标签**：TrioDock 会自动附带 `session`（默认 `triodock`，按 Agent 区分），保证跨工具调用复用同一驱动会话与元素 token；一般不需要手动传。
- **后台优先**：Cua Driver 默认后台投递（UIA Invoke / PostMessage），通常不抢焦点、不移动真实鼠标。若返回 `background_unavailable`，按返回的提示处理或改用坐标/前台方式；只有在必要时才调用 `computer_bring_to_front({ pid, window_id })`，并注意它会抢占用户前台窗口。
- **输入文字**：
  - 原生 Win32 编辑框优先 `computer_set_value`（不抢焦点，直接改值）。
  - 通用场景用 `computer_type_text({ element_token | x/y | pid/window_id, text })`，支持中文；`literal: true` 可避免末尾类似标签的文本被修剪。
  - 提交/回车用 `computer_press_key({ key: "enter" })`，先确保焦点正确。
- **滚动**：`computer_scroll({ pid, window_id, direction: "down", amount: 3 })`。
- **启动应用**：`computer_launch_app({ name: "Calculator" })` 或 `launch_path`（来自 `computer_list_apps`）。Windows 11 记事本等应用可能恢复上次标签页/草稿，操作前先看 `computer_get_window_state`，不要覆盖或关闭用户已有内容。
- **高级操作**：`computer_call({ tool, args })` 可调用 `run_steps`（一次最多 64 步）、`invoke_menu`、`clipboard_write`、`set_window_frame` 等未单独封装的 Cua Driver 工具；工具名可用本机 `cua-driver list-tools` 查看。`kill_app`、`clipboard_read`、`set_config`、录制类工具被禁止通过该通道调用。
- **截图输出**：截图会保存到 `<dataDir>/computer-shots/` 并以图片内容返回；返回 JSON 含 `savedPath`，可在后续回复中引用。
- **虚拟光标已隐藏**：TrioDock 会为每个会话自动隐藏 Cua Driver 的 `agent_cursor` 叠层，所以界面上不会看到跳动的小光标；这是正常现象，操作结果以重新读取的 UI 元素树/截图为准。需要显示时可设置环境变量 `CUA_AGENT_CURSOR=show`。

## 经典验证示例：计算器 6 × 7

1. `computer_launch_app({ name: "Calculator" })` → 从 `windows[0]` 取 `pid`、`window_id`。
2. `computer_get_window_state({ pid, window_id })` → 找到 `Button "Six"`、`"Multiply by"`、`"Seven"`、`"Equals"` 对应的 `element_token`。
3. 逐个 `computer_click({ element_token })`，每次点击后重新读取快照更新 token（或使用 `run_steps` 批量）。
4. 再次 `computer_get_window_state` → `tree_markdown` 中应出现 `Display is 42`。

## 安全边界

- 仅在用户明确要求时操作桌面；优先只读检查，再执行写入/点击。
- 涉及**删除文件、付款、发送消息/邮件、修改账号、输入密码或验证码、关闭未保存文档的应用**等高风险动作前，必须先向用户说明并取得确认。
- 不要用 `computer_*` 操作用户日常浏览器的标签页；网页操作使用 `browser_*` / `open_browser_url` 工具（遵守静默不抢焦点规范）。
- 不读取剪贴板等隐私内容（`clipboard_read` 已被禁止）；不要绕过安全限制。
