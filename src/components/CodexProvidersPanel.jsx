import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, Check, CheckCircle2, CloudDownload, Copy, Download, Eye, EyeOff, KeyRound,
  Pencil, Plus, RefreshCw, ShieldCheck, Star, Trash2, X,
} from 'lucide-react';
import { api } from '../client/api';

const WIRE_LABEL = {
  responses: 'Responses API',
  chat: 'Chat Completions',
};

function portalTarget() {
  return (typeof document !== 'undefined' && document.querySelector('.app-shell')) || document.body;
}

function createEditor(preset = null, existing = null) {
  if (existing) {
    return {
      isNew: false,
      id: existing.id,
      displayName: existing.displayName || existing.id,
      baseURL: existing.baseURL || '',
      wireApi: existing.wireApi === 'chat' ? 'chat' : 'responses',
      authMode: existing.authMode === 'none' ? 'none' : 'env_key',
      apiKey: '',
      clearApiKey: false,
      showKey: false,
      hasExistingKey: Boolean(existing.hasApiKey),
      existingKeyPreview: existing.apiKeyPreview || '',
      defaultModel: existing.defaultModel || '',
      models: Array.isArray(existing.models) ? existing.models.map(m => ({ ...m })) : [],
      newModelId: '',
      setActive: Boolean(existing.isActive),
      testing: false,
      testResult: null,
      saving: false,
      formError: '',
    };
  }
  return {
    isNew: true,
    id: preset?.id || '',
    displayName: preset?.displayName || '',
    baseURL: preset?.baseURL || '',
    wireApi: preset?.wireApi === 'chat' ? 'chat' : 'responses',
    authMode: preset?.authMode === 'none' ? 'none' : 'env_key',
    apiKey: '',
    clearApiKey: false,
    showKey: false,
    hasExistingKey: false,
    existingKeyPreview: '',
    defaultModel: preset?.defaultModel || '',
    models: [],
    newModelId: '',
    setActive: true,
    testing: false,
    testResult: null,
    saving: false,
    formError: '',
  };
}

function CodexProviderEditorModal({ initial, presets, onClose, onSaved }) {
  const [form, setForm] = useState(initial);
  const update = patch => setForm(prev => ({ ...prev, ...patch, formError: '' }));

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const applyPreset = preset => {
    if (!form.isNew) return;
    setForm(prev => ({
      ...prev,
      id: preset.id || '',
      displayName: preset.displayName || '',
      baseURL: preset.baseURL || '',
      wireApi: preset.wireApi === 'chat' ? 'chat' : 'responses',
      authMode: preset.authMode === 'none' ? 'none' : 'env_key',
      defaultModel: preset.defaultModel || '',
      testResult: null,
      formError: '',
    }));
  };

  const handleTest = async () => {
    if (!form.baseURL.trim()) {
      update({ formError: '请先填写接口地址（Base URL）' });
      return;
    }
    setForm(prev => ({ ...prev, testing: true, testResult: null, formError: '' }));
    try {
      const res = await api.codexTestProvider({
        id: form.isNew ? '' : form.id,
        baseURL: form.baseURL.trim(),
        authMode: form.authMode,
        apiKey: form.clearApiKey ? '' : form.apiKey.trim(),
      });
      setForm(prev => {
        if (!res?.ok || !Array.isArray(res.models) || !res.models.length) {
          return { ...prev, testing: false, testResult: res };
        }
        const seen = new Set(prev.models.map(m => m.id));
        const nextModels = [...prev.models];
        let added = 0;
        for (const m of res.models) {
          const mid = String(m?.id || '').trim();
          if (!mid || seen.has(mid)) continue;
          seen.add(mid);
          nextModels.push({ id: mid, name: m.name || mid });
          added += 1;
        }
        const note = added > 0
          ? `${res.message || '连接成功'}（已自动导入 ${added} 个模型，共 ${nextModels.length} 个）`
          : `${res.message || '连接成功'}（全部 ${nextModels.length} 个模型已在列表中）`;
        return {
          ...prev,
          testing: false,
          models: nextModels,
          defaultModel: prev.defaultModel || nextModels[0]?.id || '',
          testResult: { ...res, message: note },
        };
      });
    } catch (err) {
      setForm(prev => ({
        ...prev,
        testing: false,
        testResult: { ok: false, message: err?.message || String(err), models: [] },
      }));
    }
  };

  const addModel = rawId => {
    const id = String(rawId || '').trim();
    if (!id) return;
    setForm(prev => {
      if (prev.models.some(m => m.id === id)) return { ...prev, newModelId: '' };
      return {
        ...prev,
        models: [...prev.models, { id, name: id }],
        defaultModel: prev.defaultModel || id,
        newModelId: '',
      };
    });
  };

  const removeModel = id => {
    setForm(prev => ({ ...prev, models: prev.models.filter(m => m.id !== id) }));
  };

  const handleSave = async e => {
    e.preventDefault();
    if (!form.id.trim()) return update({ formError: '请填写供应商 ID' });
    if (!form.baseURL.trim()) return update({ formError: '请填写接口地址（Base URL）' });
    setForm(prev => ({ ...prev, saving: true, formError: '' }));
    try {
      const snap = await api.codexSaveProvider({
        id: form.id.trim(),
        displayName: form.displayName.trim() || form.id.trim(),
        baseURL: form.baseURL.trim(),
        wireApi: form.wireApi,
        authMode: form.authMode,
        apiKey: form.authMode === 'env_key' ? (form.apiKey.trim() || undefined) : undefined,
        clearApiKey: form.clearApiKey || form.authMode === 'none' || undefined,
        defaultModel: form.defaultModel.trim(),
        models: form.models,
        setActive: form.setActive,
      });
      onSaved(snap, form.isNew ? '已添加 Codex 供应商' : '已更新 Codex 供应商');
    } catch (err) {
      setForm(prev => ({ ...prev, saving: false, formError: err?.message || String(err) }));
    }
  };

  return createPortal(
    <div className="dsh-modal-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="dsh-modal" role="dialog" aria-modal="true" aria-label={form.isNew ? '新增 Codex 供应商' : '编辑 Codex 供应商'} onSubmit={handleSave}>
        <div className="dsh-modal-head">
          <div>
            <h3>{form.isNew ? '新增 Codex 供应商' : `编辑供应商：${form.displayName || form.id}`}</h3>
            <p className="muted small-text">通过 CLI 参数 `-c model_providers` 与独立环境变量注入，不修改 `~/.codex/config.toml`。</p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="dsh-modal-body">
          {form.isNew && Array.isArray(presets) && presets.length > 0 && (
            <div className="dsh-presets-bar">
              <span className="dsh-presets-label">快速模板</span>
              <div className="dsh-presets-list">
                {presets.map(preset => (
                  <button
                    key={preset.key}
                    type="button"
                    className={`dsh-preset-chip${form.baseURL && form.baseURL === preset.baseURL ? ' is-active' : ''}`}
                    onClick={() => applyPreset(preset)}
                  >
                    {preset.displayName || '自定义中转'}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="dsh-form-grid">
            <label className="dsh-field">
              <span>供应商 ID *</span>
              <input
                type="text"
                placeholder="例如 openai-api / local-proxy"
                value={form.id}
                disabled={!form.isNew}
                onChange={e => update({ id: e.target.value })}
                maxLength={60}
              />
            </label>
            <label className="dsh-field">
              <span>显示名称</span>
              <input
                type="text"
                placeholder="例如 OpenAI 官方 API"
                value={form.displayName}
                onChange={e => update({ displayName: e.target.value })}
                maxLength={80}
              />
            </label>
            <label className="dsh-field is-full">
              <span>接口地址（Base URL） *</span>
              <input
                type="url"
                placeholder="https://api.openai.com/v1"
                value={form.baseURL}
                onChange={e => update({ baseURL: e.target.value, testResult: null })}
                maxLength={300}
              />
            </label>
            <label className="dsh-field">
              <span>协议类型（wire_api）</span>
              <select value={form.wireApi} onChange={e => update({ wireApi: e.target.value })}>
                <option value="responses">responses（推荐，Codex 原生协议）</option>
                <option value="chat">chat（OpenAI Chat Completions）</option>
              </select>
            </label>
            <label className="dsh-field">
              <span>认证方式</span>
              <select value={form.authMode} onChange={e => update({ authMode: e.target.value })}>
                <option value="env_key">API Key（环境变量注入）</option>
                <option value="none">无密钥（如本地 CC-Switch / 网关）</option>
              </select>
            </label>
            {form.authMode === 'env_key' && (
              <label className="dsh-field is-full">
                <span>API Key</span>
                <div className="dsh-key-row">
                  <input
                    type={form.showKey ? 'text' : 'password'}
                    placeholder={form.hasExistingKey && !form.clearApiKey ? `已保存（${form.existingKeyPreview}），留空保留原密钥` : '输入密钥（系统凭据加密存储）'}
                    value={form.apiKey}
                    disabled={form.clearApiKey}
                    onChange={e => update({ apiKey: e.target.value, clearApiKey: false })}
                    autoComplete="off"
                    maxLength={512}
                  />
                  <button type="button" className="dsh-icon-mini" aria-label={form.showKey ? '隐藏密钥' : '显示密钥'} onClick={() => update({ showKey: !form.showKey })}>
                    {form.showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
                {form.hasExistingKey && (
                  <label className="dsh-check-inline">
                    <input type="checkbox" checked={form.clearApiKey} onChange={e => update({ clearApiKey: e.target.checked, apiKey: '' })} />
                    <span>清除已保存的密钥</span>
                  </label>
                )}
              </label>
            )}
          </div>

          <div className="dsh-remote-box">
            <div className="dsh-remote-head">
              <div>
                <strong>连接测试与拉取模型</strong>
                <p className="muted small-text">请求 `/models` 校验连通性并快捷添加模型（本地代理未实现 `/models` 时可直接手填）。</p>
              </div>
              <button type="button" className="dsh-btn" disabled={form.testing} onClick={handleTest}>
                {form.testing ? <RefreshCw size={13} className="is-spinning" /> : <CloudDownload size={13} />}
                <span>{form.testing ? '检测中…' : '测试并拉取'}</span>
              </button>
            </div>
            {form.testResult && (
              <div className={`dsh-fetch-status${form.testResult.ok ? ' is-ok' : ' is-err'}`}>
                <span>{form.testResult.message}</span>
              </div>
            )}
            {form.testResult?.ok && form.testResult.models?.length > 0 && (
              <div className="dsh-remote-picker">
                <div className="dsh-card-models" style={{ marginTop: 4 }}>
                  {form.testResult.models.map(m => (
                    <button
                      key={m.id}
                      type="button"
                      className="dsh-model-chip"
                      style={{ cursor: 'pointer' }}
                      onClick={() => addModel(m.id)}
                      title={`添加到模型列表：${m.id}`}
                    >
                      + {m.id}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="dsh-models-section">
            <div className="dsh-field" style={{ marginBottom: 10 }}>
              <span>默认模型（可选，传给 `-c model`）</span>
              <input type="text" placeholder="例如 gpt-5.2-codex" value={form.defaultModel} onChange={e => update({ defaultModel: e.target.value })} maxLength={160} />
            </div>
            <div className="dsh-section-head">
              <strong>自定义模型列表（{form.models.length}）</strong>
              <span className="muted small-text">同步显示在对话模型下拉框</span>
            </div>
            <div className="dsh-add-model-row">
              <input
                type="text"
                placeholder="输入模型 ID 后回车或点添加"
                value={form.newModelId}
                onChange={e => update({ newModelId: e.target.value })}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addModel(form.newModelId);
                  }
                }}
              />
              <button type="button" className="dsh-btn" onClick={() => addModel(form.newModelId)}><Plus size={13} /><span>添加</span></button>
            </div>
            {form.models.length > 0 && (
              <div className="dsh-card-models" style={{ marginTop: 8 }}>
                {form.models.map(m => (
                  <span key={m.id} className="dsh-model-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span>{m.id}</span>
                    <button type="button" className="dsh-icon-mini dsh-chip-remove" aria-label={`移除 ${m.id}`} onClick={() => removeModel(m.id)}><X size={11} /></button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {form.formError && (
            <div className="dsh-warn-tip" role="alert"><AlertTriangle size={14} /><span>{form.formError}</span></div>
          )}
        </div>

        <div className="dsh-modal-foot">
          <div className="dsh-foot-checks">
            <label className="dsh-check-inline">
              <input type="checkbox" checked={form.setActive} onChange={e => update({ setActive: e.target.checked })} />
              <span>保存后立即启用此供应商</span>
            </label>
          </div>
          <div className="dsh-foot-buttons">
            <button type="button" className="dsh-btn" onClick={onClose}>取消</button>
            <button type="submit" className="dsh-btn is-primary" disabled={form.saving}>
              {form.saving ? '保存中…' : '保存供应商'}
            </button>
          </div>
        </div>
      </form>
    </div>,
    portalTarget(),
  );
}

export function CodexProvidersPanel({ perform, onChanged, compact = false }) {
  const [data, setData] = useState(null);
  const [homeInfo, setHomeInfo] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editor, setEditor] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [snap, homeRes] = await Promise.all([
        api.codexProviders(),
        api.codexHomeProviders?.().catch(() => null) ?? null,
      ]);
      setData(snap);
      setHomeInfo(homeRes);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const handleImportFromHome = hp => {
    setImportOpen(false);
    const base = createEditor(null, null);
    setEditor({
      ...base,
      id: String(hp.id || '').slice(0, 60),
      displayName: hp.displayName || hp.id,
      baseURL: hp.baseURL || '',
      wireApi: hp.wireApi === 'chat' ? 'chat' : 'responses',
      authMode: hp.hasInlineToken ? 'env_key' : 'none',
      defaultModel: hp.defaultModel || '',
      models: hp.defaultModel ? [{ id: hp.defaultModel, name: hp.defaultModel }] : [],
      setActive: true,
    });
  };

  const notifyChanged = (snap, toast) => {
    setData(snap);
    onChanged?.(snap);
    if (toast && perform) void perform(async () => {}, toast);
  };

  const handleActivate = async providerId => {
    await perform(async () => {
      const snap = await api.codexSetActiveProvider(providerId);
      setData(snap);
      onChanged?.(snap);
    }, providerId ? '已切换 Codex 供应商' : '已切回 ChatGPT 官方登录模式');
  };

  const handleClone = provider => {
    const base = createEditor(null, null);
    setEditor({
      ...base,
      id: `${provider.id}-copy`.slice(0, 60),
      displayName: `${provider.displayName || provider.id} 副本`.slice(0, 80),
      baseURL: provider.baseURL || '',
      wireApi: provider.wireApi === 'chat' ? 'chat' : 'responses',
      authMode: provider.authMode === 'none' ? 'none' : 'env_key',
      defaultModel: provider.defaultModel || '',
      models: Array.isArray(provider.models) ? provider.models.map(m => ({ ...m })) : [],
      setActive: false,
    });
  };

  const handleDelete = async provider => {
    if (!window.confirm(`确定删除 Codex 供应商「${provider.displayName || provider.id}」吗？`)) return;
    await perform(async () => {
      const snap = await api.codexDeleteProvider(provider.id);
      setData(snap);
      onChanged?.(snap);
    }, '已删除 Codex 供应商');
  };

  const activeId = data?.activeId || '';
  const providers = data?.providers || [];

  return (
    <div className={`dsh-providers-panel${compact ? ' is-compact' : ''}`}>
      <div className="dsh-panel-header">
        <div className="dsh-panel-meta">
          <div className="dsh-panel-title-row">
            <span className="dsh-tag is-acp"><ShieldCheck size={12} />不修改 ~/.codex/config.toml</span>
            {activeId
              ? <span className="dsh-default-pill"><Star size={11} />当前：{providers.find(p => p.id === activeId)?.displayName || activeId}</span>
              : <span className="dsh-tag">当前：ChatGPT OAuth 登录模式</span>}
          </div>
          <p className="muted small-text">
            切换后自动同步写入 TrioDock 独立配置 <code>codex-runner/config.toml</code>（与本机 <code>~/.codex</code> 隔离），并替换顶部 Plus 额度徽章。
          </p>
        </div>
        <div className="dsh-panel-actions">
          {homeInfo?.providers?.length > 0 && (
            <button type="button" className="dsh-btn" onClick={() => setImportOpen(v => !v)}>
              <Download size={13} /><span>从 ~/.codex 导入</span>
            </button>
          )}
          <button type="button" className="dsh-btn" disabled={loading} onClick={load}>
            <RefreshCw size={13} className={loading ? 'is-spinning' : ''} /><span>刷新</span>
          </button>
          <button type="button" className="dsh-btn is-primary" onClick={() => setEditor(createEditor(null, null))}>
            <Plus size={13} /><span>新增供应商</span>
          </button>
        </div>
      </div>

      {importOpen && homeInfo?.providers?.length > 0 && (
        <div className="dsh-import-bar">
          <div className="dsh-section-head">
            <strong className="small-text">从本机 ~/.codex/config.toml 预填（不读取明文密钥）：</strong>
            <button type="button" className="dsh-icon-mini" aria-label="收起导入" onClick={() => setImportOpen(false)}><X size={13} /></button>
          </div>
          <div className="dsh-import-list">
            {homeInfo.providers.map(hp => (
              <button key={hp.id} type="button" className="dsh-btn" onClick={() => handleImportFromHome(hp)}>
                <span>{hp.displayName || hp.id}</span>
                <span className="dsh-code-id">{hp.baseURL}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {data && !data.encryptionAvailable && (
        <div className="dsh-warn-tip" role="alert">
          <AlertTriangle size={14} />
          <span>当前运行环境不支持系统凭据加密，请在桌面端新增或修改带密钥的 Codex 供应商。</span>
        </div>
      )}

      {error && (
        <div className="dsh-warn-tip" role="alert"><AlertTriangle size={14} /><span>{error}</span></div>
      )}

      <div className="dsh-provider-grid">
        <article className={`dsh-provider-card${!activeId ? ' is-default' : ''}`}>
          <div className="dsh-card-top">
            <div className="dsh-card-title">
              <strong>默认（ChatGPT OAuth 登录）</strong>
              <span className="dsh-code-id">default</span>
            </div>
            {!activeId && <span className="dsh-tag is-acp">当前使用</span>}
          </div>
          <p className="muted small-text">使用 TrioDock 独立执行器目录的 ChatGPT 授权登录态（点击「登录执行器」完成授权）。</p>
          <div className="dsh-card-actions">
            {!activeId
              ? <span className="dsh-key-badge is-ok"><CheckCircle2 size={12} />已启用</span>
              : <button type="button" className="dsh-btn" onClick={() => handleActivate('')}><Check size={13} /><span>启用</span></button>}
          </div>
        </article>

        {providers.map(p => (
          <article key={p.id} className={`dsh-provider-card${p.isActive ? ' is-default' : ''}`}>
            <div className="dsh-card-top">
              <div className="dsh-card-title">
                <strong>{p.displayName || p.id}</strong>
                <span className="dsh-code-id">{p.id}</span>
              </div>
              <span className={`dsh-tag${p.isActive ? ' is-acp' : ''}`}>{p.isActive ? '当前使用' : (WIRE_LABEL[p.wireApi] || p.wireApi)}</span>
            </div>
            <button
              type="button"
              className="dsh-url dsh-url-copy"
              title={`点击复制接口地址：${p.baseURL}`}
              onClick={() => void api.copy(p.baseURL).catch(() => {})}
            >
              {p.baseURL}
            </button>
            <div className="dsh-card-meta">
              <span className={`dsh-key-badge${p.authMode === 'none' || p.hasApiKey ? ' is-ok' : ''}`}>
                <KeyRound size={11} />
                {p.authMode === 'none' ? '无需密钥（代理托管）' : (p.hasApiKey ? (p.apiKeyPreview || '已加密') : '未设密钥')}
              </span>
              {p.defaultModel && <span className="dsh-tag">默认：{p.defaultModel}</span>}
              {p.models?.length > 0 && <span className="dsh-tag">{p.models.length} 个模型</span>}
            </div>
            <div className="dsh-card-actions">
              {p.isActive
                ? <span className="dsh-key-badge is-ok"><CheckCircle2 size={12} />已启用</span>
                : <button type="button" className="dsh-btn is-primary" onClick={() => handleActivate(p.id)}><Check size={13} /><span>启用</span></button>}
              <button type="button" className="dsh-btn" onClick={() => setEditor(createEditor(null, p))}><Pencil size={12} /><span>编辑</span></button>
              <button type="button" className="dsh-btn" title="复制为新供应商" onClick={() => handleClone(p)}><Copy size={12} /><span>复制</span></button>
              <button type="button" className="dsh-btn is-danger" aria-label={`删除 ${p.displayName || p.id}`} onClick={() => handleDelete(p)}><Trash2 size={12} /></button>
            </div>
          </article>
        ))}
      </div>

      {editor && (
        <CodexProviderEditorModal
          initial={editor}
          presets={data?.presets || []}
          onClose={() => setEditor(null)}
          onSaved={(snap, msg) => {
            setEditor(null);
            notifyChanged(snap, msg);
          }}
        />
      )}
    </div>
  );
}

export function CodexProvidersModal({ onClose, perform, onChanged }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="dsh-modal-backdrop is-outer" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dsh-modal is-wide" role="dialog" aria-modal="true" aria-label="Codex 供应商管理">
        <div className="dsh-modal-head">
          <div>
            <h3>Codex 供应商管理</h3>
            <p className="muted small-text">未登录 ChatGPT 时可直接切换为 API / 本地代理供应商，无需更换你手动选择的 Codex CLI。</p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="dsh-modal-body">
          <CodexProvidersPanel perform={perform} onChanged={onChanged} compact />
        </div>
      </div>
    </div>,
    portalTarget(),
  );
}
