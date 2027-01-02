function isNonEmptyObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0);
}

function isNonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0;
}

/**
 * Merge partial ACP `session/request_permission` toolCall with cached `session/update`
 * metadata so approval cards display the real tool name, command, path, and justification
 * instead of an empty `{}` object.
 */
export function resolveAcpApprovalDetails(rawCall = {}, toolsMap = null) {
  const incoming = rawCall && typeof rawCall === 'object' ? rawCall : {};
  const callId = incoming.toolCallId || incoming.id || '';
  const cached = callId && toolsMap?.get ? toolsMap.get(callId) : null;
  const merged = {
    ...(cached && typeof cached === 'object' ? cached : {}),
    ...incoming,
  };

  if (!incoming.title && cached?.title) merged.title = cached.title;
  if (!incoming.name && cached?.name) merged.name = cached.name;
  if (!incoming.kind && cached?.kind) merged.kind = cached.kind;
  if (!isNonEmptyObject(incoming.rawInput) && isNonEmptyObject(cached?.rawInput)) {
    merged.rawInput = cached.rawInput;
  }
  if (!isNonEmptyArray(incoming.locations) && isNonEmptyArray(cached?.locations)) {
    merged.locations = cached.locations;
  }

  const input = merged.rawInput && typeof merged.rawInput === 'object' ? merged.rawInput : null;
  const toolLabel = String(merged.title || merged.name || merged.kind || '工具操作').trim();
  const cmdStr = input?.command || input?.cmd || '';
  const filePath = input?.file_path || input?.filePath || input?.path
    || (isNonEmptyArray(merged.locations) ? merged.locations.map(loc => loc?.path || '').filter(Boolean).join(', ') : '');
  const justification = String(input?.justification || input?.description || '').trim();

  let command = '';
  if (typeof cmdStr === 'string' && cmdStr.trim()) {
    command = cmdStr.trim();
  } else if (Array.isArray(cmdStr) && cmdStr.length) {
    command = cmdStr.join(' ').trim();
  } else if (filePath) {
    command = `${toolLabel} · ${filePath}`;
  } else if (merged.title || merged.name) {
    command = toolLabel;
  }

  let reason = '';
  if (justification) {
    reason = justification;
  } else if (isNonEmptyObject(input)) {
    reason = JSON.stringify(input, null, 2);
  } else if (typeof merged.rawInput === 'string' && merged.rawInput.trim()) {
    reason = merged.rawInput.trim();
  } else if (isNonEmptyArray(merged.locations)) {
    reason = JSON.stringify(merged.locations);
  } else if (merged.title || merged.name) {
    reason = toolLabel;
  }

  return {
    merged,
    kind: String(merged.kind || '').toLowerCase(),
    itemId: callId || undefined,
    command: command || undefined,
    reason: reason || undefined,
  };
}

/**
 * Merge an ACP `tool_call` or `tool_call_update` payload without letting
 * empty/undefined fields overwrite metadata learned in earlier updates.
 */
export function mergeToolCallUpdate(prev = null, update = {}) {
  const base = prev && typeof prev === 'object' ? { ...prev } : {};
  const incoming = update && typeof update === 'object' ? update : {};
  for (const [k, v] of Object.entries(incoming)) {
    if (v === undefined || v === null) continue;
    if (k === 'rawInput' && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0 && isNonEmptyObject(base.rawInput)) {
      continue;
    }
    if ((k === 'title' || k === 'name' || k === 'kind') && typeof v === 'string' && !v.trim() && base[k]) {
      continue;
    }
    if (k === 'locations' && Array.isArray(v) && v.length === 0 && isNonEmptyArray(base.locations)) {
      continue;
    }
    base[k] = v;
  }
  return base;
}

/**
 * Safely stringify and cap ACP tool output so massive tool results cannot bloat events/IPC.
 */
export function formatToolOutputText(call, maxChars = 16000) {
  const raw = call?.rawOutput ?? call?.content ?? '';
  let text = '';
  if (typeof raw === 'string') {
    text = raw;
  } else {
    try {
      text = JSON.stringify(raw);
    } catch {
      text = String(raw);
    }
  }
  if (typeof text !== 'string') return '';
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…[truncated ${text.length - maxChars} chars]` : text;
}
