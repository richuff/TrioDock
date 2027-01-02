import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, Check, CheckCircle2, CloudDownload, Copy, Download, Eye, EyeOff, KeyRound,
  Pencil, Plus, RefreshCw, ShieldCheck, Star, Trash2, X,
} from 'lucide-react';
import { api } from '../client/api';

const AUTH_LABEL = {
  auth_token: 'Bearer',
  api_key: 'API Key',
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
      authMode: existing.authMode === 'api_key' ? 'api_key' : 'auth_token',
      apiKey: '',
      clearApiKey: false,
      showKey: false,
      hasExistingKey: Boolean(existing.hasApiKey),
      existingKeyPreview: existing.apiKeyPreview || '',
      defaultModel: existing.defaultModel || '',
      smallFastModel: existing.smallFastModel || '',
      sonnetModel: existing.sonnetModel || '',
      opusModel: existing.opusModel || '',
      haikuModel: existing.haikuModel || '',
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
    authMode: preset?.authMode === 'api_key' ? 'api_key' : 'auth_token',
    apiKey: '',
    clearApiKey: false,
    showKey: false,
    hasExistingKey: false,
    existingKeyPreview: '',
    defaultModel: preset?.defaultModel || '',
    smallFastModel: preset?.smallFastModel || '',
    sonnetModel: preset?.sonnetModel || '',
    opusModel: preset?.opusModel || '',
    haikuModel: preset?.haikuModel || '',
    models: [],
    newModelId: '',
    setActive: true,
    testing: false,
    testResult: null,
    saving: false,
    formError: '',
  };
}

function ClaudeProviderEditorModal({ initial, presets, onClose, onSaved }) {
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
      authMode: preset.authMode === 'api_key' ? 'api_key' : 'auth_token',
      defaultModel: preset.defaultModel || '',
      sonnetModel: preset.sonnetModel || '',
      opusModel: preset.opusModel || '',
      haikuModel: preset.haikuModel || '',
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
      const res = await api.claudeTestProvider({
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
      return { ...prev, models: [...prev.models, { id, name: id }], newModelId: '' };
    });
  };

  const removeModel = id => {
    setForm(prev => ({ ...prev, models: prev.models.filter(m => m.id !== id) }));
  };

  const applyModelToAllMappings = rawId => {
    const id = String(rawId || '').trim();
    if (!id) return;
    setForm(prev => ({
      ...prev,
      defaultModel: id,
      sonnetModel: id,
      opusModel: id,
      haikuModel: id,
      models: prev.models.some(m => m.id === id) ? prev.models : [...prev.models, { id, name: id }],
    }));
  };

  const handleSave = async e => {
    e.preventDefault();
    if (!form.id.trim()) return update({ formError: '请填写供应商 ID' });
    if (!form.baseURL.trim()) return update({ formError: '请填写接口地址（Base URL）' });
    setForm(prev => ({ ...prev, saving: true, formError: '' }));
    try {
      const snap = await api.claudeSaveProvider({
        id: form.id.trim(),
        displayName: form.displayName.trim() || form.id.trim(),
        baseURL: form.baseURL.trim(),
        authMode: form.authMode,
        apiKey: form.apiKey.trim() || undefined,
        clearApiKey: form.clearApiKey || undefined,
        defaultModel: form.defaultModel.trim(),
        smallFastModel: form.smallFastModel.trim(),
        sonnetModel: form.sonnetModel.trim(),
        opusModel: form.opusModel.trim(),
        haikuModel: form.haikuModel.trim(),
        models: form.models,
        setActive: form.setActive,
      });
      onSaved(snap, form.isNew ? '已添加 Claude 供应商' : '已更新 Claude 供应商');
    } catch (err) {
      setForm(prev => ({ ...prev, saving: false, formError: err?.message || String(err) }));
    }
  };

  return createPortal(
    <div className="dsh-modal-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="dsh-modal" role="dialog" aria-modal="true" aria-label={form.isNew ? '新增 Claude 供应商' : '编辑 Claude 供应商'} onSubmit={handleSave}>
        <div className="dsh-modal-head">
          <div>
            <h3>{form.isNew ? '新增 Claude Code 供应商' : `编辑供应商：${form.displayName || form.id}`}</h3>
            <p className="muted small-text">独立加密保存于 TrioDock，启动 claude.exe 时按环境变量注入，不修改 ~/.claude/settings.json。</p>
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
                placeholder="例如 bigmodel / relay"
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
                placeholder="例如 智谱 BigModel"
                value={form.displayName}
                onChange={e => update({ displayName: e.target.value })}
                maxLength={80}
              />
            </label>
            <label className="dsh-field is-full">
              <span>接口地址（Base URL） *</span>
              <input
                type="url"
                placeholder="https://open.bigmodel.cn/api/anthropic"
                value={form.baseURL}
                onChange={e => update({ baseURL: e.target.value, testResult: null })}
                maxLength={300}
              />
            </label>
            <label className="dsh-field">
              <span>认证方式</span>
              <select value={form.authMode} onChange={e => update({ authMode: e.target.value })}>
                <option value="auth_token">ANTHROPIC_AUTH_TOKEN（Bearer，多数中转/国产厂商）</option>
                <option value="api_key">ANTHROPIC_API_KEY（x-api-key，Anthropic 官方）</option>
              </select>
            </label>
            <label className="dsh-field">
              <span>API Key / Auth Token</span>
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
          </div>

          <div className="dsh-remote-box">
            <div className="dsh-remote-head">
              <div>
                <strong>连接测试与拉取模型</strong>
                <p className="muted small-text">请求 /v1/models 校验地址与密钥连通性（部分中转站未实现 /models 时可直接手动填模型）。</p>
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
                <div className="dsh-section-head">
                  <span className="muted small-text">点击标签加入模型列表，或点右侧将首个模型填满默认/映射：</span>
                  <button
                    type="button"
                    className="dsh-btn"
                    onClick={() => applyModelToAllMappings(form.testResult.models[0].id)}
                  >
                    <span>用 {form.testResult.models[0].id} 填满映射</span>
                  </button>
                </div>
                <div className="dsh-card-models" style={{ marginTop: 4 }}>
                  {form.testResult.models.map(m => (
                    <button
                      key={m.id}
                      type="button"
                      className="dsh-model-chip"
                      style={{ cursor: 'pointer' }}
                      onClick={() => addModel(m.id)}
                      title={`添加到自定义模型列表：${m.id}`}
                    >
                      + {m.id}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="dsh-form-grid">
            <label className="dsh-field">
              <span>默认模型（ANTHROPIC_MODEL，可选）</span>
              <input type="text" placeholder="例如 glm-5.1" value={form.defaultModel} onChange={e => update({ defaultModel: e.target.value })} maxLength={160} />
            </label>
            <label className="dsh-field">
              <span>Sonnet 映射（可选）</span>
              <input type="text" placeholder="ANTHROPIC_DEFAULT_SONNET_MODEL" value={form.sonnetModel} onChange={e => update({ sonnetModel: e.target.value })} maxLength={160} />
            </label>
            <label className="dsh-field">
              <span>Opus 映射（可选）</span>
              <input type="text" placeholder="ANTHROPIC_DEFAULT_OPUS_MODEL" value={form.opusModel} onChange={e => update({ opusModel: e.target.value })} maxLength={160} />
            </label>
            <label className="dsh-field">
              <span>Haiku / 轻量映射（可选）</span>
              <input type="text" placeholder="ANTHROPIC_DEFAULT_HAIKU_MODEL" value={form.haikuModel} onChange={e => update({ haikuModel: e.target.value })} maxLength={160} />
            </label>
          </div>

          <div className="dsh-models-section">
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

export function ClaudeProvidersPanel({ perform, onChanged, compact = false }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editor, setEditor] = useState(null);
  const [dshCandidates, setDshCandidates] = useState([]);
  const [importOpen, setImportOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [snap, dshSnap] = await Promise.all([
        api.claudeProviders(),
        api.deepseekProviders?.().catch(() => null) ?? null,
      ]);
      setData(snap);
      const list = Array.isArray(dshSnap?.providers) ? dshSnap.providers : [];
      setDshCandidates(list);
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const handleClone = provider => {
    const base = createEditor(null, null);
    setEditor({
      ...base,
      id: `${provider.id}-copy`.slice(0, 60),
      displayName: `${provider.displayName || provider.id} 副本`.slice(0, 80),
      baseURL: provider.baseURL || '',
      authMode: provider.authMode === 'api_key' ? 'api_key' : 'auth_token',
      defaultModel: provider.defaultModel || '',
      smallFastModel: provider.smallFastModel || '',
      sonnetModel: provider.sonnetModel || '',
      opusModel: provider.opusModel || '',
      haikuModel: provider.haikuModel || '',
      models: Array.isArray(provider.models) ? provider.models.map(m => ({ ...m })) : [],
      setActive: false,
    });
  };

  const handleImportFromDsh = dsh => {
    setImportOpen(false);
    const firstModel = dsh.models?.[0]?.id || '';
    const base = createEditor(null, null);
    const normalizedUrl = String(dsh.baseURL || '').replace(/\/v1\/?$/i, '').replace(/\/+$/, '');
    setEditor({
      ...base,
      id: String(dsh.id || '').slice(0, 60),
      displayName: dsh.displayName || dsh.id,
      baseURL: normalizedUrl,
      authMode: 'auth_token',
      defaultModel: firstModel,
      sonnetModel: firstModel,
      opusModel: firstModel,
      haikuModel: firstModel,
      models: (dsh.models || []).slice(0, 30).map(m => ({ id: m.id, name: m.name || m.id })),
      setActive: true,
    });
  };

  const notifyChanged = (snap, toast) => {
    setData(snap);
    onChanged?.(snap);
    if (toast && perform) {
      void perform(async () => {}, toast);
    }
  };

  const handleActivate = async providerId => {
    await perform(async () => {
      const snap = await api.claudeSetActiveProvider(providerId);
      setData(snap);
      onChanged?.(snap);
    }, providerId ? '已切换 Claude Code 供应商' : '已切回本机 Claude CLI 默认配置');
  };

  const handleDelete = async provider => {
    if (!window.confirm(`确定删除 Claude 供应商「${provider.displayName || provider.id}」吗？`)) return;
    await perform(async () => {
      const snap = await api.claudeDeleteProvider(provider.id);
      setData(snap);
      onChanged?.(snap);
    }, '已删除 Claude 供应商');
  };

  const activeId = data?.activeId || '';
  const providers = data?.providers || [];

  return (
    <div className={`dsh-providers-panel${compact ? ' is-compact' : ''}`}>
      <div className="dsh-panel-header">
        <div className="dsh-panel-meta">
          <div className="dsh-panel-title-row">
            <span className="dsh-tag is-acp"><ShieldCheck size={12} />不修改 ~/.claude/settings.json</span>
            {activeId
              ? <span className="dsh-default-pill"><Star size={11} />当前：{providers.find(p => p.id === activeId)?.displayName || activeId}</span>
              : <span className="dsh-tag">当前：本机 CLI 默认 / 上方 Key</span>}
          </div>
          <p className="muted small-text">仅在 TrioDock 启动 claude.exe 子进程时按当前供应商注入 ANTHROPIC_* 环境变量，适配本机加密配置场景。</p>
        </div>
        <div className="dsh-panel-actions">
          {dshCandidates.length > 0 && (
            <button type="button" className="dsh-btn" onClick={() => setImportOpen(v => !v)}>
              <Download size={13} /><span>从 DSH 导入</span>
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

      {importOpen && dshCandidates.length > 0 && (
        <div className="dsh-import-bar">
          <div className="dsh-section-head">
            <strong className="small-text">选择 DeepSeek Harness 供应商预填（密钥需重新填写，不跨引擎读取明文）：</strong>
            <button type="button" className="dsh-icon-mini" aria-label="收起导入" onClick={() => setImportOpen(false)}><X size={13} /></button>
          </div>
          <div className="dsh-import-list">
            {dshCandidates.map(dsh => (
              <button key={dsh.id} type="button" className="dsh-btn" onClick={() => handleImportFromDsh(dsh)}>
                <span>{dsh.displayName || dsh.id}</span>
                <span className="dsh-code-id">{dsh.api === 'anthropic-messages' ? 'Anthropic' : dsh.api}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {data && !data.encryptionAvailable && (
        <div className="dsh-warn-tip" role="alert">
          <AlertTriangle size={14} />
          <span>当前运行环境不支持系统凭据加密，请在桌面端新增或修改带密钥的 Claude 供应商。</span>
        </div>
      )}

      {error && (
        <div className="dsh-warn-tip" role="alert"><AlertTriangle size={14} /><span>{error}</span></div>
      )}

      <div className="dsh-provider-grid">
        <article className={`dsh-provider-card${!activeId ? ' is-default' : ''}`}>
          <div className="dsh-card-top">
            <div className="dsh-card-title">
              <strong>默认（本机 CLI / 上方 Key）</strong>
              <span className="dsh-code-id">default</span>
            </div>
            {!activeId && <span className="dsh-tag is-acp">当前使用</span>}
          </div>
          <p className="muted small-text">沿用本机 Claude Code 登录态或上方 Console API Key</p>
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
              <span className={`dsh-tag${p.isActive ? ' is-acp' : ''}`}>{p.isActive ? '当前使用' : AUTH_LABEL[p.authMode] || p.authMode}</span>
            </div>
            <p className="dsh-url" title={p.baseURL}>{p.baseURL}</p>
            <div className="dsh-card-meta">
              <span className={`dsh-key-badge${p.hasApiKey ? ' is-ok' : ''}`}><KeyRound size={11} />{p.hasApiKey ? (p.apiKeyPreview || '已加密') : '未设密钥'}</span>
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
        <ClaudeProviderEditorModal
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

export function ClaudeProvidersModal({ onClose, perform, onChanged }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="dsh-modal-backdrop is-outer" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dsh-modal is-wide" role="dialog" aria-modal="true" aria-label="Claude Code 供应商管理">
        <div className="dsh-modal-head">
          <div>
            <h3>Claude Code 供应商管理</h3>
            <p className="muted small-text">添加或一键切换 Anthropic 兼容供应商，启动 claude.exe 时自动注入环境变量，不修改本机加密配置。</p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="dsh-modal-body">
          <ClaudeProvidersPanel perform={perform} onChanged={onChanged} compact />
        </div>
      </div>
    </div>,
    portalTarget(),
  );
}
