import React, { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';

export const SHORTCUT_GROUPS = [
  {
    title: '导航与切换',
    items: [
      { keys: ['Ctrl', '1–6'], label: '切换 6 个 Agent 工作区' },
      { keys: ['Ctrl', 'K'], label: '打开全局快速切换 / 命令面板' },
      { keys: ['Ctrl', 'N'], label: '在当前 Agent 新建对话' },
      { keys: ['Ctrl', '/'], label: '打开 / 关闭快捷键一览' },
    ],
  },
  {
    title: '侧边栏与查找',
    items: [
      { keys: ['Ctrl', 'B'], label: '展开 / 收起左侧工程与历史侧栏' },
      { keys: ['Ctrl', '\\'], label: '展开 / 收起右侧边栏（审阅 / 上下文 / 目录 / 侧问 / 网页 / SSH）' },
      { keys: ['Ctrl', 'F'], label: '在当前对话内容中搜索并跳转' },
      { keys: ['Ctrl', 'L'], label: '引用当前选中的对话文本到输入框' },
      { keys: ['Ctrl', 'E'], label: '用选中文本在右侧边栏打开侧问' },
      { keys: ['Ctrl', 'Shift', 'C'], label: '复制最新一条助手回复（无选区时）' },
    ],
  },
  {
    title: '输入栏与执行',
    items: [
      { keys: ['Enter'], label: '发送消息（执行中自动加入待发送队列）' },
      { keys: ['Shift', 'Enter'], label: '换行（也支持 Alt + Enter）' },
      { keys: ['/'], label: '输入斜杠触发快捷命令菜单' },
      { keys: ['@'], label: '提及工作区文件或 @引擎 接力委派' },
      { keys: ['Esc'], label: '停止当前正在生成的任务 / 关闭弹层' },
    ],
  },
];

export function ShortcutSheet({ open, onClose }) {
  useEffect(() => {
    if (!open) return;
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="quick-switcher-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="shortcut-sheet" role="dialog" aria-modal="true" aria-label="快捷键一览">
        <div className="shortcut-sheet-head">
          <div className="shortcut-sheet-title">
            <Keyboard size={16} aria-hidden="true" />
            <strong>快捷键一览</strong>
          </div>
          <button type="button" className="icon-button tiny" aria-label="关闭" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="shortcut-sheet-body">
          {SHORTCUT_GROUPS.map(group => (
            <section key={group.title} className="shortcut-group">
              <h3>{group.title}</h3>
              <ul>
                {group.items.map(item => (
                  <li key={item.label}>
                    <span>{item.label}</span>
                    <span className="shortcut-keys">
                      {item.keys.map((k, idx) => (
                        <React.Fragment key={k}>
                          {idx > 0 && <span className="shortcut-plus">+</span>}
                          <kbd>{k}</kbd>
                        </React.Fragment>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
