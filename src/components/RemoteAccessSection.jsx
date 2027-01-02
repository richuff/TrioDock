import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  KeyRound,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react';
import { api, isDesktop } from '../client/api';

function buildQrPath(text) {
  if (!text) return null;
  try {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const parts = [];
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) {
          parts.push(`M${col},${row}h1v1h-1z`);
        }
      }
    }
    return { size: count, d: parts.join('') };
  } catch {
    return null;
  }
}

export function RemoteAccessSection({ perform }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [lastCheckedAt, setLastCheckedAt] = useState('');
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [bindMode, setBindMode] = useState('loopback');
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [allowedHosts, setAllowedHosts] = useState('');
  const [selectedUrlId, setSelectedUrlId] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const timersRef = useRef(new Set());
  useEffect(() => () => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current.clear();
  }, []);
  const modeMenuRef = useRef(null);

  useEffect(() => {
    if (!modeMenuOpen) return undefined;
    const onPointerDown = event => {
      if (!modeMenuRef.current?.contains(event.target)) setModeMenuOpen(false);
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') setModeMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [modeMenuOpen]);

  const load = useCallback(async ({ manual = false } = {}) => {
    setLoading(true);
    setLoadError('');
    const started = Date.now();
    try {
      const next = await api.remoteStatus();
      setStatus(next);
      setBindMode(next?.config?.bindMode || 'loopback');
      setAllowedHosts(next?.config?.allowedHosts || '');
      const urls = Array.isArray(next?.pairingUrls) ? next.pairingUrls : [];
      setSelectedUrlId(prev => {
        if (prev && urls.some(item => item.id === prev)) return prev;
        return urls.find(item => item.recommended)?.id || urls[0]?.id || '';
      });
      const now = new Date();
      setLastCheckedAt(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`);
      if (manual) {
        const tsInfo = next?.tailscale || {};
        const summary = !tsInfo.installed
          ? '已刷新：未检测到 Tailscale CLI'
          : tsInfo.running
            ? `已刷新：Tailscale 已组网${tsInfo.serveConfigured ? '（HTTPS 已就绪）' : ''}`
            : `已刷新：${tsInfo.error || 'Tailscale 未连接'}`;
        if (perform) await perform(async () => summary, summary);
      }
    } catch (error) {
      const msg = error?.message || String(error || '检测失败');
      setLoadError(msg);
      if (manual && perform) {
        await perform(async () => { throw error; });
      }
    } finally {
      if (manual) {
        const elapsed = Date.now() - started;
        if (elapsed < 300) {
          await new Promise(resolve => {
            const id = window.setTimeout(() => {
              timersRef.current.delete(id);
              resolve();
            }, 300 - elapsed);
            timersRef.current.add(id);
          });
        }
      }
      setLoading(false);
    }
  }, [perform]);

  useEffect(() => {
    void load({ manual: false });
  }, [load]);

  const copyText = useCallback(async (key, text, label) => {
    await perform(async () => {
      await api.copy(text);
      setCopiedKey(key);
      const id = window.setTimeout(() => {
        timersRef.current.delete(id);
        setCopiedKey(curr => (curr === key ? '' : curr));
      }, 1800);
      timersRef.current.add(id);
    }, label);
  }, [perform]);

  const applyConfig = async () => {
    if (!isDesktop || saving) return;
    setSaving(true);
    try {
      const next = await perform(() => api.remoteConfigure({ bindMode, allowedHosts }), '远程访问监听配置已应用');
      if (next) {
        setStatus(next);
        setBindMode(next?.config?.bindMode || bindMode);
        setAllowedHosts(next?.config?.allowedHosts || '');
      }
    } finally {
      setSaving(false);
    }
  };

  const resetToken = async () => {
    if (!isDesktop || rotating) return;
    if (!window.confirm('重置访问令牌后，所有已登录的手机和网页标签页都需要重新扫码或输入新令牌。确定继续？')) {
      return;
    }
    setRotating(true);
    try {
      const next = await perform(() => api.remoteResetToken(), '已生成新的访问令牌');
      if (next) setStatus(next);
    } finally {
      setRotating(false);
    }
  };

  const pairingUrls = Array.isArray(status?.pairingUrls) ? status.pairingUrls : [];
  const activeUrl = pairingUrls.find(item => item.id === selectedUrlId) || pairingUrls[0] || null;
  const qrData = useMemo(() => buildQrPath(activeUrl?.url || ''), [activeUrl?.url]);
  const ts = status?.tailscale || {};
  const srv = status?.server || {};
  const port = srv.port || 3777;
  const serveCmd = `tailscale serve --bg ${port}`;
  const installCmd = 'winget install Tailscale.Tailscale';
  const dirty = Boolean(
    status && (
      bindMode !== (status.config?.bindMode || 'loopback')
      || allowedHosts.trim() !== (status.config?.allowedHosts || '').trim()
    ),
  );

  return (
    <>
      <h2 id="remote-access-section" className="settings-title">
        <Smartphone size={17} />
        手机远程访问（Tailscale / PWA）
        {lastCheckedAt && <span className="remote-checked-at">已检测 {lastCheckedAt}</span>}
        <button
          type="button"
          className="button"
          disabled={loading}
          onClick={() => void load({ manual: true })}
        >
          <RefreshCw size={14} className={loading ? 'spin' : ''} />
          {loading ? '检测中…' : '重新检测'}
        </button>
      </h2>

      {loadError && (
        <div className="remote-error-banner" role="alert">
          检测失败：{loadError}
        </div>
      )}

      <div className="settings-group remote-access-group">
        <div className="settings-row">
          <div className="settings-info">
            <strong className="settings-conn-name">
              <i className={`settings-conn-dot${status && srv.httpEnabled ? ' connected' : ''}`} aria-hidden="true" />
              本地 Web / API 服务
            </strong>
            <span>
              {status === null
                ? '正在检测本地服务状态…'
                : srv.httpEnabled
                  ? `监听中：${srv.host || '127.0.0.1'}:${port}${srv.allowedHosts?.length ? ` · 额外白名单：${srv.allowedHosts.join(', ')}` : ''}`
                  : 'HTTP 服务未启动'}
            </span>
            {srv.warning && <span className="remote-warning">{srv.warning}</span>}
          </div>
          <span className={`remote-pill${status && srv.httpEnabled ? ' is-ok' : ''}`}>
            <Wifi size={12} />
            {status === null ? '检测中' : (srv.httpEnabled ? '就绪' : '离线')}
          </span>
        </div>

        <div className="settings-row">
          <div className="settings-info">
            <strong className="settings-conn-name">
              <i className={`settings-conn-dot${status && ts.running ? ' connected' : ''}`} aria-hidden="true" />
              Tailscale 组网状态
            </strong>
            <span>
              {status === null
                ? '正在检测 Tailscale 状态…'
                : !ts.installed
                ? '本机尚未安装 Tailscale；安装并登录后即可免公网 IP 手机直连电脑'
                : ts.running
                  ? [
                      ts.hostName || '已连接',
                      ts.ipv4 ? `IPv4 ${ts.ipv4}` : '',
                      ts.dnsName || '',
                      ts.serveConfigured ? '已启用 tailscale serve HTTPS' : '未启用 serve HTTPS',
                    ].filter(Boolean).join(' · ')
                  : (ts.error || 'Tailscale 未连接')}
            </span>
          </div>
          {status === null ? (
            <span className="remote-pill">检测中</span>
          ) : !ts.installed ? (
            <div className="actions">
              <button
                type="button"
                className="button"
                onClick={() => void copyText('install', installCmd, '已复制安装命令')}
              >
                {copiedKey === 'install' ? <Check size={14} /> : <Copy size={14} />}
                复制安装命令
              </button>
              <button
                type="button"
                className="button"
                onClick={() => void perform(() => api.openExternal('https://tailscale.com/download'))}
              >
                <ExternalLink size={14} />
                官网下载
              </button>
            </div>
          ) : (
            <span className={`remote-pill${ts.running ? ' is-ok' : ''}`}>
              <ShieldCheck size={12} />
              {ts.running ? '已组网' : (ts.backendState || '未连接')}
            </span>
          )}
        </div>

        {isDesktop && (
          <>
            <div className="settings-row settings-row-stack">
              <div className="remote-config-grid">
                <div className="remote-field">
                  <span>监听模式</span>
                  <div className="remote-select" ref={modeMenuRef}>
                    {(() => {
                      const options = [
                        {
                          value: 'loopback',
                          label: '仅本机 + tailscale serve',
                          badge: '推荐',
                          desc: '绑定 127.0.0.1，通过 Tailscale HTTPS 代理安全访问',
                        },
                        {
                          value: 'tailscale',
                          label: '直连 Tailscale IP',
                          desc: `绑定 100.x.y.z:${port}，无需开启 serve 反向代理`,
                        },
                        {
                          value: 'all',
                          label: '全部网卡',
                          desc: `绑定 0.0.0.0:${port}，局域网可直连，注意防火墙`,
                        },
                      ];
                      const activeOpt = options.find(item => item.value === bindMode) || options[0];
                      return (
                        <>
                          <button
                            type="button"
                            className={`remote-select-trigger${modeMenuOpen ? ' is-open' : ''}`}
                            aria-haspopup="listbox"
                            aria-expanded={modeMenuOpen}
                            aria-label="远程访问监听模式"
                            onClick={() => setModeMenuOpen(open => !open)}
                          >
                            <span className="remote-select-value">
                              <span>{activeOpt.label}</span>
                              {activeOpt.badge && <em className="remote-option-badge">{activeOpt.badge}</em>}
                            </span>
                            <ChevronDown size={15} className="remote-select-chevron" />
                          </button>
                          {modeMenuOpen && (
                            <div className="remote-select-menu" role="listbox" aria-label="远程访问监听模式">
                              {options.map(opt => {
                                const selected = opt.value === bindMode;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    className={`remote-select-option${selected ? ' is-selected' : ''}`}
                                    onClick={() => {
                                      setBindMode(opt.value);
                                      setModeMenuOpen(false);
                                    }}
                                  >
                                    <span className="remote-select-option-main">
                                      <span className="remote-select-option-title">
                                        {opt.label}
                                        {opt.badge && <em className="remote-option-badge">{opt.badge}</em>}
                                      </span>
                                      <small>{opt.desc}</small>
                                    </span>
                                    {selected && <Check size={14} className="remote-select-check" />}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
                <label className="remote-field">
                  <span>额外允许域名（可选，逗号分隔）</span>
                  <input
                    type="text"
                    placeholder="例如 home.example.com（*.ts.net 默认已放行）"
                    value={allowedHosts}
                    onChange={event => setAllowedHosts(event.target.value)}
                  />
                </label>
              </div>
              <div className="remote-config-actions">
                <span className="muted small-text">
                  推荐在终端执行 <code>{serveCmd}</code>，手机即可通过 HTTPS 安装 PWA 并正常使用剪贴板。
                </span>
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    onClick={() => void copyText('serve', serveCmd, '已复制 tailscale serve 命令')}
                  >
                    {copiedKey === 'serve' ? <Check size={14} /> : <Copy size={14} />}
                    复制 serve 命令
                  </button>
                  <button
                    type="button"
                    className="button primary"
                    disabled={saving || (!dirty && !srv.warning)}
                    onClick={() => void applyConfig()}
                  >
                    {saving ? '应用中…' : '应用配置'}
                  </button>
                </div>
              </div>
            </div>

            {activeUrl && (
              <div className="settings-row settings-row-stack">
                <div className="remote-qr-layout">
                  <div className="remote-qr-box" aria-label="手机扫码配对二维码">
                    {qrData ? (
                      <svg
                        viewBox={`-2 -2 ${qrData.size + 4} ${qrData.size + 4}`}
                        shapeRendering="crispEdges"
                        role="img"
                        aria-label="TrioDock 手机配对二维码"
                      >
                        <rect x={-2} y={-2} width={qrData.size + 4} height={qrData.size + 4} fill="#ffffff" />
                        <path d={qrData.d} fill="#17141f" />
                      </svg>
                    ) : (
                      <div className="remote-qr-empty">
                        <QrCode size={28} />
                        <span>无法生成二维码</span>
                      </div>
                    )}
                  </div>
                  <div className="remote-qr-info">
                    <div className="remote-url-tabs" role="tablist" aria-label="配对地址类型">
                      {pairingUrls.map(item => (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          aria-selected={item.id === activeUrl.id}
                          className={`remote-url-tab${item.id === activeUrl.id ? ' is-active' : ''}`}
                          onClick={() => setSelectedUrlId(item.id)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    <div className="remote-url-preview" title={activeUrl.baseUrl}>
                      <code>{activeUrl.baseUrl}</code>
                      <span className="muted small-text">已附带 64 位访问令牌</span>
                    </div>
                    <p className="muted small-text remote-guide">
                      1. 手机与电脑安装 Tailscale 并登录同一账号。<br />
                      2. 用手机相机扫码打开，自动写入安全 Cookie 并隐藏令牌。<br />
                      3. 点浏览器菜单「<strong>添加到主屏幕</strong>」，即获得独立全屏 App 体验。
                    </p>
                    <div className="actions">
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => void copyText('pair-url', activeUrl.url, '已复制带令牌的手机配对链接')}
                      >
                        {copiedKey === 'pair-url' ? <Check size={14} /> : <Copy size={14} />}
                        复制配对链接
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={rotating}
                        onClick={() => void resetToken()}
                      >
                        <KeyRound size={14} />
                        {rotating ? '重置中…' : '重置令牌'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {!isDesktop && (
          <div className="settings-row">
            <div className="settings-info">
              <strong>当前为远程网页 / App 模式</strong>
              <span>如需修改监听模式、查看配对二维码或重置访问令牌，请在电脑端 TrioDock 设置页操作。</span>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
