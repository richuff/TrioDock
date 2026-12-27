import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, ArrowLeftRight, Check, Lock, ShieldCheck, SlidersHorizontal, X } from 'lucide-react';

export function HandoffPopover({
  id,
  targets,
  target,
  onSelectTarget,
  handoffWrite,
  setHandoffWrite,
  handoffTitle,
  setHandoffTitle,
  handoffFollowUp,
  setHandoffFollowUp,
  attachContext,
  setAttachContext,
  hasContext = true,
  connections,
  providers,
  Logo,
  onClose,
}) {
  const titleInput = useRef(null);
  const targetName = providers?.[target] || target;
  const antigravityReady = Boolean(connections?.antigravity?.automatic);

  return (
    <div id={id} className="composer-popover handoff-popover" role="group" aria-label="接力委派配置">
      <div className="handoff-popover-heading">
        <strong>分任务委派 / @ 接力</strong>
        <button type="button" className="handoff-popover-close" aria-label="关闭接力配置" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="handoff-field">
        <span className="handoff-field-label">目标执行器</span>
        <div className="handoff-target-list" role="group" aria-label="选择目标 Agent">
          {targets.map(key => {
            const label = providers?.[key] || key;
            const ready = connections ? Boolean(connections[key]?.automatic) : true;
            const active = target === key;
            return (
              <button
                key={key}
                type="button"
                className={`handoff-pill${active ? ' active' : ''}${!ready ? ' offline' : ''}`}
                aria-pressed={active}
                title={ready ? `委派给 ${label}` : `${label} 执行器尚未就绪`}
                onClick={() => onSelectTarget?.(key)}
              >
                {Logo && <Logo agent={key} size="small" />}
                <span>@{label}</span>
                {!ready && <AlertCircle size={12} aria-hidden="true" />}
                {active && <Check size={12} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>

      {typeof setHandoffTitle === 'function' && (
        <div className="handoff-field">
          <label className="handoff-field-label" htmlFor={`${id}-title`}>子任务标题（可选）</label>
          <input
            id={`${id}-title`}
            ref={titleInput}
            type="text"
            className="handoff-title-input"
            value={handoffTitle || ''}
            maxLength={100}
            autoComplete="off"
            placeholder={`例如：由 ${targetName || '目标 Agent'} 复核改动`}
            onChange={event => setHandoffTitle(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                onClose?.();
              }
            }}
          />
        </div>
      )}

      {typeof setHandoffWrite === 'function' && (
        <div className="handoff-field">
          <span className="handoff-field-label">接力权限</span>
          <div className="handoff-permission-group" role="group" aria-label="接力权限">
            <button
              type="button"
              className={`handoff-permission-option${!handoffWrite ? ' active' : ''}`}
              aria-pressed={!handoffWrite}
              onClick={() => setHandoffWrite(false)}
            >
              <Lock size={14} aria-hidden="true" />
              <span>只读</span>
            </button>
            <button
              type="button"
              className={`handoff-permission-option${handoffWrite ? ' active' : ''}`}
              aria-pressed={Boolean(handoffWrite)}
              onClick={() => setHandoffWrite(true)}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              <span>隔离写</span>
            </button>
          </div>
          <small className="handoff-field-hint">
            {handoffWrite ? '在隔离环境或独立 worktree 中执行修改。' : '仅读取和分析当前工程，不修改文件。'}
          </small>
        </div>
      )}

      {target === 'codex' && typeof setHandoffFollowUp === 'function' && (
        <label className="handoff-checkbox">
          <input
            type="checkbox"
            checked={Boolean(handoffFollowUp)}
            disabled={!antigravityReady && !handoffFollowUp}
            onChange={event => setHandoffFollowUp(event.target.checked)}
          />
          <span>完成后交给 Antigravity 复核</span>
        </label>
      )}

      {typeof setAttachContext === 'function' && (
        <label className="handoff-checkbox">
          <input
            type="checkbox"
            checked={Boolean(attachContext)}
            disabled={!hasContext && !attachContext}
            onChange={event => setAttachContext(event.target.checked)}
          />
          <span>{hasContext ? '携带当前对话上下文' : '当前无历史对话可携带'}</span>
        </label>
      )}

      <div className="handoff-popover-actions">
        <button
          type="button"
          className="handoff-cancel-btn"
          onClick={() => {
            onSelectTarget?.('');
            onClose?.();
          }}
        >
          取消接力
        </button>
        <button type="button" className="handoff-done-btn" onClick={onClose}>
          完成
        </button>
      </div>
    </div>
  );
}

export function HandoffBar({
  agent,
  target,
  onSelectTarget,
  handoffWrite = false,
  setHandoffWrite,
  handoffTitle = '',
  setHandoffTitle,
  availableAgents,
  connections,
  providers,
  Logo,
  handoffFollowUp = false,
  setHandoffFollowUp,
  attachContext = false,
  setAttachContext,
  hasContext = true,
  disabled = false,
  compact = false,
}) {
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef(null);
  const opener = useRef(null);
  const popoverId = useId();

  const candidateIds = Array.isArray(availableAgents) && availableAgents.length > 0
    ? availableAgents
    : Object.keys(providers || {});
  const targets = candidateIds.filter(key => key && key !== agent);
  const activeTarget = target && target !== agent && targets.includes(target) ? target : '';
  const targetName = activeTarget ? (providers?.[activeTarget] || activeTarget) : '';
  const targetReady = activeTarget ? (connections ? Boolean(connections[activeTarget]?.automatic) : true) : true;

  useEffect(() => {
    if (!activeTarget && open) setOpen(false);
  }, [activeTarget, open]);

  useEffect(() => {
    if (!open && !menuOpen) return;
    const outside = event => {
      if (!root.current?.contains(event.target)) {
        setOpen(false);
        setMenuOpen(false);
      }
    };
    const escape = event => {
      if (event.key === 'Escape') {
        setOpen(false);
        setMenuOpen(false);
        opener.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open, menuOpen]);

  if (!targets.length) return null;

  function handleCancel() {
    setOpen(false);
    setMenuOpen(false);
    onSelectTarget?.('');
  }

  return (
    <div className={`composer-handoff-bar handoff-bar${compact ? ' is-compact' : ''}`} ref={root} role="region" aria-label="快捷协作接力">
      {!compact && <span className="muted small-text">协作：</span>}
      {compact ? (
        !activeTarget && (
          <button
            type="button"
            disabled={disabled}
            aria-expanded={menuOpen}
            className="handoff-pill handoff-compact-trigger"
            title="委派此消息给其他 Agent"
            onClick={event => {
              opener.current = event.currentTarget;
              setMenuOpen(current => !current);
            }}
          >
            <ArrowLeftRight size={13} aria-hidden="true" />
            <span>接力</span>
          </button>
        )
      ) : targets.map(key => {
        const label = providers?.[key] || key;
        const ready = connections ? Boolean(connections[key]?.automatic) : true;
        const active = activeTarget === key;
        return (
          <button
            key={key}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            className={`handoff-pill${active ? ' active' : ''}${!ready ? ' offline' : ''}`}
            title={ready ? `将当前消息委派给 ${label}` : `${label} 执行器尚未配置就绪`}
            onClick={event => {
              opener.current = event.currentTarget;
              if (active) {
                handleCancel();
              } else {
                onSelectTarget?.(key);
              }
            }}
          >
            {Logo && <Logo agent={key} size="small" />}
            <span>@{label}</span>
          </button>
        );
      })}

      {compact && menuOpen && !activeTarget && (
        <div className="composer-popover handoff-popover" role="menu" aria-label="选择接力目标">
          <div className="handoff-popover-heading">
            <strong>委派给其他 Agent</strong>
            <button type="button" className="handoff-popover-close" aria-label="关闭" onClick={() => setMenuOpen(false)}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div className="handoff-target-list">
            {targets.map(key => {
              const label = providers?.[key] || key;
              const ready = connections ? Boolean(connections[key]?.automatic) : true;
              return (
                <button
                  key={key}
                  type="button"
                  role="menuitem"
                  className={`handoff-pill${!ready ? ' offline' : ''}`}
                  onClick={() => {
                    setMenuOpen(false);
                    onSelectTarget?.(key);
                    setOpen(true);
                  }}
                >
                  {Logo && <Logo agent={key} size="small" />}
                  <span>@{label}</span>
                  {!ready && <AlertCircle size={12} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {activeTarget && (
        <div className="handoff-active-pill" role="status" aria-live="polite">
          {Logo && <Logo agent={activeTarget} size="small" />}
          <span className="handoff-active-label">
            委派给 {targetName}
            <small> · {handoffWrite ? '隔离写' : '只读'}</small>
            {handoffTitle?.trim() && <small title={handoffTitle.trim()}> · {handoffTitle.trim()}</small>}
            {!targetReady && <small className="handoff-unready"> · 未就绪</small>}
          </span>
          <button
            type="button"
            className="handoff-config-btn"
            aria-label="配置接力参数"
            title="配置接力标题、权限与上下文"
            aria-expanded={open}
            aria-controls={open ? popoverId : undefined}
            disabled={disabled}
            onClick={event => {
              opener.current = event.currentTarget;
              setOpen(current => !current);
            }}
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="handoff-clear-btn"
            aria-label={`取消委派给 ${targetName}`}
            title="取消接力"
            disabled={disabled}
            onClick={handleCancel}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {open && activeTarget && (
        <HandoffPopover
          id={popoverId}
          targets={targets}
          target={activeTarget}
          onSelectTarget={next => {
            if (!next) handleCancel();
            else onSelectTarget?.(next);
          }}
          handoffWrite={handoffWrite}
          setHandoffWrite={setHandoffWrite}
          handoffTitle={handoffTitle}
          setHandoffTitle={setHandoffTitle}
          handoffFollowUp={handoffFollowUp}
          setHandoffFollowUp={setHandoffFollowUp}
          attachContext={attachContext}
          setAttachContext={setAttachContext}
          hasContext={hasContext}
          connections={connections}
          providers={providers}
          Logo={Logo}
          onClose={() => {
            setOpen(false);
            opener.current?.focus();
          }}
        />
      )}
    </div>
  );
}

export function HandoffPanel({
  agent,
  target,
  onSelectTarget,
  handoffWrite = false,
  setHandoffWrite,
  handoffTitle = '',
  setHandoffTitle,
  handoffFollowUp = false,
  setHandoffFollowUp,
  attachContext = false,
  setAttachContext,
  hasContext = true,
  availableAgents,
  connections,
  providers,
  Logo,
  disabled = false,
  desktopTransfer = false,
  onFocusComposer,
}) {
  const fieldId = useId();
  const candidateIds = Array.isArray(availableAgents) && availableAgents.length > 0
    ? availableAgents
    : Object.keys(providers || {});
  const targets = candidateIds.filter(key => key && key !== agent);
  const activeTarget = target && target !== agent && targets.includes(target) ? target : '';
  const targetName = activeTarget ? (providers?.[activeTarget] || activeTarget) : '';
  const antigravityReady = Boolean(connections?.antigravity?.automatic);

  if (desktopTransfer) {
    return (
      <div className="sidebar-pane-body handoff-sidebar-pane">
        <div className="sidebar-info-card">
          <strong>当前为 Claude Desktop 草稿模式</strong>
          <p className="muted small-text">桌面端草稿传递模式暂不支持跨 Agent 接力；在设置中启用 Claude Code CLI 后即可委派给其他执行器。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="sidebar-pane-body handoff-sidebar-pane" role="region" aria-label="跨 Agent 接力配置">
      <p className="sidebar-pane-lead">
        选择目标 Agent 后，在左侧输入框发送消息即可将任务委派给该执行器（自动屏蔽当前自身引擎，避免自己指派自己）。
      </p>

      <div className="handoff-field">
        <span className="handoff-field-label">目标执行器</span>
        <div className="handoff-sidebar-grid" role="group" aria-label="选择目标 Agent">
          {targets.map(key => {
            const label = providers?.[key] || key;
            const ready = connections ? Boolean(connections[key]?.automatic) : true;
            const active = activeTarget === key;
            return (
              <button
                key={key}
                type="button"
                disabled={disabled || (!ready && !active)}
                className={`handoff-sidebar-card${active ? ' active' : ''}${!ready ? ' offline' : ''}`}
                aria-pressed={active}
                title={ready ? `选择 ${label} 作为接力目标` : `${label} 执行器尚未就绪`}
                onClick={() => onSelectTarget?.(active ? '' : key)}
              >
                {Logo && <Logo agent={key} size="small" />}
                <span className="handoff-sidebar-card-meta">
                  <strong>{label}</strong>
                  <small>{ready ? '已就绪' : '未配置'}</small>
                </span>
                {active && <Check size={14} className="handoff-sidebar-check" aria-hidden="true" />}
                {!ready && !active && <AlertCircle size={13} className="handoff-sidebar-warn" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>

      {activeTarget ? (
        <div className="handoff-sidebar-config">
          {typeof setHandoffTitle === 'function' && (
            <div className="handoff-field">
              <label className="handoff-field-label" htmlFor={`${fieldId}-title`}>子任务标题（可选）</label>
              <input
                id={`${fieldId}-title`}
                type="text"
                className="handoff-title-input"
                value={handoffTitle || ''}
                maxLength={100}
                autoComplete="off"
                disabled={disabled}
                placeholder={`例如：由 ${targetName} 复核改动`}
                onChange={event => setHandoffTitle(event.target.value)}
              />
            </div>
          )}

          {typeof setHandoffWrite === 'function' && (
            <div className="handoff-field">
              <span className="handoff-field-label">接力权限</span>
              <div className="handoff-permission-group" role="group" aria-label="接力权限">
                <button
                  type="button"
                  disabled={disabled}
                  className={`handoff-permission-option${!handoffWrite ? ' active' : ''}`}
                  aria-pressed={!handoffWrite}
                  onClick={() => setHandoffWrite(false)}
                >
                  <Lock size={14} aria-hidden="true" />
                  <span>只读</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  className={`handoff-permission-option${handoffWrite ? ' active' : ''}`}
                  aria-pressed={Boolean(handoffWrite)}
                  onClick={() => setHandoffWrite(true)}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span>隔离写</span>
                </button>
              </div>
              <small className="handoff-field-hint">
                {handoffWrite ? '在隔离环境或独立 worktree 中执行修改。' : '仅读取和分析当前工程，不修改文件。'}
              </small>
            </div>
          )}

          {activeTarget === 'codex' && typeof setHandoffFollowUp === 'function' && (
            <label className="handoff-checkbox">
              <input
                type="checkbox"
                checked={Boolean(handoffFollowUp)}
                disabled={disabled || (!antigravityReady && !handoffFollowUp)}
                onChange={event => setHandoffFollowUp(event.target.checked)}
              />
              <span>完成后交给 Antigravity 复核</span>
            </label>
          )}

          {typeof setAttachContext === 'function' && (
            <label className="handoff-checkbox">
              <input
                type="checkbox"
                checked={Boolean(attachContext)}
                disabled={disabled || (!hasContext && !attachContext)}
                onChange={event => setAttachContext(event.target.checked)}
              />
              <span>{hasContext ? '携带当前对话上下文' : '当前无历史对话可携带'}</span>
            </label>
          )}

          <div className="handoff-sidebar-actions">
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={() => onSelectTarget?.('')}
            >
              取消接力
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => onFocusComposer?.()}
            >
              去输入框发送
            </button>
          </div>
        </div>
      ) : (
        <div className="sidebar-empty-hint">
          点击上方任意 Agent 卡片即可开启接力配置；你也可以在输入框直接输入 <code>@Agent名</code> 快捷委派。
        </div>
      )}
    </div>
  );
}
