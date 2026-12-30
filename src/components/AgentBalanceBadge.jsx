import React, { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, RotateCcw, Wallet } from 'lucide-react';
import { RuiBadge, RuiProgress, RuiStatusDot } from '../vendor/richuff-ui/react/index.js';

const AGENT_LOGIN_URLS = {
  deepseek: 'https://platform.deepseek.com/usage',
  claude: 'https://console.anthropic.com/settings/billing',
  codex: 'https://chatgpt.com/#settings/Subscription',
  antigravity: 'https://antigravity.google/',
  opencode: 'https://opencode.ai/',
  codebuddy: 'https://www.codebuddy.cn/profile/plans-usage',
};

const dotMap = {
  ok: 'live',
  warn: 'warn',
  danger: 'err',
  muted: 'muted',
};

const sourceBadge = {
  'bigmodel-coding-plan': { label: '官方配额', variant: 'brand' },
  'codex-rollout': { label: '官方快照', variant: 'brand' },
  'codex-provider': { label: '自定义中转', variant: 'neutral' },
  'agy-cli': { label: '官方配额', variant: 'brand' },
  'agy-ls': { label: '官方配额', variant: 'brand' },
  'codebuddy-billing': { label: '官方积分', variant: 'success' },
  'deepseek-billing': { label: '官方余额', variant: 'brand' },
  'opencode-db': { label: '社区估测', variant: 'warning' },
  'claude-local-jsonl': { label: '本地统计', variant: 'neutral' },
  'agy-local-transcript': { label: '本地统计', variant: 'neutral' },
};

function formatReset(resetsAtMs) {
  if (!resetsAtMs) return null;
  const diffMin = Math.round((resetsAtMs - Date.now()) / 60000);
  if (diffMin <= 0) return '即将重置';
  if (diffMin < 60) return `${diffMin} 分钟后重置`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hours < 24) return mins > 0 ? `${hours}小时${mins}分后重置` : `${hours} 小时后重置`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}天${remHours}小时后重置` : `${days} 天后重置`;
}

function barStatus(remainPct) {
  if (remainPct <= 10) return 'danger';
  if (remainPct <= 25) return 'warning';
  return 'success';
}

function formatBarValue(bar) {
  if (bar.mode === 'used') {
    const unitLabel = bar.unit === '次' ? '次' : bar.unit || '';
    const used = Number.isInteger(bar.used) ? bar.used : Math.round(bar.used * 10) / 10;
    const total = Number.isInteger(bar.total) ? bar.total : Math.round(bar.total * 10) / 10;
    return `已用 ${used} / ~${total} ${unitLabel}`.trim();
  }
  if (bar.unit === '%') return `剩 ${bar.remainPct}%`;
  const unitLabel = bar.unit === 'credits' ? 'credits' : bar.unit === '次' ? '次' : bar.unit || '';
  const remain = Number.isInteger(bar.remain) ? bar.remain : Math.round(bar.remain * 10) / 10;
  const total = Number.isInteger(bar.total) ? bar.total : Math.round(bar.total * 10) / 10;
  return `剩 ${remain} / ${total} ${unitLabel}`.trim();
}

export function AgentBalanceSummary({ info }) {
  if (!info) return <span className="agent-card-balance is-loading">余额查询中…</span>;
  const dot = dotMap[info.status] || 'muted';
  return (
    <span className={`agent-card-balance status-${info.status || 'muted'}`} title={info.summary || info.error || ''}>
      <RuiStatusDot status={dot} />
      <span>{info.badge || (info.ok ? '已读取' : '暂无')}</span>
      {info.plan && <small>{info.plan}</small>}
    </span>
  );
}

export function AgentBalanceBadge({ agent, name, info, loading, onRefresh, onOpenLogin }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const popoverId = useId();
  const popoverRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      popoverRef.current?.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    });
    const onPointerDown = event => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const badgeMeta = info ? sourceBadge[info.source] : null;
  const status = info?.status || 'muted';
  const dot = dotMap[status] || 'muted';
  const loginUrl = info?.loginUrl || AGENT_LOGIN_URLS[agent] || '';
  const cantShowBalance = Boolean(info && !info.ok);
  const label = info?.badge || (loading ? '查询中…' : '额度');

  const triggerLogin = () => {
    if (!loginUrl) return;
    setOpen(false);
    onOpenLogin?.(loginUrl, agent);
  };

  const handleToggle = () => {
    if (!loading && cantShowBalance && loginUrl && onOpenLogin) {
      triggerLogin();
      return;
    }
    const next = !open;
    setOpen(next);
    if (next && !loading && onRefresh) {
      const fetchedMs = info?.fetchedAt ? Date.parse(info.fetchedAt) : 0;
      if (!Number.isFinite(fetchedMs) || Date.now() - fetchedMs > 15_000) {
        onRefresh(agent);
      }
    }
  };

  return (
    <div className={`balance-badge-wrap engine-${agent}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`native-header-btn balance-trigger status-${status}`}
        aria-label={`${name} 余额与额度`}
        aria-haspopup={cantShowBalance && loginUrl ? undefined : 'dialog'}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={cantShowBalance && loginUrl
          ? `${info?.error || `暂无法显示 ${name} 额度`} · 点击前往登录`
          : (info?.summary || info?.error || `查看 ${name} 余额与用量`)}
        onClick={handleToggle}
      >
        <RuiStatusDot status={dot} />
        <span className="balance-trigger-text">{label}</span>
      </button>
      {open && (
        <div
          id={popoverId}
          ref={popoverRef}
          className={`balance-popover engine-${agent}`}
          role="dialog"
          aria-label={`${name} 余额详情`}
        >
          <div className="balance-popover-head">
            <div className="balance-popover-title">
              <Wallet size={14} aria-hidden="true" />
              <strong>{name}</strong>
              {badgeMeta && <RuiBadge variant={badgeMeta.variant}>{badgeMeta.label}</RuiBadge>}
            </div>
            <button
              type="button"
              className="icon-button tiny"
              aria-label="刷新余额"
              title="刷新余额"
              disabled={loading}
              onClick={() => onRefresh?.(agent)}
            >
              <RotateCcw size={13} className={loading ? 'spinning' : undefined} aria-hidden="true" />
            </button>
          </div>
          {info?.plan && <div className="balance-popover-plan">{info.plan}</div>}
          {!info && <p className="balance-popover-empty">正在读取余额与用量数据…</p>}
          {info && !info.ok && (
            <div className="balance-popover-error">
              <p>{info.error || '暂无法获取余额信息'}</p>
              {info.hint && <small>{info.hint}</small>}
              {loginUrl && onOpenLogin && (
                <button type="button" className="balance-login-btn" onClick={triggerLogin}>
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>前往登录查看额度</span>
                </button>
              )}
            </div>
          )}
          {info?.ok && info.bars?.length > 0 && (
            <div className="balance-popover-bars">
              {info.bars.map(bar => {
                const resetText = formatReset(bar.resetsAtMs);
                const isUsedMode = bar.mode === 'used';
                const fillPct = isUsedMode ? bar.usedPct : bar.remainPct;
                const isOver = isUsedMode && Number(bar.used) > Number(bar.total);
                const isDepleted = !isUsedMode && bar.remainPct <= 0;
                const statusTone = barStatus(bar.remainPct);
                return (
                  <div className={`balance-bar-item${isOver ? ' is-over' : ''}${isDepleted ? ' is-depleted' : ''}`} key={bar.label}>
                    <div className="balance-bar-meta">
                      <span>{bar.label}</span>
                      <strong className={isOver || isDepleted ? 'is-danger' : undefined}>{formatBarValue(bar)}</strong>
                    </div>
                    <RuiProgress percent={fillPct} status={statusTone} showText={false} />
                    {(resetText || isOver) && (
                      <div className="balance-bar-sub">
                        {resetText && <small className="balance-bar-reset">{resetText}</small>}
                        {isOver && <span className="balance-bar-over">超出估测 +{Math.round((Number(bar.used) - Number(bar.total)) * 10) / 10}</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {info?.ok && !info.bars?.length && info.summary && (
            <p className="balance-popover-summary">{info.summary}</p>
          )}
          {info?.details?.length > 0 && (
            <dl className="balance-popover-details">
              {info.details.map(row => (
                <div key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {info?.note && <p className="balance-popover-note">{info.note}</p>}
          {(info?.fetchedAt || loading) && (
            <div className="balance-popover-foot">
              {loading ? '正在刷新…' : `更新于 ${new Date(info.fetchedAt).toLocaleTimeString('zh-CN', { hour12: false })}`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
