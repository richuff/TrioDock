import React, { useEffect, useRef } from 'react';
import { HelpCircle, X } from 'lucide-react';
import { RuiBadge } from '../vendor/richuff-ui/react/index.js';

export function QuestionChoiceCard({ choice, disabled, hasDraft, onPick, onDismiss }) {
  const rootRef = useRef(null);
  const options = choice?.options;

  useEffect(() => {
    if (!options?.length) return;
    const handleKeyDown = event => {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('dialog[open]')) return;
      const target = event.target;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onDismiss?.();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const buttons = [...(rootRef.current?.querySelectorAll('.choice-option:not(:disabled)') || [])];
        if (!buttons.length) return;
        event.preventDefault();
        const currentIndex = buttons.indexOf(document.activeElement);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = currentIndex < 0
          ? (delta > 0 ? 0 : buttons.length - 1)
          : (currentIndex + delta + buttons.length) % buttons.length;
        buttons[nextIndex].focus();
        return;
      }
      if (disabled) return;
      const key = event.key.toUpperCase();
      const matched = options.find(opt => String(opt.id || '').toUpperCase() === key);
      if (matched) {
        event.preventDefault();
        onPick?.(matched);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [options, disabled, onPick, onDismiss]);

  if (!options?.length) return null;

  return (
    <div
      ref={rootRef}
      className="choice-card"
      role="group"
      aria-label={choice.question || '请选择一个选项'}
    >
      <div className="choice-card-head">
        <span className="choice-card-title">
          <HelpCircle size={14} aria-hidden="true" />
          <span>{choice.question || '请选择一个方案'}</span>
        </span>
        <button
          type="button"
          className="icon-button tiny"
          aria-label="收起选项"
          title="收起选项，仅使用下方输入框"
          onClick={onDismiss}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <div className="choice-card-options">
        {choice.options.map(option => (
          <button
            key={option.id}
            type="button"
            className={`choice-option${option.recommended ? ' is-recommended' : ''}`}
            disabled={disabled}
            onClick={() => onPick(option)}
            title={hasDraft ? `将结合下方输入内容一起发送：选择 ${option.id}` : `点击直接发送：选择 ${option.id}`}
          >
            <span className="choice-option-key">{option.id}</span>
            <span className="choice-option-body">
              <span className="choice-option-row">
                <strong>{option.label}</strong>
                {option.recommended && <RuiBadge variant="brand">推荐</RuiBadge>}
              </span>
              {option.description && <small>{option.description}</small>}
            </span>
          </button>
        ))}
      </div>
      <div className="choice-card-divider">
        <span>或直接在下方输入补充 / 自定义回答</span>
      </div>
    </div>
  );
}
