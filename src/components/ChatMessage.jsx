import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, Check, Code2, Copy, Eye, FileText, GitFork, Image as ImageIcon, Pencil, Quote, RotateCcw, Star } from 'lucide-react';
import { RenderedMarkdown } from './RenderedMarkdown';
import { api } from '../client/api';

const imagePreviewCache = new Map();
const MAX_IMG_CACHE_BYTES = 20 * 1024 * 1024;
let imageCacheBytes = 0;

function cacheImageDataUrl(key, dataUrl) {
  if (!key || !dataUrl) return;
  if (imagePreviewCache.has(key)) {
    const old = imagePreviewCache.get(key);
    imageCacheBytes -= old.length;
    imagePreviewCache.delete(key);
  }
  if (dataUrl.length > MAX_IMG_CACHE_BYTES) return;
  while (imageCacheBytes + dataUrl.length > MAX_IMG_CACHE_BYTES && imagePreviewCache.size > 0) {
    const oldestKey = imagePreviewCache.keys().next().value;
    const oldestVal = imagePreviewCache.get(oldestKey);
    imageCacheBytes -= (oldestVal?.length || 0);
    imagePreviewCache.delete(oldestKey);
  }
  imagePreviewCache.set(key, dataUrl);
  imageCacheBytes += dataUrl.length;
}

function InlineImageAttachment({ item }) {
  const cached = imagePreviewCache.get(item.path);
  const [dataUrl, setDataUrl] = useState(cached || '');
  useEffect(() => {
    if (!item.path) return undefined;
    if (imagePreviewCache.has(item.path)) {
      const val = imagePreviewCache.get(item.path);
      cacheImageDataUrl(item.path, val);
      setDataUrl(val);
      return undefined;
    }
    let active = true;
    api.readFile?.(item.path).then(res => {
      if (active && res?.kind === 'image' && res.dataUrl) {
        cacheImageDataUrl(item.path, res.dataUrl);
        setDataUrl(res.dataUrl);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [item.path]);

  const openPreview = () => window.dispatchEvent(new CustomEvent('triodock:open-preview', {
    detail: { path: item.path || item.name, dataUrl, virtual: false },
  }));

  if (dataUrl) {
    return (
      <button
        type="button"
        role="listitem"
        className="message-image-thumb-btn"
        title={`点击放大预览：${item.name}`}
        onClick={openPreview}
      >
        <img src={dataUrl} alt={item.name} className="message-image-thumb" loading="lazy" />
      </button>
    );
  }
  return (
    <button
      type="button"
      role="listitem"
      className="message-attachment-chip"
      title={`在侧边栏预览附件：${item.name}`}
      onClick={openPreview}
    >
      {attachmentIcon(item.name)}
      <span className="attachment-name">{item.name}</span>
      <small className="attachment-size">图片</small>
      <Eye size={12} className="attachment-preview-icon" aria-hidden="true" />
    </button>
  );
}

function attachmentIcon(name) {
  const ext = String(name || '').split('.').at(-1)?.toLowerCase() || '';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'].includes(ext)) return <ImageIcon size={13} aria-hidden="true" />;
  if (['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'json', 'css', 'scss', 'html', 'htm', 'vue', 'java', 'c', 'cpp', 'sh', 'ps1', 'sql', 'yaml', 'yml', 'toml'].includes(ext)) {
    return <Code2 size={13} aria-hidden="true" />;
  }
  return <FileText size={13} aria-hidden="true" />;
}

function formatAttachmentSize(text) {
  const len = String(text || '').length;
  if (len >= 1024) return `${(len / 1024).toFixed(1)} KB`;
  return `${len} 字`;
}

function parseUserAttachments(raw) {
  const source = String(raw || '');
  const attachments = [];
  let body = source.replace(/\n?\n?\[附件 ([^\]]+)\]\n([\s\S]*?)\n\[附件结束\]/g, (_match, name, content) => {
    attachments.push({ name: name.trim(), content, kind: 'text' });
    return '';
  });
  body = body.replace(/\n?\n?\[图片 ([^\]]+)\]\n路径:\s*([^\n]+)\n\[图片结束\]/g, (_match, name, path) => {
    attachments.push({ name: name.trim(), path: path.trim(), content: '', kind: 'image' });
    return '';
  });
  return { body: body.trim(), attachments };
}

export const ChatMessage = memo(function ChatMessage({
  role, name, text, expandedText, copy, onEdit, onResend, onQuote, onRegenerate, onHandoffReply, handoffTargets, bookmarked = false, onToggleBookmark, onFork, topBar, children, streaming, agent,
}) {
  const [copied, setCopied] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [userExpanded, setUserExpanded] = useState(false);
  const handoffRef = useRef(null);
  const timerRef = useRef(null);
  const parsedUser = useMemo(() => role === 'user' ? parseUserAttachments(text) : null, [role, text]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  useEffect(() => {
    if (!handoffOpen) return undefined;
    const close = e => { if (!handoffRef.current?.contains(e.target)) setHandoffOpen(false); };
    const onKey = e => { if (e.key === 'Escape') setHandoffOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [handoffOpen]);

  const pickSelectedOrFull = () => {
    try {
      const sel = window.getSelection?.()?.toString().trim();
      if (sel && text && text.includes(sel)) return sel;
    } catch { /* ignore */ }
    return text;
  };

  const handleCopy = () => {
    if (!copy || !text) return;
    copy(role === 'user' ? (parsedUser?.body || text) : text);
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1600);
  };

  if (role === 'user') {
    const hasAttachments = Boolean(parsedUser?.attachments?.length);
    const hasActions = Boolean((copy && (parsedUser?.body || text)) || onEdit || onResend);
    const rawBody = parsedUser?.body || '';
    const quoteLines = [];
    let bodyAfterQuote = rawBody;
    if (rawBody.startsWith('>')) {
      const allLines = rawBody.split(/\r?\n/);
      let i = 0;
      while (i < allLines.length && allLines[i].startsWith('>')) {
        quoteLines.push(allLines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      while (i < allLines.length && !allLines[i].trim()) i += 1;
      bodyAfterQuote = allLines.slice(i).join('\n').trim();
    }
    const quoteText = quoteLines.join('\n').trim();
    return (
      <article
        className={'chat-message chat-request' + (hasAttachments ? ' has-attachments' : '')}
        data-agent={agent || undefined}
        aria-label="你的消息"
      >
        {quoteText && (
          <blockquote className="chat-user-quote" title={quoteText}>
            <Quote size={11} className="chat-user-quote-icon" aria-hidden="true" />
            <span>{quoteText}</span>
          </blockquote>
        )}
        {bodyAfterQuote && (
          expandedText ? (
            <div
              className={`chat-request-text is-expandable${userExpanded ? ' is-expanded' : ''}`}
              role="button"
              tabIndex={0}
              aria-expanded={userExpanded}
              title={userExpanded ? '点击收起' : '点击展开完整消息'}
              onClick={() => setUserExpanded(v => !v)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setUserExpanded(v => !v);
                }
              }}
            >
              {userExpanded ? expandedText : bodyAfterQuote}
              <span className="chat-request-expand-hint">{userExpanded ? '收起' : '展开全部'}</span>
            </div>
          ) : (
            <div className="chat-request-text">{bodyAfterQuote}</div>
          )
        )}
        {hasAttachments && (
          <div className="message-attachments" role="list" aria-label="已附带文件">
            {parsedUser.attachments.map((item, idx) => (
              item.kind === 'image' && item.path ? (
                <InlineImageAttachment key={`${item.path}:${idx}`} item={item} />
              ) : (
              <button
                key={`${item.name}:${idx}`}
                type="button"
                role="listitem"
                className="message-attachment-chip"
                title={`在侧边栏预览附件：${item.name}`}
                onClick={() => window.dispatchEvent(new CustomEvent('triodock:open-preview', {
                  detail: item.kind === 'image'
                    ? { path: item.path || item.name, virtual: false }
                    : { path: item.name, content: item.content, virtual: true },
                }))}
              >
                {attachmentIcon(item.name)}
                <span className="attachment-name">{item.name}</span>
                <small className="attachment-size">{item.kind === 'image' ? '图片' : formatAttachmentSize(item.content)}</small>
                <Eye size={12} className="attachment-preview-icon" aria-hidden="true" />
              </button>
              )
            ))}
          </div>
        )}
        {hasActions && (
          <div className="chat-message-actions user-actions" role="toolbar" aria-label="消息操作">
            {copy && (parsedUser?.body || text) && (
              <button type="button" className={'chat-copy icon-button tiny' + (copied ? ' is-copied' : '')}
                aria-label={copied ? '已复制消息' : '复制消息'} title={copied ? '已复制' : '复制'} onClick={handleCopy}>
                {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              </button>
            )}
            {onEdit && (
              <button type="button" className="chat-copy icon-button tiny"
                aria-label="编辑并放入输入框" title="编辑并放入输入框" onClick={() => onEdit(parsedUser?.body || text)}>
                <Pencil size={13} aria-hidden="true" />
              </button>
            )}
            {onResend && (
              <button type="button" className="chat-copy icon-button tiny"
                aria-label="重新发送" title="重新发送" onClick={() => onResend(text)}>
                <RotateCcw size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </article>
    );
  }

  const hasReplyActions = Boolean(
    text && !streaming && (copy || onQuote || onRegenerate || onToggleBookmark || onFork || (onHandoffReply && handoffTargets?.length > 0)),
  );
  return (
    <article
      className={'chat-message chat-answer' + (streaming ? ' is-streaming' : '')}
      data-agent={agent || undefined}
      data-streaming={streaming ? 'true' : undefined}
      aria-label={(name || '助手') + ' 回复'}
    >
      {(hasReplyActions || topBar) && (
        <div className="chat-answer-head">
          {hasReplyActions && (
            <div className="chat-message-actions" role="toolbar" aria-label="回复操作">
              {copy && (
                <button
                  type="button"
                  className={'chat-copy icon-button tiny' + (copied ? ' is-copied' : '')}
                  aria-label={copied ? '已复制回复' : '复制回复'}
                  title={copied ? '已复制' : '复制'}
                  onClick={handleCopy}
                >
                  {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                </button>
              )}
              {onQuote && (
                <button
                  type="button"
                  className="chat-copy icon-button tiny"
                  aria-label="引用追问"
                  title="引用追问（有选中文字时仅引用选中部分）"
                  onClick={() => onQuote(pickSelectedOrFull())}
                >
                  <Quote size={13} aria-hidden="true" />
                </button>
              )}
              {onToggleBookmark && (
                <button
                  type="button"
                  className={'chat-copy icon-button tiny' + (bookmarked ? ' is-bookmarked' : '')}
                  aria-label={bookmarked ? '取消收藏本轮' : '收藏本轮'}
                  aria-pressed={bookmarked}
                  title={bookmarked ? '取消收藏' : '收藏本轮到大纲'}
                  onClick={onToggleBookmark}
                >
                  <Star size={13} fill={bookmarked ? 'currentColor' : 'none'} aria-hidden="true" />
                </button>
              )}
              {onFork && (
                <button
                  type="button"
                  className="chat-copy icon-button tiny"
                  aria-label="从本轮分叉"
                  title="从本轮分叉出新对话（保留原对话）"
                  onClick={onFork}
                >
                  <GitFork size={13} aria-hidden="true" />
                </button>
              )}
              {onRegenerate && (
                <button
                  type="button"
                  className="chat-copy icon-button tiny"
                  aria-label="重新生成"
                  title="重新生成本轮回复"
                  onClick={onRegenerate}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                </button>
              )}
              {onHandoffReply && handoffTargets?.length > 0 && (
                <div className="chat-handoff-wrap" ref={handoffRef}>
                  <button
                    type="button"
                    className="chat-copy icon-button tiny"
                    aria-label="转交给其他 Agent"
                    aria-expanded={handoffOpen}
                    title="携带本条回复转交给其他 Agent"
                    onClick={() => setHandoffOpen(v => !v)}
                  >
                    <ArrowRightLeft size={13} aria-hidden="true" />
                  </button>
                  {handoffOpen && (
                    <div className="chat-handoff-menu" role="menu" aria-label="转交目标 Agent">
                      <span className="chat-handoff-head">转交并引用到</span>
                      {handoffTargets.map(target => (
                        <button
                          key={target.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setHandoffOpen(false);
                            onHandoffReply(target.id, pickSelectedOrFull());
                          }}
                        >
                          <span>{target.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {topBar}
        </div>
      )}
      {text && (
        <div className="prose">
          <RenderedMarkdown diagrams={!streaming}>{text}</RenderedMarkdown>
        </div>
      )}
      {children}
    </article>
  );
});
