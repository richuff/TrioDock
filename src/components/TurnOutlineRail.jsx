import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ListOrdered, Star, X } from 'lucide-react';

function summarizePrompt(text, maxLen = 42) {
  const clean = String(text || '')
    .replace(/\[(?:附带文件|图片)[:：][^\]]*\]/g, '')
    .replace(/^>[^\n]*\n?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '（附件 / 空输入）';
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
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
  const [hovered, setHovered] = useState(null); // { idx, turn, offsetY }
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
    setHovered(null);
  };

  const maxTicks = 24;
  const tickOffset = turns.length <= maxTicks ? 0 : turns.length - maxTicks;
  const ticks = tickOffset === 0 ? turns : turns.slice(tickOffset);

  const handleTickEnter = (event, turn, absoluteIndex) => {
    if (open) return;
    const wrapRect = wrapRef.current?.getBoundingClientRect();
    const btnRect = event.currentTarget.getBoundingClientRect();
    const rawY = wrapRect ? (btnRect.top - wrapRect.top + btnRect.height / 2) : 0;
    const minY = 20;
    const maxY = wrapRect ? Math.max(minY, wrapRect.height - 20) : rawY;
    setHovered({
      idx: absoluteIndex,
      localIdx: absoluteIndex - tickOffset,
      turn,
      offsetY: Math.min(Math.max(rawY, minY), maxY),
    });
  };

  const hoveredStarred = hovered ? bookmarks?.has(hovered.turn.id) : false;
  const hoveredRunning = hovered ? inProgressStates?.includes(hovered.turn.state) : false;
  const hoveredFailed = hovered ? (hovered.turn.state === 'failed' || hovered.turn.state === 'interrupted') : false;

  return (
    <div
      className="turn-outline-wrap"
      ref={wrapRef}
      onMouseLeave={() => setHovered(null)}
    >
      <div
        className={`turn-outline-rail${open ? ' is-open' : ''}${hovered ? ' is-hovering' : ''}${bookmarkedCount > 0 ? ' has-stars' : ''}`}
        role="navigation"
        aria-label="对话轮次导航"
      >
        <div className="turn-outline-ticks">
          {ticks.map((t, localIdx) => {
            const absIdx = tickOffset + localIdx;
            const running = inProgressStates?.includes(t.state);
            const failed = t.state === 'failed' || t.state === 'interrupted';
            const starred = bookmarks?.has(t.id);
            const dist = hovered ? Math.abs(localIdx - hovered.localIdx) : 99;
            const waveClass = dist === 0 ? ' is-hovered' : dist === 1 ? ' is-near' : dist === 2 ? ' is-mid' : '';
            return (
              <button
                key={t.id}
                type="button"
                className={`turn-outline-tick-btn${waveClass}`}
                aria-label={`跳转到第 ${absIdx + 1} 轮：${summarizePrompt(t.prompt, 24)}`}
                onMouseEnter={e => handleTickEnter(e, t, absIdx)}
                onFocus={e => handleTickEnter(e, t, absIdx)}
                onBlur={() => setHovered(null)}
                onClick={() => jumpToTurn(t.id)}
              >
                <span
                  className={`turn-outline-tick${starred ? ' is-star' : ''}${running ? ' is-running' : ''}${failed ? ' is-failed' : ''}`}
                />
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className={`turn-outline-menu-btn${open ? ' is-open' : ''}${bookmarkedCount > 0 ? ' has-stars' : ''}`}
          aria-label="展开对话大纲与收藏"
          aria-expanded={open}
          onClick={() => { setHovered(null); setOpen(v => !v); }}
        >
          <ListOrdered size={11} aria-hidden="true" />
        </button>
      </div>

      {!open && hovered && (
        <div
          className="turn-outline-preview"
          style={{ top: `${hovered.offsetY}px` }}
          role="tooltip"
        >
          <div className="turn-outline-preview-head">
            <span className="turn-outline-preview-num">#{hovered.idx + 1}</span>
            {hoveredRunning && <span className="turn-outline-preview-badge is-running">生成中</span>}
            {hoveredFailed && <span className="turn-outline-preview-badge is-failed">失败</span>}
            {hoveredStarred && (
              <span className="turn-outline-preview-badge is-star">
                <Star size={10} fill="currentColor" aria-hidden="true" />已收藏
              </span>
            )}
          </div>
          <p className="turn-outline-preview-text">{summarizePrompt(hovered.turn.prompt, 110)}</p>
        </div>
      )}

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
