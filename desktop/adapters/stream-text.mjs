export function appendStreamSegment(current, delta, needsBreak = false, maxResult = 120000) {
  const chunk = typeof delta === 'string' ? delta : '';
  if (!chunk) return current;
  let sep = '';
  if (needsBreak && current) {
    if (!current.endsWith('\n') && !chunk.startsWith('\n')) sep = '\n\n';
    else if (current.endsWith('\n') && !current.endsWith('\n\n') && !chunk.startsWith('\n')) sep = '\n';
  }
  return (current + sep + chunk).slice(-maxResult);
}

/**
 * Accumulates multi-step streaming assistant text for Claude / CodeBuddy stream-json protocols.
 * Keeps distinct assistant turns separated by blank lines and reconciles full `assistant` frames
 * without permanently blocking later turns once a delta has been seen.
 */
export function createTurnTextAccumulator(maxResult = 120000) {
  const completed = [];
  let activeId = null;
  let activeText = '';
  let lastOutput = '';

  const render = () => {
    const parts = [];
    for (const entry of completed) {
      if (entry.text) parts.push(entry.text);
    }
    if (activeText) {
      const segment = parts.length ? activeText.replace(/^\n+/, '') : activeText;
      if (segment) parts.push(segment);
    }
    lastOutput = parts.join('\n\n').slice(-maxResult);
    return lastOutput;
  };

  const commitActive = () => {
    const trimmed = activeText.trim();
    activeText = '';
    if (!trimmed) return;
    const existing = activeId ? completed.find(item => item.id === activeId) : null;
    if (existing) {
      if (trimmed.length >= existing.text.length) existing.text = trimmed;
    } else {
      completed.push({ id: activeId, text: trimmed });
    }
  };

  return {
    startMessage(id) {
      const nextId = typeof id === 'string' && id ? id : null;
      if (nextId && nextId === activeId) return;
      commitActive();
      activeId = nextId;
    },
    markTurnBoundary() {
      commitActive();
      activeId = null;
    },
    appendDelta(delta) {
      if (typeof delta !== 'string' || !delta) return null;
      activeText += delta;
      return render();
    },
    completeAssistant(id, contentBlocks) {
      const msgId = typeof id === 'string' && id ? id : activeId;
      const texts = [];
      for (const item of contentBlocks || []) {
        if (item?.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
          texts.push(item.text.trim());
        }
      }
      const full = texts.join('\n\n');
      if (!full) return null;
      if ((msgId && msgId === activeId) || (!msgId && activeText)) {
        activeText = '';
      }
      const existing = msgId ? completed.find(item => item.id === msgId) : null;
      if (existing) {
        if (full === existing.text || existing.text.startsWith(full)) {
          // Keep existing equal or more complete text for the same message id.
        } else if (full.startsWith(existing.text)) {
          existing.text = full;
        } else {
          existing.text = `${existing.text}\n\n${full}`;
        }
      } else {
        const prev = completed.at(-1);
        if (prev && prev.id === null && (prev.text === full || full.startsWith(prev.text))) {
          prev.id = msgId || null;
          prev.text = full;
        } else {
          completed.push({ id: msgId || null, text: full });
        }
      }
      if (msgId && msgId === activeId) activeId = null;
      return render();
    },
    value() {
      return lastOutput;
    },
  };
}
