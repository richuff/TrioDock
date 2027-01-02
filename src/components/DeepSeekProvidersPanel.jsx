import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, Check, CheckCircle2, CloudDownload, Copy, Eye, EyeOff, KeyRound,
  Layers, Plus, RefreshCw, Search, Server, Star, Trash2, X, Pencil, Sparkles,
} from 'lucide-react';
import { api } from '../client/api';

const PROTOCOL_SHORT = {
  'openai-completions': 'OpenAI Chat',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic',
};

function suggestEnvRef(id) {
  const clean = String(id || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return clean ? `${clean}_API_KEY` : '';
}

function formatHeadersText(headers) {
  if (!headers || typeof headers !== 'object') return '';
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
}

function parseHeadersText(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function fmtContextTag(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 1024) return '';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v % 1_000_000 === 0 ? 0 : 1)}M`;
  return `${Math.round(v / 1000)}K`;
}

function portalTarget() {
  return (typeof document !== 'undefined' && document.querySelector('.app-shell')) || document.body;
}

const NON_CHAT_MODEL_RE = /(?:^|[-_/:])(embedding|embed|rerank|reranker|whisper|kokoro|tts|asr|speech|transcribe|moderation|dall-e|imagen|flux|stable-diffusion|midjourney|sora|veo|video|audio)(?:$|[-_/:.])/i;
const FREE_REMOTE_MODEL_RE = /(?:^|[:\-_/])free(?:$|[:\-_/])/i;

function isNonChatModelId(id) {
  return NON_CHAT_MODEL_RE.test(String(id || ''));
}

function isFreeRemoteModelId(id) {
  return FREE_REMOTE_MODEL_RE.test(String(id || ''));
}

function createEmptyEditor(preset = null) {
  const id = preset?.id || '';
  const isDatabricksPreset = preset?.key === 'databricks';
  return {
    isNew: true,
    id,
    displayName: preset?.displayName || '',
    api: preset?.api || 'openai-completions',
    baseURL: preset?.baseURL || '',
    apiKeyEnv: preset?.apiKeyEnv ?? suggestEnvRef(id),
    autoEnv: !preset,
    apiKey: '',
    clearApiKey: false,
    showKey: false,
    hasExistingKey: false,
    existingKeyPreview: '',
    defaultContextWindow: preset?.defaultContextWindow ? String(preset.defaultContextWindow) : '',
    defaultMaxTokens: preset?.defaultMaxTokens ? String(preset.defaultMaxTokens) : '',
    disableStore: isDatabricksPreset,
    disableDeveloperRole: isDatabricksPreset,
    headersText: '',
    models: Array.isArray(preset?.models) ? preset.models.map(m => ({ ...m })) : [],
    setAsDefault: false,
    defaultModelId: preset?.models?.[0]?.id || '',
    syncWeb: true,
    modelSearch: '',
    showAllModels: false,
    newModelId: '',
    newModelName: '',
    newModelCw: '',
    newModelImage: false,
    bulkOpen: false,
    bulkText: '',
    fetching: false,
    fetchResult: null,
    remoteSearch: '',
    remoteHideNonChat: true,
    remoteOnlyFree: false,
    selectedRemote: {},
    saving: false,
    formError: '',
  };
}

function createEditEditor(provider, defaultModel) {
  const isDefault = defaultModel?.provider === provider.id;
  return {
    isNew: false,
    id: provider.id,
    displayName: provider.displayName || provider.id,
    api: provider.api || 'openai-completions',
    baseURL: provider.baseURL || '',
    apiKeyEnv: provider.apiKeyEnv || '',
    autoEnv: false,
    apiKey: '',
    clearApiKey: false,
    showKey: false,
    hasExistingKey: Boolean(provider.hasApiKey),
    existingKeyPreview: provider.apiKeyPreview || '',
    defaultContextWindow: provider.defaultContextWindow ? String(provider.defaultContextWindow) : '',
    defaultMaxTokens: provider.defaultMaxTokens ? String(provider.defaultMaxTokens) : '',
    disableStore: provider.compat?.supportsStore === false,
    disableDeveloperRole: provider.compat?.supportsDeveloperRole === false,
    headersText: formatHeadersText(provider.headers),
    models: Array.isArray(provider.models) ? provider.models.map(m => ({ ...m })) : [],
    setAsDefault: isDefault,
    defaultModelId: isDefault ? (defaultModel?.model || provider.models?.[0]?.id || '') : (provider.models?.[0]?.id || ''),
    syncWeb: true,
    modelSearch: '',
    showAllModels: false,
    newModelId: '',
    newModelName: '',
    newModelCw: '',
    newModelImage: false,
    bulkOpen: false,
    bulkText: '',
    fetching: false,
    fetchResult: null,
    remoteSearch: '',
    remoteHideNonChat: true,
    remoteOnlyFree: false,
    selectedRemote: {},
    saving: false,
    formError: '',
  };
}

function ProviderEditorDialog({ editor, setEditor, presets, protocols, onClose, onSaved }) {
  const update = patch => setEditor(prev => (prev ? { ...prev, ...patch } : prev));

  const filteredModels = useMemo(() => {
    const q = editor.modelSearch.trim().toLowerCase();
    if (!q) return editor.models;
    return editor.models.filter(m =>
      m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q));
  }, [editor.models, editor.modelSearch]);

  const visibleModels = editor.showAllModels ? filteredModels : filteredModels.slice(0, 24);

  const remoteAll = editor.fetchResult?.models || [];
  const remoteNonChatCount = useMemo(
    () => remoteAll.filter(m => isNonChatModelId(m.id)).length,
    [remoteAll],
  );
  const remoteFreeCount = useMemo(
    () => remoteAll.filter(m => isFreeRemoteModelId(m.id) && (!editor.remoteHideNonChat || !isNonChatModelId(m.id))).length,
    [remoteAll, editor.remoteHideNonChat],
  );

  const filteredRemote = useMemo(() => {
    const q = editor.remoteSearch.trim().toLowerCase();
    return remoteAll.filter(m => {
      if (editor.remoteHideNonChat && isNonChatModelId(m.id)) return false;
      if (editor.remoteOnlyFree && !isFreeRemoteModelId(m.id)) return false;
      if (!q) return true;
      return m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q);
    });
  }, [remoteAll, editor.remoteSearch, editor.remoteHideNonChat, editor.remoteOnlyFree]);

  const selectedRemoteCount = Object.values(editor.selectedRemote || {}).filter(Boolean).length;

  function applyPreset(preset) {
    const isDatabricksPreset = preset.key === 'databricks';
    update({
      id: preset.id,
      displayName: preset.displayName,
      api: preset.api,
      baseURL: preset.baseURL,
      apiKeyEnv: preset.apiKeyEnv,
      autoEnv: false,
      defaultContextWindow: preset.defaultContextWindow ? String(preset.defaultContextWindow) : '',
      defaultMaxTokens: preset.defaultMaxTokens ? String(preset.defaultMaxTokens) : '',
      disableStore: isDatabricksPreset,
      disableDeveloperRole: isDatabricksPreset,
      models: Array.isArray(preset.models) ? preset.models.map(m => ({ ...m })) : [],
      defaultModelId: preset.models?.[0]?.id || '',
      fetchResult: null,
      selectedRemote: {},
      formError: '',
    });
  }

  function addSingleModel() {
    const id = editor.newModelId.trim();
    if (!id) return;
    if (editor.models.some(m => m.id === id)) {
      update({ formError: `模型「${id}」已在列表中` });
      return;
    }
    const cw = Number(editor.newModelCw);
    const entry = {
      id,
      name: editor.newModelName.trim() || id,
      ...(Number.isFinite(cw) && cw >= 1024 ? { contextWindow: Math.floor(cw) } : {}),
      ...(editor.newModelImage ? { input: ['text', 'image'] } : {}),
    };
    const nextModels = [entry, ...editor.models];
    update({
      models: nextModels,
      defaultModelId: editor.defaultModelId || entry.id,
      newModelId: '',
      newModelName: '',
      newModelCw: '',
      newModelImage: false,
      formError: '',
    });
  }

  function addBulkModels() {
    const rawIds = editor.bulkText
      .split(/[\r\n,;]+/)
      .map(s => s.trim())
      .filter(Boolean);
    if (!rawIds.length) return;
    const seen = new Set(editor.models.map(m => m.id));
    const added = [];
    for (const id of rawIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      added.push({ id, name: id });
    }
    const nextModels = [...added, ...editor.models];
    update({
      models: nextModels,
      defaultModelId: editor.defaultModelId || nextModels[0]?.id || '',
      bulkText: '',
      bulkOpen: false,
      formError: '',
    });
  }

  async function handleFetchRemote() {
    if (!editor.baseURL.trim()) {
      update({ formError: '请先填写接口地址（Base URL）' });
      return;
    }
    update({ fetching: true, formError: '', fetchResult: null, selectedRemote: {} });
    try {
      const result = await api.deepseekFetchProviderModels({
        baseURL: editor.baseURL.trim(),
        api: editor.api,
        apiKey: editor.apiKey.trim() || undefined,
        apiKeyEnv: editor.apiKeyEnv.trim() || undefined,
        headers: parseHeadersText(editor.headersText),
      });
      if (result?.ok && Array.isArray(result.models) && result.models.length) {
        const seen = new Set(editor.models.map(m => m.id));
        const additions = [];
        for (const m of result.models) {
          const mid = String(m?.id || '').trim();
          if (!mid || seen.has(mid)) continue;
          seen.add(mid);
          additions.push({
            id: mid,
            name: m.name || mid,
            ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
            ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
          });
        }
        const nextModels = [...editor.models, ...additions];
        const note = additions.length > 0
          ? `${result.message || '拉取成功'}（已自动导入 ${additions.length} 个模型，共 ${nextModels.length} 个）`
          : `${result.message || '拉取成功'}（全部 ${nextModels.length} 个模型已在列表中）`;
        update({
          fetching: false,
          models: nextModels,
          defaultModelId: editor.defaultModelId || nextModels[0]?.id || '',
          fetchResult: { ...result, message: note },
          selectedRemote: {},
          remoteSearch: '',
        });
      } else {
        update({ fetching: false, fetchResult: result, selectedRemote: {}, remoteSearch: '' });
      }
    } catch (err) {
      update({
        fetching: false,
        fetchResult: { ok: false, message: err?.message || '拉取模型失败', models: [] },
      });
    }
  }

  function importSelectedRemote() {
    const remoteList = editor.fetchResult?.models || [];
    const seen = new Set(editor.models.map(m => m.id));
    const additions = [];
    for (const m of remoteList) {
      if (!editor.selectedRemote?.[m.id] || seen.has(m.id)) continue;
      seen.add(m.id);
      additions.push({
        id: m.id,
        name: m.name || m.id,
        ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
        ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
      });
    }
    const nextModels = [...editor.models, ...additions];
    update({
      models: nextModels,
      defaultModelId: editor.defaultModelId || nextModels[0]?.id || '',
      selectedRemote: {},
    });
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (editor.saving) return;
    update({ saving: true, formError: '' });
    try {
      const snap = await api.deepseekSaveProvider({
        id: editor.id.trim().toLowerCase(),
        displayName: editor.displayName.trim() || editor.id.trim(),
        api: editor.api,
        baseURL: editor.baseURL.trim(),
        apiKeyEnv: editor.apiKeyEnv.trim(),
        ...(editor.apiKey.trim() ? { apiKey: editor.apiKey.trim() } : {}),
        ...(editor.clearApiKey ? { clearApiKey: true } : {}),
        ...(editor.defaultContextWindow.trim() ? { defaultContextWindow: Number(editor.defaultContextWindow) } : {}),
        ...(editor.defaultMaxTokens.trim() ? { defaultMaxTokens: Number(editor.defaultMaxTokens) } : {}),
        ...(editor.api === 'openai-completions' ? {
          compat: {
            supportsStore: !editor.disableStore,
            supportsDeveloperRole: !editor.disableDeveloperRole,
          },
        } : {}),
        headers: parseHeadersText(editor.headersText),
        models: editor.models,
        setAsDefault: Boolean(editor.setAsDefault),
        defaultModelId: editor.defaultModelId || editor.models[0]?.id || undefined,
        syncTargets: editor.syncWeb ? ['acp', 'web'] : ['acp'],
      });
      onSaved(snap, editor.isNew ? '供应商已添加并生效' : '供应商配置已更新');
    } catch (err) {
      update({ saving: false, formError: err?.message || '保存失败' });
    }
  }

  useEffect(() => {
    const onKey = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return createPortal(
    <div className="dsh-modal-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dsh-modal" role="dialog" aria-modal="true" aria-label={editor.isNew ? '新增 DeepSeek 供应商' : `编辑供应商 ${editor.displayName}`}>
        <div className="dsh-modal-head">
          <div>
            <h3>{editor.isNew ? '新增 DeepSeek Harness 供应商' : `编辑供应商 · ${editor.displayName || editor.id}`}</h3>
            <p className="muted small-text">写入 DSH <code>llm-pi-ai</code> 与加密凭证库 <code>.credentials.yaml</code>，保存后立即可在模型选择器中切换。</p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={16} /></button>
        </div>

        <form className="dsh-modal-body" onSubmit={handleSubmit}>
          {editor.isNew && presets?.length > 0 && (
            <div className="dsh-presets-bar">
              <span className="dsh-presets-label"><Sparkles size={13} />快速模板</span>
              <div className="dsh-presets-list">
                {presets.map(p => (
                  <button key={p.key} type="button" className="dsh-preset-chip" onClick={() => applyPreset(p)}>
                    {p.displayName}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="dsh-form-grid">
            <label className="dsh-field">
              <span>供应商 ID <em>*</em></span>
              <input
                type="text"
                required
                disabled={!editor.isNew}
                value={editor.id}
                placeholder="例如 openrouter / my-gateway"
                onChange={e => {
                  const nextId = e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '');
                  update({
                    id: nextId,
                    ...(editor.autoEnv ? { apiKeyEnv: suggestEnvRef(nextId) } : {}),
                  });
                }}
              />
            </label>

            <label className="dsh-field">
              <span>显示名称</span>
              <input
                type="text"
                value={editor.displayName}
                placeholder="例如 OpenRouter / 公司网关"
                onChange={e => update({ displayName: e.target.value })}
              />
            </label>

            <label className="dsh-field">
              <span>接口协议</span>
              <select value={editor.api} onChange={e => update({ api: e.target.value })}>
                {(protocols || []).map(p => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </label>

            <label className="dsh-field">
              <span>凭证变量名（apiKeyEnv）</span>
              <input
                type="text"
                value={editor.apiKeyEnv}
                placeholder="例如 OPENROUTER_API_KEY（免密钥可留空）"
                onChange={e => update({ apiKeyEnv: e.target.value.replace(/[^A-Za-z0-9_]/g, ''), autoEnv: false })}
              />
            </label>

            <label className="dsh-field is-full">
              <span>接口地址（Base URL）<em>*</em></span>
              <input
                type="url"
                required
                value={editor.baseURL}
                placeholder="https://api.deepseek.com/v1"
                onChange={e => update({ baseURL: e.target.value })}
              />
            </label>

            <div className="dsh-field is-full">
              <span>API Key（保存至 DSH <code>.credentials.yaml</code>，不明文写入 <code>cordis.patch.yml</code>）</span>
              <div className="dsh-key-row">
                <input
                  type={editor.showKey ? 'text' : 'password'}
                  autoComplete="off"
                  value={editor.apiKey}
                  disabled={editor.clearApiKey}
                  placeholder={editor.clearApiKey
                    ? '保存时将清除此凭证'
                    : editor.hasExistingKey
                      ? `已保存密钥（${editor.existingKeyPreview || '***'}），留空不变`
                      : '输入 API Key（可留空，复用环境变量）'}
                  onChange={e => update({ apiKey: e.target.value })}
                />
                <button type="button" className="dsh-btn-ghost" title={editor.showKey ? '隐藏' : '显示'} onClick={() => update({ showKey: !editor.showKey })}>
                  {editor.showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
                {editor.hasExistingKey && (
                  <button
                    type="button"
                    className={`dsh-btn-ghost${editor.clearApiKey ? ' is-danger' : ''}`}
                    onClick={() => update({ clearApiKey: !editor.clearApiKey, apiKey: '' })}
                  >
                    {editor.clearApiKey ? '取消清除' : '清除密钥'}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="dsh-remote-box">
            <div className="dsh-remote-head">
              <div>
                <strong>连接测试与自动拉取模型</strong>
                <span className="muted small-text">请求接口 <code>/models</code>（Databricks 自动走 <code>/api/2.0/serving-endpoints</code>）校验连通性并一键导入</span>
              </div>
              <button type="button" className="dsh-btn" disabled={editor.fetching || !editor.baseURL.trim()} onClick={handleFetchRemote}>
                <CloudDownload size={14} className={editor.fetching ? 'spinning' : undefined} />
                {editor.fetching ? '拉取中…' : '测试并拉取模型'}
              </button>
            </div>
            {editor.fetchResult && (
              <div className={`dsh-fetch-status${editor.fetchResult.ok ? ' is-ok' : ' is-err'}`}>
                <span>{editor.fetchResult.message}</span>
              </div>
            )}
            {editor.fetchResult?.ok && editor.fetchResult.models?.length > 0 && (
              <div className="dsh-remote-picker">
                <div className="dsh-remote-controls">
                  <label className="dsh-mini-search">
                    <Search size={13} />
                    <input
                      type="text"
                      value={editor.remoteSearch}
                      placeholder={`筛选远端 ${editor.fetchResult.models.length} 个模型…`}
                      onChange={e => update({ remoteSearch: e.target.value })}
                    />
                  </label>
                  {remoteNonChatCount > 0 && (
                    <button
                      type="button"
                      className={`dsh-filter-pill${editor.remoteHideNonChat ? ' is-active' : ''}`}
                      aria-pressed={editor.remoteHideNonChat}
                      title="隐藏 embedding / rerank / whisper / tts / 生图等非对话模型"
                      onClick={() => update({ remoteHideNonChat: !editor.remoteHideNonChat })}
                    >
                      {editor.remoteHideNonChat ? `已过滤非对话 (${remoteNonChatCount})` : `过滤非对话 (${remoteNonChatCount})`}
                    </button>
                  )}
                  {remoteFreeCount > 0 && (
                    <button
                      type="button"
                      className={`dsh-filter-pill${editor.remoteOnlyFree ? ' is-active' : ''}`}
                      aria-pressed={editor.remoteOnlyFree}
                      onClick={() => update({ remoteOnlyFree: !editor.remoteOnlyFree })}
                    >
                      仅免费 ({remoteFreeCount})
                    </button>
                  )}
                  <button
                    type="button"
                    className="dsh-btn-ghost"
                    onClick={() => {
                      const next = { ...editor.selectedRemote };
                      for (const m of filteredRemote) next[m.id] = true;
                      update({ selectedRemote: next });
                    }}
                  >
                    全选筛选（{filteredRemote.length}）
                  </button>
                  <button type="button" className="dsh-btn-ghost" onClick={() => update({ selectedRemote: {} })}>清空</button>
                  <button type="button" className="dsh-btn is-primary" disabled={!selectedRemoteCount} onClick={importSelectedRemote}>
                    导入已选（{selectedRemoteCount}）
                  </button>
                </div>
                <div className="dsh-remote-list">
                  {filteredRemote.slice(0, 80).map(m => {
                    const already = editor.models.some(x => x.id === m.id);
                    const checked = Boolean(editor.selectedRemote?.[m.id]);
                    return (
                      <label key={m.id} className={`dsh-remote-item${already ? ' is-added' : ''}`}>
                        <input
                          type="checkbox"
                          disabled={already}
                          checked={already || checked}
                          onChange={e => update({ selectedRemote: { ...editor.selectedRemote, [m.id]: e.target.checked } })}
                        />
                        <span className="dsh-remote-id" title={m.id}>{m.id}</span>
                        {m.contextWindow && <em className="dsh-tag">{fmtContextTag(m.contextWindow)}</em>}
                        {already && <em className="dsh-tag is-muted">已添加</em>}
                      </label>
                    );
                  })}
                  {filteredRemote.length > 80 && (
                    <p className="muted small-text dsh-remote-more">仅预览前 80 条，请输入关键词筛选或点「全选筛选」批量导入。</p>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="dsh-models-section">
            <div className="dsh-section-head">
              <strong>模型列表（{editor.models.length}）</strong>
              <div className="dsh-section-actions">
                {editor.models.length > 8 && (
                  <label className="dsh-mini-search">
                    <Search size={13} />
                    <input
                      type="text"
                      value={editor.modelSearch}
                      placeholder="搜索已添加模型…"
                      onChange={e => update({ modelSearch: e.target.value })}
                    />
                  </label>
                )}
                <button type="button" className="dsh-btn-ghost" onClick={() => update({ bulkOpen: !editor.bulkOpen })}>
                  {editor.bulkOpen ? '收起批量添加' : '批量粘贴 ID'}
                </button>
              </div>
            </div>
            {editor.models.length > 60 && (
              <div className="dsh-warn-tip">
                当前保留了 {editor.models.length} 个模型，列表过长会拖慢 DSH 配置加载和模型选择速度，建议仅保留常用模型。
              </div>
            )}

            {editor.bulkOpen ? (
              <div className="dsh-bulk-box">
                <textarea
                  rows={3}
                  value={editor.bulkText}
                  placeholder="每行或逗号分隔一个模型 ID，例如：\ndeepseek-chat\ndeepseek-reasoner"
                  onChange={e => update({ bulkText: e.target.value })}
                />
                <div className="dsh-bulk-actions">
                  <button type="button" className="dsh-btn is-primary" disabled={!editor.bulkText.trim()} onClick={addBulkModels}>批量加入</button>
                </div>
              </div>
            ) : (
              <div className="dsh-add-model-row">
                <input
                  type="text"
                  value={editor.newModelId}
                  placeholder="模型 ID（如 deepseek-chat）"
                  onChange={e => update({ newModelId: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addSingleModel(); } }}
                />
                <input
                  type="text"
                  value={editor.newModelName}
                  placeholder="显示名（可选）"
                  onChange={e => update({ newModelName: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addSingleModel(); } }}
                />
                <input
                  type="number"
                  className="dsh-cw-input"
                  min={1024}
                  value={editor.newModelCw}
                  placeholder="上下文"
                  onChange={e => update({ newModelCw: e.target.value })}
                />
                <label className="dsh-check-inline" title="声明支持图片输入">
                  <input type="checkbox" checked={editor.newModelImage} onChange={e => update({ newModelImage: e.target.checked })} />
                  图片
                </label>
                <button type="button" className="dsh-btn" disabled={!editor.newModelId.trim()} onClick={addSingleModel}>
                  <Plus size={14} />添加
                </button>
              </div>
            )}

            <div className="dsh-model-list">
              {visibleModels.length === 0 ? (
                <p className="muted small-text dsh-empty-models">暂无自定义模型，可点击上方「测试并拉取模型」或手动添加。</p>
              ) : visibleModels.map(m => {
                const isDef = editor.setAsDefault && editor.defaultModelId === m.id;
                return (
                  <div key={m.id} className="dsh-model-row">
                    <div className="dsh-model-info">
                      <strong title={m.id}>{m.name || m.id}</strong>
                      {m.name && m.name !== m.id && <span className="muted">{m.id}</span>}
                      {m.contextWindow && <em className="dsh-tag">{fmtContextTag(m.contextWindow)}</em>}
                      {Array.isArray(m.input) && m.input.includes('image') && <em className="dsh-tag">多模态</em>}
                    </div>
                    <div className="dsh-model-actions">
                      <button
                        type="button"
                        className={`dsh-icon-mini${isDef ? ' is-star' : ''}`}
                        title="设为默认模型"
                        onClick={() => update({ setAsDefault: true, defaultModelId: m.id })}
                      >
                        <Star size={13} fill={isDef ? 'currentColor' : 'none'} />
                      </button>
                      <button
                        type="button"
                        className="dsh-icon-mini is-danger"
                        title="移除模型"
                        onClick={() => {
                          const next = editor.models.filter(x => x.id !== m.id);
                          update({
                            models: next,
                            ...(editor.defaultModelId === m.id ? { defaultModelId: next[0]?.id || '' } : {}),
                          });
                        }}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
              {filteredModels.length > 24 && (
                <button type="button" className="dsh-show-all-btn" onClick={() => update({ showAllModels: !editor.showAllModels })}>
                  {editor.showAllModels ? '收起列表' : `展开全部 ${filteredModels.length} 个模型`}
                </button>
              )}
            </div>
          </div>

          <details className="dsh-advanced">
            <summary>高级选项（默认上下文 / 请求头 / 协议兼容）</summary>
            <div className="dsh-form-grid dsh-advanced-grid">
              <label className="dsh-field">
                <span>默认上下文窗口（tokens）</span>
                <input
                  type="number"
                  min={1024}
                  value={editor.defaultContextWindow}
                  placeholder="例如 128000"
                  onChange={e => update({ defaultContextWindow: e.target.value })}
                />
              </label>
              <label className="dsh-field">
                <span>默认最大输出（tokens）</span>
                <input
                  type="number"
                  min={1}
                  value={editor.defaultMaxTokens}
                  placeholder="例如 8192"
                  onChange={e => update({ defaultMaxTokens: e.target.value })}
                />
              </label>
              {editor.api === 'openai-completions' && (
                <div className="dsh-field is-full">
                  <span>OpenAI 兼容层参数</span>
                  <div className="dsh-compat-checks">
                    <label className="dsh-check-inline">
                      <input
                        type="checkbox"
                        checked={Boolean(editor.disableStore)}
                        onChange={e => update({ disableStore: e.target.checked })}
                      />
                      禁用 store 字段（兼容拒绝 unknown field &quot;store&quot; 的网关）
                    </label>
                    <label className="dsh-check-inline">
                      <input
                        type="checkbox"
                        checked={Boolean(editor.disableDeveloperRole)}
                        onChange={e => update({ disableDeveloperRole: e.target.checked })}
                      />
                      禁用 developer 角色（改用标准 system 角色）
                    </label>
                  </div>
                </div>
              )}
              <label className="dsh-field is-full">
                <span>自定义 HTTP Headers（每行一项：Header-Name: value）</span>
                <textarea
                  rows={2}
                  value={editor.headersText}
                  placeholder="HTTP-Referer: https://example.com"
                  onChange={e => update({ headersText: e.target.value })}
                />
              </label>
            </div>
          </details>

          {editor.formError && <div className="dsh-fetch-status is-err" role="alert">{editor.formError}</div>}

          <div className="dsh-modal-foot">
            <div className="dsh-foot-checks">
              <label className="dsh-check-inline">
                <input type="checkbox" checked={editor.syncWeb} onChange={e => update({ syncWeb: e.target.checked })} />
                同时同步到 DSH Web 配置
              </label>
              <label className="dsh-check-inline">
                <input
                  type="checkbox"
                  checked={editor.setAsDefault}
                  disabled={!editor.models.length}
                  onChange={e => update({ setAsDefault: e.target.checked, defaultModelId: editor.defaultModelId || editor.models[0]?.id || '' })}
                />
                设为默认供应商
              </label>
            </div>
            <div className="dsh-foot-buttons">
              <button type="button" className="dsh-btn" onClick={onClose}>取消</button>
              <button type="submit" className="dsh-btn is-primary" disabled={editor.saving || !editor.id.trim() || !editor.baseURL.trim()}>
                <Check size={14} />{editor.saving ? '保存中…' : '保存供应商'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    portalTarget(),
  );
}

export function DeepSeekProvidersPanel({ perform, onChanged, compact = false }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [deletingId, setDeletingId] = useState('');
  const [editor, setEditor] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);

  useEffect(() => {
    if (!confirmDelete) return undefined;
    const onKey = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setConfirmDelete(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [confirmDelete]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const snap = await api.deepseekProviders();
      setData(snap);
    } catch (err) {
      setError(err?.message || '无法读取 DeepSeek Harness 供应商配置');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const notifySaved = (snap, message) => {
    setData(snap);
    setEditor(null);
    onChanged?.(snap);
    if (perform && message) void perform(async () => {}, message);
  };

  async function handleSync() {
    setSyncing(true);
    try {
      const runSync = async () => {
        const snap = await api.deepseekSyncProviders();
        setData(snap);
        onChanged?.(snap);
        return snap;
      };
      if (perform) await perform(runSync, '已将 Web 供应商同步到 ACP 配置');
      else await runSync();
    } finally {
      setSyncing(false);
    }
  }

  async function handleSetDefault(provider, model) {
    const runSet = async () => {
      const snap = await api.deepseekSetDefaultModel({ provider, model, syncWeb: false });
      setData(snap);
      onChanged?.(snap);
      return snap;
    };
    if (perform) await perform(runSet, `已设为默认模型：${provider}/${model}`);
    else await runSet();
  }

  async function handleDelete(provider, removeCredential) {
    if (deletingId) return;
    setDeletingId(provider.id);
    const runDel = async () => {
      const snap = await api.deepseekDeleteProvider(provider.id, { removeCredential });
      setData(snap);
      setConfirmDelete(null);
      onChanged?.(snap);
      return snap;
    };
    try {
      if (perform) await perform(runDel, `已删除供应商 ${provider.displayName}`);
      else await runDel();
    } catch (err) {
      if (!perform) setError(err?.message || `删除供应商 ${provider.displayName} 失败`);
    } finally {
      setDeletingId('');
    }
  }

  const defLabel = data?.defaultModel?.provider && data?.defaultModel?.model
    ? `${data.defaultModel.provider} / ${data.defaultModel.model}`
    : '未设置';

  return (
    <div className={`dsh-providers-panel${compact ? ' is-compact' : ''}`}>
      <div className="dsh-panel-header">
        <div className="dsh-panel-meta">
          <div className="dsh-panel-title-row">
            <strong>DeepSeek Harness 供应商与模型</strong>
            {data?.defaultModel?.model && (
              <span className="dsh-default-pill" title="当前 ACP 默认路由">
                <Star size={11} />默认：{defLabel}
              </span>
            )}
          </div>
          <span className="muted small-text">
            配置目录：{data?.dshHome || '未检测到 DSH_HOME'} · 支持 OpenAI / Responses / Anthropic 兼容供应商
          </span>
        </div>
        <div className="dsh-panel-actions">
          <button type="button" className="dsh-btn" disabled={loading} onClick={load}>
            <RefreshCw size={13} className={loading ? 'spinning' : undefined} />刷新
          </button>
          <button
            type="button"
            className="dsh-btn is-primary"
            onClick={() => setEditor(createEmptyEditor())}
          >
            <Plus size={14} />新增供应商
          </button>
        </div>
      </div>

      {error && <div className="dsh-fetch-status is-err" role="alert">{error}</div>}

      {data?.unsyncedWebProviders?.length > 0 && (
        <div className="dsh-sync-banner" role="status">
          <AlertTriangle size={15} />
          <div className="dsh-sync-text">
            <strong>检测到 {data.unsyncedWebProviders.length} 个 Web 供应商尚未同步到 ACP：</strong>
            <span>{data.unsyncedWebProviders.map(p => p.displayName).join('、')}。同步后 TrioDock 即可直接调用它们的所有模型。</span>
          </div>
          <button type="button" className="dsh-btn is-primary" disabled={syncing} onClick={handleSync}>
            <Layers size={13} />{syncing ? '同步中…' : '一键同步到 ACP'}
          </button>
        </div>
      )}

      {data?.builtins?.length > 0 && (
        <div className="dsh-builtins-row">
          {data.builtins.map(b => (
            <div key={b.id} className={`dsh-builtin-pill${b.ready ? ' is-ready' : ''}${b.webOnly ? ' is-muted' : ''}`} title={b.note}>
              <span className="dsh-builtin-dot" aria-hidden="true" />
              <div className="dsh-builtin-info">
                <strong>{b.displayName}</strong>
                <small>{b.note}</small>
              </div>
              {b.ready && b.models?.length > 0 && (
                <button
                  type="button"
                  className="dsh-btn-ghost"
                  disabled={data.defaultModel?.provider === b.id && data.defaultModel?.model === b.models[0]}
                  onClick={() => handleSetDefault(b.id, b.models[0])}
                >
                  {data.defaultModel?.provider === b.id ? '当前默认' : '设为默认'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {loading && !data ? (
        <p className="muted small-text dsh-loading">正在读取 DeepSeek Harness 供应商配置…</p>
      ) : (
        <div className="dsh-provider-grid">
          {(data?.providers || []).length === 0 ? (
            <div className="dsh-empty-state">
              <Server size={20} />
              <div>
                <strong>尚未配置自定义供应商</strong>
                <p className="muted small-text">点击右上角「新增供应商」，支持 OpenAI、Anthropic、OpenRouter、硅基流动、本地 Ollama 或私有网关。</p>
              </div>
            </div>
          ) : data.providers.map(p => (
            <article key={p.id} className={`dsh-provider-card${p.isDefault ? ' is-default' : ''}`}>
              <div className="dsh-card-top">
                <div className="dsh-card-title">
                  <strong>{p.displayName}</strong>
                  <code className="dsh-code-id">{p.id}</code>
                  <span className="dsh-tag">{PROTOCOL_SHORT[p.api] || p.api}</span>
                  {p.synced ? (
                    <span className="dsh-tag is-ok"><CheckCircle2 size={11} />ACP 已生效</span>
                  ) : p.inAcp ? (
                    <span className="dsh-tag is-warn">ACP 与 Web 存在差异</span>
                  ) : (
                    <span className="dsh-tag is-warn">仅 Web（未同步 ACP）</span>
                  )}
                  {p.isDefault && <span className="dsh-tag is-accent"><Star size={11} />默认</span>}
                </div>
                <div className="dsh-card-actions">
                  {p.inAcp && p.models?.[0]?.id && !p.isDefault && (
                    <button
                      type="button"
                      className="dsh-btn-ghost"
                      title={`设为默认（${p.models[0].id}）`}
                      onClick={() => handleSetDefault(p.id, p.models[0].id)}
                    >
                      <Star size={13} />设为默认
                    </button>
                  )}
                  <button
                    type="button"
                    className="dsh-btn-ghost"
                    onClick={() => setEditor(createEditEditor(p, data.defaultModel))}
                  >
                    <Pencil size={13} />编辑
                  </button>
                  <button
                    type="button"
                    className="dsh-btn-ghost"
                    title="复制为新供应商"
                    onClick={() => setEditor({
                      ...createEditEditor(p, null),
                      isNew: true,
                      id: `${p.id}-copy`.slice(0, 60),
                      displayName: `${p.displayName || p.id} 副本`.slice(0, 80),
                      apiKeyEnv: suggestEnvRef(`${p.id}_copy`),
                      autoEnv: true,
                      hasExistingKey: false,
                      existingKeyPreview: '',
                      setAsDefault: false,
                    })}
                  >
                    <Copy size={13} />复制
                  </button>
                  <button
                    type="button"
                    className="dsh-btn-ghost is-danger"
                    title="删除供应商"
                    onClick={() => setConfirmDelete({ provider: p, removeCredential: false })}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              <div className="dsh-card-meta">
                <button
                  type="button"
                  className="dsh-url dsh-url-copy"
                  title={`点击复制接口地址：${p.baseURL}`}
                  onClick={() => {
                    if (perform) void perform(() => api.copy(p.baseURL), '已复制接口地址');
                    else void api.copy(p.baseURL).catch(() => {});
                  }}
                >
                  {p.baseURL}
                </button>
                <span className={`dsh-key-badge${p.hasApiKey ? ' is-ok' : ''}`}>
                  <KeyRound size={11} />
                  {p.hasApiKey
                    ? `${p.apiKeyEnv} (${p.apiKeyPreview})`
                    : p.apiKeyEnv ? `${p.apiKeyEnv} 未配置` : '无密钥'}
                </span>
                <span className="muted small-text">{p.models?.length || 0} 个模型</span>
              </div>

              {p.models?.length > 0 && (
                <div className="dsh-card-models">
                  {p.models.slice(0, 6).map(m => {
                    const isDefModel = data.defaultModel?.provider === p.id && data.defaultModel?.model === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={`dsh-model-chip${isDefModel ? ' is-default' : ''}`}
                        title={p.inAcp ? `点击将 ${p.id}/${m.id} 设为默认模型` : '请先同步到 ACP'}
                        disabled={!p.inAcp}
                        onClick={() => handleSetDefault(p.id, m.id)}
                      >
                        {isDefModel && <Star size={10} fill="currentColor" />}
                        <span>{m.name || m.id}</span>
                      </button>
                    );
                  })}
                  {p.models.length > 6 && (
                    <span className="dsh-model-more">+{p.models.length - 6}</span>
                  )}
                </div>
              )}

              {confirmDelete?.provider?.id === p.id && (
                <div className="dsh-delete-confirm">
                  <span>确定删除供应商「{p.displayName}」？</span>
                  {p.hasApiKey && p.apiKeyEnv && (
                    <label className="dsh-check-inline">
                      <input
                        type="checkbox"
                        checked={confirmDelete.removeCredential}
                        onChange={e => setConfirmDelete(prev => ({ ...prev, removeCredential: e.target.checked }))}
                      />
                      同时删除密钥 {p.apiKeyEnv}
                    </label>
                  )}
                  <div className="dsh-delete-btns">
                    <button type="button" className="dsh-btn" disabled={deletingId === p.id} onClick={() => setConfirmDelete(null)}>取消</button>
                    <button type="button" className="dsh-btn is-danger" disabled={deletingId === p.id} onClick={() => handleDelete(p, confirmDelete.removeCredential)}>
                      {deletingId === p.id ? '删除中…' : '确认删除'}
                    </button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {editor && (
        <ProviderEditorDialog
          editor={editor}
          setEditor={setEditor}
          presets={data?.presets}
          protocols={data?.protocols}
          onClose={() => setEditor(null)}
          onSaved={notifySaved}
        />
      )}
    </div>
  );
}

export function DeepSeekProvidersModal({ onClose, perform, onChanged }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="dsh-modal-backdrop is-outer" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dsh-modal is-wide" role="dialog" aria-modal="true" aria-label="DeepSeek Harness 供应商管理">
        <div className="dsh-modal-head">
          <div>
            <h3>DeepSeek Harness 供应商管理</h3>
            <p className="muted small-text">增改自定义供应商、拉取模型或一键同步 Web 配置至 ACP，保存后模型选择器自动刷新。</p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="dsh-modal-body">
          <DeepSeekProvidersPanel perform={perform} onChanged={onChanged} compact />
        </div>
      </div>
    </div>,
    portalTarget(),
  );
}
