import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUp,
  Check,
  Copy,
  MessageSquarePlus,
  Quote,
  Square,
  X,
} from 'lucide-react';
import { api } from '../client/api';
import { RenderedMarkdown } from './RenderedMarkdown';
import { conversationId, LIVE_STATES } from '../state/conversations';

function splitLeadingQuote(prompt) {
  const lines = String(prompt || '').split(/\r?\n/);
  const quoteLines = [];
  let idx = 0;
  while (idx < lines.length && lines[idx].startsWith('>')) {
    quoteLines.push(lines[idx].replace(/^>\s?/, ''));
    idx += 1;
  }
  if (!quoteLines.length) return { quote: '', body: String(prompt || '') };
  while (idx < lines.length && !lines[idx].trim()) idx += 1;
  return { quote: quoteLines.join('\n').trim(), body: lines.slice(idx).join('\n').trim() };
}

function buildQuotedPrompt(quoteText, questionText) {
  const q = String(quoteText || '').trim().slice(0, 2200);
  const ask = String(questionText || '').trim();
  if (!q) return ask;
  const blockquote = q.split(/\r?\n/).slice(0, 24).map(line => `> ${line}`).join('\n');
  return ask ? `${blockquote}\n\n${ask}` : `${blockquote}\n\n请简要解释以上内容。`;
}

const QUICK_SIDE_ASKS = [
  { label: '解释这段', prompt: '请用简洁清晰的结构解释这段内容的关键逻辑和注意点。' },
  { label: '排查风险', prompt: '请快速排查这段内容有没有隐藏的 Bug、边界问题或安全风险。' },
  { label: '怎么优化', prompt: '请给出 2-3 条简洁务实的优化或重构建议。' },
  { label: '转成清单', prompt: '请把这段内容整理成可执行的待办步骤清单。' },
];

export function SideQuestionPane({
  visible,
  agent,
  engineLabel,
  workspace,
  parentKey,
  jobs,
  connection,
  modelId,
  effort,
  pendingQuote,
  onClearQuote,
  onInsertToMain,
  perform,
}) {
  const [draft, setDraft] = useState('');
  const [activeThreadId, setActiveThreadId] = useState('');
  const [creatingNew, setCreatingNew] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const inputRef = useRef(null);
  const scrollRef = useRef(null);
  const lastQuoteNonceRef = useRef(0);
  const lastParentRef = useRef(parentKey);

  // Group side-question threads scoped to this agent + parent conversation (or workspace when empty)
  const threads = useMemo(() => {
    const map = new Map();
    const list = Array.isArray(jobs) ? jobs : [];
    for (const job of list) {
      if (!job?.sideQuestion || job.agent !== agent) continue;
      if (parentKey) {
        if (job.sideParentId !== parentKey) continue;
      } else if (workspace?.id && job.workspaceId !== workspace.id) {
        continue;
      } else if (job.sideParentId) {
        continue;
      }
      const key = conversationId(job);
      const existing = map.get(key);
      if (existing) {
        existing.turns.push(job);
        if ((job.updated || job.created || '') > (existing.updated || '')) {
          existing.updated = job.updated || job.created || '';
          existing.latest = job;
        }
      } else {
        map.set(key, {
          id: key,
          title: job.title || '侧问',
          updated: job.updated || job.created || '',
          latest: job,
          turns: [job],
        });
      }
    }
    const out = [...map.values()].sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
    for (const thread of out) {
      thread.turns.sort((a, b) => (a.created || '').localeCompare(b.created || ''));
    }
    return out;
  }, [jobs, agent, parentKey, workspace?.id]);

  // Reset selected thread when switching main conversations
  useEffect(() => {
    if (lastParentRef.current === parentKey) return;
    lastParentRef.current = parentKey;
    setActiveThreadId('');
    setCreatingNew(false);
    setLocalError('');
  }, [parentKey]);

  // Auto-focus when a fresh quote arrives via Ctrl+E / floating pill
  useEffect(() => {
    if (!pendingQuote?.text || !pendingQuote.nonce) return;
    if (pendingQuote.nonce === lastQuoteNonceRef.current) return;
    lastQuoteNonceRef.current = pendingQuote.nonce;
    setCreatingNew(true);
    setActiveThreadId('');
    setLocalError('');
    if (visible) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [pendingQuote?.text, pendingQuote?.nonce, visible]);

  useEffect(() => {
    if (visible && pendingQuote?.text) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [visible, pendingQuote?.text]);

  const currentThread = useMemo(() => {
    if (creatingNew) return null;
    if (activeThreadId) return threads.find(t => t.id === activeThreadId) || threads[0] || null;
    return threads[0] || null;
  }, [threads, activeThreadId, creatingNew]);

  const turns = currentThread?.turns || [];
  const latestTurn = turns.at(-1) || null;
  const isRunning = Boolean(latestTurn && LIVE_STATES.has(latestTurn.state));
  const lastOutputLen = latestTurn?.output?.length || 0;

  useEffect(() => {
    if (!visible) return;
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [visible, currentThread?.id, turns.length, lastOutputLen, latestTurn?.state]);

  const canSend = Boolean(
    workspace?.id
    && connection?.automatic
    && !submitting
    && !isRunning
    && (draft.trim() || pendingQuote?.text),
  );

  const handleSend = async (event, overrideQuestion) => {
    event?.preventDefault?.();
    const questionText = typeof overrideQuestion === 'string' ? overrideQuestion.trim() : draft.trim();
    const quoteText = pendingQuote?.text || '';
    if (!workspace?.id || !connection?.automatic || submitting || isRunning) return;
    if (!questionText && !quoteText) return;
    const prompt = buildQuotedPrompt(quoteText, questionText).slice(0, 12000);
    if (!prompt) return;
    const titleSeed = (questionText || quoteText).replace(/\s+/g, ' ').trim().slice(0, 60) || '侧问';

    setSubmitting(true);
    setLocalError('');
    try {
      let created;
      if (currentThread && latestTurn && ['done', 'failed', 'canceled', 'interrupted'].includes(latestTurn.state)) {
        created = await api.continueAgent(latestTurn.id, prompt, {
          modelId: modelId || undefined,
          effort: effort || undefined,
          write: false,
          review: 'request-review',
        });
      } else {
        created = await api.submit({
          agent,
          workspaceId: workspace.id,
          title: `侧问：${titleSeed}`.slice(0, 100),
          prompt,
          modelId: modelId || undefined,
          effort: effort || undefined,
          write: false,
          review: 'request-review',
          sideQuestion: true,
          ...(parentKey ? { sideParentId: parentKey } : {}),
        });
      }
      setDraft('');
      if (quoteText) onClearQuote?.();
      if (created?.id) {
        setCreatingNew(false);
        setActiveThreadId(conversationId(created));
      }
      requestAnimationFrame(() => inputRef.current?.focus());
    } catch (err) {
      setLocalError(err?.message || '发送侧问失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (id, text) => {
    try {
      await api.copy(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(prev => (prev === id ? '' : prev)), 1400);
    } catch {}
  };

  const handleStop = () => {
    if (!latestTurn?.id) return;
    if (perform) void perform(() => api.cancel(latestTurn.id));
    else void api.cancel(latestTurn.id);
  };

  const startFresh = () => {
    setCreatingNew(true);
    setActiveThreadId('');
    setLocalError('');
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <div
      className="sidebar-pane-body side-question-pane"
      role="region"
      aria-label="侧问"
      hidden={!visible}
      style={visible ? undefined : { display: 'none' }}
    >
      <div className="sq-head">
        <div className="sq-head-meta">
          <span className="sq-engine-pill">{engineLabel || agent}</span>
          <span className="sq-readonly-tag">只读</span>
        </div>
        <div className="sq-head-actions">
          {threads.length > 0 && (
            <button
              type="button"
              className="sq-new-btn"
              onClick={startFresh}
              title="开始一条新的侧问（不影响主对话）"
            >
              <MessageSquarePlus size={12} aria-hidden="true" />
              <span>新建</span>
            </button>
          )}
        </div>
      </div>

      {threads.length > 1 && (
        <div className="sq-thread-strip" role="tablist" aria-label="侧问记录">
          {threads.slice(0, 6).map((t, idx) => {
            const active = !creatingNew && currentThread?.id === t.id;
            const shortLabel = t.title.replace(/^侧问[：:]\s*/, '').slice(0, 12) || `侧问 ${idx + 1}`;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`sq-thread-chip${active ? ' active' : ''}`}
                title={t.title}
                onClick={() => { setCreatingNew(false); setActiveThreadId(t.id); }}
              >
                {shortLabel}
              </button>
            );
          })}
        </div>
      )}

      <div className="sq-scroll" ref={scrollRef}>
        {turns.length === 0 ? (
          <div className="sq-empty">
            <Quote size={18} aria-hidden="true" className="sq-empty-icon" />
            <strong>不打断主对话的侧问</strong>
            <p>
              在左侧选中文本点「侧问」或按 <kbd>Ctrl+E</kbd>，即可在此单独追问与核对，结果不会混入主对话历史或任务看板。
            </p>
          </div>
        ) : (
          <div className="sq-messages">
            {turns.map(turn => {
              const parsed = splitLeadingQuote(turn.prompt);
              const streaming = LIVE_STATES.has(turn.state);
              const failed = turn.state === 'failed' || turn.state === 'interrupted';
              return (
                <div key={turn.id} className="sq-turn">
                  <div className="sq-user-msg">
                    {parsed.quote && (
                      <blockquote className="sq-inline-quote">{parsed.quote}</blockquote>
                    )}
                    {parsed.body && <div className="sq-user-text">{parsed.body}</div>}
                  </div>
                  <div className={`sq-assistant-msg${streaming ? ' is-streaming' : ''}${failed ? ' is-error' : ''}`}>
                    {turn.output ? (
                      <div className="prose sq-prose">
                        <RenderedMarkdown diagrams={false}>{turn.output}</RenderedMarkdown>
                      </div>
                    ) : streaming ? (
                      <div className="sq-status">
                        {turn.state === 'queued' ? '排队中…' : turn.state === 'stopping' ? '正在停止…' : '思考中…'}
                      </div>
                    ) : failed ? (
                      <div className="sq-error">{turn.error || '侧问执行失败'}</div>
                    ) : turn.state === 'canceled' ? (
                      <div className="sq-status">已取消</div>
                    ) : null}
                    {turn.output && !streaming && (
                      <div className="sq-msg-actions">
                        <button
                          type="button"
                          className="sq-action-btn"
                          onClick={() => handleCopy(turn.id, turn.output)}
                          title="复制回答"
                        >
                          {copiedId === turn.id ? <Check size={11} /> : <Copy size={11} />}
                          <span>{copiedId === turn.id ? '已复制' : '复制'}</span>
                        </button>
                        {onInsertToMain && (
                          <button
                            type="button"
                            className="sq-action-btn"
                            onClick={() => onInsertToMain(turn.output)}
                            title="插入到主对话输入框"
                          >
                            <ArrowDownLeft size={11} />
                            <span>插入主对话</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <form className="sq-composer" onSubmit={handleSend}>
        {pendingQuote?.text && (
          <div className="sq-quote-card">
            <Quote size={12} className="sq-quote-icon" aria-hidden="true" />
            <span className="sq-quote-text" title={pendingQuote.text}>{pendingQuote.text}</span>
            <button
              type="button"
              className="sq-quote-remove"
              aria-label="移除引用"
              onClick={() => onClearQuote?.()}
            >
              <X size={12} />
            </button>
          </div>
        )}
        {pendingQuote?.text && workspace?.id && connection?.automatic && !isRunning && (
          <div className="sq-quick-chips" role="group" aria-label="快捷追问">
            {QUICK_SIDE_ASKS.map(item => (
              <button
                key={item.label}
                type="button"
                className="sq-quick-chip"
                disabled={submitting}
                onClick={() => void handleSend(null, item.prompt)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
        {localError && <div className="sq-error-banner">{localError}</div>}
        {!workspace?.id && (
          <div className="sq-hint">请先在左侧选择项目目录后再发起侧问。</div>
        )}
        {workspace?.id && !connection?.automatic && (
          <div className="sq-hint">当前引擎尚未配置自动执行器。</div>
        )}
        <textarea
          ref={inputRef}
          rows={2}
          value={draft}
          maxLength={6000}
          placeholder={pendingQuote?.text ? '针对以上引用提问…（Enter 发送）' : '输入侧问…（Enter 发送，Shift+Enter 换行）'}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            void handleSend();
          }}
        />
        <div className="sq-composer-bar">
          <span className="sq-composer-tip">
            {isRunning
              ? (latestTurn?.state === 'queued' ? '排队中…' : '正在生成…')
              : (currentThread ? `第 ${turns.length} 轮` : '不污染主对话')}
          </span>
          {isRunning ? (
            <button type="button" className="sq-send-btn is-stop" onClick={handleStop} title="停止侧问" aria-label="停止侧问">
              <Square size={11} fill="currentColor" />
            </button>
          ) : (
            <button type="submit" className="sq-send-btn" disabled={!canSend} title="发送侧问 (Enter)" aria-label="发送侧问">
              <ArrowUp size={13} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
