import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  deepseek: 'DeepSeek Harness ACP',
};

const nativeHistoryCache = new Map();
const NATIVE_HISTORY_CACHE_MAX = 30;

function readHistoryCache(key) {
  const hit = nativeHistoryCache.get(key);
  if (!hit) return null;
  nativeHistoryCache.delete(key);
  nativeHistoryCache.set(key, hit);
  return hit;
}

function writeHistoryCache(key, value) {
  nativeHistoryCache.delete(key);
  if (nativeHistoryCache.size >= NATIVE_HISTORY_CACHE_MAX) {
    nativeHistoryCache.delete(nativeHistoryCache.keys().next().value);
  }
  nativeHistoryCache.set(key, value);
}

export function NativeMessages({ chat, name, changes, showChanges, copy, onQuote, bookmarks, onToggleBookmark, onTurnsLoaded, scrollBody, onScrollMode, onTelemetry }) {
  const cacheKey = `${chat.id}:${chat.updated || ''}`;
  const cachedInitial = readHistoryCache(cacheKey);
  const [history, setHistory] = useState(() => cachedInitial || { items: [], next: null, partial: false, telemetry: null });
  const [busy, setBusy] = useState(() => !cachedInitial);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [error, setError] = useState('');
  const beforePrepend = useRef(null);
  const pendingInitialScroll = useRef(Boolean(cachedInitial));
  const loadedKeyRef = useRef(cachedInitial ? cacheKey : '');
  const fetchModeRef = useRef('replace');

  useEffect(() => {
    if (loadedKeyRef.current === cacheKey) {
      if (cachedInitial?.telemetry !== undefined) onTelemetry?.(cachedInitial.telemetry || null);
      return;
    }
    const hit = readHistoryCache(cacheKey);
    if (hit) {
      loadedKeyRef.current = cacheKey;
      setHistory(hit);
      setBusy(false);
      onTelemetry?.(hit.telemetry || null);
      return;
    }
    fetchModeRef.current = 'replace';
    setError('');
    setBusy(true);
    setRefreshNonce(n => n + 1);
  }, [cacheKey, onTelemetry]);

  useEffect(() => {
    let canceled = false;
    if (!busy) return;
    const isPrepend = fetchModeRef.current === 'prepend';
    const before = isPrepend ? history.next : null;
    api.readNativeHistory(chat.id, before).then(page => {
      if (canceled) return;
      loadedKeyRef.current = cacheKey;
      const node = scrollBody.current;
      if (isPrepend && before !== null && node) {
        onScrollMode?.('prepend');
        beforePrepend.current = { node, top: node.scrollTop, height: node.scrollHeight };
      } else {
        pendingInitialScroll.current = true;
        onScrollMode?.('bottom');
      }
      setHistory(previous => {
        const merged = isPrepend
          ? {
              ...page,
              telemetry: page.telemetry ?? previous.telemetry ?? null,
              items: [...page.items, ...previous.items],
            }
          : {
              ...page,
              telemetry: page.telemetry ?? null,
              items: page.items,
            };
        writeHistoryCache(cacheKey, merged);
        onTelemetry?.(merged.telemetry || null);
        return merged;
      });
    }).catch(() => { if (!canceled) setError('读取会话记录失败，请重试。'); })
      .finally(() => { if (!canceled) setBusy(false); });
    return () => { canceled = true; };
  }, [busy, refreshNonce, chat.id, cacheKey, onTelemetry]);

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
  const load = () => {
    fetchModeRef.current = history.items.length > 0 ? 'prepend' : 'replace';
    setError('');
    setBusy(true);
    setRefreshNonce(n => n + 1);
  };
  const lastReplies = new Map();
  history.items.forEach((item, index) => {
    if (item.turnId && item.role === 'assistant') lastReplies.set(item.turnId, index);
  });
  const changesByTurn = new Map(changes.map(turn => [turn.id, turn.files]));
  const outlineTurns = useMemo(() => {
    const out = [];
    for (let i = 0; i < history.items.length; i += 1) {
      const item = history.items[i];
      if (item.role === 'user') {
        const next = history.items[i + 1];
        const output = next && next.role === 'assistant' ? (next.text || '') : '';
        out.push({ id: `native-${i}`, prompt: item.text || '', output, state: 'done', startIdx: i });
      }
    }
    return out;
  }, [history.items]);
  const turnIdByItemIndex = useMemo(() => {
    const map = new Map();
    for (let i = 0; i < outlineTurns.length; i += 1) {
      const t = outlineTurns[i];
      map.set(t.startIdx, t.id);
      const next = history.items[t.startIdx + 1];
      if (next && next.role === 'assistant') map.set(t.startIdx + 1, t.id);
    }
    return map;
  }, [outlineTurns, history.items]);
  useEffect(() => {
    onTurnsLoaded?.(outlineTurns);
  }, [outlineTurns, onTurnsLoaded]);
  useEffect(() => () => { onTurnsLoaded?.([]); }, [chat.id, onTurnsLoaded]);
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
        {history.items.map((item, index) => {
          const outlineId = turnIdByItemIndex.get(index);
          const isTurnStart = item.role === 'user' && outlineId;
          return <div
            key={index - history.items.length}
            className={isTurnStart ? 'chat-turn' : undefined}
            data-turn-id={isTurnStart ? outlineId : undefined}
          >
            <ChatMessage
              agent={chat.agent}
              role={item.role}
              name={name}
              text={item.text}
              copy={copy}
              onQuote={item.role === 'assistant' ? onQuote : undefined}
              bookmarked={item.role === 'assistant' && outlineId ? Boolean(bookmarks?.has(outlineId)) : false}
              onToggleBookmark={item.role === 'assistant' && outlineId && onToggleBookmark ? () => onToggleBookmark(outlineId) : undefined}
            />
            {lastReplies.get(item.turnId) === index && changesByTurn.has(item.turnId) &&
              <ChangeSummary
                files={changesByTurn.get(item.turnId)}
                showChanges={() => showChanges(item.turnId, undefined, 'diff')}
                onPreviewFile={(filePath, mode) => showChanges(item.turnId, filePath, mode || 'preview')}
              />}
          </div>;
        })}
        {!busy && !error && !history.items.length && <section className="chat-message chat-answer">
          {chat.preview ? <p>{chat.preview}</p> : <p>本机只保留了对话索引，暂时无法读取该会话正文。</p>}
        </section>}
      </div>
  </>;
}

