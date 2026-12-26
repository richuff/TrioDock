import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../client/api';
import { ChatMessage } from './ChatMessage';
import { ChangeSummary } from './ConversationChanges';

export const sourceNames = {
  codex: 'Codex 桌面端 / CLI',
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude 数据导出',
  'agy-ide': 'Antigravity 桌面端',
  'agy-cli': 'Antigravity CLI',
  opencode: 'OpenCode 本地会话',
  codebuddy: 'CodeBuddy CLI',
};

export function NativeMessages({ chat, name, changes, showChanges, copy, scrollBody, onScrollMode }) {
  const [history, setHistory] = useState({ items: [], next: null, partial: false });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const beforePrepend = useRef(null);
  const pendingInitialScroll = useRef(false);
  useEffect(() => {
    let canceled = false;
    if (!busy) return;
    const before = history.next;
    api.readNativeHistory(chat.id, before).then(page => {
      if (canceled) return;
      const node = scrollBody.current;
      if (before !== null && node) {
        onScrollMode?.('prepend');
        beforePrepend.current = { node, top: node.scrollTop, height: node.scrollHeight };
      } else {
        pendingInitialScroll.current = true;
        onScrollMode?.('bottom');
      }
      setHistory(previous => ({ ...page, items: [...page.items, ...previous.items] }));
    }).catch(() => { if (!canceled) setError('读取会话记录失败，请重试。'); })
      .finally(() => { if (!canceled) setBusy(false); });
    return () => { canceled = true; };
  }, [busy, chat.id]);

  useLayoutEffect(() => {
    const previous = beforePrepend.current;
    beforePrepend.current = null;
    if (previous && previous.node === scrollBody.current) {
      previous.node.scrollTop = previous.top + previous.node.scrollHeight - previous.height;
      return;
    }
    if (pendingInitialScroll.current && scrollBody.current) {
      pendingInitialScroll.current = false;
      const node = scrollBody.current;
      node.scrollTop = node.scrollHeight;
      requestAnimationFrame(() => {
        if (scrollBody.current === node) node.scrollTop = node.scrollHeight;
      });
    }
  }, [history, scrollBody]);
  const load = () => { setError(''); setBusy(true); };
  const lastReplies = new Map();
  history.items.forEach((item, index) => {
    if (item.turnId && item.role === 'assistant') lastReplies.set(item.turnId, index);
  });
  const changesByTurn = new Map(changes.map(turn => [turn.id, turn.files]));
  return <>
      {history.partial && <p className="native-history-note">正在显示 Antigravity 本地索引中可读取的对话正文。</p>}
      <div className="history-pagination">
        {error && <p role="alert" className="inline-notice">{error}</p>}
        {(error || history.next !== null) && <button className="button" type="button" disabled={busy} onClick={load}>
          {busy ? '正在读取…' : error ? '重试' : '加载更早消息'}
        </button>}
        {busy && !history.items.length && <p role="status" className="muted">正在读取对话…</p>}
      </div>
      <div className="imported-messages">
        {history.items.map((item, index) => <React.Fragment key={index - history.items.length}>
          <ChatMessage role={item.role} name={name} text={item.text} copy={copy} />
          {lastReplies.get(item.turnId) === index && changesByTurn.has(item.turnId) &&
            <ChangeSummary
              files={changesByTurn.get(item.turnId)}
              showChanges={() => showChanges(item.turnId, undefined, 'diff')}
              onPreviewFile={(filePath, mode) => showChanges(item.turnId, filePath, mode || 'preview')}
            />}
        </React.Fragment>)}
        {!busy && !error && !history.items.length && <section className="chat-message chat-answer">
          {chat.preview ? <p>{chat.preview}</p> : <p>本机只保留了对话索引，暂时无法读取该会话正文。</p>}
        </section>}
      </div>
  </>;
}

