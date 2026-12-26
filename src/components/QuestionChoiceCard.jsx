import React from 'react';
import { HelpCircle, X } from 'lucide-react';
import { RuiBadge } from '../vendor/richuff-ui/react/index.js';

export function QuestionChoiceCard({ choice, disabled, hasDraft, onPick, onDismiss }) {
  if (!choice?.options?.length) return null;

  function handleKeyDown(event) {
    if (disabled || event.ctrlKey || event.metaKey || event.altKey || event.target?.closest?.('input, textarea, select')) return;
    const key = event.key.toUpperCase();
    const matched = choice.options.find(opt => opt.id.toUpperCase() === key);
    if (matched) {
      event.preventDefault();
      onPick(matched);
    }
  }

  return (
    <div
      className="choice-card"
      role="group"
      aria-label={choice.question || '请选择一个选项'}
      onKeyDown={handleKeyDown}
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
