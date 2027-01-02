import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agents } from './store.mjs';

export const MAX_PROMPT_QUEUE_SIZE = 5;
export const MAX_PROMPT_TOTAL_CHARS = 12000;

export const queueAttachmentSchema = z.object({
  name: z.string().trim().min(1).max(240),
  kind: z.enum(['text', 'image']).optional(),
  path: z.string().max(1000).optional(),
  mimeType: z.string().max(120).optional(),
  text: z.string().max(49152).optional(),
});

export const queueSettingsSchema = z.object({
  write: z.boolean().optional(),
  review: z.enum(['request-review', 'auto', 'full-access']).optional(),
  followUp: z.boolean().optional(),
  modelId: z.string().trim().min(1).max(160).optional(),
  effort: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
  serviceTier: z.enum(['default', 'fast']).optional(),
}).optional();

export const enqueuePromptSchema = z.object({
  agent: z.enum(agents),
  sessionKey: z.string().trim().min(1).max(200),
  workspaceId: z.string().max(120).optional(),
  jobId: z.string().max(170).optional(),
  nativeId: z.string().max(170).optional(),
  prompt: z.string().max(MAX_PROMPT_TOTAL_CHARS),
  attachments: z.array(queueAttachmentSchema).max(8).optional(),
  settings: queueSettingsSchema,
});

export function buildQueueKey(agent, sessionKey) {
  return `${agent}:${String(sessionKey || 'new').trim() || 'new'}`;
}

export function formatPromptWithAttachments(prompt, attachments = []) {
  const base = String(prompt || '').trim();
  const extra = (Array.isArray(attachments) ? attachments : []).map(item => (
    item?.kind === 'image' && item?.path
      ? `\n\n[图片 ${item.name}]\n路径: ${item.path}\n[图片结束]`
      : `\n\n[附件 ${item.name}]\n${String(item?.text || '')}\n[附件结束]`
  )).join('');
  return `${base}${extra}`.trim();
}

export function summarizeQueueItem(item) {
  if (!item) return null;
  return {
    id: item.id,
    queueKey: item.queueKey,
    agent: item.agent,
    sessionKey: item.sessionKey,
    workspaceId: item.workspaceId || '',
    jobId: item.jobId || '',
    nativeId: item.nativeId || '',
    prompt: item.prompt,
    attachments: Array.isArray(item.attachments) ? item.attachments : [],
    settings: item.settings || undefined,
    status: item.status === 'paused' ? 'paused' : 'pending',
    urgent: Boolean(item.urgent),
    error: item.error || '',
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export class PromptQueueManager {
  constructor(store) {
    this.store = store;
  }

  list(queueKey) {
    const rows = this.store.listPromptQueue(queueKey);
    return rows.map(summarizeQueueItem);
  }

  get(id) {
    const row = this.store.getPromptQueueItem(id);
    return row ? summarizeQueueItem(row) : null;
  }

  enqueue(rawInput) {
    const input = enqueuePromptSchema.parse(rawInput);
    const fullText = formatPromptWithAttachments(input.prompt, input.attachments);
    if (!fullText) throw new Error('请输入要排队的回复内容');
    if (fullText.length > MAX_PROMPT_TOTAL_CHARS) {
      throw new Error('消息和附件合计超过 12,000 字符，请缩短后再加入队列');
    }
    const queueKey = buildQueueKey(input.agent, input.sessionKey);
    const existing = this.store.listPromptQueue(queueKey);
    if (existing.length >= MAX_PROMPT_QUEUE_SIZE) {
      throw new Error(`待发送队列已满（最多 ${MAX_PROMPT_QUEUE_SIZE} 条），请先发送、编辑或移出后再添加`);
    }
    const now = new Date().toISOString();
    const item = {
      id: randomUUID(),
      queueKey,
      agent: input.agent,
      sessionKey: input.sessionKey,
      workspaceId: input.workspaceId || '',
      jobId: input.jobId || '',
      nativeId: input.nativeId || '',
      prompt: input.prompt.trim(),
      attachments: input.attachments || [],
      settings: input.settings || undefined,
      status: 'pending',
      urgent: false,
      error: '',
      createdAt: now,
      updatedAt: now,
    };
    const nextPos = existing.length ? Math.max(...existing.map(entry => entry.position || 0)) + 1 : 1;
    this.store.insertPromptQueueItem(item, nextPos);
    return summarizeQueueItem(item);
  }

  remove(id) {
    return this.store.deletePromptQueueItem(String(id || ''));
  }

  clear(queueKey) {
    return this.store.clearPromptQueue(String(queueKey || ''));
  }

  move(id, direction) {
    const target = this.store.getPromptQueueItem(String(id || ''));
    if (!target) throw new Error('找不到该排队消息');
    const list = this.store.listPromptQueue(target.queueKey);
    const idx = list.findIndex(item => item.id === target.id);
    if (idx < 0) return list.map(summarizeQueueItem);
    const swapIdx = direction === 'down' ? idx + 1 : idx - 1;
    if (swapIdx < 0 || swapIdx >= list.length) return list.map(summarizeQueueItem);
    const reordered = [...list];
    [reordered[idx], reordered[swapIdx]] = [reordered[swapIdx], reordered[idx]];
    this.store.reorderPromptQueue(target.queueKey, reordered.map(item => item.id));
    return this.list(target.queueKey);
  }

  pause(id, errorMessage) {
    const target = this.store.getPromptQueueItem(String(id || ''));
    if (!target) return null;
    const updated = {
      ...target,
      status: 'paused',
      urgent: false,
      error: String(errorMessage || '发送失败，请重试或编辑后发送').slice(0, 500),
      updatedAt: new Date().toISOString(),
    };
    this.store.updatePromptQueueItem(updated);
    return summarizeQueueItem(updated);
  }

  resume(id) {
    const target = this.store.getPromptQueueItem(String(id || ''));
    if (!target) throw new Error('找不到该排队消息');
    const updated = {
      ...target,
      status: 'pending',
      error: '',
      updatedAt: new Date().toISOString(),
    };
    this.store.updatePromptQueueItem(updated);
    return summarizeQueueItem(updated);
  }

  markUrgent(id) {
    const target = this.store.getPromptQueueItem(String(id || ''));
    if (!target) throw new Error('找不到该排队消息');
    const list = this.store.listPromptQueue(target.queueKey);
    const others = list.filter(item => item.id !== target.id);
    const updated = {
      ...target,
      status: 'pending',
      urgent: true,
      error: '',
      updatedAt: new Date().toISOString(),
    };
    this.store.updatePromptQueueItem(updated);
    this.store.reorderPromptQueue(target.queueKey, [target.id, ...others.map(item => item.id)]);
    return summarizeQueueItem(updated);
  }

  peekDispatchable(queueKey, { onlyUrgent = false } = {}) {
    const list = this.store.listPromptQueue(queueKey);
    if (!list.length) return null;
    const head = list[0];
    if (onlyUrgent) {
      return list.find(item => item.urgent && item.status === 'pending') || null;
    }
    return head.status === 'pending' ? summarizeQueueItem(head) : null;
  }

  pauseAllPending(queueKey, errorMessage) {
    const list = this.store.listPromptQueue(queueKey);
    let firstPaused = null;
    for (const item of list) {
      if (item.status !== 'pending') continue;
      const paused = this.pause(item.id, errorMessage);
      if (!firstPaused) firstPaused = paused;
    }
    return firstPaused;
  }

  clearUrgent(id) {
    const target = this.store.getPromptQueueItem(String(id || ''));
    if (!target || !target.urgent) return null;
    const updated = {
      ...target,
      urgent: false,
      updatedAt: new Date().toISOString(),
    };
    this.store.updatePromptQueueItem(updated);
    return summarizeQueueItem(updated);
  }
}
