import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Flower2, Keyboard, Layers3, MessageSquare, Pin, RotateCcw, Search, Settings2, SquarePen, SunMoon } from 'lucide-react';
import { conversationsFor } from '../state/conversations';
import { FLORAL_THEMES } from '../state/floral-themes';

const ENGINES = [
  ['claude', 'Claude'],
  ['antigravity', 'Antigravity'],
  ['codex', 'Codex'],
  ['opencode', 'OpenCode'],
  ['codebuddy', 'CodeBuddy'],
  ['deepseek', 'DeepSeek'],
];

const ENGINE_LABELS = Object.fromEntries(ENGINES);

export function QuickSwitcher({ open, onClose, snapshot, agent, onOpenConversation, onNewChat, onNav, onRefreshBalances, onToggleTheme, onSelectFloralTheme, onOpenShortcuts }) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const items = useMemo(() => {
    if (!open || !snapshot) return [];
    const actions = [
      { id: 'act:new', kind: 'action', icon: SquarePen, title: agent ? `在 ${ENGINE_LABELS[agent]} 新建对话` : '新建任务', meta: 'Ctrl+N', run: () => onNewChat() },
      { id: 'act:board', kind: 'action', icon: Layers3, title: '打开进度看板', meta: '工作台', run: () => onNav('board') },
      { id: 'act:balances', kind: 'action', icon: RotateCcw, title: '刷新全部余额与额度', meta: '6 引擎', run: () => onRefreshBalances() },
      { id: 'act:theme', kind: 'action', icon: SunMoon, title: '切换深色 / 浅色主题', meta: '外观', run: () => onToggleTheme?.() },
      { id: 'floral:auto', kind: 'action', icon: Flower2, title: '主题：随引擎切换六色花语', meta: '花卉背景', run: () => onSelectFloralTheme?.('auto') },
      ...FLORAL_THEMES.map(item => ({
        id: `floral:${item.id}`,
        kind: 'action',
        icon: Flower2,
        title: `主题：${item.name} · ${item.flower}`,
        meta: '花卉背景',
        run: () => onSelectFloralTheme?.(item.id),
      })),
      { id: 'act:shortcuts', kind: 'action', icon: Keyboard, title: '查看快捷键一览', meta: 'Ctrl+/', run: () => onOpenShortcuts?.() },
      { id: 'act:settings', kind: 'action', icon: Settings2, title: '打开设置', meta: '偏好与连接', run: () => onNav('settings') },
      ...ENGINES.filter(([id]) => id !== agent).map(([id, label]) => ({
        id: `eng:${id}`,
        kind: 'engine',
        icon: ArrowRight,
        title: `切换到 ${label}`,
        meta: `Ctrl+${ENGINES.findIndex(([e]) => e === id) + 1}`,
        run: () => onNav(id),
      })),
    ];

    const pinnedSet = new Set(Array.isArray(snapshot.preferences?.pinnedConversations) ? snapshot.preferences.pinnedConversations : []);
    const titleMap = snapshot.preferences?.conversationTitles && typeof snapshot.preferences.conversationTitles === 'object'
      ? snapshot.preferences.conversationTitles : {};
    const chats = [];
    for (const [engId, label] of ENGINES) {
      const list = conversationsFor(engId, snapshot.jobs || [], snapshot.nativeChats || [], snapshot.conversationArchives || {});
      for (const thread of list) {
        if (thread.archived || thread.bucket === 'noise') continue;
        const pinned = pinnedSet.has(thread.key);
        chats.push({
          id: `chat:${engId}:${thread.key}`,
          kind: 'chat',
          icon: MessageSquare,
          pinned,
          title: titleMap[thread.key] || thread.title || '未命名对话',
          meta: [label, thread.workspaceName].filter(Boolean).join(' · '),
          state: thread.state,
          updated: thread.updated || thread.created || '',
          run: () => onOpenConversation({ ...thread, agent: engId }),
        });
      }
    }
    chats.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updated || '').localeCompare(a.updated || ''));

    const q = query.trim().toLocaleLowerCase();
    const match = item => !q || item.title.toLocaleLowerCase().includes(q) || item.meta.toLocaleLowerCase().includes(q);
    return [...actions.filter(match), ...chats.filter(match).slice(0, 40)];
  }, [open, snapshot, agent, query, onNewChat, onNav, onRefreshBalances, onToggleTheme, onSelectFloralTheme, onOpenConversation, onOpenShortcuts]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector(`[data-idx="${activeIndex}"]`);
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open]);

  if (!open) return null;

  function handleKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(i => items.length ? (i + 1) % items.length : 0);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(i => items.length ? (i - 1 + items.length) % items.length : 0);
      return;
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const target = items[activeIndex];
      if (target) {
        onClose();
        target.run();
      }
    }
  }

  return (
    <div className="quick-switcher-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="quick-switcher" role="dialog" aria-modal="true" aria-label="快速切换" onKeyDown={handleKeyDown}>
        <label className="quick-switcher-input">
          <Search size={15} aria-hidden="true" />
          <input
            ref={inputRef}
            placeholder="搜索对话、项目或快捷操作…"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          <kbd>Esc</kbd>
        </label>
        <div className="quick-switcher-list" ref={listRef} role="listbox">
          {items.length === 0 ? (
            <div className="quick-switcher-empty">没有匹配的结果</div>
          ) : items.map((item, idx) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                data-idx={idx}
                aria-selected={idx === activeIndex}
                className={`quick-switcher-item${idx === activeIndex ? ' is-active' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => { onClose(); item.run(); }}
              >
                <Icon size={14} aria-hidden="true" />
                {item.pinned && <Pin size={12} className="chat-pin-icon" aria-hidden="true" />}
                <span className="quick-switcher-title">{item.title}</span>
                {item.meta && <small className="quick-switcher-meta">{item.meta}</small>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
