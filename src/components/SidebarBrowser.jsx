import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, Globe, RotateCw, Star, X } from 'lucide-react';
import { api, isDesktop } from '../client/api';

const BOOKMARKS_KEY = 'triodock:browser-bookmarks';
const SESSION_URLS_KEY = 'triodock:browser-session-urls';
const MAX_SAVED_SESSION_URLS = 60;
const QUICK_LINKS = [
  { label: 'localhost:3000', url: 'http://localhost:3000' },
  { label: 'localhost:5173', url: 'http://localhost:5173' },
  { label: 'localhost:8080', url: 'http://localhost:8080' },
  { label: 'GitHub', url: 'https://github.com' },
];
const DEFAULT_BOOKMARKS = [];
function loadBrowserBookmarks() {
  try {
    const raw = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || 'null');
    if (Array.isArray(raw)) return raw.filter(item => item && typeof item.url === 'string' && typeof item.label === 'string').slice(0, 12);
  } catch {}
  return DEFAULT_BOOKMARKS;
}
function bookmarkLabelFor(url) {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, '') + (u.port ? `:${u.port}` : '');
  } catch {
    return url.slice(0, 18);
  }
}

export function normalizeBrowserUrl(raw) {
  const input = String(raw || '').trim();
  if (!input) return '';
  if (/^https?:\/\//i.test(input)) {
    try {
      const u = new URL(input);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
    } catch {
      return '';
    }
  }
  if (/^(?:javascript|data|file|vbscript):/i.test(input)) return '';
  if (/^(?:localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/|$)/i.test(input)) {
    try { return new URL(`http://${input}`).href; } catch { return ''; }
  }
  if (/^[^\s]+\.[^\s]+/.test(input)) {
    try { return new URL(`https://${input}`).href; } catch { return ''; }
  }
  return '';
}

function loadSessionUrlsMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_URLS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function loadSessionBrowserUrl(sessionKey) {
  if (!sessionKey) return '';
  const entry = loadSessionUrlsMap()[sessionKey];
  const raw = typeof entry === 'string' ? entry : entry?.url;
  return normalizeBrowserUrl(raw) || '';
}

export function saveSessionBrowserUrl(sessionKey, rawUrl) {
  if (!sessionKey) return;
  const normalized = normalizeBrowserUrl(rawUrl);
  try {
    const map = loadSessionUrlsMap();
    if (!normalized) {
      delete map[sessionKey];
    } else {
      map[sessionKey] = { url: normalized, updatedAt: Date.now() };
      const entries = Object.entries(map);
      if (entries.length > MAX_SAVED_SESSION_URLS) {
        entries.sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0));
        const trimmed = Object.fromEntries(entries.slice(0, MAX_SAVED_SESSION_URLS));
        localStorage.setItem(SESSION_URLS_KEY, JSON.stringify(trimmed));
        return;
      }
    }
    localStorage.setItem(SESSION_URLS_KEY, JSON.stringify(map));
  } catch {}
}

export function SidebarBrowser({ visible, initialUrl, nonce, sessionKey }) {
  const initialResolved = loadSessionBrowserUrl(sessionKey) || normalizeBrowserUrl(initialUrl) || '';
  const [url, setUrl] = useState(initialResolved);
  const [inputVal, setInputVal] = useState(initialResolved);
  const sessionKeyRef = useRef(sessionKey);
  const prevSessionKeyRef = useRef(sessionKey);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [bookmarks, setBookmarks] = useState(loadBrowserBookmarks);
  const isBookmarked = Boolean(url && bookmarks.some(b => b.url === url));
  const toggleBookmark = () => {
    if (!url) return;
    setBookmarks(prev => {
      const next = prev.some(b => b.url === url)
        ? prev.filter(b => b.url !== url)
        : [{ label: bookmarkLabelFor(url), url }, ...prev].slice(0, 12);
      try { localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  };
  const removeBookmark = targetUrl => {
    setBookmarks(prev => {
      const next = prev.filter(b => b.url !== targetUrl);
      try { localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  };
  const [aiActivity, setAiActivity] = useState('');
  const activityTimerRef = useRef(null);
  const [zoomMode, setZoomMode] = useState(() => {
    try { return localStorage.getItem('triodock:browser-zoom-mode') || 'fit'; } catch { return 'fit'; }
  });
  const [manualZoom, setManualZoom] = useState(() => {
    try {
      const n = Number(localStorage.getItem('triodock:browser-zoom'));
      return Number.isFinite(n) && n >= 0.3 && n <= 1.5 ? n : 1;
    } catch { return 1; }
  });
  const [stageWidth, setStageWidth] = useState(460);
  const [pageWidth, setPageWidth] = useState(1200);
  const webviewRef = useRef(null);
  const iframeRef = useRef(null);
  const stageRef = useRef(null);
  const lastNonceRef = useRef(null);
  const lastUrlRef = useRef('');

  const targetDesignWidth = Math.max(960, Math.min(1440, pageWidth || 1200));
  const fitZoom = !isDesktop
    ? 1
    : (stageWidth >= targetDesignWidth
      ? 1
      : Math.max(0.35, Math.min(1, Math.round((stageWidth / targetDesignWidth) * 100) / 100)));
  const activeZoom = zoomMode === 'fit' ? fitZoom : manualZoom;
  const activeZoomRef = useRef(activeZoom);
  activeZoomRef.current = activeZoom;
  const isMixedContent = !isDesktop
    && typeof window !== 'undefined'
    && window.location?.protocol === 'https:'
    && /^http:\/\//i.test(url || '');

  const setZoomPref = useCallback((mode, value) => {
    setZoomMode(mode);
    if (typeof value === 'number') setManualZoom(value);
    try {
      localStorage.setItem('triodock:browser-zoom-mode', mode);
      if (typeof value === 'number') localStorage.setItem('triodock:browser-zoom', String(value));
    } catch {}
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect?.width;
      if (w && w > 80) setStageWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [url, visible]);

  useEffect(() => {
    if (!isDesktop || typeof api.onBrowserActivity !== 'function') return undefined;
    const detach = api.onBrowserActivity(payload => {
      if (!payload?.label) return;
      setAiActivity(payload.label);
      clearTimeout(activityTimerRef.current);
      activityTimerRef.current = setTimeout(() => setAiActivity(''), 2600);
    });
    return typeof detach === 'function' ? detach : undefined;
  }, []);
  useEffect(() => () => clearTimeout(activityTimerRef.current), []);

  useEffect(() => {
    if (!isDesktop || !url) return;
    const wv = webviewRef.current;
    if (!wv || typeof wv.setZoomFactor !== 'function') return;
    try { wv.setZoomFactor(activeZoom); } catch {}
  }, [url, activeZoom]);

  const navigate = useCallback((raw) => {
    const next = normalizeBrowserUrl(raw);
    if (!next) {
      setErrorText('请输入有效的 http:// 或 https:// 网址');
      return;
    }
    setErrorText('');
    setInputVal(next);
    saveSessionBrowserUrl(sessionKeyRef.current, next);
    if (next === url) {
      if (isDesktop && webviewRef.current) {
        try { webviewRef.current.reload(); } catch {}
      } else {
        setReloadTick(t => t + 1);
      }
      return;
    }
    setUrl(next);
  }, [url]);

  useEffect(() => {
    sessionKeyRef.current = sessionKey;
    const prevKey = prevSessionKeyRef.current;
    if (prevKey === sessionKey) return;
    prevSessionKeyRef.current = sessionKey;
    const next = loadSessionBrowserUrl(sessionKey) || normalizeBrowserUrl(initialUrl) || '';
    lastNonceRef.current = null;
    lastUrlRef.current = next || null;
    setErrorText('');
    setCanBack(false);
    setCanForward(false);
    setInputVal(next);
    setUrl(next);
  }, [sessionKey, initialUrl]);

  useEffect(() => {
    if (!initialUrl) return;
    if (nonce !== undefined ? nonce === lastNonceRef.current : initialUrl === lastUrlRef.current) return;
    lastNonceRef.current = nonce;
    lastUrlRef.current = initialUrl;
    const next = normalizeBrowserUrl(initialUrl);
    if (next) {
      setErrorText('');
      setInputVal(next);
      setUrl(next);
      saveSessionBrowserUrl(sessionKeyRef.current, next);
    }
  }, [initialUrl, nonce]);

  useEffect(() => {
    if (isDesktop || !url) {
      if (!url) setLoading(false);
      return;
    }
    setLoading(true);
  }, [url, reloadTick]);

  useEffect(() => {
    if (!isDesktop || !url) return undefined;
    const wv = webviewRef.current;
    if (!wv) return undefined;

    let measureTimer = null;
    const syncNav = () => {
      try {
        setCanBack(Boolean(wv.canGoBack?.()));
        setCanForward(Boolean(wv.canGoForward?.()));
      } catch {}
    };
    const onStart = () => { setLoading(true); setErrorText(''); };
    const onStop = () => { setLoading(false); syncNav(); };
    const onNav = e => {
      if (e?.isMainFrame === false) return;
      if (e?.url) {
        setInputVal(e.url);
        saveSessionBrowserUrl(sessionKeyRef.current, e.url);
      }
      syncNav();
    };
    const onFail = e => {
      if (e?.isMainFrame === false || e?.errorCode === -3) return; // Ignore subframes & ERR_ABORTED
      setLoading(false);
      syncNav();
      setErrorText(`加载失败：${e?.errorDescription || '无法访问该网页'}`);
    };

    const measureAndFit = async () => {
      try {
        if (typeof wv.executeJavaScript === 'function') {
          const measured = await wv.executeJavaScript(
            '(() => Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0, 0))()',
            false,
          );
          if (Number.isFinite(measured) && measured >= 640 && measured <= 2000) {
            setPageWidth(measured);
          }
        }
        wv.setZoomFactor?.(activeZoomRef.current);
      } catch {}
    };
    const onDomReady = () => {
      try { wv.setZoomFactor?.(activeZoomRef.current); } catch {}
      clearTimeout(measureTimer);
      measureTimer = setTimeout(() => { void measureAndFit(); }, 350);
    };
    wv.addEventListener('dom-ready', onDomReady);
    wv.addEventListener('did-start-loading', onStart);
    wv.addEventListener('did-stop-loading', onStop);
    wv.addEventListener('did-navigate', onNav);
    wv.addEventListener('did-navigate-in-page', onNav);
    wv.addEventListener('did-fail-load', onFail);
    return () => {
      clearTimeout(measureTimer);
      wv.removeEventListener('dom-ready', onDomReady);
      wv.removeEventListener('did-start-loading', onStart);
      wv.removeEventListener('did-stop-loading', onStop);
      wv.removeEventListener('did-navigate', onNav);
      wv.removeEventListener('did-navigate-in-page', onNav);
      wv.removeEventListener('did-fail-load', onFail);
    };
  }, [url]);

  const handleOpenExternal = () => {
    const target = normalizeBrowserUrl(inputVal || url);
    if (!target) return;
    if (isDesktop && api.openExternal) {
      void Promise.resolve(api.openExternal(target)).catch(() => window.open(target, '_blank', 'noopener,noreferrer'));
    } else {
      window.open(target, '_blank', 'noopener,noreferrer');
    }
  };

  const handleBack = () => {
    if (isDesktop && webviewRef.current) {
      try { webviewRef.current.goBack(); } catch {}
    }
  };

  const handleForward = () => {
    if (isDesktop && webviewRef.current) {
      try { webviewRef.current.goForward(); } catch {}
    }
  };

  const handleReload = () => {
    setErrorText('');
    if (isDesktop && webviewRef.current) {
      try { webviewRef.current.reload(); } catch {}
    } else {
      setReloadTick(t => t + 1);
    }
  };

  const handleKeyDown = event => {
    const isReload = (event.key?.toLowerCase() === 'r' && (event.ctrlKey || event.metaKey) && !event.altKey) || event.key === 'F5';
    if (!isReload) return;
    event.preventDefault();
    event.stopPropagation();
    setErrorText('');
    if (isDesktop && webviewRef.current) {
      try {
        if (event.shiftKey && typeof webviewRef.current.reloadIgnoringCache === 'function') {
          webviewRef.current.reloadIgnoringCache();
        } else {
          webviewRef.current.reload();
        }
      } catch {}
    } else {
      setReloadTick(t => t + 1);
    }
  };

  return (
    <div
      className="sidebar-browser"
      style={{ display: visible ? 'flex' : 'none' }}
      aria-label="侧边栏网页浏览器"
      onKeyDown={handleKeyDown}
    >
      <form
        className="sidebar-browser-bar"
        onSubmit={e => { e.preventDefault(); navigate(inputVal); }}
      >
        {isDesktop && (
          <>
            <button type="button" className="icon-button tiny" title="后退" aria-label="后退" disabled={!canBack} onClick={handleBack}>
              <ArrowLeft size={14} />
            </button>
            <button type="button" className="icon-button tiny" title="前进" aria-label="前进" disabled={!canForward} onClick={handleForward}>
              <ArrowRight size={14} />
            </button>
          </>
        )}
        <button type="button" className="icon-button tiny" title="刷新" aria-label="刷新" disabled={!url} onClick={handleReload}>
          <RotateCw size={13} className={loading ? 'is-spinning' : undefined} />
        </button>
        <input
          type="text"
          className="sidebar-browser-url"
          value={inputVal}
          onChange={e => setInputVal(e.target.value)}
          placeholder="输入网址或 localhost:端口…"
          aria-label="网页地址"
          spellCheck={false}
        />
        <button type="submit" className="icon-button tiny sidebar-browser-go" title="前往" aria-label="前往该网址">
          <ArrowRight size={13} />
        </button>
        {url && (
          <div className="sidebar-browser-zoom" role="group" aria-label="网页缩放">
            <button
              type="button"
              className="sidebar-zoom-btn"
              title="缩小"
              aria-label="缩小网页"
              onClick={() => setZoomPref('manual', Math.max(0.35, Math.round((activeZoom - 0.1) * 100) / 100))}
            >−</button>
            <button
              type="button"
              className={`sidebar-zoom-val${zoomMode === 'fit' ? ' is-fit' : ''}`}
              disabled={!isDesktop}
              title={!isDesktop
                ? '当前为原始比例 100%'
                : (zoomMode === 'fit' ? '当前为自适应宽度缩放，点击切到 100%' : '点击切回自适应宽度缩放')}
              onClick={() => {
                if (!isDesktop) return;
                if (zoomMode === 'fit') setZoomPref('manual', 1);
                else setZoomPref('fit');
              }}
            >{Math.round(activeZoom * 100)}%</button>
            <button
              type="button"
              className="sidebar-zoom-btn"
              title="放大"
              aria-label="放大网页"
              onClick={() => setZoomPref('manual', Math.min(1.5, Math.round((activeZoom + 0.1) * 10) / 10))}
            >+</button>
          </div>
        )}
        {url && (
          <button
            type="button"
            className={`icon-button tiny${isBookmarked ? ' is-bookmarked' : ''}`}
            title={isBookmarked ? '取消收藏当前网址' : '收藏当前网址到书签栏'}
            aria-label={isBookmarked ? '取消收藏' : '收藏网址'}
            aria-pressed={isBookmarked}
            onClick={toggleBookmark}
          >
            <Star size={13} fill={isBookmarked ? 'currentColor' : 'none'} />
          </button>
        )}
        {url && (
          <button type="button" className="icon-button tiny" title="在系统浏览器中打开" aria-label="外部打开" onClick={handleOpenExternal}>
            <ExternalLink size={13} />
          </button>
        )}
      </form>

      {bookmarks.length > 0 && (
        <div className="sidebar-bookmark-bar" role="navigation" aria-label="网页书签">
          {bookmarks.map(item => (
            <span key={item.url} className={`sidebar-bookmark-chip${url === item.url ? ' active' : ''}`}>
              <button
                type="button"
                className="sidebar-bookmark-link"
                title={item.url}
                onClick={() => navigate(item.url)}
              >
                {item.label}
              </button>
              <button
                type="button"
                className="sidebar-bookmark-del"
                aria-label={`移除书签 ${item.label}`}
                title="移除书签"
                onClick={() => removeBookmark(item.url)}
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}

      {isMixedContent && (
        <div className="sidebar-browser-error" role="alert">
          <span>当前为 HTTPS 页面，浏览器会拦截内嵌的 http:// 网页，请在新标签页打开。</span>
          <button type="button" className="button tiny" onClick={handleOpenExternal}>新标签打开</button>
        </div>
      )}

      {errorText && (
        <div className="sidebar-browser-error" role="alert">
          <span>{errorText}</span>
          <button type="button" className="icon-button tiny" aria-label="关闭提示" onClick={() => setErrorText('')}>
            <X size={12} />
          </button>
        </div>
      )}

      {!url ? (
        <div className="sidebar-browser-empty">
          <Globe size={28} strokeWidth={1.6} aria-hidden="true" />
          <p>在侧边栏直接打开本地服务或任意网页</p>
          <small>点击对话中的 http/https 链接也会在这里自动打开</small>
          <div className="sidebar-browser-quick">
            {QUICK_LINKS.map(item => (
              <button key={item.url} type="button" className="button" onClick={() => navigate(item.url)}>
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : isDesktop ? (
        <div className="sidebar-browser-stage" ref={stageRef}>
          {aiActivity && (
            <div className="sidebar-browser-ai-pill" role="status" aria-live="polite">
              <i className="trace-live-dot" aria-hidden="true" />
              <span>AI · {aiActivity}</span>
            </div>
          )}
          <webview
            ref={webviewRef}
            src={url}
            partition="persist:triodock-browser"
            className="sidebar-browser-frame"
          />
        </div>
      ) : (
        <div className="sidebar-browser-iframe-wrap">
          <div className="sidebar-browser-stage" ref={stageRef}>
            <iframe
              key={`${url}:${reloadTick}`}
              ref={iframeRef}
              src={url}
              className="sidebar-browser-frame is-iframe"
              style={activeZoom !== 1 ? {
                width: `${100 / activeZoom}%`,
                height: `${100 / activeZoom}%`,
                transform: `scale(${activeZoom})`,
                transformOrigin: '0 0',
              } : undefined}
              title="侧边栏网页预览"
              onLoad={() => setLoading(false)}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
              referrerPolicy="no-referrer-when-downgrade"
            />
          </div>
          <div className="sidebar-browser-hint">
            <span>若目标站点拒绝内嵌（X-Frame-Options / CSP），可</span>
            <button type="button" className="text-button" onClick={handleOpenExternal}>
              <ExternalLink size={11} aria-hidden="true" /> 在新标签打开
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
