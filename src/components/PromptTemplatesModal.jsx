import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, Check, CornerDownLeft, Pencil, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react';

const STORAGE_KEY = 'triodock:prompt-templates';

export const DEFAULT_PROMPT_TEMPLATES = [
  {
    id: 'builtin-review',
    name: '审查找bug',
    title: '只读代码审查找 Bug',
    prompt: '请只读审查当前改动与相关上下文，重点排查逻辑 bug、边界条件、竞态和未清理的副作用。按严重程度（P0/P1/P2）列出问题、精确文件行号和最小修复建议，不要直接改代码。',
    builtin: true,
  },
  {
    id: 'builtin-minfix',
    name: '最小修复',
    title: '按最小改动修复问题',
    prompt: '请定位根因后用最小、最聚焦的改动修复上述问题，不要顺带重构无关代码。完成后运行相关测试与构建验证，并简明说明改动点和验证结果。',
    builtin: true,
  },
  {
    id: 'builtin-test',
    name: '补单测',
    title: '补充单元测试并验证',
    prompt: '请为刚完成的功能或修复补充有针对性的单元测试（覆盖正常路径与关键边界/异常情况），并运行测试确认全部通过。',
    builtin: true,
  },
  {
    id: 'builtin-explain',
    name: '解释代码',
    title: '解释这段代码与调用链',
    prompt: '请用简洁清晰的结构解释这段代码的核心职责、输入输出、关键调用链以及需要注意的隐含约束或坑点。',
    builtin: true,
  },
  {
    id: 'builtin-arch',
    name: '优化建议',
    title: '梳理架构与体验改进点',
    prompt: '请检查当前模块的设计与用户体验，列出最值得优先落地的 3-5 项改进建议（说明收益、改动范围和风险）。先给方案，等我确认再动手。',
    builtin: true,
  },
  {
    id: 'builtin-commit',
    name: '提交信息',
    title: '检查改动并生成 Git 提交信息',
    prompt: '请查看当前 git status 与 diff 摘要（确保没有敏感密钥或临时文件），帮我总结一份简洁清晰的中文 Git 提交信息。',
    builtin: true,
  },
];

function portalTarget() {
  return (typeof document !== 'undefined' && document.querySelector('.app-shell')) || document.body;
}

export function loadPromptTemplates() {
  if (typeof localStorage === 'undefined') return DEFAULT_PROMPT_TEMPLATES;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PROMPT_TEMPLATES;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_PROMPT_TEMPLATES;
    const clean = parsed
      .filter(item => item && typeof item.id === 'string' && typeof item.prompt === 'string' && item.prompt.trim())
      .map(item => ({
        id: item.id,
        name: String(item.name || '').trim().slice(0, 24) || '模板',
        title: String(item.title || item.name || '').trim().slice(0, 60) || '自定义模板',
        prompt: String(item.prompt).slice(0, 4000),
        builtin: Boolean(item.builtin),
      }));
    return clean.length ? clean : DEFAULT_PROMPT_TEMPLATES;
  } catch {
    return DEFAULT_PROMPT_TEMPLATES;
  }
}

function savePromptTemplates(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch { /* ignore quota */ }
}

export const PROMPT_VARIABLES = [
  { key: '{{workspace}}', desc: '当前项目名' },
  { key: '{{agent}}', desc: '当前引擎名' },
  { key: '{{date}}', desc: '今日日期' },
  { key: '{{selection}}', desc: '当前选中文本' },
];

export function expandPromptTemplate(text, { workspace = '', agent = '', selection = '' } = {}) {
  const date = new Date().toISOString().slice(0, 10);
  return String(text || '')
    .replaceAll('{{workspace}}', workspace || '当前工作区')
    .replaceAll('{{agent}}', agent || 'Agent')
    .replaceAll('{{date}}', date)
    .replaceAll('{{selection}}', selection || '');
}

export function PromptTemplatesModal({ onClose, onInsert }) {
  const [templates, setTemplates] = useState(loadPromptTemplates);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(null);

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(t =>
      t.title.toLowerCase().includes(q)
      || t.name.toLowerCase().includes(q)
      || t.prompt.toLowerCase().includes(q));
  }, [templates, query]);

  function persist(next) {
    setTemplates(next);
    savePromptTemplates(next);
  }

  function handleSave(e) {
    e.preventDefault();
    if (!editing) return;
    const title = editing.title.trim();
    const prompt = editing.prompt.trim();
    const name = editing.name.trim().replace(/^\/+/, '').replace(/\s+/g, '') || title.slice(0, 8);
    if (!title || !prompt) return;
    if (editing.id) {
      persist(templates.map(t => t.id === editing.id ? { ...t, name, title, prompt, builtin: false } : t));
    } else {
      persist([{ id: `custom-${Date.now()}`, name, title, prompt, builtin: false }, ...templates]);
    }
    setEditing(null);
  }

  function handleDelete(id) {
    persist(templates.filter(t => t.id !== id));
    if (editing?.id === id) setEditing(null);
  }

  function handleReset() {
    persist(DEFAULT_PROMPT_TEMPLATES);
    setEditing(null);
  }

  return createPortal(
    <div className="pt-modal-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pt-modal" role="dialog" aria-modal="true" aria-label="提示词模板库">
        <div className="pt-modal-head">
          <div>
            <h3><Bookmark size={16} aria-hidden="true" /> 常用提示词模板库</h3>
            <p className="muted small-text">输入 <code>/</code> 可直接搜索并插入以下模板，或点击「插入」填入输入框。</p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="pt-modal-toolbar">
          <label className="pt-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="text"
              value={query}
              placeholder={`搜索 ${templates.length} 个模板…`}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          <button type="button" className="pt-btn" onClick={handleReset} title="恢复内置默认模板">
            <RotateCcw size={13} />恢复默认
          </button>
          <button
            type="button"
            className="pt-btn is-primary"
            onClick={() => setEditing({ id: '', name: '', title: '', prompt: '' })}
          >
            <Plus size={14} />新建模板
          </button>
        </div>

        {editing && (
          <form className="pt-editor" onSubmit={handleSave}>
            <div className="pt-editor-row">
              <label>
                <span>模板标题</span>
                <input
                  type="text"
                  required
                  maxLength={60}
                  value={editing.title}
                  placeholder="例如：深度排查性能瓶颈"
                  onChange={e => setEditing(prev => ({ ...prev, title: e.target.value }))}
                />
              </label>
              <label>
                <span>斜杠短名（用于 / 搜索）</span>
                <input
                  type="text"
                  maxLength={24}
                  value={editing.name}
                  placeholder="例如：性能"
                  onChange={e => setEditing(prev => ({ ...prev, name: e.target.value }))}
                />
              </label>
            </div>
            <label>
              <span>提示词内容</span>
              <div className="pt-var-chips" aria-label="插入动态变量">
                {PROMPT_VARIABLES.map(v => (
                  <button
                    key={v.key}
                    type="button"
                    className="pt-var-chip"
                    title={`点击插入：${v.desc}`}
                    onClick={() => setEditing(prev => ({ ...prev, prompt: `${prev.prompt || ''}${v.key}` }))}
                  >
                    <code>{v.key}</code>
                    <small>{v.desc}</small>
                  </button>
                ))}
              </div>
              <textarea
                rows={4}
                required
                maxLength={4000}
                value={editing.prompt}
                placeholder="输入要复用给 Agent 的提示词…"
                onChange={e => setEditing(prev => ({ ...prev, prompt: e.target.value }))}
              />
            </label>
            <div className="pt-editor-actions">
              <button type="button" className="pt-btn" onClick={() => setEditing(null)}>取消</button>
              <button type="submit" className="pt-btn is-primary"><Check size={13} />保存模板</button>
            </div>
          </form>
        )}

        <div className="pt-list">
          {filtered.length === 0 ? (
            <p className="muted small-text pt-empty">没有匹配的模板，点击右上角「新建模板」添加。</p>
          ) : filtered.map(item => (
            <article key={item.id} className="pt-card">
              <div className="pt-card-head">
                <div className="pt-card-title">
                  <strong>{item.title}</strong>
                  <code>/{item.name}</code>
                  {item.builtin && <span className="pt-badge">内置</span>}
                </div>
                <div className="pt-card-actions">
                  <button
                    type="button"
                    className="pt-btn is-primary is-sm"
                    onClick={() => {
                      onInsert?.(item.prompt);
                      onClose();
                    }}
                  >
                    <CornerDownLeft size={12} />插入
                  </button>
                  <button
                    type="button"
                    className="pt-icon-btn"
                    title="编辑模板"
                    onClick={() => setEditing({ ...item })}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className="pt-icon-btn is-danger"
                    title="删除模板"
                    onClick={() => handleDelete(item.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              <p className="pt-card-body">{item.prompt}</p>
            </article>
          ))}
        </div>
      </div>
    </div>,
    portalTarget(),
  );
}
