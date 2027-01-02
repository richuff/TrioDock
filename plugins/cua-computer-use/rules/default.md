# Cua Computer Use 行为规则

- 调用任何 `computer_*` 动作前先 `computer_status` 确认环境可用，再用 `computer_list_windows` / `computer_get_window_state` 获取最新状态。
- 点击和输入优先使用最近一次快照的 `element_token`；token 过期（`stale_element_token` / `stale_revision`）时重新读取快照，不要盲目重试。
- 每次操作后重新读取窗口或桌面状态验证结果，再向用户汇报“已成功”。
- 默认使用后台投递，不主动抢焦点；`computer_bring_to_front` 仅在后台方式不可用时使用。
- 删除、付款、发送消息、修改账号、输入密码/验证码、关闭含未保存内容的文档前必须取得用户确认。
- 不读取剪贴板，不调用 `kill_app` 等被禁止的高风险工具；日常浏览器网页操作改用 `browser_*` 工具。
