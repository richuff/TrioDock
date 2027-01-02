import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, Clipboard, Code2, ExternalLink,
  FilePlus2, FileText, Hand, Image as ImageIcon, Infinity as InfinityIcon, Lock, Plus, RotateCcw, Search, ShieldAlert, ShieldCheck, SlidersHorizontal, Square, X, Zap,
} from 'lucide-react';
import { api } from '../client/api';
import { formatThroughput, formatTtft } from '../state/telemetry';
import { mergeAttachments, normalizeAttachmentBatch } from '../state/attachments';
import { toast as ruiToast } from '../vendor/richuff-ui/react/index.js';
import { isTouchViewport, usePopoverPlacement } from './usePopoverPlacement';

const claudeEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const claudeFallbackModels = [
  { id: 'sonnet', label: 'Claude Sonnet', description: '日常开发与推理均衡之选', efforts: claudeEfforts, defaultEffort: 'high' },
  { id: 'opus', label: 'Claude Opus', description: '复杂架构与深度推理', efforts: claudeEfforts, defaultEffort: 'high' },
  { id: 'haiku', label: 'Claude Haiku', description: '快速响应与轻量任务', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'opusplan', label: 'Claude Opus Plan', description: '规划用 Opus，执行用 Sonnet', efforts: claudeEfforts, defaultEffort: 'high' },
];
const effortLabels = { off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: '极高', persistent: '持久' };
const effortDescriptions = {
  off: '关闭深度思考，直接作答',
  minimal: '最简思考，速度最快',
  low: '快速响应，适合轻量任务',
  medium: '平衡响应速度与推理深度',
  high: '深入分析复杂问题',
  xhigh: '更充分的多步推理',
  max: '最大推理投入',
  ultra: '超长深度推理投入',
  persistent: '持续深入思考直至收敛',
};
const permissionModes = [
  { id: 'read-only', title: '只读', description: '仅读取和分析文件，不修改代码或执行写入操作。', icon: Lock },
  { id: 'request-review', title: '请求批准', description: '需要扩大文件或网络访问时，由你批准。', icon: Hand },
  { id: 'auto', title: '帮我批准', description: '由执行器判断风险，需要时再请求批准。', icon: ShieldCheck },
  { id: 'full-access', title: '完全访问权限', description: '允许在沙箱外运行命令，仍受执行器规则约束。', icon: ShieldAlert },
];

const BUILTIN_PROVIDER_LABELS = {
  'deepseek-account': 'DeepSeek Account',
  'deepseek-official': 'DeepSeek Official',
};
const PROVIDER_COLORS = {
  'deepseek-account': '#4f46e5',
  'deepseek-official': '#2563eb',
  yc: '#0d9488',
  va: '#d97706',
};
const PROVIDER_PALETTE = ['#0d9488', '#d97706', '#7c3aed', '#db2777', '#059669', '#0284c7', '#ea580c', '#475569'];

function providerAccentColor(providerId) {
  const key = String(providerId || '').toLowerCase();
  if (PROVIDER_COLORS[key]) return PROVIDER_COLORS[key];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  return PROVIDER_PALETTE[Math.abs(hash) % PROVIDER_PALETTE.length];
}

function resolveModelProviderMeta(model, agent) {
  if (model?.providerId) {
    return {
      providerId: model.providerId,
      providerLabel: model.providerLabel || BUILTIN_PROVIDER_LABELS[model.providerId] || model.providerId,
      providerSynced: model.providerSynced !== false,
      providerKind: model.providerKind || (model.providerId.startsWith('deepseek-') ? 'builtin' : 'custom'),
    };
  }
  if (agent === 'deepseek' && typeof model?.id === 'string' && model.id.includes('/')) {
    const pid = model.id.slice(0, model.id.indexOf('/'));
    const desc = String(model.description || '');
    const unsynced = /未同步/.test(desc);
    const descHead = desc.split('·')[0]?.replace(/（内置.*?）/g, '').trim();
    return {
      providerId: pid,
      providerLabel: BUILTIN_PROVIDER_LABELS[pid] || (descHead && !/^[\d.]+[KM]$/i.test(descHead) ? descHead : pid),
      providerSynced: !unsynced,
      providerKind: pid.startsWith('deepseek-') ? 'builtin' : 'custom',
    };
  }
  return null;
}

function formatModelDescription(model) {
  if (model?.description && model?.isDefault) return `${model.description} · 本机默认`;
  if (model?.description) return model.description;
  if (model?.isDefault) return '本机默认';
  return undefined;
}

const FREE_MODEL_RE = /(?:^|[:\-_/])free(?:$|[:\-_/])/i;
function isFreeModel(model) {
  return FREE_MODEL_RE.test(String(model?.id || '')) || FREE_MODEL_RE.test(String(model?.label || ''));
}

function ModelMenu({
  id, name, agent, models, usingFallback, modelId, loading, error, ready, handoff,
  retry, choose, onManageProviders, activeProviderName,
  efforts = [], activeEffort = '', defaultEffort = '', effortLabel = '', onChooseEffort,
}) {
  const menu = useRef(null);
  const effortEntryRef = useRef(null);
  const effortStepChangedRef = useRef(false);
  const [filter, setFilter] = useState('');
  const [activeProvider, setActiveProvider] = useState('all');
  const [onlyFree, setOnlyFree] = useState(false);
  const [showEffortStep, setShowEffortStep] = useState(false);
  const defaultModel = models?.find(model => model.isDefault);
  const missingModel = Boolean(modelId && !models?.some(model =>
    model.id === modelId || (model.variantIds && Object.values(model.variantIds).includes(modelId))));
  const showSearch = Boolean(models && models.length > 8 && !handoff);
  const freeCount = useMemo(() => (models || []).filter(isFreeModel).length, [models]);

  const providerGroups = useMemo(() => {
    if (!models?.length) return [];
    const map = new Map();
    for (const model of models) {
      const meta = resolveModelProviderMeta(model, agent);
      if (!meta) return [];
      let group = map.get(meta.providerId);
      if (!group) {
        group = {
          id: meta.providerId,
          label: meta.providerLabel,
          synced: meta.providerSynced,
          kind: meta.providerKind,
          color: providerAccentColor(meta.providerId),
          count: 0,
        };
        map.set(meta.providerId, group);
      }
      group.count += 1;
      if (!meta.providerSynced) group.synced = false;
    }
    return map.size >= 2 ? [...map.values()] : [];
  }, [models, agent]);

  const useGrouping = providerGroups.length >= 2 && !handoff;

  useEffect(() => {
    if (activeProvider !== 'all' && !providerGroups.some(g => g.id === activeProvider)) {
      setActiveProvider('all');
    }
  }, [activeProvider, providerGroups]);

  const filteredModels = useMemo(() => {
    if (!models) return null;
    const term = filter.trim().toLowerCase();
    return models.filter(model => {
      if (onlyFree && !isFreeModel(model)) return false;
      if (useGrouping && activeProvider !== 'all') {
        const meta = resolveModelProviderMeta(model, agent);
        if (meta?.providerId !== activeProvider) return false;
      }
      if (!term) return true;
      const meta = resolveModelProviderMeta(model, agent);
      return (model.label || '').toLowerCase().includes(term)
        || (model.id || '').toLowerCase().includes(term)
        || (model.description || '').toLowerCase().includes(term)
        || (meta?.providerLabel || '').toLowerCase().includes(term)
        || (meta?.providerId || '').toLowerCase().includes(term);
    });
  }, [models, filter, useGrouping, activeProvider, onlyFree, agent]);

  const groupedSections = useMemo(() => {
    if (!useGrouping || !filteredModels) return null;
    const map = new Map();
    for (const model of filteredModels) {
      const meta = resolveModelProviderMeta(model, agent);
      const gid = meta?.providerId || 'other';
      let section = map.get(gid);
      if (!section) {
        section = {
          id: gid,
          label: meta?.providerLabel || gid,
          synced: meta ? meta.providerSynced : true,
          kind: meta?.providerKind || 'custom',
          color: providerAccentColor(gid),
          models: [],
        };
        map.set(gid, section);
      }
      section.models.push(model);
    }
    return [...map.values()];
  }, [useGrouping, filteredModels, agent]);

  useEffect(() => {
    const current = menu.current;
    if (!current) return;
    // Avoid auto-focusing search input on touch/mobile viewports so the soft keyboard doesn't cover the menu.
    const target = (!isTouchViewport() && current.querySelector('input.model-search-input'))
      || current.querySelector('[aria-checked="true"]')
      || current;
    target.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (showEffortStep && efforts.length === 0) setShowEffortStep(false);
  }, [showEffortStep, efforts.length]);

  useEffect(() => {
    setShowEffortStep(false);
  }, [modelId]);

  useEffect(() => {
    if (!effortStepChangedRef.current) return;
    effortStepChangedRef.current = false;
    const current = menu.current;
    if (!current) return;
    if (showEffortStep) {
      const target = current.querySelector('.model-menu-effort-list [aria-checked="true"]')
        || current.querySelector('.model-menu-effort-list .model-option')
        || current;
      target.focus?.({ preventScroll: true });
    } else {
      effortEntryRef.current?.focus?.({ preventScroll: true });
    }
  }, [showEffortStep]);

  const { style: popStyle, placement } = usePopoverPlacement(null, menu, {
    align: 'right',
    maxHeightCap: 430,
    maxWidthCap: useGrouping ? 376 : 340,
  });

  function navigate(event) {
    const inInput = Boolean(event.target?.closest?.('input'));
    if (inInput && !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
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

  function option(value, label, description, provColor = null, provTag = null) {
    const checked = value === modelId;
    return <button
      key={value || '__default__'}
      type="button"
      className={`model-option${provColor ? ' is-grouped' : ''}`}
      style={provColor ? { '--prov-color': provColor } : undefined}
      role="menuitemradio"
      aria-checked={checked}
      tabIndex={-1}
      onClick={() => choose(value)}
    >
      <span className="model-option-main">
        <span className="model-option-title">
          {label}
          {provTag && <em className="model-option-prov-tag">{provTag}</em>}
        </span>
        {description && <small>{description}</small>}
      </span>
      {checked && <Check size={17} aria-hidden="true" />}
    </button>;
  }

  function renderGroupedModel(model, section) {
    let desc = formatModelDescription(model) || '';
    if (agent === 'deepseek') {
      desc = desc
        .split('·')
        .map(part => part.trim())
        .filter(part => part && part !== section.label && part !== section.id && part !== '未同步到 ACP')
        .join(' · ');
      if (model.isDefault && !/默认/.test(desc)) desc = desc ? `${desc} · 本机默认` : '本机默认';
    }
    return option(model.id, model.label || model.id, desc || undefined, section.color, null);
  }

  const defaultDescription = defaultModel
    ? `当前本机默认: ${defaultModel.label || defaultModel.id}`
    : agent === 'claude' ? '使用本机 Claude Code 默认模型'
    : agent === 'opencode' ? '使用本机 OpenCode 默认模型'
    : agent === 'codebuddy' ? '使用本机 CodeBuddy 默认模型'
    : agent === 'deepseek' ? '使用本机 DeepSeek Harness 默认模型'
    : '由执行器选择';

  const defaultProvMeta = defaultModel && useGrouping ? resolveModelProviderMeta(defaultModel, agent) : null;

  if (showEffortStep && !handoff && efforts.length > 0 && onChooseEffort) {
    return <div id={id} ref={menu} className={`composer-popover model-menu engine-${agent} is-effort-step`} role="menu" aria-label={name + ' 推理档位'}
      data-placement={placement} style={popStyle || undefined}
      tabIndex={-1} onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          effortStepChangedRef.current = true;
          setShowEffortStep(false);
          return;
        }
        navigate(event);
      }}>
      <div className="model-menu-heading" role="presentation">
        <button
          type="button"
          className="model-menu-effort-back"
          onClick={() => { effortStepChangedRef.current = true; setShowEffortStep(false); }}
          aria-label="返回模型列表"
        >
          <ChevronLeft size={15} aria-hidden="true" />
          <span>推理档位</span>
        </button>
        {defaultEffort && (
          <small className="model-menu-effort-default">默认：{effortLabels[defaultEffort] || defaultEffort}</small>
        )}
      </div>
      <div className="model-menu-list model-menu-effort-list" role="presentation">
        {efforts.map(level => {
          const checked = level === activeEffort;
          return <button
            key={level}
            type="button"
            className="model-option"
            role="menuitemradio"
            aria-checked={checked}
            tabIndex={-1}
            onClick={() => onChooseEffort(level)}
          >
            <span className="model-option-main">
              <span className="model-option-title">
                {effortLabels[level] || level}
                {level === defaultEffort && <em className="model-option-prov-tag">默认</em>}
              </span>
              {effortDescriptions[level] && <small>{effortDescriptions[level]}</small>}
            </span>
            {checked && <Check size={17} aria-hidden="true" />}
          </button>;
        })}
      </div>
    </div>;
  }

  return <div id={id} ref={menu} className={`composer-popover model-menu engine-${agent}${useGrouping ? ' is-grouped-menu' : ''}`} role="menu" aria-label={name + ' 模型'}
    data-placement={placement} style={popStyle || undefined}
    tabIndex={-1} onKeyDown={navigate}>
    <div className="model-menu-heading" role="presentation">
      <span>选择模型</span>
      {!handoff && (
        <div className="model-menu-head-actions">
          {(agent === 'deepseek' || agent === 'claude' || agent === 'codex') && onManageProviders && (
            <button
              type="button"
              className="model-menu-providers-btn"
              role="menuitem"
              tabIndex={-1}
              title={(agent === 'claude' || agent === 'codex') ? (activeProviderName ? `管理供应商（当前：${activeProviderName}）` : '管理供应商与自定义模型') : '管理 DeepSeek Harness 供应商与自定义模型'}
              onClick={onManageProviders}
            >
              <SlidersHorizontal size={12} aria-hidden="true" />
              <span>{(agent === 'claude' || agent === 'codex') && activeProviderName ? `供应商 · ${activeProviderName}` : '供应商'}</span>
            </button>
          )}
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
        </div>
      )}
    </div>
    {showSearch && (
      <label className="model-search-box" role="presentation">
        <Search size={13} aria-hidden="true" />
        <input
          type="text"
          className="model-search-input"
          value={filter}
          placeholder={`搜索 ${models.length} 个模型或供应商…`}
          aria-label="筛选模型"
          onChange={event => setFilter(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              if (filteredModels?.[0]) choose(filteredModels[0].id);
            }
          }}
        />
        {filter && (
          <button
            type="button"
            className="model-search-clear"
            aria-label="清空搜索"
            onClick={() => setFilter('')}
          >
            <X size={12} aria-hidden="true" />
          </button>
        )}
        {freeCount > 0 && (
          <button
            type="button"
            className={`model-free-pill${onlyFree ? ' is-active' : ''}`}
            aria-pressed={onlyFree}
            title={`仅显示免费模型（${freeCount}）`}
            onClick={() => setOnlyFree(prev => !prev)}
          >
            免费 {freeCount}
          </button>
        )}
      </label>
    )}
    {useGrouping && (
      <div className="model-provider-tabs" role="tablist" aria-label="按供应商筛选">
        <button
          type="button"
          className={`model-prov-tab${activeProvider === 'all' ? ' is-active' : ''}`}
          role="tab"
          aria-selected={activeProvider === 'all'}
          onClick={() => setActiveProvider('all')}
        >
          <span>全部</span>
          <em>{models.length}</em>
        </button>
        {providerGroups.map(group => {
          const active = activeProvider === group.id;
          return (
            <button
              key={group.id}
              type="button"
              className={`model-prov-tab${active ? ' is-active' : ''}${!group.synced ? ' is-unsynced' : ''}`}
              style={{ '--prov-color': group.color }}
              role="tab"
              aria-selected={active}
              title={group.synced ? `${group.label}（${group.count} 个模型）` : `${group.label}（${group.count} 个模型 · 尚未同步到 ACP）`}
              onClick={() => setActiveProvider(active ? 'all' : group.id)}
            >
              <i className="model-prov-dot" aria-hidden="true" />
              <span>{group.label}</span>
              <em>{group.count}</em>
            </button>
          );
        })}
      </div>
    )}
    {!handoff && <div className="model-menu-list" role="presentation">
      {!filter.trim() && !onlyFree && activeProvider === 'all' && option('', '默认', defaultDescription, defaultProvMeta ? providerAccentColor(defaultProvMeta.providerId) : null, defaultProvMeta?.providerLabel || null)}
      {!filter.trim() && !onlyFree && missingModel && option(modelId, modelId, '自定义模型')}
      {groupedSections
        ? groupedSections.map(section => (
          <section
            key={section.id}
            className={`model-provider-section${!section.synced ? ' is-unsynced' : ''}`}
            style={{ '--prov-color': section.color }}
            aria-label={section.label}
          >
            <div className="model-provider-header" role="presentation">
              <span className="model-provider-header-left">
                <i className="model-prov-dot" aria-hidden="true" />
                <strong>{section.label}</strong>
                {section.kind === 'builtin' && <em className="model-prov-badge is-builtin">内置</em>}
                {!section.synced && <em className="model-prov-badge is-warn">未同步 ACP</em>}
              </span>
              <span className="model-prov-count">{section.models.length}</span>
            </div>
            {section.models.map(model => renderGroupedModel(model, section))}
          </section>
        ))
        : filteredModels?.map(model => option(model.id, model.label || model.id, formatModelDescription(model)))}
      {filteredModels && !filteredModels.length && <p className="model-empty-search">没有匹配的模型</p>}
    </div>}
    {!handoff && efforts.length > 0 && onChooseEffort && (
      <button
        ref={effortEntryRef}
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="model-menu-effort-entry"
        onClick={() => { effortStepChangedRef.current = true; setShowEffortStep(true); }}
      >
        <span className="model-menu-effort-entry-label">
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span>推理档位</span>
        </span>
        <span className="model-menu-effort-entry-val">
          <strong>{effortLabel || effortLabels[activeEffort] || '默认'}</strong>
          <ChevronRight size={14} aria-hidden="true" />
        </span>
      </button>
    )}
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

const codexEffortShort = {
  off: 'Off',
  minimal: 'Min',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
  persistent: '∞',
};

const codexEffortHeading = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
};

function CodexModelEffortPopover({
  id, name, models, currentModelId, modelLabel, efforts, activeEffort, defaultEffort,
  fastMode, toggleFast,
  loading, error, ready, retry, onManageProviders, activeProviderName, chooseModel, chooseEffort,
}) {
  const [subView, setSubView] = useState('slider');
  const [dragIdx, setDragIdx] = useState(null);
  const popRef = useRef(null);
  const trackRef = useRef(null);
  const draggingRef = useRef(false);
  const dragIdxRef = useRef(null);
  const { style: popStyle, placement } = usePopoverPlacement(null, popRef, {
    align: 'right',
    maxHeightCap: subView === 'models' ? 380 : 220,
    maxWidthCap: subView === 'models' ? 290 : 300,
  });

  useEffect(() => {
    if (subView !== 'models') return;
    const current = popRef.current;
    if (!current) return;
    const target = current.querySelector('.codex-ml-item[aria-checked="true"]')
      || current.querySelector('.codex-ml-item')
      || current;
    target.focus?.({ preventScroll: true });
  }, [subView]);

  const hasPersistent = efforts.includes('persistent');
  const sliderLevels = useMemo(
    () => efforts.filter(level => level !== 'persistent'),
    [efforts],
  );
  const isPersistent = activeEffort === 'persistent' && dragIdx === null;
  const activeIdx = useMemo(() => {
    if (!sliderLevels.length) return -1;
    if (dragIdx !== null) return Math.max(0, Math.min(sliderLevels.length - 1, dragIdx));
    if (activeEffort === 'persistent') return sliderLevels.length - 1;
    const found = sliderLevels.indexOf(activeEffort);
    if (found >= 0) return found;
    const defIdx = sliderLevels.indexOf(defaultEffort);
    return defIdx >= 0 ? defIdx : 0;
  }, [sliderLevels, dragIdx, activeEffort, defaultEffort]);

  const idxByClientX = useCallback(clientX => {
    const el = trackRef.current;
    if (!el || !sliderLevels.length) return null;
    const rect = el.getBoundingClientRect();
    const usable = Math.max(1, rect.width - 34);
    const rel = Math.max(0, Math.min(1, (clientX - rect.left - 17) / usable));
    return sliderLevels.length === 1 ? 0 : Math.round(rel * (sliderLevels.length - 1));
  }, [sliderLevels]);

  const handleTrackPointerDown = e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    draggingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const idx = idxByClientX(e.clientX);
    if (idx !== null) {
      dragIdxRef.current = idx;
      setDragIdx(idx);
    }
  };
  const handleTrackPointerMove = e => {
    if (!draggingRef.current) return;
    const idx = idxByClientX(e.clientX);
    if (idx !== null && idx !== dragIdxRef.current) {
      dragIdxRef.current = idx;
      setDragIdx(idx);
    }
  };
  const handleTrackPointerUp = e => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const committedIdx = dragIdxRef.current;
    dragIdxRef.current = null;
    setDragIdx(null);
    if (committedIdx !== null) {
      const next = sliderLevels[committedIdx];
      if (next && next !== activeEffort) chooseEffort(next);
    }
  };

  const handleSliderKeyDown = e => {
    if (!sliderLevels.length) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = sliderLevels[Math.min(sliderLevels.length - 1, Math.max(0, activeIdx) + 1)];
      if (next) chooseEffort(next);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = sliderLevels[Math.max(0, Math.max(0, activeIdx) - 1)];
      if (next) chooseEffort(next);
    } else if (e.key === 'Home') {
      e.preventDefault();
      chooseEffort(sliderLevels[0]);
    } else if (e.key === 'End') {
      e.preventDefault();
      chooseEffort(sliderLevels[sliderLevels.length - 1]);
    }
  };

  if (subView === 'models') {
    const handleModelsKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setSubView('slider');
        return;
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      const items = [...(popRef.current?.querySelectorAll('.codex-ml-item:not(:disabled)') || [])];
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : index === -1 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
        : (index + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length;
      items[next].focus();
    };
    return (
      <div id={id} ref={popRef} className="composer-popover codex-model-list-pop engine-codex" role="menu" aria-label={name + ' 模型'}
        data-placement={placement} style={popStyle || undefined} tabIndex={-1} onKeyDown={handleModelsKeyDown}>
        <div className="codex-ml-head">
          <button type="button" className="codex-ml-back" onClick={() => setSubView('slider')}>
            <span>选择模型</span>
          </button>
          <div className="model-menu-head-actions">
            {onManageProviders && (
              <button
                type="button"
                className="model-menu-providers-btn"
                title={activeProviderName ? `管理供应商（当前：${activeProviderName}）` : '管理供应商与自定义模型'}
                onClick={onManageProviders}
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                <span>{activeProviderName ? `供应商 · ${activeProviderName}` : '供应商'}</span>
              </button>
            )}
            <button
              type="button"
              className="model-menu-refresh"
              aria-label="刷新模型列表"
              title="刷新模型列表"
              disabled={loading || !ready}
              onClick={() => retry?.()}
            >
              <RotateCcw size={13} className={loading ? 'spinning' : undefined} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="codex-ml-scroll">
          <button
            type="button"
            className="codex-ml-item"
            role="menuitemradio"
            aria-checked={!currentModelId}
            onClick={() => { chooseModel(''); setSubView('slider'); }}
          >
            <span className="codex-ml-item-text">
              <strong>默认</strong>
              <small>推荐模型集</small>
            </span>
            {!currentModelId && <Check size={16} aria-hidden="true" />}
          </button>

          {loading && !models?.length && <p className="codex-ml-status">正在读取可用模型…</p>}
          {error && <p className="codex-ml-status is-err">{error}</p>}

          {(models || []).map(model => {
            const checked = model.id === currentModelId;
            return (
              <button
                key={model.id}
                type="button"
                className="codex-ml-item"
                role="menuitemradio"
                aria-checked={checked}
                onClick={() => { chooseModel(model.id); setSubView('slider'); }}
              >
                <span className="codex-ml-item-text">
                  <strong>{model.label || model.id}</strong>
                </span>
                {checked && <Check size={16} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const heading = codexEffortHeading[activeEffort] || effortLabels[activeEffort] || 'Default';

  return (
    <div id={id} ref={popRef} className="composer-popover codex-effort-pop engine-codex" role="dialog" aria-label="模型与推理档位"
      data-placement={placement} style={popStyle || undefined}>
      <div className="codex-ep-top">
        <button
          type="button"
          className={`codex-ep-icon codex-ep-fast${fastMode ? ' is-fast-on' : ''}`}
          aria-pressed={fastMode}
          title={fastMode ? 'Fast 加速模式（1.5x 消耗）：已开启，点击关闭' : 'Fast 加速模式（1.5x 消耗）：已关闭，点击开启'}
          aria-label={fastMode ? '关闭 Fast 加速模式（1.5x 消耗）' : '开启 Fast 加速模式（1.5x 消耗）'}
          onClick={() => toggleFast?.()}
        >
          <Zap size={16} fill={fastMode ? 'currentColor' : 'none'} aria-hidden="true" />
        </button>

        <div className="codex-ep-center">
          <div className="codex-ep-title">
            <span>{heading}</span>
            {fastMode && <em className="codex-ep-fast-badge">1.5x</em>}
          </div>
          <button
            type="button"
            className="codex-ep-model-btn"
            onClick={() => setSubView('models')}
            title="点击切换模型"
          >
            <span>{modelLabel}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          className="codex-ep-icon"
          title={loading ? '正在刷新…' : '重置为默认档位 / 刷新模型'}
          aria-label="重置为默认档位"
          onClick={() => {
            if (defaultEffort && activeEffort !== defaultEffort) chooseEffort('');
            else if (ready) retry?.();
          }}
        >
          <RotateCcw size={15} className={loading ? 'is-spinning' : ''} aria-hidden="true" />
        </button>
      </div>

      {sliderLevels.length > 0 ? (
        <div className="codex-ep-slider-row">
          <div
            ref={trackRef}
            className={`codex-ep-track${isPersistent ? ' is-muted' : ''}`}
            role="slider"
            tabIndex={0}
            aria-label="推理档位滑块"
            aria-valuemin={0}
            aria-valuemax={Math.max(0, sliderLevels.length - 1)}
            aria-valuenow={Math.max(0, activeIdx)}
            aria-valuetext={codexEffortHeading[activeEffort] || activeEffort}
            onPointerDown={handleTrackPointerDown}
            onPointerMove={handleTrackPointerMove}
            onPointerUp={handleTrackPointerUp}
            onPointerCancel={handleTrackPointerUp}
            onKeyDown={handleSliderKeyDown}
          >
            <div className="codex-ep-fill" style={{ width: `calc(36px + (100% - 36px) * ${sliderLevels.length <= 1 ? 1 : Math.max(0, activeIdx) / (sliderLevels.length - 1)})` }} />
            <div className="codex-ep-dots" aria-hidden="true">
              {sliderLevels.map((lvl, idx) => (
                <i key={lvl} className={idx <= activeIdx && !isPersistent ? 'is-filled' : ''} />
              ))}
            </div>
            <span
              className="codex-ep-thumb"
              style={{ left: `calc(18px + (100% - 36px) * ${sliderLevels.length <= 1 ? 1 : Math.max(0, activeIdx) / (sliderLevels.length - 1)})` }}
            />
          </div>

          {hasPersistent && (
            <button
              type="button"
              className={`codex-ep-infinity${isPersistent ? ' is-active' : ''}`}
              aria-pressed={isPersistent}
              title="Persistent（持续深入推理）"
              aria-label="切换 Persistent 持久档"
              onClick={() => chooseEffort(isPersistent ? (defaultEffort || sliderLevels[sliderLevels.length - 1] || '') : 'persistent')}
            >
              <InfinityIcon size={17} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <p className="codex-ml-status">当前模型暂未声明推理档位</p>
      )}
    </div>
  );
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

function AttachMenu({ id, knowledgeAvailable, useKnowledge, onPickFiles, onPasteText, onToggleKnowledge }) {
  const menu = useRef(null);
  const { style: popStyle, placement } = usePopoverPlacement(null, menu, { align: 'left', maxHeightCap: 260, maxWidthCap: 260 });
  return (
    <div id={id} ref={menu} className="composer-popover attach-menu" role="group" aria-label="附件操作"
      data-placement={placement} style={popStyle || undefined}>
      <button type="button" onClick={onPickFiles}><FilePlus2 size={16} />添加文件 / 图片</button>
      <button type="button" onClick={onPasteText}><Clipboard size={16} />粘贴剪贴板文本</button>
      {knowledgeAvailable && <label><input type="checkbox" checked={useKnowledge} onChange={onToggleKnowledge} />引用项目知识</label>}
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
            onClick={() => {
              const target = attachments[index];
              change({ attachments: attachments.filter((_, position) => position !== index) });
              if (target?.kind === 'image' && target?.path && typeof api.removeAttachment === 'function') {
                void api.removeAttachment(target.path).catch(() => {});
              }
            }}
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
  desktopTransfer, desktopAutoSend, running = false, stopping = false, onStop, telemetry, onOpenContext, draftBudget, onManageProviders, activeProviderName,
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

  const [refreshingModels, setRefreshingModels] = useState(false);
  const loadModels = useCallback((force = false) => {
    if (!ready || !executor) return;
    const fetchModels = {
      claude: api.claudeModels,
      codex: api.codexModels,
      antigravity: api.antigravityModels,
      opencode: api.opencodeModels,
      codebuddy: api.codebuddyModels,
      deepseek: api.deepseekModels,
    }[agent];
    if (typeof fetchModels !== 'function') return;
    if (force) setRefreshingModels(true);
    void fetchModels(force)
      .catch(() => {}) // The shared catalog publishes the error and last good list.
      .finally(() => { if (force) setRefreshingModels(false); });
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
        const raw = await getItems();
        const { items, errors: pickErrors } = normalizeAttachmentBatch(raw);
        const merged = mergeAttachments(attachments, items);
        if (merged.dropped.length && typeof api.removeAttachment === 'function') {
          for (const dropped of merged.dropped) {
            if (dropped?.kind === 'image' && dropped?.path) {
              void api.removeAttachment(dropped.path).catch(() => {});
            }
          }
        }
        if (merged.added.length) {
          change({ attachments: merged.attachments });
        }
        const allErrors = [...pickErrors, ...merged.errors];
        if (allErrors.length) {
          const msg = allErrors.length === 1
            ? allErrors[0]
            : `部分附件未添加（${allErrors.length} 项）：${allErrors.slice(0, 2).join('；')}${allErrors.length > 2 ? '…' : ''}`;
          if (merged.added.length) ruiToast.warning(msg, 5500);
          else throw new Error(msg);
        }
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
        {open === 'attach' && (
          <AttachMenu
            id={attachMenuId}
            knowledgeAvailable={knowledgeAvailable}
            useKnowledge={!!view.useKnowledge}
            onPickFiles={() => attach(api.pickAttachments)}
            onPasteText={() => attach(async () => [await api.pasteAttachment()])}
            onToggleKnowledge={event => {
              const next = { useKnowledge: event.target.checked };
              change(next);
              savePermission?.(next);
            }}
          />
        )}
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
        {agent === 'codex' && !handoff ? (
          <>
            <button
              ref={modelButton}
              className="composer-trigger codex-merged-trigger"
              type="button"
              aria-label="选择模型与推理档位"
              title={modelTitle}
              aria-haspopup="dialog"
              aria-expanded={open === 'model'}
              aria-controls={open === 'model' ? modelMenuId : undefined}
              onClick={event => {
                if (open !== 'model' && !hasCachedModels) loadModels();
                toggle('model', event);
              }}
            >
              <span className="codex-merged-model">{modelLabel}</span>
              {view.serviceTier === 'fast' && <Zap size={12} className="codex-merged-fast" fill="currentColor" aria-label="Fast 1.5x" />}
              {efforts.length > 0 && (
                <span className="codex-merged-effort">{codexEffortShort[activeEffort] || effortLabel}</span>
              )}
            </button>
            {open === 'model' && (
              <CodexModelEffortPopover
                id={modelMenuId}
                name={name}
                models={models}
                currentModelId={currentModelId}
                modelLabel={modelLabel}
                efforts={efforts}
                activeEffort={activeEffort}
                defaultEffort={selected?.defaultEffort}
                fastMode={view.serviceTier === 'fast'}
                toggleFast={() => {
                  const next = view.serviceTier === 'fast' ? 'default' : 'fast';
                  saveModel?.({ serviceTier: next });
                }}
                loading={Boolean(catalog?.loading || refreshingModels)}
                error={catalog?.error}
                ready={ready}
                retry={() => loadModels(true)}
                onManageProviders={onManageProviders ? () => { setOpen(''); onManageProviders(); } : undefined}
                activeProviderName={activeProviderName}
                chooseModel={modelId => {
                  saveModel?.(modelId === currentModelId ? { modelId } : { modelId, effort: '' });
                }}
                chooseEffort={nextEffort => {
                  saveModel?.({ effort: nextEffort });
                }}
              />
            )}
          </>
        ) : (
          <>
            <div className="model-trigger-group">
              <button ref={modelButton} className="composer-trigger model-trigger" type="button" aria-label="选择模型" title={modelTitle}
                aria-haspopup="menu" aria-expanded={open === 'model'} aria-controls={open === 'model' ? modelMenuId : undefined}
                onClick={event => {
                  if (open !== 'model' && !handoff && !hasCachedModels) loadModels();
                  toggle('model', event);
                }}>
                <span>{modelLabel}</span>
                {!handoff && efforts.length > 0 && <em className="model-mobile-effort">{effortLabel}</em>}
                <ChevronDown size={13} aria-hidden="true" />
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
              loading={Boolean(catalog?.loading || refreshingModels)}
              error={catalog?.error}
              retry={() => loadModels(true)}
              onManageProviders={onManageProviders ? () => { setOpen(''); onManageProviders(); } : undefined}
              activeProviderName={activeProviderName}
              choose={modelId => {
                saveModel?.(modelId === currentModelId ? { modelId } : { modelId, effort: '' });
                setOpen('');
                modelButton.current?.focus();
              }}
              efforts={efforts}
              activeEffort={activeEffort}
              defaultEffort={selected?.defaultEffort}
              effortLabel={effortLabel}
              onChooseEffort={nextEffort => {
                saveModel?.({ effort: nextEffort });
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
          </>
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
