import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../client/api';
import {
  applyGlobalZoom,
  applyI18nToRoot,
  getPrefs,
  resetAllPrefs,
  setPrefs,
  subscribePrefs,
  t,
  watchI18nRoot,
} from '../context-panel/agy-i18n';
import {
  ENGINE_META,
  TOAST_ID,
  VER,
  buildSessionDetailBodyHtml,
  cardContextEvents,
  cardDaily,
  cardExec,
  cardFileTypes,
  cardHeat,
  cardHourly,
  cardKpis,
  cardModels,
  cardProgs,
  cardSessionsShell,
  cardSkills,
  cardTime,
  cardToken,
  cardTools,
  ensureGlobalInteractions,
  esc,
  filterOverviewData,
  fn,
  hideTooltip,
  homeBodyHtml,
  icon,
  relTime,
  renderSessionsInto,
  sessName,
  sessTime,
  settingsPopoverHtml,
  sideBodyHtml,
} from '../context-panel/agy-renderer';

const ENGINE_OPTIONS = [
  ['all', '全部', ''],
  ['antigravity', 'Antigravity', ENGINE_META.antigravity.color],
  ['claude', 'Claude', ENGINE_META.claude.color],
  ['codex', 'Codex', ENGINE_META.codex.color],
  ['opencode', 'OpenCode', ENGINE_META.opencode.color],
  ['codebuddy', 'CodeBuddy', ENGINE_META.codebuddy.color],
  ['deepseek', 'DeepSeek', ENGINE_META.deepseek.color],
];

function useAgyPrefs() {
  const [prefs, setLocal] = useState(() => getPrefs());
  useEffect(() => {
    applyGlobalZoom(getPrefs().zoom);
    return subscribePrefs(next => setLocal({ ...next }));
  }, []);
  return prefs;
}

function resolveMatchingConversation(snapshot, engine, sessionId) {
  if (!snapshot || !sessionId) return null;
  const cleanId = String(sessionId).trim();
  const candidates = [
    ...(snapshot.nativeChats || []),
    ...(snapshot.jobs || []),
  ];
  const hit = candidates.find(item => {
    if (engine && item.agent && item.agent !== engine) return false;
    const raw = String(item.id || '');
    const sid = String(item.sessionId || '');
    const stripped = raw.replace(/^native-[a-z]+-/i, '');
    return raw === cleanId || sid === cleanId || stripped === cleanId || stripped.startsWith(cleanId) || cleanId.startsWith(stripped);
  });
  if (hit) {
    return {
      id: hit.id,
      agent: hit.agent || engine || 'antigravity',
      workspaceId: hit.workspaceId,
      title: hit.title,
    };
  }
  return null;
}

/* ==========================================================================
   Session Detail Modal (Portal on document.body)
   ========================================================================== */
function SessionDetailModal({ engine, sessionId, summary, winSize, snapshot, onOpenConversation, onPreviewFile, onClose }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const rootRef = useRef(null);
  const bodyRef = useRef(null);
  const stateRef = useRef({
    eventType: 'all',
    eventQuery: '',
    eventExpanded: '',
    execFilter: 'all',
    execExpanded: {},
  });

  useEffect(() => {
    ensureGlobalInteractions();
    const stopI18n = rootRef.current ? watchI18nRoot(rootRef.current) : () => {};
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => {
      stopI18n();
      hideTooltip();
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setDetail(null);
    stateRef.current = { eventType: 'all', eventQuery: '', eventExpanded: '', execFilter: 'all', execExpanded: {} };
    api.contextStats({ engine: engine || 'all', sessionId, force: true })
      .then(res => { if (active) setDetail(res?.session || null); })
      .catch(() => { if (active) setDetail(null); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [engine, sessionId]);

  const activeSession = detail || summary;

  const paintBody = useCallback(() => {
    const el = bodyRef.current;
    if (!el || !activeSession) return;
    const prevScroll = el.scrollTop;
    el.innerHTML = buildSessionDetailBodyHtml(activeSession, {
      ...stateRef.current,
      winSize,
      enablePreview: Boolean(onPreviewFile),
    });
    el.scrollTop = prevScroll;
    applyI18nToRoot(el);
  }, [activeSession, winSize, onPreviewFile]);

  useEffect(() => {
    if (!loading && activeSession) paintBody();
  }, [loading, activeSession, paintBody]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;

    const rerenderEvents = (focusSearch = false, anchorKey = '') => {
      if (!activeSession) return;
      const oldCard = el.querySelector('[data-context-event-card]');
      if (!oldCard) return;
      const scrollTop = el.scrollTop;
      const oldList = oldCard.querySelector('[data-ce-list]');
      const listScroll = oldList ? oldList.scrollTop : 0;
      const anchorRow = anchorKey && oldList
        ? Array.from(oldList.querySelectorAll('[data-ce-row]')).find(r => r.getAttribute('data-ce-row') === anchorKey)
        : null;
      const anchorTop = anchorRow ? anchorRow.getBoundingClientRect().top : null;
      const inp = oldCard.querySelector('[data-ce-query]');
      const selPos = inp ? inp.selectionStart : null;
      const tmp = document.createElement('div');
      tmp.innerHTML = cardContextEvents(activeSession, stateRef.current);
      const next = tmp.firstElementChild;
      if (!next) return;
      oldCard.replaceWith(next);
      applyI18nToRoot(next);
      if (focusSearch) {
        const nextInp = next.querySelector('[data-ce-query]');
        if (nextInp) {
          nextInp.focus();
          if (selPos != null) nextInp.setSelectionRange(selPos, selPos);
        }
      }
      requestAnimationFrame(() => {
        el.scrollTop = scrollTop;
        const nextList = next.querySelector('[data-ce-list]');
        if (nextList) nextList.scrollTop = listScroll;
        if (anchorTop != null && nextList) {
          const nextAnchor = Array.from(nextList.querySelectorAll('[data-ce-row]')).find(r => r.getAttribute('data-ce-row') === anchorKey);
          if (nextAnchor) nextList.scrollTop += nextAnchor.getBoundingClientRect().top - anchorTop;
        }
      });
    };

    const rerenderExec = () => {
      if (!activeSession) return;
      const oldCard = el.querySelector('[data-execcard]');
      if (!oldCard) return;
      const tmp = document.createElement('div');
      tmp.innerHTML = cardExec(activeSession.execRecords || [], {}, stateRef.current.execFilter, stateRef.current.execExpanded);
      if (tmp.firstElementChild) {
        oldCard.replaceWith(tmp.firstElementChild);
        applyI18nToRoot(el);
      }
    };

    const onClick = e => {
      const previewBtn = e.target.closest('[data-preview-file]');
      if (previewBtn) {
        e.preventDefault();
        e.stopPropagation();
        const fp = previewBtn.getAttribute('data-preview-file');
        if (fp && onPreviewFile) onPreviewFile(fp);
        return;
      }
      const evRow = e.target.closest('[data-ce-row]');
      if (evRow) {
        const key = evRow.getAttribute('data-ce-row');
        stateRef.current.eventExpanded = stateRef.current.eventExpanded === key ? '' : key;
        rerenderEvents(false, key);
        return;
      }
      const efBtn = e.target.closest('[data-ef]');
      if (efBtn) {
        stateRef.current.execFilter = efBtn.getAttribute('data-ef');
        rerenderExec();
        return;
      }
      const cmdRow = e.target.closest('[data-cmd]');
      if (cmdRow) {
        const key = cmdRow.getAttribute('data-cmd');
        stateRef.current.execExpanded[key] = !stateRef.current.execExpanded[key];
        rerenderExec();
      }
    };
    const onInput = e => {
      if (e.target.matches('[data-ce-query]')) {
        stateRef.current.eventQuery = e.target.value;
        rerenderEvents(true);
      }
    };
    const onChange = e => {
      if (e.target.matches('[data-ce-type]')) {
        stateRef.current.eventType = e.target.value;
        rerenderEvents(false);
      }
    };

    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    return () => {
      el.removeEventListener('click', onClick);
      el.removeEventListener('input', onInput);
      el.removeEventListener('change', onChange);
    };
  }, [activeSession, onPreviewFile]);

  const eng = ENGINE_META[activeSession?.engine || engine] || ENGINE_META.antigravity;
  const matchedThread = resolveMatchingConversation(snapshot, activeSession?.engine || engine, sessionId);

  const handleCopyId = () => {
    try { navigator.clipboard?.writeText(sessionId); } catch { /* ignore */ }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return createPortal(
    <div
      ref={rootRef}
      className="agy-scope agy-modal-mask"
      role="dialog"
      aria-modal="true"
      aria-label="会话统计详情"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="agy-box">
        <div className="agy-hd">
          <div className="agy-hd-l">
            <div className="agy-hd-logo" dangerouslySetInnerHTML={{ __html: icon('layers') }} />
            <div style={{ minWidth: 0 }}>
              <div className="agy-hd-t">
                <span className={`agy-tag eng agy-eng-${activeSession?.engine || engine || 'antigravity'}`} data-notr="1">{eng.label}</span>
                <span data-notr="1" style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '52vw' }}>
                  {sessName(activeSession)}
                </span>
              </div>
              <div className="agy-hd-s">
                {activeSession?.shortId || sessionId.slice(0, 8)} · {activeSession?.steps || 0} 步 · {relTime(sessTime(activeSession))}
              </div>
            </div>
          </div>
          <div className="agy-hd-r">
            {matchedThread && onOpenConversation && (
              <button
                type="button"
                className="agy-modal-act pri"
                onClick={() => { onClose(); onOpenConversation(matchedThread); }}
              >
                进入会话
              </button>
            )}
            <button type="button" className="agy-modal-act" onClick={handleCopyId}>
              {copied ? '已复制会话 ID' : '复制 ID'}
            </button>
            <button type="button" className="agy-x" title="关闭 (Esc)" onClick={onClose}>×</button>
          </div>
        </div>
        <div className="agy-body agy-scroll" ref={bodyRef}>
          {loading && <div className="agy-empty s12" style={{ padding: '48px 0' }}>加载中…</div>}
        </div>
      </div>
    </div>,
    document.querySelector('.app-shell') || document.body,
  );
}

/* ==========================================================================
   1. Full Context Overview Page (上下文总览)
   ========================================================================== */
const overviewMemoryCache = new Map();

export function ContextOverview({ snapshot, onOpenConversation, onPreviewFile }) {
  const prefs = useAgyPrefs();
  const [engine, setEngine] = useState('all');
  const [range, setRange] = useState('all');
  const [data, setData] = useState(() => overviewMemoryCache.get('all') || null);
  const [loading, setLoading] = useState(() => !overviewMemoryCache.has('all'));
  const [error, setError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedSession, setSelectedSession] = useState(null);

  const rootRef = useRef(null);
  const bodyRef = useRef(null);
  const settingsRef = useRef(null);
  const gearRef = useRef(null);
  const lastHashRef = useRef('');
  const hasPaintedRef = useRef(false);
  const uiStateRef = useRef({
    heatMetric: 'tokens',
    skillTab: null,
    execFilter: 'all',
    execExpanded: {},
    sq: '',
    sws: '',
    ssort: 'recent',
    sscope: 'main',
    slimit: 24,
  });

  useEffect(() => {
    ensureGlobalInteractions();
    if (!rootRef.current) return undefined;
    return watchI18nRoot(rootRef.current);
  }, []);

  const fetchOverview = useCallback(async (force = false, silent = false) => {
    const cached = overviewMemoryCache.get(engine);
    if (cached && !silent) {
      setData(cached);
      setLoading(false);
      silent = true;
    }
    if (!silent) setLoading(true);
    setError('');
    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 768;
    try {
      // Load compact payload first (skips heavy execRecords and caps session list to 120)
      // so mobile & tunnel renders feel instant.
      const res = await api.contextStats({ days: 0, engine, compact: true, force });
      overviewMemoryCache.set(engine, res);
      setData(prev => {
        if (prev && res?.dataHash && prev.dataHash === res.dataHash && !force) return prev;
        return res;
      });
      // On desktop, silently hydrate full execution records right after initial paint.
      if (!isNarrow && (res?.execSummary?.total || 0) > 0) {
        api.contextStats({ days: 0, engine, compact: false, force: false })
          .then(full => {
            if (full && Array.isArray(full.execRecords) && full.execRecords.length > 0) {
              overviewMemoryCache.set(engine, full);
              setData(curr => (curr?.engine === full.engine ? full : curr));
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      if (!silent) setError(err?.message || '读取本地会话统计失败');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [engine]);

  useEffect(() => {
    lastHashRef.current = '';
    void fetchOverview(false, false);
  }, [fetchOverview]);

  // Auto-refresh without interrupting hover, active typing, or hidden window
  useEffect(() => {
    if (!prefs.autoRefresh) return undefined;
    const timer = setInterval(() => {
      if (document.hidden) return;
      const body = bodyRef.current;
      const busy = body && (
        body.querySelector('.hot') ||
        (document.activeElement && body.contains(document.activeElement) && document.activeElement.matches('input,select'))
      );
      if (!busy) void fetchOverview(false, true);
    }, 45_000);
    return () => clearInterval(timer);
  }, [prefs.autoRefresh, fetchOverview]);

  // Close settings popover on outside click
  useEffect(() => {
    if (!settingsOpen) return undefined;
    const onDocClick = e => {
      if (settingsRef.current?.contains(e.target) || gearRef.current?.contains(e.target)) return;
      setSettingsOpen(false);
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, [settingsOpen]);

  // Render settings popover HTML & wire interactions
  useEffect(() => {
    const panel = settingsRef.current;
    if (!panel) return;
    panel.innerHTML = settingsPopoverHtml(prefs);
    applyI18nToRoot(panel);

    const onClick = e => {
      e.stopPropagation();
      if (e.target.closest('[data-set-close]')) { setSettingsOpen(false); return; }
      const langBtn = e.target.closest('[data-set-lang] button');
      if (langBtn) { setPrefs({ lang: langBtn.getAttribute('data-val') }); return; }
      const zoomBtn = e.target.closest('[data-set-zoom] button');
      if (zoomBtn) { setPrefs({ zoom: zoomBtn.getAttribute('data-val') }); return; }
      if (e.target.closest('[data-set-reset]')) { resetAllPrefs(); return; }
    };
    const onChange = e => {
      const el = e.target;
      if (el.matches('[data-set-win]')) setPrefs({ winSize: Number(el.value) || 1000000 });
      else if (el.matches('[data-set-auto]')) setPrefs({ autoRefresh: el.checked });
      else if (el.matches('[data-set-compact]')) setPrefs({ compact: el.checked });
      else if (el.matches('[data-set-ac]')) setPrefs({ acEnabled: el.checked });
      else if (el.matches('[data-set-ac-scope]')) setPrefs({ acScope: el.value === 'family' ? 'family' : 'all' });
      else if (el.matches('[data-set-ac-min]')) setPrefs({ acMinTokens: Number(el.value) || 0 });
      else if (el.matches('[data-set-home]')) setPrefs({ showHome: el.checked });
      else if (el.matches('[data-set-side]')) setPrefs({ showSide: el.checked });
    };

    panel.addEventListener('click', onClick);
    panel.addEventListener('change', onChange);
    return () => {
      panel.removeEventListener('click', onClick);
      panel.removeEventListener('change', onChange);
    };
  }, [prefs, settingsOpen]);

  const paintFullBody = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    if (error) {
      el.innerHTML = `<div class="agy-err">${esc(error)}</div>`;
      return;
    }
    if (!data) {
      el.innerHTML = `<div class="agy-empty s12" style="padding:48px 0">${loading ? '加载中…' : '暂无数据'}</div>`;
      return;
    }
    const prevScroll = el.scrollTop;
    const f = filterOverviewData(data, range);
    const st = uiStateRef.current;
    if (hasPaintedRef.current) el.classList.add('agy-no-anim');
    else el.classList.remove('agy-no-anim');
    el.innerHTML =
      cardKpis(f) +
      cardDaily(f, range) +
      cardToken(f) +
      cardTime(f) +
      cardHeat(f, st.heatMetric) +
      cardSkills(f, data, st.skillTab) +
      cardTools(f) +
      cardProgs(f) +
      cardModels(f) +
      cardFileTypes(data.fileTypes, data.totals?.filesTouched) +
      cardHourly(data.hourly) +
      cardExec(f.execRecords, data.execSummary, st.execFilter, st.execExpanded) +
      cardSessionsShell(st.sq, st.sscope, st.ssort);

    renderSessionsInto(el.querySelector('[data-sesscard]'), f, st);
    hasPaintedRef.current = true;
    el.scrollTop = prevScroll;
    applyI18nToRoot(el);
  }, [data, range, error, loading]);

  useEffect(() => {
    paintFullBody();
  }, [paintFullBody]);

  // Delegated interactive handlers on overview body (partial DOM updates preserve scroll!)
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !data) return undefined;

    const getF = () => filterOverviewData(data, range);

    const rerenderExec = () => {
      const old = el.querySelector('[data-execcard]');
      if (!old) return;
      const tmp = document.createElement('div');
      const f = getF();
      tmp.innerHTML = cardExec(f.execRecords, data.execSummary, uiStateRef.current.execFilter, uiStateRef.current.execExpanded);
      if (tmp.firstElementChild) {
        old.replaceWith(tmp.firstElementChild);
        applyI18nToRoot(old.parentElement || el);
      }
    };

    const rerenderSkills = () => {
      const old = el.querySelector('[data-skillscard]');
      if (!old) return;
      const tmp = document.createElement('div');
      tmp.innerHTML = cardSkills(getF(), data, uiStateRef.current.skillTab);
      if (tmp.firstElementChild) {
        old.replaceWith(tmp.firstElementChild);
        applyI18nToRoot(el);
      }
    };

    const rerenderHeat = () => {
      const old = el.querySelector('[data-heatseg]')?.closest('.agy-card');
      if (!old) return paintFullBody();
      const tmp = document.createElement('div');
      tmp.innerHTML = cardHeat(getF(), uiStateRef.current.heatMetric);
      if (tmp.firstElementChild) {
        old.replaceWith(tmp.firstElementChild);
        applyI18nToRoot(el);
      }
    };

    const rerenderSessions = () => {
      const host = el.querySelector('[data-sesscard]');
      if (!host) return;
      renderSessionsInto(host, getF(), uiStateRef.current);
      applyI18nToRoot(host);
    };

    const onClick = e => {
      const tEl = e.target;
      let hit;
      if ((hit = tEl.closest('[data-skt]'))) {
        uiStateRef.current.skillTab = hit.getAttribute('data-skt');
        rerenderSkills();
        return;
      }
      if ((hit = tEl.closest('[data-hm]'))) {
        uiStateRef.current.heatMetric = hit.getAttribute('data-hm');
        rerenderHeat();
        return;
      }
      if ((hit = tEl.closest('[data-ssort]'))) {
        uiStateRef.current.ssort = hit.getAttribute('data-ssort');
        hit.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === hit));
        rerenderSessions();
        return;
      }
      if ((hit = tEl.closest('[data-sws]'))) {
        uiStateRef.current.sws = hit.getAttribute('data-sws');
        uiStateRef.current.slimit = 24;
        rerenderSessions();
        return;
      }
      if ((hit = tEl.closest('[data-smore]'))) {
        uiStateRef.current.slimit += 24;
        rerenderSessions();
        return;
      }
      if ((hit = tEl.closest('[data-open-sess]'))) {
        const sid = hit.getAttribute('data-open-sess');
        const eng = hit.getAttribute('data-open-eng') || 'antigravity';
        const summary = (data.sessions || []).find(s => s.id === sid) || null;
        setSelectedSession({ id: sid, engine: eng, summary });
        return;
      }
      if ((hit = tEl.closest('[data-ef]'))) {
        uiStateRef.current.execFilter = hit.getAttribute('data-ef');
        rerenderExec();
        return;
      }
      if ((hit = tEl.closest('[data-cmd]'))) {
        const key = hit.getAttribute('data-cmd');
        uiStateRef.current.execExpanded[key] = !uiStateRef.current.execExpanded[key];
        rerenderExec();
      }
    };

    const onInput = e => {
      if (e.target.matches('[data-sq]')) {
        uiStateRef.current.sq = e.target.value;
        uiStateRef.current.slimit = 24;
        rerenderSessions();
      }
    };

    const onChange = e => {
      if (e.target.matches('[data-sscope]')) {
        uiStateRef.current.sscope = e.target.value;
        uiStateRef.current.sws = '';
        uiStateRef.current.slimit = 24;
        rerenderSessions();
      }
    };

    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    return () => {
      el.removeEventListener('click', onClick);
      el.removeEventListener('input', onInput);
      el.removeEventListener('change', onChange);
    };
  }, [data, range, paintFullBody]);

  return (
    <section ref={rootRef} className={`agy-scope agy-overview-page${prefs.compact ? ' agy-compact' : ''}`}>
      <header className="agy-hd">
        <div className="agy-hd-l">
          <div className="agy-hd-logo" dangerouslySetInnerHTML={{ __html: icon('chart') }} />
          <div style={{ minWidth: 0 }}>
            <div className="agy-hd-t">
              上下文总览
              <span className="agy-hd-ver">v{VER}</span>
            </div>
            <div className="agy-hd-s">
              {data ? `${data.totals?.sessions || 0} 个会话 · ${fn(data.totals?.totalTokens || 0)} tokens · 本地统计，不联网` : '本地统计，不联网'}
            </div>
          </div>
        </div>

        <div className="agy-hd-r">
          <div className="agy-engine-bar" role="tablist" aria-label="引擎筛选">
            {ENGINE_OPTIONS.map(([id, label, color]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={engine === id}
                className={`agy-engine-btn${engine === id ? ' on' : ''}`}
                onClick={() => setEngine(id)}
              >
                {color && <span className="agy-engine-dot" style={{ background: color }} />}
                <span data-notr={id === 'all' ? undefined : '1'}>{label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`agy-gear${loading ? ' spinning' : ''}`}
            title="刷新"
            aria-label="刷新"
            onClick={() => void fetchOverview(true, false)}
            dangerouslySetInnerHTML={{ __html: icon('refresh') }}
          />

          <button
            ref={gearRef}
            type="button"
            className={`agy-gear${settingsOpen ? ' on' : ''}`}
            title="设置"
            aria-label="设置"
            onClick={e => { e.stopPropagation(); setSettingsOpen(v => !v); }}
            dangerouslySetInnerHTML={{ __html: icon('gear') }}
          />

          <div className="agy-seg" role="tablist" aria-label="时间范围">
            {[['7d', '近 7 天'], ['30d', '近 30 天'], ['all', '全部']].map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={range === id ? 'on' : ''}
                onClick={() => setRange(id)}
              >
                {label}
              </button>
            ))}
          </div>

          <div ref={settingsRef} className={`agy-settings${settingsOpen ? ' on' : ''}`} />
        </div>
      </header>

      <div ref={bodyRef} className="agy-body agy-scroll" />

      {selectedSession && (
        <SessionDetailModal
          engine={selectedSession.engine}
          sessionId={selectedSession.id}
          summary={selectedSession.summary}
          winSize={prefs.winSize}
          snapshot={snapshot}
          onOpenConversation={onOpenConversation}
          onPreviewFile={onPreviewFile}
          onClose={() => setSelectedSession(null)}
        />
      )}
    </section>
  );
}

/* ==========================================================================
   2. Right Sidebar Frosted Context Panel (1-to-1 SIDE_ID parity)
   ========================================================================== */
export function ContextSidebarPane({ visible, engine, sessionId, busy = false, onOpenOverview, onPreviewFile }) {
  const prefs = useAgyPrefs();
  const [sess, setSess] = useState(null);
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const hostRef = useRef(null);
  const contentRef = useRef(null);
  const cacheRef = useRef(new Map());
  const reqRef = useRef(0);
  const prevBusyRef = useRef(busy);
  const revRef = useRef('');
  const hasPaintedRef = useRef(false);
  const lastCtxKeyRef = useRef('');
  const stateRef = useRef({
    heatMetric: 'tokens',
    eventType: 'all',
    eventQuery: '',
    eventExpanded: '',
    execFilter: 'all',
    execExpanded: {},
  });

  useEffect(() => {
    ensureGlobalInteractions();
    if (!hostRef.current) return undefined;
    return watchI18nRoot(hostRef.current);
  }, []);

  const fetchSide = useCallback(async (force = false, silent = false) => {
    if (!visible) return;
    const reqId = ++reqRef.current;
    if (!silent && !(sessionId && cacheRef.current.has(sessionId))) {
      setLoading(true);
      setLoadError('');
    }
    const withTimeout = promise => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('读取会话统计超时')), 15_000);
      promise.then(
        val => { clearTimeout(timer); resolve(val); },
        err => { clearTimeout(timer); reject(err); },
      );
    });
    try {
      let detailErr = null;
      const detailRes = sessionId
        ? await withTimeout(api.contextStats({ engine: engine || 'all', sessionId, force })).catch(err => {
          detailErr = err;
          return null;
        })
        : null;
      if (reqId !== reqRef.current) return;
      if (detailErr && !silent) setLoadError(detailErr?.message || '读取会话统计失败');
      else if (sessionId && !detailErr) setLoadError('');
      const nextSess = detailRes?.session || null;
      if (nextSess && sessionId) {
        cacheRef.current.set(sessionId, nextSess);
        setSess(nextSess);
      } else if (sessionId && !nextSess) {
        const cached = cacheRef.current.get(sessionId);
        if (cached) setSess(cached);
        else setSess(prev => (prev && prev.engine === engine && (prev.id === sessionId || prev.shortId === String(sessionId).slice(0, 8)) ? prev : null));
      } else {
        setSess(null);
        const ovRes = await withTimeout(api.contextStats({ days: 0, engine: engine || 'all', compact: true, force })).catch(err => {
          if (!silent) setLoadError(err?.message || '读取上下文总览失败');
          return null;
        });
        if (reqId !== reqRef.current) return;
        if (ovRes) {
          setLoadError('');
          setOverview(ovRes);
        }
      }
    } finally {
      if (reqId === reqRef.current) setLoading(false);
    }
  }, [visible, engine, sessionId]);

  useEffect(() => {
    const ctxKey = `${engine || ''}|${sessionId || 'new'}`;
    if (lastCtxKeyRef.current !== ctxKey) {
      lastCtxKeyRef.current = ctxKey;
      hasPaintedRef.current = false;
      revRef.current = '';
      stateRef.current.eventExpanded = '';
    }
    void fetchSide(false, hasPaintedRef.current);
  }, [fetchSide, engine, sessionId]);

  useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = busy;
    if (wasBusy && !busy && visible) {
      void fetchSide(true, true);
    }
  }, [busy, visible, fetchSide]);

  useEffect(() => {
    if (!visible || (!prefs.autoRefresh && !busy)) return undefined;
    const intervalMs = busy ? 3_000 : 25_000;
    const timer = setInterval(() => {
      if (document.hidden) return;
      const host = hostRef.current;
      const interacting = host && (
        host.querySelector('.hot') ||
        (document.activeElement && host.contains(document.activeElement) && document.activeElement.matches('input,select'))
      );
      if (!interacting) void fetchSide(false, true);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [visible, prefs.autoRefresh, busy, fetchSide]);

  const paintSideContent = useCallback((forcePaint = false) => {
    const el = contentRef.current;
    if (!el) return;
    if (loading && !sess && !overview) {
      el.innerHTML = '<div class="agy-empty">加载中…</div>';
      return;
    }
    if (loadError && !sess && !overview) {
      el.innerHTML = `<div class="agy-empty">${esc(loadError)}<div style="margin-top:10px"><button type="button" class="agy-sd-btn" data-sd-refresh>重新加载</button></div></div>`;
      return;
    }
    const rev = `${VER}|${engine}|${sessionId || 'new'}|${prefs.winSize}|${stateRef.current.heatMetric}|${
      sess
        ? [sess.tokens?.total || 0, sess.tokens?.requests || 0, sess.steps || 0, sess.toolTotal || 0,
           Math.round(sess.activeSeconds || 0), sess.context?.used || 0, sess.title || '',
           sess.contextEventsHash || sess.contextEventCount || 0, (sess.stepRecords || []).length].join(',')
        : (sessionId ? 'waiting' : (overview?.dataHash || 'empty'))
    }`;
    if (!forcePaint && revRef.current === rev) return;
    if (!forcePaint && hostRef.current?.querySelector('.hot')) return;

    const scrollTop = hostRef.current ? hostRef.current.scrollTop : 0;
    const prevEvScroll = el.querySelector('.agy-ev-list')?.scrollTop || 0;
    const prevTbScroll = el.querySelector('.agy-tb-wrap')?.scrollTop || 0;
    if (hasPaintedRef.current) el.classList.add('agy-no-anim');
    else el.classList.remove('agy-no-anim');
    el.innerHTML = sideBodyHtml(sess, overview, {
      ...stateRef.current,
      winSize: prefs.winSize,
      enablePreview: Boolean(onPreviewFile),
      inConversation: Boolean(sessionId),
    });
    hasPaintedRef.current = true;
    revRef.current = rev;
    applyI18nToRoot(el);
    if (hostRef.current) hostRef.current.scrollTop = scrollTop;
    const nextEvList = el.querySelector('.agy-ev-list');
    if (nextEvList && prevEvScroll) nextEvList.scrollTop = prevEvScroll;
    const nextTbWrap = el.querySelector('.agy-tb-wrap');
    if (nextTbWrap && prevTbScroll) nextTbWrap.scrollTop = prevTbScroll;
  }, [loading, loadError, sess, overview, engine, sessionId, prefs.winSize, onPreviewFile]);

  useEffect(() => {
    paintSideContent(false);
  }, [paintSideContent]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const rerenderSideEvents = (focusSearch = false, anchorKey = '') => {
      if (!sess) return;
      const oldCard = host.querySelector('[data-context-event-card]');
      if (!oldCard) return;
      const hostScroll = host.scrollTop;
      const oldList = oldCard.querySelector('[data-ce-list]');
      const listScroll = oldList ? oldList.scrollTop : 0;
      const anchorRow = anchorKey && oldList
        ? Array.from(oldList.querySelectorAll('[data-ce-row]')).find(r => r.getAttribute('data-ce-row') === anchorKey)
        : null;
      const anchorTop = anchorRow ? anchorRow.getBoundingClientRect().top : null;
      const inp = oldCard.querySelector('[data-ce-query]');
      const selPos = inp ? inp.selectionStart : null;
      const tmp = document.createElement('div');
      tmp.innerHTML = cardContextEvents(sess, stateRef.current);
      const next = tmp.firstElementChild;
      if (!next) return;
      oldCard.replaceWith(next);
      applyI18nToRoot(next);
      if (focusSearch) {
        const nextInp = next.querySelector('[data-ce-query]');
        if (nextInp) {
          nextInp.focus();
          if (selPos != null) nextInp.setSelectionRange(selPos, selPos);
        }
      }
      requestAnimationFrame(() => {
        host.scrollTop = hostScroll;
        const nextList = next.querySelector('[data-ce-list]');
        if (nextList) nextList.scrollTop = listScroll;
        if (anchorTop != null && nextList) {
          const nextAnchor = Array.from(nextList.querySelectorAll('[data-ce-row]')).find(r => r.getAttribute('data-ce-row') === anchorKey);
          if (nextAnchor) nextList.scrollTop += nextAnchor.getBoundingClientRect().top - anchorTop;
        }
      });
    };

    const rerenderSideExec = () => {
      if (!sess) return;
      const oldCard = host.querySelector('[data-execcard]');
      if (!oldCard) return;
      const tmp = document.createElement('div');
      tmp.innerHTML = cardExec(sess.execRecords || [], {}, stateRef.current.execFilter, stateRef.current.execExpanded);
      if (tmp.firstElementChild) {
        oldCard.replaceWith(tmp.firstElementChild);
        applyI18nToRoot(host);
      }
    };

    const onClick = e => {
      if (e.target.closest('[data-sd-open]')) { e.preventDefault(); onOpenOverview?.(); return; }
      if (e.target.closest('[data-sd-refresh]')) { e.preventDefault(); void fetchSide(true, false); return; }
      const previewBtn = e.target.closest('[data-preview-file]');
      if (previewBtn) {
        e.preventDefault();
        e.stopPropagation();
        const fp = previewBtn.getAttribute('data-preview-file');
        if (fp && onPreviewFile) onPreviewFile(fp);
        return;
      }
      const hmBtn = e.target.closest('[data-hm]');
      if (hmBtn) {
        e.preventDefault();
        stateRef.current.heatMetric = hmBtn.getAttribute('data-hm');
        paintSideContent(true);
        return;
      }
      const evRow = e.target.closest('[data-ce-row]');
      if (evRow) {
        const key = evRow.getAttribute('data-ce-row');
        stateRef.current.eventExpanded = stateRef.current.eventExpanded === key ? '' : key;
        rerenderSideEvents(false, key);
        return;
      }
      const efBtn = e.target.closest('[data-ef]');
      if (efBtn) {
        e.preventDefault();
        stateRef.current.execFilter = efBtn.getAttribute('data-ef');
        rerenderSideExec();
        return;
      }
      const cmdRow = e.target.closest('[data-cmd]');
      if (cmdRow) {
        const key = cmdRow.getAttribute('data-cmd');
        stateRef.current.execExpanded[key] = !stateRef.current.execExpanded[key];
        rerenderSideExec();
      }
    };

    const onInput = e => {
      if (e.target.matches('[data-ce-query]')) {
        stateRef.current.eventQuery = e.target.value;
        rerenderSideEvents(true);
      }
    };

    const onChange = e => {
      if (e.target.matches('[data-ce-type]')) {
        stateRef.current.eventType = e.target.value;
        rerenderSideEvents(false);
      } else if (e.target.matches('[data-inline-win]')) {
        setPrefs({ winSize: Number(e.target.value) || 1000000 });
      }
    };

    host.addEventListener('click', onClick);
    host.addEventListener('input', onInput);
    host.addEventListener('change', onChange);
    return () => {
      host.removeEventListener('click', onClick);
      host.removeEventListener('input', onInput);
      host.removeEventListener('change', onChange);
    };
  }, [sess, onOpenOverview, onPreviewFile, fetchSide, paintSideContent]);

  if (!prefs.showSide) {
    return (
      <div className="agy-scope agy-side-host">
        <div className="agy-empty" style={{ padding: '28px 12px' }}>
          <div style={{ marginBottom: 10 }}>已在设置中隐藏侧边卡片</div>
          <button type="button" className="agy-sd-btn" onClick={() => setPrefs({ showSide: true })}>重新显示</button>
        </div>
      </div>
    );
  }

  return (
    <div ref={hostRef} className="agy-scope agy-side-host">
      <div className="agy-sd">
        <button
          type="button"
          className={`agy-sd-bar${prefs.sideCollapsed ? '' : ' open'}`}
          onClick={() => setPrefs({ sideCollapsed: !prefs.sideCollapsed })}
        >
          <span className="agy-sd-caret">▸</span>
          <span className="agy-sd-bar-t">
            <span className="agy-sd-bar-name" data-notr="1">{sess ? sessName(sess) : '会话统计'}</span> · 上下文
          </span>
        </button>
        <div className={`agy-sd-body${prefs.sideCollapsed ? ' collapsed' : ''}`}>
          <div ref={contentRef} className="agy-sd-content" />
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
   3. New-Chat Home Inline Overview Widget (HOME_ID parity)
   ========================================================================== */
const homeOverviewMemCache = new Map();
const homeHtmlMemCache = new Map();
const HOME_HTML_CACHE_PREFIX = 'triodock:ctx-home-html:';

function readHomeHtmlCache(engine, heatMetric) {
  const key = `${engine || 'all'}:${heatMetric || 'tokens'}`;
  if (homeHtmlMemCache.has(key)) return homeHtmlMemCache.get(key);
  try {
    const raw = localStorage.getItem(HOME_HTML_CACHE_PREFIX + key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.html === 'string' && parsed.html) {
        homeHtmlMemCache.set(key, parsed);
        return parsed;
      }
    }
  } catch { /* ignore */ }
  return null;
}

function writeHomeHtmlCache(engine, heatMetric, dataHash, html) {
  const key = `${engine || 'all'}:${heatMetric || 'tokens'}`;
  const entry = { dataHash: dataHash || '', html };
  homeHtmlMemCache.set(key, entry);
  try {
    localStorage.setItem(HOME_HTML_CACHE_PREFIX + key, JSON.stringify(entry));
  } catch { /* ignore quota errors */ }
}

export const ContextHomeWidget = memo(function ContextHomeWidget({ engine, onOpenOverview }) {
  const prefs = useAgyPrefs();
  const engKey = engine || 'all';
  const [heatMetric, setHeatMetric] = useState('tokens');
  const [overview, setOverview] = useState(() => homeOverviewMemCache.get(engKey) || null);
  const [cachedEntry, setCachedEntry] = useState(() => readHomeHtmlCache(engKey, 'tokens'));
  const hostRef = useRef(null);
  const onOpenOverviewRef = useRef(onOpenOverview);
  const renderKeyRef = useRef('');
  onOpenOverviewRef.current = onOpenOverview;

  useEffect(() => {
    ensureGlobalInteractions();
    if (!hostRef.current) return undefined;
    return watchI18nRoot(hostRef.current);
  }, []);

  useEffect(() => {
    setOverview(homeOverviewMemCache.get(engKey) || null);
    setCachedEntry(readHomeHtmlCache(engKey, heatMetric));
    renderKeyRef.current = '';
  }, [engKey, heatMetric]);

  useEffect(() => {
    if (!prefs.showHome) return undefined;
    let active = true;
    api.contextStats({ days: 0, engine: engKey, compact: true, force: false })
      .then(res => {
        if (!active || !res) return;
        homeOverviewMemCache.set(engKey, res);
        setOverview(prev => (prev && prev.dataHash && prev.dataHash === res.dataHash && prev.engine === res.engine ? prev : res));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [engKey, prefs.showHome]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return undefined;

    if (overview && overview.totals?.sessions > 0) {
      const key = `${overview.engine || 'all'}:${overview.dataHash || ''}:${heatMetric}`;
      if (renderKeyRef.current !== key || !el.childElementCount) {
        if (renderKeyRef.current) el.classList.add('agy-no-anim');
        const html = homeBodyHtml(overview, heatMetric);
        el.innerHTML = html;
        applyI18nToRoot(el);
        writeHomeHtmlCache(engKey, heatMetric, overview.dataHash, html);
        renderKeyRef.current = key;
      }
    } else if (cachedEntry?.html) {
      const key = `cache:${engKey}:${cachedEntry.dataHash}:${heatMetric}`;
      if (renderKeyRef.current !== key || !el.childElementCount) {
        el.classList.add('agy-no-anim');
        el.innerHTML = cachedEntry.html;
        applyI18nToRoot(el);
        renderKeyRef.current = key;
      }
    }

    const onClick = e => {
      if (e.target.closest('[data-home-open]')) { e.preventDefault(); onOpenOverviewRef.current?.(); return; }
      const hm = e.target.closest('[data-hm]');
      if (hm) { e.preventDefault(); setHeatMetric(hm.getAttribute('data-hm')); }
    };
    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  }, [overview, cachedEntry, engKey, heatMetric]);

  const hasContent = Boolean((overview && overview.totals?.sessions > 0) || cachedEntry?.html);
  if (!prefs.showHome || !hasContent) return null;
  return <div ref={hostRef} className="agy-scope agy-home-host" />;
});

/* ==========================================================================
   4. Auto /compact Countdown Toast on Model Switch (TOAST_ID parity)
   ========================================================================== */
function modelFamily(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s*\((?:extra\s+high|xhigh|extra|low|medium|high|max|minimal|fast|thinking)\)\s*$/i, '')
    .replace(/\s+(?:extra\s+high|xhigh|extra|low|medium|high|max|minimal|fast|thinking)\s*$/i, '')
    .replace(/-(?:xhigh|high|medium|low|max|minimal|fast|thinking)$/i, '')
    .trim()
    .toLowerCase();
}

const COMPACT_COMMAND_AGENTS = new Set(['claude', 'codebuddy']);

export function AutoCompactToast({ agent, sessionId, modelKey, modelLabel, busy, hasDraft, compactSupported, onRunCompact }) {
  const canAutoCompact = typeof compactSupported === 'boolean' ? compactSupported : COMPACT_COMMAND_AGENTS.has(agent);
  const prefs = useAgyPrefs();
  const stateRef = useRef({
    convKey: '',
    lastModel: '',
    lastModelKey: '',
    settleUntil: 0,
    lastCompactAt: 0,
    pendingTimer: null,
    hideTimer: null,
    pending: null,
  });

  const getToastEl = () => {
    let el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    return el;
  };

  const hideToast = useCallback(() => {
    const st = stateRef.current;
    clearTimeout(st.hideTimer);
    st.hideTimer = null;
    const el = document.getElementById(TOAST_ID);
    if (el) {
      el.classList.remove('on');
      const bar = el.querySelector('.agy-ac-bar');
      if (bar) { bar.style.transition = 'none'; bar.style.width = '0'; }
    }
  }, []);

  const showNotice = useCallback((msg, ms = 3000) => {
    const el = getToastEl();
    clearTimeout(stateRef.current.hideTimer);
    el.innerHTML = `<div class="agy-ac-msg">${esc(msg)}</div>` +
      '<div class="agy-ac-acts"><button type="button" class="agy-ac-btn" data-ac-close>×</button></div>';
    el.querySelector('[data-ac-close]')?.addEventListener('click', hideToast);
    el.classList.add('on');
    if (ms > 0) stateRef.current.hideTimer = setTimeout(hideToast, ms);
  }, [hideToast]);

  const cancelPending = useCallback(notice => {
    const st = stateRef.current;
    if (st.pendingTimer) { clearTimeout(st.pendingTimer); st.pendingTimer = null; }
    const had = Boolean(st.pending);
    st.pending = null;
    if (notice && had) showNotice(notice, 2400);
    else if (had) hideToast();
  }, [hideToast, showNotice]);

  useEffect(() => {
    const st = stateRef.current;
    const convKey = sessionId ? `${agent}:${sessionId}` : '';
    const canonicalKey = String(modelKey || '').trim();
    const displayLabel = String(modelLabel || canonicalKey || '').trim();

    if (!convKey) {
      st.convKey = '';
      st.lastModel = '';
      st.lastModelKey = '';
      cancelPending();
      return;
    }
    if (convKey !== st.convKey) {
      st.convKey = convKey;
      st.lastModel = displayLabel;
      st.lastModelKey = canonicalKey;
      st.settleUntil = Date.now() + 1000;
      cancelPending();
      return;
    }
    if (st.pending && (busy || hasDraft)) {
      cancelPending(t('检测到输入或生成，已取消自动 /compact'));
      return;
    }
    if (!displayLabel) return;
    if (Date.now() < st.settleUntil || (!st.lastModel && !st.lastModelKey)) {
      st.lastModel = displayLabel;
      st.lastModelKey = canonicalKey;
      return;
    }
    // Never trigger /compact when switching within the same model (same id, effort/tier change, or catalog label resolve).
    const sameModelKey = Boolean(
      canonicalKey && st.lastModelKey &&
      (canonicalKey === st.lastModelKey || modelFamily(canonicalKey) === modelFamily(st.lastModelKey)),
    );
    const sameModelLabel = displayLabel === st.lastModel || modelFamily(displayLabel) === modelFamily(st.lastModel);
    if (sameModelKey || sameModelLabel) {
      st.lastModel = displayLabel;
      st.lastModelKey = canonicalKey;
      if (st.pending && (modelFamily(displayLabel) === modelFamily(st.pending.from))) {
        cancelPending(t('已切回原模型，取消自动 /compact'));
      }
      return;
    }

    const prev = st.lastModel;
    st.lastModel = displayLabel;
    st.lastModelKey = canonicalKey;

    if (st.pending && modelFamily(displayLabel) === modelFamily(st.pending.from)) {
      cancelPending(t('已切回原模型，取消自动 /compact'));
      return;
    }
    if (!prefs.acEnabled) return;
    if (!canAutoCompact) {
      showNotice(t('当前执行器接口不支持 /compact 命令，已跳过自动压缩'), 2800);
      return;
    }
    if (Date.now() - st.lastCompactAt < 15_000) return;

    let cancelled = false;
    (async () => {
      let used = null;
      try {
        const res = await api.contextStats({ engine: agent, sessionId, force: false });
        if (Number.isFinite(res?.session?.context?.used)) used = res.session.context.used;
      } catch { /* ignore */ }
      if (cancelled) return;
      if (prefs.acMinTokens > 0 && used !== null && used < prefs.acMinTokens) {
        showNotice(`${t('模型已切换，当前上下文低于阈值，跳过 /compact')} (${fn(used)} < ${fn(prefs.acMinTokens)})`, 2800);
        return;
      }
      if (busy) { showNotice(t('模型已切换，当前生成中暂缓 /compact'), 2800); return; }
      if (hasDraft) { showNotice(t('模型已切换，输入框非空，已跳过 /compact'), 3000); return; }

      const info = { from: prev, to: modelLabel };
      st.pending = info;
      const el = getToastEl();
      clearTimeout(st.hideTimer);
      el.innerHTML =
        `<div class="agy-ac-msg">${esc(t('模型已切换'))}：<b>${esc(prev)} → ${esc(modelLabel)}</b> · ${esc(t('2s 后自动 /compact'))}</div>` +
        `<div class="agy-ac-acts"><button type="button" class="agy-ac-btn pri" data-ac-now>${esc(t('立即'))}</button>` +
        `<button type="button" class="agy-ac-btn" data-ac-cancel>${esc(t('取消'))}</button></div>` +
        '<div class="agy-ac-bar"></div>';

      const fireCompact = async () => {
        if (st.pendingTimer) { clearTimeout(st.pendingTimer); st.pendingTimer = null; }
        st.pending = null;
        st.lastCompactAt = Date.now();
        hideToast();
        try {
          const ok = await onRunCompact?.();
          showNotice(ok !== false ? `${t('已自动发送 /compact')} (${info.from} → ${info.to})` : t('已填入 /compact，请按 Enter 发送'), 3000);
        } catch {
          showNotice(t('自动 /compact 失败，请手动执行'), 3000);
        }
      };

      el.querySelector('[data-ac-now]')?.addEventListener('click', () => void fireCompact());
      el.querySelector('[data-ac-cancel]')?.addEventListener('click', () => cancelPending(t('已取消自动 /compact')));
      el.classList.add('on');
      const bar = el.querySelector('.agy-ac-bar');
      if (bar) {
        bar.style.transition = 'none';
        bar.style.width = '100%';
        requestAnimationFrame(() => {
          bar.style.transition = 'width 2000ms linear';
          bar.style.width = '0%';
        });
      }
      st.pendingTimer = setTimeout(() => {
        st.pendingTimer = null;
        if (st.pending) void fireCompact();
      }, 2000);
    })();

    return () => { cancelled = true; };
  }, [agent, sessionId, modelKey, modelLabel, busy, hasDraft, canAutoCompact, prefs.acEnabled, prefs.acScope, prefs.acMinTokens, onRunCompact, cancelPending, hideToast, showNotice]);

  useEffect(() => () => { cancelPending(); hideToast(); }, [cancelPending, hideToast]);
  return null;
}
