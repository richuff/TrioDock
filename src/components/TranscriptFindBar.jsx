import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';

function clearMarks(root) {
  if (!root) return;
  const marks = root.querySelectorAll('mark.transcript-find-hit');
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    parent.normalize();
  }
}

function highlightMatches(root, rawQuery) {
  clearMarks(root);
  const query = String(rawQuery || '').trim();
  if (!root || !query) return [];
  const lower = query.toLocaleLowerCase();
  const containers = root.querySelectorAll('.chat-message');
  const targets = [];

  for (const container of containers) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || parent.closest('.chat-message-actions, .transcript-find-bar, script, style')) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue.toLocaleLowerCase().includes(lower)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      },
    });
    let node;
    while ((node = walker.nextNode())) targets.push(node);
  }

  const hits = [];
  const maxHits = 400;
  for (const textNode of targets) {
    if (hits.length >= maxHits) break;
    const text = textNode.nodeValue || '';
    const lowerText = text.toLocaleLowerCase();
    let pos = 0;
    let idx = lowerText.indexOf(lower, pos);
    if (idx === -1) continue;
    const frag = document.createDocumentFragment();
    while (idx !== -1 && hits.length < maxHits) {
      if (idx > pos) frag.appendChild(document.createTextNode(text.slice(pos, idx)));
      const mark = document.createElement('mark');
      mark.className = 'transcript-find-hit';
      mark.textContent = text.slice(idx, idx + query.length);
      frag.appendChild(mark);
      hits.push(mark);
      pos = idx + query.length;
      idx = lowerText.indexOf(lower, pos);
    }
    if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
    textNode.parentNode?.replaceChild(frag, textNode);
  }
  return hits;
}

export function TranscriptFindBar({ open, onClose, scrollBody, contentVersion, onNavigateMatch }) {
  const [query, setQuery] = useState('');
  const [matchCount, setMatchCount] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);
  const hitsRef = useRef([]);

  useEffect(() => {
    if (!open) {
      clearMarks(scrollBody.current);
      hitsRef.current = [];
      setMatchCount(0);
      setActiveIndex(0);
      return;
    }
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [open, scrollBody]);

  useEffect(() => () => {
    clearMarks(scrollBody.current);
  }, [scrollBody]);

  const activateHit = useCallback((index, shouldScroll = true) => {
    const hits = hitsRef.current;
    for (const el of hits) el.classList.remove('is-active');
    if (!hits.length) {
      setActiveIndex(0);
      return;
    }
    const clamped = ((index % hits.length) + hits.length) % hits.length;
    setActiveIndex(clamped);
    const target = hits[clamped];
    if (target) {
      target.classList.add('is-active');
      if (shouldScroll) {
        onNavigateMatch?.();
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  }, [onNavigateMatch]);

  useEffect(() => {
    if (!open) return;
    const root = scrollBody.current;
    const hits = highlightMatches(root, query);
    hitsRef.current = hits;
    setMatchCount(hits.length);
    if (hits.length > 0) {
      activateHit(0, true);
    } else {
      setActiveIndex(0);
    }
  }, [open, query, contentVersion, scrollBody, activateHit]);

  if (!open) return null;

  const step = delta => {
    if (!hitsRef.current.length) return;
    activateHit(activeIndex + delta, true);
  };

  return (
    <div className="transcript-find-bar" role="search" aria-label="在当前对话中查找">
      <Search size={14} className="transcript-find-icon" aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        placeholder="在当前对话中查找…"
        aria-label="查找关键词"
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className={`transcript-find-count${query.trim() && matchCount === 0 ? ' is-empty' : ''}`} aria-live="polite">
        {query.trim() ? (matchCount > 0 ? `${activeIndex + 1} / ${matchCount}` : '0 / 0') : ''}
      </span>
      <button type="button" className="icon-button tiny" disabled={matchCount === 0} title="上一处（Shift+Enter）" aria-label="上一处" onClick={() => step(-1)}>
        <ChevronUp size={14} />
      </button>
      <button type="button" className="icon-button tiny" disabled={matchCount === 0} title="下一处（Enter）" aria-label="下一处" onClick={() => step(1)}>
        <ChevronDown size={14} />
      </button>
      <button type="button" className="icon-button tiny" title="关闭（Esc）" aria-label="关闭查找" onClick={onClose}>
        <X size={14} />
      </button>
    </div>
  );
}
