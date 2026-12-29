import React from 'react';
import { ArrowLeftRight, FileCode2, FileText } from 'lucide-react';

function fileIcon(name) {
  const ext = String(name || '').split('.').at(-1)?.toLowerCase() || '';
  if (['md', 'txt', 'rst', 'log', 'csv'].includes(ext)) return FileText;
  return FileCode2;
}

export function MentionMenu({ items, loading, query = '', activeIndex, onHover, onSelect }) {
  if (!loading && !items.length && !query) return null;
  if (!items.length) {
    return (
      <div className="mention-menu" role="status" aria-live="polite" aria-label="委派 Agent 或引用项目文件">
        <div className="mention-menu-empty">{loading ? '正在搜索…' : `未找到匹配的 Agent 或文件：${query}`}</div>
      </div>
    );
  }
  return (
    <div className="mention-menu" role="listbox" aria-label="委派 Agent 或引用项目文件">
      {items.map((item, idx) => {
        if (item.kind === 'agent') {
          return (
            <button
              key={`agent:${item.id}`}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              className={`mention-menu-item is-agent${idx === activeIndex ? ' is-active' : ''}`}
              onMouseEnter={() => onHover(idx)}
              onMouseDown={e => { e.preventDefault(); onSelect(item); }}
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              <span className="mention-file-name">@{item.id}</span>
              <small className="mention-file-dir">{item.isStart ? `委派给 ${item.label}` : `提及 ${item.label}`}</small>
            </button>
          );
        }
        const Icon = fileIcon(item.name);
        const dir = item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : '';
        return (
          <button
            key={item.path}
            type="button"
            role="option"
            aria-selected={idx === activeIndex}
            className={`mention-menu-item${idx === activeIndex ? ' is-active' : ''}`}
            onMouseEnter={() => onHover(idx)}
            onMouseDown={e => { e.preventDefault(); onSelect(item); }}
          >
            <Icon size={13} aria-hidden="true" />
            <span className="mention-file-name">{item.name}</span>
            {dir && <small className="mention-file-dir">{dir}</small>}
          </button>
        );
      })}
    </div>
  );
}
