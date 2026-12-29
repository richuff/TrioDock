import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ListOrdered, Star, X } from 'lucide-react';

function summarizePrompt(text) {
  const clean = String(text || '')
    .replace(/^>[^\n]*\n?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '（附件 / 空输入）';
  return clean.length > 42 ? `${clean.slice(0, 42)}…` : clean;
}

export function TurnOutlineRail({
  turns,
  bookmarks,
  onToggleBookmark,
  scrollBody,
  onNavigate,
  inProgressStates,
}) {
  const [open, setOpen] = useState(false);
  const [onlyStarred, setOnlyStarred] = useState(false);
  const wrapRef = useRef(null);
  const highlightTimerRef = useRef(0);

  const bookmarkedCount = useMemo(
    () => turns.reduce((sum, t) => sum + (bookmarks?.has(t.id) ? 1 : 0), 0),
    [turns, bookmarks],
  );

  const visibleTurns = useMemo(
    () => turns
      .map((turn, index) => ({ turn, index }))
      .filter(({ turn }) => !onlyStarred || bookmarks?.has(turn.id)),
    [turns, onlyStarred, bookmarks],
  );

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = event => {
      if (!wrapRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => () => {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
  }, []);

  if (!Array.isArray(turns) || turns.length < 2) return null;

  const jumpToTurn = turnId => {
    const root = scrollBody?.current;
    if (!root) return;
    const target = root.querySelector(`[data-turn-id="${CSS.escape(turnId)}"]`);
    if (!target) return;
    onNavigate?.();
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    root.querySelectorAll('.chat-turn.is-turn-highlighted').forEach(el => el.classList.remove('is-turn-highlighted'));
    target.classList.add('is-turn-highlighted');
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      target.classList.remove('is-turn-highlighted');
    }, 1400);
    setOpen(false);
  };

  const ticks = turns.length <= 24 ? turns : turns.slice(-24);

  return (
    <div className="turn-outline-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`turn-outline-trigger${open ? ' is-open' : ''}${bookmarkedCount > 0 ? ' has-stars' : ''}`}
        aria-label="对话大纲与收藏"
        aria-expanded={open}
        title={`对话大纲（${turns.length} 轮${bookmarkedCount > 0 ? ` · ${bookmarkedCount} 收藏` : ''}）`}
        onClick={() => setOpen(v => !v)}
      >
        <div className="turn-outline-ticks" aria-hidden="true">
          {ticks.map(t => {
            const running = inProgressStates?.includes(t.state);
            const failed = t.state === 'failed' || t.state === 'interrupted';
            const starred = bookmarks?.has(t.id);
            return (
              <span
                key={t.id}
                className={`turn-outline-tick${starred ? ' is-star' : ''}${running ? ' is-running' : ''}${failed ? ' is-failed' : ''}`}
              />
            );
          })}
        </div>
      </button>

      {open && (
        <div className="turn-outline-popover" role="dialog" aria-label="对话大纲">
          <div className="turn-outline-head">
            <span className="turn-outline-title">
              <ListOrdered size={13} aria-hidden="true" />
              <strong>对话大纲</strong>
              <small>{turns.length} 轮</small>
            </span>
            <div className="turn-outline-head-actions">
              <button
                type="button"
                className={`turn-outline-filter${onlyStarred ? ' active' : ''}`}
                aria-pressed={onlyStarred}
                onClick={() => setOnlyStarred(v => !v)}
                title="仅显示已收藏的轮次"
              >
                <Star size={11} fill={onlyStarred ? 'currentColor' : 'none'} aria-hidden="true" />
                <span>{bookmarkedCount > 0 ? `收藏 ${bookmarkedCount}` : '收藏'}</span>
              </button>
              <button type="button" className="icon-button tiny" aria-label="关闭大纲" onClick={() => setOpen(false)}>
                <X size={13} />
              </button>
            </div>
          </div>

          <div className="turn-outline-list" role="list">
            {visibleTurns.length === 0 ? (
              <div className="turn-outline-empty">暂无收藏轮次，点击回复下方的星标即可收藏。</div>
            ) : visibleTurns.map(({ turn, index }) => {
              const running = inProgressStates?.includes(turn.state);
              const failed = turn.state === 'failed' || turn.state === 'interrupted';
              const starred = bookmarks?.has(turn.id);
              return (
                <div key={turn.id} className="turn-outline-item" role="listitem">
                  <button
                    type="button"
                    className="turn-outline-jump"
                    onClick={() => jumpToTurn(turn.id)}
                  >
                    <span className={`turn-outline-dot${running ? ' is-running' : ''}${failed ? ' is-failed' : ''}`} aria-hidden="true" />
                    <span className="turn-outline-num">#{index + 1}</span>
                    <span className="turn-outline-text">{summarizePrompt(turn.prompt)}</span>
                  </button>
                  <button
                    type="button"
                    className={`turn-outline-star${starred ? ' is-star' : ''}`}
                    aria-label={starred ? '取消收藏' : '收藏本轮'}
                    title={starred ? '取消收藏' : '收藏本轮'}
                    onClick={() => onToggleBookmark?.(turn.id)}
                  >
                    <Star size={12} fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
