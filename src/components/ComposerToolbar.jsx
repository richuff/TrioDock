import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowUp, Check, ChevronDown, Clipboard, Code2, ExternalLink,
  FilePlus2, FileText, Hand, Image as ImageIcon, Lock, Plus, RotateCcw, Search, ShieldAlert, ShieldCheck, Square, X,
} from 'lucide-react';
import { api } from '../client/api';
import { formatThroughput, formatTtft } from '../state/telemetry';
import { usePopoverPlacement } from './usePopoverPlacement';

const claudeEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const claudeFallbackModels = [
  { id: 'sonnet', label: 'Claude Sonnet', description: '日常开发与推理均衡之选', efforts: claudeEfforts, defaultEffort: 'high' },
  { id: 'opus', label: 'Claude Opus', description: '复杂架构与深度推理', efforts: claudeEfforts, defaultEffort: 'high' },
  { id: 'haiku', label: 'Claude Haiku', description: '快速响应与轻量任务', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'opusplan', label: 'Claude Opus Plan', description: '规划用 Opus，执行用 Sonnet', efforts: claudeEfforts, defaultEffort: 'high' },
];
const effortLabels = { minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
const effortDescriptions = {
  minimal: '最简思考，速度最快',
  low: '快速响应，适合轻量任务',
  medium: '平衡响应速度与推理深度',
  high: '深入分析复杂问题',
  xhigh: '更充分的多步推理',
  max: '最大推理投入',
};
const permissionModes = [
  { id: 'read-only', title: '只读', description: '仅读取和分析文件，不修改代码或执行写入操作。', icon: Lock },
  { id: 'request-review', title: '请求批准', description: '需要扩大文件或网络访问时，由你批准。', icon: Hand },
  { id: 'auto', title: '帮我批准', description: '由执行器判断风险，需要时再请求批准。', icon: ShieldCheck },
  { id: 'full-access', title: '完全访问权限', description: '允许在沙箱外运行命令，仍受执行器规则约束。', icon: ShieldAlert },
];

function formatModelDescription(model) {
  if (model?.description && model?.isDefault) return `${model.description} · 本机默认`;
  if (model?.description) return model.description;
  if (model?.isDefault) return '本机默认';
  return undefined;
}

function ModelMenu({
  id, name, agent, models, usingFallback, modelId, loading, error, ready, handoff,
  retry, choose,
}) {
  const menu = useRef(null);
  const [filter, setFilter] = useState('');
  const defaultModel = models?.find(model => model.isDefault);
  const missingModel = Boolean(modelId && !models?.some(model =>
    model.id === modelId || (model.variantIds && Object.values(model.variantIds).includes(modelId))));
  const showSearch = Boolean(models && models.length > 8 && !handoff);
  const filteredModels = useMemo(() => {
    if (!models) return null;
    const term = filter.trim().toLowerCase();
    if (!term) return models;
    return models.filter(model =>
      (model.label || '').toLowerCase().includes(term)
      || (model.id || '').toLowerCase().includes(term)
      || (model.description || '').toLowerCase().includes(term));
  }, [models, filter]);

  useEffect(() => {
    const current = menu.current;
    if (!current) return;
    const target = current.querySelector('input.model-search-input')
      || current.querySelector('[aria-checked="true"]')
      || current;
    target.focus({ preventScroll: true });
  }, []);

  const { style: popStyle, placement } = usePopoverPlacement(null, menu, { align: 'right', maxHeightCap: 380, maxWidthCap: 340 });

  function navigate(event) {
    if (event.target?.closest?.('input')) return;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const items = [...menu.current.querySelectorAll('.model-option:not(:disabled)')];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : index === -1 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
      : (index + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length;
    items[next].focus();
  }

  function option(value, label, description) {
    const checked = value === modelId;
    return <button key={value || '__default__'} type="button" className="model-option" role="menuitemradio" aria-checked={checked} tabIndex={-1}
      onClick={() => choose(value)}>
      <span>{label}{description && <small>{description}</small>}</span>
      {checked && <Check size={17} aria-hidden="true" />}
    </button>;
  }

  const defaultDescription = defaultModel
    ? `当前本机默认: ${defaultModel.label || defaultModel.id}`
    : agent === 'claude' ? '使用本机 Claude Code 默认模型'
    : agent === 'opencode' ? '使用本机 OpenCode 默认模型'
    : agent === 'codebuddy' ? '使用本机 CodeBuddy 默认模型'
    : '由执行器选择';

  return <div id={id} ref={menu} className={`composer-popover model-menu engine-${agent}`} role="menu" aria-label={name + ' 模型'}
    data-placement={placement} style={popStyle || undefined}
    tabIndex={-1} onKeyDown={navigate}>
    <div className="model-menu-heading" role="presentation">
      <span>选择模型</span>
      {!handoff && (
        <button
          type="button"
          className="model-menu-refresh"
          role="menuitem"
          tabIndex={-1}
          aria-label="刷新模型列表"
          title={ready ? '刷新模型列表' : '连接执行器后可刷新模型列表'}
          disabled={loading || !ready}
          onClick={retry}
        >
          <RotateCcw size={13} className={loading ? 'spinning' : undefined} aria-hidden="true" />
        </button>
      )}
    </div>
    {showSearch && (
      <label className="model-search-box" role="presentation">
        <Search size={13} aria-hidden="true" />
        <input
          type="text"
          className="model-search-input"
          value={filter}
          placeholder={`搜索 ${models.length} 个模型…`}
          aria-label="筛选模型"
          onChange={event => setFilter(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              if (filteredModels?.[0]) choose(filteredModels[0].id);
            } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.nativeEvent.isComposing) {
              const items = [...(menu.current?.querySelectorAll('.model-option:not(:disabled)') || [])];
              if (items.length) {
                event.preventDefault();
                items[event.key === 'ArrowDown' ? 0 : items.length - 1].focus();
              }
            }
          }}
        />
      </label>
    )}
    {!handoff && <div className="model-menu-list" role="presentation">
      {!filter.trim() && option('', '默认', defaultDescription)}
      {!filter.trim() && missingModel && option(modelId, modelId, '自定义模型')}
      {filteredModels?.map(model => option(model.id, model.label || model.id, formatModelDescription(model)))}
      {filteredModels && !filteredModels.length && <p className="model-empty-search">没有匹配的模型</p>}
    </div>}
    {handoff && <p role="status">接力任务使用目标执行器的默认模型。</p>}
    {!handoff && !error && ready && (!models || (usingFallback && loading)) && (
      <p role="status" aria-live="polite">正在读取本机模型…</p>
    )}
    {error && !handoff && <><p role="status" aria-live="polite" title={error}>
      {models && !usingFallback
        ? '暂时无法更新，正在使用上次读取的模型。'
        : (usingFallback ? '暂时无法读取本机模型，当前显示预设别名。' : error)}
    </p>
      {!loading && <button type="button" role="menuitem" tabIndex={-1} onClick={retry}>重试</button>}</>}
    {!handoff && !ready && (!models || usingFallback) && <p role="status">连接执行器后可读取模型。</p>}
  </div>;
}

function EffortMenu({ id, agent, efforts, viewEffort, defaultEffort, choose }) {
  const menu = useRef(null);
  const { style: popStyle, placement } = usePopoverPlacement(null, menu, { align: 'right', maxHeightCap: 320, maxWidthCap: 250 });
  const activeExplicit = efforts.includes(viewEffort) ? viewEffort : '';
  const defaultLabel = defaultEffort ? (effortLabels[defaultEffort] || defaultEffort) : '';

  useEffect(() => {
    const current = menu.current;
    if (!current) return;
    const target = current.querySelector('[aria-checked="true"]') || current;
    target.focus({ preventScroll: true });
  }, []);

  function navigate(event) {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const items = [...menu.current.querySelectorAll('button:not(:disabled)')];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : index === -1 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
      : (index + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length;
    items[next].focus();
  }

  function option(value, label, description) {
    const checked = value === activeExplicit;
    return (
      <button
        key={value || '__default__'}
        type="button"
        className="model-option effort-option"
        role="menuitemradio"
        aria-checked={checked}
        tabIndex={-1}
        onClick={() => choose(value)}
      >
        <span>{label}{description && <small>{description}</small>}</span>
        {checked && <Check size={16} aria-hidden="true" />}
      </button>
    );
  }

  return (
    <div id={id} ref={menu} className={`composer-popover effort-menu engine-${agent}`} role="menu" aria-label="推理档位"
      data-placement={placement} style={popStyle || undefined}
      tabIndex={-1} onKeyDown={navigate}>
      <div className="model-menu-heading" role="presentation">
        <span>推理档位</span>
      </div>
      <div className="effort-menu-list" role="presentation">
        {option('', defaultLabel ? `默认 (${defaultLabel})` : '默认', '跟随当前模型推荐')}
        {efforts.map(level => option(level, effortLabels[level] || level, effortDescriptions[level]))}
      </div>
    </div>
  );
}

function PermissionMenu({ id, handoff, handoffWrite, mode, agent, view, antigravityReady, change, savePermission, onClose }) {
  const menu = useRef(null);
  const { style: popStyle, placement } = usePopoverPlacement(null, menu, { align: 'left', maxHeightCap: 340, maxWidthCap: 345 });
  return (
    <div id={id} ref={menu} className="composer-popover permission-menu" role="group" aria-label="执行权限选项"
      data-placement={placement} style={popStyle || undefined}>
      {handoff
        ? <p>{handoffWrite ? '接力任务已开启隔离写入权限。' : '接力任务当前采用只读权限。'}</p>
        : <>
          <div className="permission-menu-heading">如何批准执行操作？</div>
          {permissionModes.map(({ id: modeId, title, description, icon: Icon }) =>
            <button key={modeId} type="button" aria-label={title} aria-pressed={mode === modeId} data-permission={modeId} className="permission-option"
              onClick={() => {
                const next = modeId === 'read-only'
                  ? { write: false, review: 'request-review' }
                  : { write: true, review: modeId };
                change(next);
                savePermission?.(next);
                onClose();
              }}>
              <Icon size={18} aria-hidden="true" />
              <span className="permission-description"><strong>{title}</strong><small>{description}</small></span>
              {mode === modeId && <Check className="permission-selected" size={16} aria-hidden="true" />}
            </button>)}
          {agent === 'codex' && <label><input type="checkbox" disabled={!view.write || (!antigravityReady && !view.followUp)} checked={Boolean(view.write && view.followUp)} onChange={event => {
            const next = { followUp: event.target.checked };
            change(next);
            savePermission?.(next);
          }} />完成后交给 Antigravity 复核</label>}
        </>}
    </div>
  );
}

export function ComposerAttachments({ attachments = [], change, saving = false, disabled = false }) {
  if (!attachments.length) return null;
  return <div className="composer-attachments">
    {attachments.map((item, index) => {
      const ext = String(item.name || '').split('.').at(-1)?.toLowerCase() || '';
      const isImg = item.kind === 'image' || ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'].includes(ext);
      const isCode = ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'json', 'css', 'scss', 'html', 'htm', 'vue', 'java', 'c', 'cpp', 'sh', 'ps1', 'sql', 'yaml', 'yml', 'toml'].includes(ext);
      const rawSize = item.kind === 'image' ? Number(item.size || 0) : String(item.text || '').length;
      const sizeLabel = item.kind === 'image'
        ? (rawSize >= 1024 * 1024 ? `${(rawSize / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(rawSize / 1024))} KB`)
        : (rawSize >= 1024 ? `${(rawSize / 1024).toFixed(1)} KB` : `${rawSize} 字`);
      return (
        <span className={`attachment-chip${isImg ? ' is-image' : ''}`} key={`${item.name}:${index}`}>
          <button
            type="button"
            className="attachment-chip-open"
            title={`在侧边栏预览：${item.name}`}
            onClick={() => window.dispatchEvent(new CustomEvent('triodock:open-preview', {
              detail: item.kind === 'image'
                ? { path: item.path || item.name, dataUrl: item.dataUrl || '', virtual: !item.path || Boolean(item.dataUrl) }
                : { path: item.name, content: item.text || '', virtual: true },
            }))}
          >
            {isImg && item.dataUrl
              ? <img src={item.dataUrl} alt="" className="attachment-thumb" />
              : isImg ? <ImageIcon size={15} aria-hidden="true" />
                : isCode ? <Code2 size={14} aria-hidden="true" />
                  : <FileText size={14} aria-hidden="true" />}
            <span className="attachment-meta">
              <span className="attachment-name">{item.name}</span>
              <small className="attachment-size">{sizeLabel}</small>
            </span>
          </button>
          <button
            type="button"
            className="attachment-chip-remove"
            aria-label={'移除 ' + item.name}
            disabled={saving || disabled}
            onClick={() => change({ attachments: attachments.filter((_, position) => position !== index) })}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </span>
      );
    })}
  </div>;
}

export function ComposerToolbar({
  agent, name, view, change, saveModel, savePermission, handoff, handoffWrite = false, workspace,
  antigravityReady, ready, executor, catalog, saving, canSend, perform,
  desktopTransfer, desktopAutoSend, running = false, stopping = false, onStop, telemetry, onOpenContext, draftBudget,
}) {
  const [open, setOpen] = useState('');
  const [attaching, setAttaching] = useState(false);
  const toolbar = useRef(null);
  const opener = useRef(null);
  const modelButton = useRef(null);
  const attachMenuId = useId();
  const permissionMenuId = useId();
  const modelMenuId = useId();
  const effortPanelId = useId();
  const attachments = view.attachments || [];

  const rawCatalogModels = Array.isArray(catalog?.models) && catalog.models.length > 0 ? catalog.models : null;
  const usingFallback = agent === 'claude' && !rawCatalogModels;
  const models = agent === 'claude'
    ? (rawCatalogModels || claudeFallbackModels)
    : catalog?.models;

  useEffect(() => {
    if (!open) return;
    const outside = event => { if (!toolbar.current?.contains(event.target)) setOpen(''); };
    const escape = event => {
      if (event.key === 'Escape') {
        setOpen('');
        opener.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const loadModels = useCallback((force = false) => {
    if (!ready || !executor) return;
    const fetchModels = {
      claude: api.claudeModels,
      codex: api.codexModels,
      antigravity: api.antigravityModels,
      opencode: api.opencodeModels,
      codebuddy: api.codebuddyModels,
    }[agent];
    if (typeof fetchModels !== 'function') return;
    void fetchModels(force).catch(() => {}); // The shared catalog publishes the error and last good list.
  }, [agent, executor, ready]);

  const hasCachedModels = Boolean(rawCatalogModels?.length);
  useEffect(() => {
    // Only auto-fetch once if no cached model list exists yet; users can click Refresh anytime.
    if (!hasCachedModels) loadModels();
  }, [hasCachedModels, loadModels]);

  function toggle(panel, event) {
    opener.current = event.currentTarget;
    setOpen(open === panel ? '' : panel);
  }

  async function attach(getItems) {
    setAttaching(true);
    setOpen('');
    try {
      await perform(async () => {
        const picked = await getItems();
        const combined = [...attachments, ...(Array.isArray(picked) ? picked.filter(Boolean) : [])];
        if (combined.length > 8) throw new Error('一条消息最多添加 8 个附件');
        const textLen = combined.reduce((count, item) => count + (item.kind === 'image' ? 0 : String(item.text || '').length), 0);
        if (textLen > 11000) throw new Error('附件文本过长，请缩短内容或分条发送');
        change({ attachments: combined });
      });
    } finally { setAttaching(false); }
  }

  const mode = view.write ? view.review || 'request-review' : 'read-only';
  const activePermission = !handoff && permissionModes.find(option => option.id === mode);
  const permission = handoff ? (handoffWrite ? '接力 · 隔离写' : '接力 · 只读') : activePermission?.title || '只读';
  const PermissionIcon = handoff ? (handoffWrite ? ShieldCheck : Lock) : (activePermission?.icon || Lock);

  const currentModelId = view.modelId || '';
  const defaultModel = models?.find(model => model.isDefault);
  const directMatch = currentModelId ? models?.find(model => model.id === currentModelId) : defaultModel;
  const variantMatch = !directMatch && currentModelId
    ? models?.find(model => model.variantIds && Object.values(model.variantIds).includes(currentModelId))
    : null;
  const selected = directMatch || variantMatch;
  const matchedVariantEffort = variantMatch
    ? Object.entries(variantMatch.variantIds).find(([, vid]) => vid === currentModelId)?.[0]
    : '';
  const efforts = Array.isArray(selected?.efforts) ? selected.efforts : [];
  const rawEffort = view.effort || matchedVariantEffort;
  const requestedEffort = efforts.includes(rawEffort) ? rawEffort : selected?.defaultEffort;
  const effort = efforts.includes(requestedEffort) ? requestedEffort : '';
  const shownEffort = effort || efforts[0];
  const activeEffort = effort || (efforts.length === 1 ? shownEffort : '');
  const effortLabel = effortLabels[activeEffort] || activeEffort || '默认';
  const modelLabel = handoff
    ? '目标默认模型'
    : selected
      ? (selected.label || selected.id)
      : (currentModelId || '默认模型');
  const modelTitle = handoff
    ? modelLabel
    : !currentModelId && defaultModel
      ? `当前本机默认: ${defaultModel.label || defaultModel.id}`
      : modelLabel;
  const knowledgeAvailable = agent === 'claude' && Boolean(workspace?.knowledge?.length) && !handoff && !desktopTransfer;
  const sendLabel = desktopAutoSend ? '发送到 Claude Desktop' : desktopTransfer ? '在 Claude Desktop 打开草稿' : '发送';

  return <>
    <div className={`agent-composer-footer composer-toolbar engine-${agent}`} data-engine={agent} ref={toolbar}>
      <div className="composer-control">
        <button className="composer-icon" type="button" aria-label="添加附件" title="添加附件"
          aria-expanded={open === 'attach'} aria-controls={open === 'attach' ? attachMenuId : undefined}
          disabled={saving || attaching} onClick={event => toggle('attach', event)}><Plus size={20} /></button>
        {open === 'attach' && <div id={attachMenuId} className="composer-popover" role="group" aria-label="附件操作">
          <button type="button" onClick={() => attach(api.pickAttachments)}><FilePlus2 size={16} />添加文件 / 图片</button>
          <button type="button" onClick={() => attach(async () => [await api.pasteAttachment()])}><Clipboard size={16} />粘贴剪贴板文本</button>
          {knowledgeAvailable && <label><input type="checkbox" checked={!!view.useKnowledge} onChange={event => {
            const next = { useKnowledge: event.target.checked };
            change(next);
            savePermission?.(next);
          }} />引用项目知识</label>}
        </div>}
      </div>
      {!desktopTransfer && <><div className="composer-control">
        <button className="composer-trigger permission-trigger" type="button" aria-label="执行权限"
          aria-expanded={open === 'permissions'} aria-controls={open === 'permissions' ? permissionMenuId : undefined}
          data-permission={handoff ? (handoffWrite ? 'workspace-write' : 'read-only') : mode} onClick={event => toggle('permissions', event)}>
          <PermissionIcon size={16} aria-hidden="true" /><span>{permission}</span><ChevronDown size={13} aria-hidden="true" />
        </button>
        {open === 'permissions' && (
          <PermissionMenu
            id={permissionMenuId}
            handoff={handoff}
            handoffWrite={handoffWrite}
            mode={mode}
            agent={agent}
            view={view}
            antigravityReady={antigravityReady}
            change={change}
            savePermission={savePermission}
            onClose={() => { setOpen(''); opener.current?.focus(); }}
          />
        )}
      </div>
      {!desktopTransfer && telemetry?.hasAny && (() => {
        const ttftText = formatTtft(telemetry.ttftMs);
        const tpsText = formatThroughput(telemetry.throughputTps, telemetry.throughputEstimated);
        const cacheText = telemetry.cacheReadPct !== null ? `${telemetry.cacheReadPct}%` : '';
        if (!ttftText && !tpsText && !cacheText) return null;
        const fmtCount = n => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
        const tips = [];
        if (ttftText) tips.push(`首字延迟：${ttftText}${telemetry.ttftLive ? '（等待首字中）' : ''}`);
        if (tpsText) tips.push(`生成吞吐：${tpsText}${telemetry.throughputEstimated ? '（估算）' : '（实测）'}`);
        if (cacheText) {
          const detail = telemetry.totalPromptInput > 0
            ? `（${fmtCount(telemetry.totalCacheRead)} / ${fmtCount(telemetry.totalPromptInput)} tokens）`
            : '';
          tips.push(`累计缓存读：${cacheText}${detail}`);
        }
        return (
          <button
            type="button"
            className="composer-telemetry"
            role="status"
            aria-live="off"
            title={`${tips.join(' · ')}（点击查看实时上下文详情）`}
            onClick={() => onOpenContext?.()}
            style={{ background: 'transparent', border: 0, padding: 0, cursor: onOpenContext ? 'pointer' : 'default' }}
          >
            {ttftText && (
              <span className={`composer-tel-item is-ttft${telemetry.ttftLive ? ' is-live' : ''}`}>
                <span className="composer-tel-label">首字</span>
                <strong className="composer-tel-val">{ttftText}</strong>
              </span>
            )}
            {tpsText && (
              <span className="composer-tel-item is-tps">
                <span className="composer-tel-label">吞吐</span>
                <strong className="composer-tel-val">{tpsText}</strong>
              </span>
            )}
            {cacheText && (
              <span className="composer-tel-item is-cache">
                <span className="composer-tel-label">累计缓存读</span>
                <strong className="composer-tel-val">{cacheText}</strong>
              </span>
            )}
          </button>
        );
      })()}
      <div className="composer-control composer-model">
        <div className="model-trigger-group">
          <button ref={modelButton} className="composer-trigger model-trigger" type="button" aria-label="选择模型" title={modelTitle}
            aria-haspopup="menu" aria-expanded={open === 'model'} aria-controls={open === 'model' ? modelMenuId : undefined}
            onClick={event => {
              if (open !== 'model' && !handoff && !hasCachedModels) loadModels();
              toggle('model', event);
            }}>
            <span>{modelLabel}</span><ChevronDown size={13} aria-hidden="true" />
          </button>
          {!handoff && efforts.length > 0 && <button className="composer-trigger effort-trigger" type="button" aria-label="调整推理档位"
            title="调整推理档位" aria-haspopup="menu" aria-expanded={open === 'effort'} aria-controls={open === 'effort' ? effortPanelId : undefined}
            onClick={event => toggle('effort', event)}>
            <span>{effortLabel}</span><ChevronDown size={12} aria-hidden="true" />
          </button>}
        </div>
        {open === 'model' && <ModelMenu
          id={modelMenuId}
          name={name}
          agent={agent}
          models={models}
          usingFallback={usingFallback}
          ready={ready}
          handoff={handoff}
          modelId={currentModelId}
          loading={Boolean(catalog?.loading)}
          error={catalog?.error}
          retry={() => loadModels(true)}
          choose={modelId => {
            saveModel?.(modelId === currentModelId ? { modelId } : { modelId, effort: '' });
            setOpen('');
            modelButton.current?.focus();
          }}
        />}
        {open === 'effort' && !handoff && efforts.length > 0 && (
          <EffortMenu
            id={effortPanelId}
            agent={agent}
            efforts={efforts}
            viewEffort={rawEffort}
            defaultEffort={selected?.defaultEffort}
            choose={nextEffort => {
              saveModel?.({ effort: nextEffort });
              setOpen('');
              opener.current?.focus();
            }}
          />
        )}
      </div></>}
      {draftBudget && (draftBudget.chars >= 120 || draftBudget.attachmentChars > 0) && (() => {
        const ratio = draftBudget.limit > 0 ? draftBudget.chars / draftBudget.limit : 0;
        const tone = ratio >= 0.95 ? ' is-danger' : ratio >= 0.8 ? ' is-warn' : '';
        const fmtK = n => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
        const label = ratio >= 0.75
          ? `~${fmtK(draftBudget.tokens)} tok · ${fmtK(draftBudget.chars)}/${fmtK(draftBudget.limit)}`
          : `~${fmtK(draftBudget.tokens)} tok`;
        const tip = [
          `草稿估算约 ${draftBudget.tokens.toLocaleString('zh-CN')} tokens`,
          `正文 ${draftBudget.promptChars.toLocaleString('zh-CN')} 字`,
          draftBudget.attachmentChars > 0 ? `附件 ${draftBudget.attachmentChars.toLocaleString('zh-CN')} 字` : '',
          `上限 ${draftBudget.limit.toLocaleString('zh-CN')} 字`,
        ].filter(Boolean).join(' · ');
        return (
          <span className={`composer-draft-budget${tone}`} title={tip} aria-label={tip}>
            {label}
          </span>
        );
      })()}
      {(running || stopping) && !desktopTransfer ? (
        <button
          className={'composer-send stopping' + (stopping ? ' is-busy' : '')}
          type="button"
          aria-label={stopping ? '正在停止' : '停止生成'}
          title={stopping ? '正在停止…' : '停止生成 · Esc'}
          disabled={stopping || !onStop}
          onClick={onStop}
        >
          <Square size={14} fill="currentColor" aria-hidden="true" />
        </button>
      ) : (
        <button className={desktopTransfer ? 'composer-send desktop-transfer' : 'composer-send'} type="submit"
          aria-label={saving ? '正在处理' : sendLabel} title={sendLabel + ' · Enter 发送 / Alt+Enter 换行'} disabled={!canSend || saving || attaching}>
          {desktopTransfer ? <><ExternalLink size={15} />{desktopAutoSend ? '发送到桌面端' : '打开草稿'}</> : <ArrowUp size={18} />}
        </button>
      )}
    </div>
  </>;
}
