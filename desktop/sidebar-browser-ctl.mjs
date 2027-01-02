import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const CURSOR_BOOTSTRAP = `(() => {
  if (window.__tdAiCursorReady) return true;
  window.__tdAiCursorReady = true;
  const ROOT_ID = '__td_ai_cursor_root__';
  let hideTimer = null;
  let lastX = 24;
  let lastY = 24;

  const ensure = () => {
    let root = document.getElementById(ROOT_ID);
    if (root) return root;
    root = document.createElement('div');
    root.id = ROOT_ID;
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
    const style = document.createElement('style');
    style.textContent = [
      '@keyframes __td_ripple{0%{transform:translate(-50%,-50%) scale(.4);opacity:.95}100%{transform:translate(-50%,-50%) scale(2.4);opacity:0}}',
      '#__td_ai_cursor_ptr__{position:fixed;left:0;top:0;transform:translate3d(24px,24px,0);transition:transform 260ms cubic-bezier(.22,1,.36,1),opacity 220ms ease;opacity:0;will-change:transform;display:flex;align-items:flex-start;gap:4px;}',
      '#__td_ai_cursor_ptr__.on{opacity:1}',
      '#__td_ai_cursor_lbl__{margin-top:16px;padding:2px 7px;border-radius:999px;background:rgba(17,24,39,.88);color:#fff;font:600 11px/1.35 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.18);max-width:220px;overflow:hidden;text-overflow:ellipsis;}',
      '.__td_ai_ring__{position:fixed;width:28px;height:28px;border-radius:999px;border:2.5px solid #4f73f8;box-shadow:0 0 0 2px rgba(255,255,255,.7);animation:__td_ripple 460ms ease-out forwards;}',
    ].join('');
    root.appendChild(style);
    const ptr = document.createElement('div');
    ptr.id = '__td_ai_cursor_ptr__';
    ptr.innerHTML = '<svg width="20" height="22" viewBox="0 0 20 22" style="filter:drop-shadow(0 2px 4px rgba(0,0,0,.35));flex-shrink:0"><path d="M2 2l15 9-6.6 1.6L7 19 2 2z" fill="#4f73f8" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg><span id="__td_ai_cursor_lbl__"></span>';
    root.appendChild(ptr);
    (document.body || document.documentElement).appendChild(root);
    return root;
  };

  window.__tdMoveAiCursor = (x, y, label, ripple) => {
    const root = ensure();
    const ptr = document.getElementById('__td_ai_cursor_ptr__');
    const lbl = document.getElementById('__td_ai_cursor_lbl__');
    const nx = Math.max(4, Math.min(window.innerWidth - 12, Math.round(Number(x) || lastX)));
    const ny = Math.max(4, Math.min(window.innerHeight - 12, Math.round(Number(y) || lastY)));
    lastX = nx; lastY = ny;
    if (ptr) {
      ptr.classList.add('on');
      ptr.style.transform = 'translate3d(' + nx + 'px,' + ny + 'px,0)';
    }
    if (lbl) {
      lbl.textContent = label || '';
      lbl.style.display = label ? 'inline-block' : 'none';
    }
    if (ripple) {
      const ring = document.createElement('div');
      ring.className = '__td_ai_ring__';
      ring.style.left = nx + 'px';
      ring.style.top = ny + 'px';
      root.appendChild(ring);
      setTimeout(() => ring.remove(), 500);
    }
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (ptr) ptr.classList.remove('on'); }, 3600);
    return { x: nx, y: ny };
  };
  return true;
})()`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const BROWSER_OP_TIMEOUT_MS = 10_000;

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}超时（${Math.round(ms / 1000)}s）`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createSidebarBrowserController({ getWebContents, openUrl, dataDir, onActivity }) {
  function requireGuest(context = {}) {
    const wc = getWebContents?.(context?.sessionKey || '');
    if (!wc || wc.isDestroyed()) {
      throw new Error('侧边栏网页尚未打开。请先调用 open_browser_url({ url }) 在侧边栏打开目标网页，再执行调试或操作。');
    }
    return wc;
  }

  async function exec(wc, code) {
    return withTimeout(wc.executeJavaScript(code, false), BROWSER_OP_TIMEOUT_MS, '执行页面脚本');
  }

  async function ensureCursor(wc) {
    await exec(wc, CURSOR_BOOTSTRAP);
  }

  async function moveCursor(wc, x, y, label = '', ripple = false) {
    await ensureCursor(wc);
    const res = await exec(wc, `window.__tdMoveAiCursor(${Number(x) || 0}, ${Number(y) || 0}, ${JSON.stringify(String(label || '').slice(0, 60))}, ${Boolean(ripple)})`);
    return res;
  }

  async function resolveElementCenter(wc, { ref, selector, text, x, y }) {
    if (typeof x === 'number' && typeof y === 'number' && !ref && !selector && !text) {
      return { x, y, label: `(${Math.round(x)}, ${Math.round(y)})`, found: true };
    }
    const spec = JSON.stringify({ ref: ref || '', selector: selector || '', text: text || '' });
    return exec(wc, `(() => {
      const spec = ${spec};
      const isVisible = el => {
        if (!el || !el.getBoundingClientRect) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const cs = getComputedStyle(el);
        return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
      };
      let el = null;
      if (spec.ref) {
        try { el = document.querySelector('[data-td-ref="' + CSS.escape(spec.ref) + '"]'); } catch {}
      }
      if (!el && spec.selector) {
        try { el = document.querySelector(spec.selector); } catch {}
      }
      if (!el && spec.text) {
        const needle = spec.text.trim().toLowerCase();
        const cands = [...document.querySelectorAll('button,a,input[type="submit"],input[type="button"],[role="button"],[role="tab"],label,span,div')];
        el = cands.find(node => isVisible(node) && (node.innerText || node.value || node.getAttribute('aria-label') || '').trim().toLowerCase() === needle)
          || cands.find(node => isVisible(node) && (node.innerText || node.value || node.getAttribute('aria-label') || '').trim().toLowerCase().includes(needle) && node.children.length <= 2);
      }
      if (!el) return { found: false };
      try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
      const r = el.getBoundingClientRect();
      const label = (el.innerText || el.placeholder || el.getAttribute('aria-label') || el.name || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 28);
      return {
        found: true,
        tag: el.tagName.toLowerCase(),
        type: (el.type || '').toLowerCase(),
        label,
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
      };
    })()`);
  }

  return {
    async openUrl(url, context = {}) {
      if (typeof openUrl === 'function') {
        return openUrl(url, context);
      }
      const wc = requireGuest(context);
      await withTimeout(wc.loadURL(url), 15_000, '加载网页');
      return { url: wc.getURL(), title: wc.getTitle(), ready: true };
    },

    async snapshot(options = {}, context = {}) {
      const wc = requireGuest(context);
      const maxEls = Math.max(10, Math.min(120, Number(options.maxElements) || 60));
      const snap = await exec(wc, `(() => {
        const old = document.querySelectorAll('[data-td-ref]');
        for (const el of old) el.removeAttribute('data-td-ref');
        const isVisible = el => {
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) return false;
          const cs = getComputedStyle(el);
          return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
        };
        const nodes = [...document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="tab"],[role="link"],[contenteditable="true"]')];
        const elements = [];
        let seq = 0;
        for (const el of nodes) {
          if (elements.length >= ${maxEls}) break;
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.bottom < 0 || r.top > window.innerHeight + 600) continue;
          const ref = 'e' + (++seq);
          el.setAttribute('data-td-ref', ref);
          const item = {
            ref,
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 80),
            rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
          };
          if (el.type) item.type = el.type;
          if (el.placeholder) item.placeholder = el.placeholder;
          if (el.name) item.name = el.name;
          if (el.getAttribute('aria-label')) item.ariaLabel = el.getAttribute('aria-label');
          if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
            item.value = el.type === 'password' ? (el.value ? '***' : '') : String(el.value || '').slice(0, 80);
          }
          if (el.href) item.href = String(el.href).slice(0, 120);
          elements.push(item);
        }
        return {
          url: location.href,
          title: document.title,
          viewport: { w: window.innerWidth, h: window.innerHeight, scrollY: Math.round(window.scrollY), scrollH: document.documentElement.scrollHeight },
          elements,
          textSnippet: (document.body?.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 1200),
        };
      })()`);
      onActivity?.({ action: 'snapshot', label: '读取页面结构' });
      return snap;
    },

    async click(input = {}, context = {}) {
      const wc = requireGuest(context);
      const target = await resolveElementCenter(wc, input);
      if (!target?.found) {
        throw new Error(`未找到可点击的元素（${input.ref || input.selector || input.text || 'unknown'}），请先调用 sidebar_browser_snapshot 查看最新 ref。`);
      }
      const label = `点击「${target.label || '目标'}」`;
      onActivity?.({ action: 'click', label });
      await moveCursor(wc, target.x, target.y, label, true);
      await sleep(220);

      // Scale CSS coords by current zoomFactor for sendInputEvent accuracy!
      const zoom = typeof wc.getZoomFactor === 'function' ? (wc.getZoomFactor() || 1) : 1;
      const pt = { x: Math.round(target.x * zoom), y: Math.round(target.y * zoom) };
      try {
        wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
        wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        await sleep(30);
        wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      } catch {
        await exec(wc, `(() => {
          const el = document.elementFromPoint(${Math.round(target.x)}, ${Math.round(target.y)});
          if (el) el.click();
        })()`);
      }
      await sleep(160);
      return { clicked: true, x: Math.round(target.x), y: Math.round(target.y), zoom, label: target.label || '' };
    },

    async type(input = {}, context = {}) {
      const wc = requireGuest(context);
      const target = await resolveElementCenter(wc, input);
      if (!target?.found) {
        throw new Error(`未找到输入框（${input.ref || input.selector || input.text || 'unknown'}），请先调用 sidebar_browser_snapshot 查看最新 ref。`);
      }
      const value = String(input.value ?? '');
      const label = `输入「${target.label || '文本框'}」`;
      onActivity?.({ action: 'type', label });
      await moveCursor(wc, target.x, target.y, label, true);
      await sleep(220);

      const clear = input.clear !== false;
      const spec = JSON.stringify({
        ref: input.ref || '',
        selector: input.selector || '',
        x: Math.round(target.x),
        y: Math.round(target.y),
        value,
        clear,
      });
      await exec(wc, `(() => {
        const s = ${spec};
        let el = null;
        if (s.ref) {
          try { el = document.querySelector('[data-td-ref="' + CSS.escape(s.ref) + '"]'); } catch {}
        }
        if (!el && s.selector) { try { el = document.querySelector(s.selector); } catch {} }
        if (!el) el = document.elementFromPoint(s.x, s.y);
        if (!el) return false;
        el.focus();
        if (el.tagName === 'SELECT') {
          const opt = [...el.options].find(o => o.value === s.value || o.text === s.value);
          if (opt) el.value = opt.value;
          else el.value = s.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
        if (el.isContentEditable) {
          if (s.clear) el.textContent = '';
          el.textContent = (s.clear ? '' : el.textContent) + s.value;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: s.value }));
          return true;
        }
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        const next = s.clear ? s.value : String(el.value || '') + s.value;
        if (setter) setter.call(el, next);
        else el.value = next;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);

      if (input.pressEnter) {
        await sleep(80);
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
        wc.sendInputEvent({ type: 'char', keyCode: '\r' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      }
      return { typed: true, length: value.length, label: target.label || '' };
    },

    async hover(input = {}, context = {}) {
      const wc = requireGuest(context);
      const target = await resolveElementCenter(wc, input);
      if (!target?.found) throw new Error('未找到目标元素');
      const label = `悬停「${target.label || '目标'}」`;
      onActivity?.({ action: 'hover', label });
      await moveCursor(wc, target.x, target.y, label, false);
      const zoom = typeof wc.getZoomFactor === 'function' ? (wc.getZoomFactor() || 1) : 1;
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(target.x * zoom), y: Math.round(target.y * zoom) });
      return { hovered: true, x: Math.round(target.x), y: Math.round(target.y), zoom };
    },

    async scroll(input = {}, context = {}) {
      const wc = requireGuest(context);
      const dir = String(input.direction || 'down').toLowerCase();
      const amount = Math.max(100, Math.min(2400, Number(input.amount) || 480));
      const label = dir === 'up' ? '向上滚动' : dir === 'top' ? '回到顶部' : dir === 'bottom' ? '滚到底部' : '向下滚动';
      onActivity?.({ action: 'scroll', label });
      await ensureCursor(wc);
      await exec(wc, `(() => {
        const w = window.innerWidth, h = window.innerHeight;
        window.__tdMoveAiCursor(w * 0.5, ${dir === 'up' || dir === 'top' ? 'h * 0.28' : 'h * 0.72'}, ${JSON.stringify(label)}, false);
        if (${JSON.stringify(dir)} === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
        else if (${JSON.stringify(dir)} === 'bottom') window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
        else if (${JSON.stringify(dir)} === 'up') window.scrollBy({ top: -${amount}, behavior: 'smooth' });
        else window.scrollBy({ top: ${amount}, behavior: 'smooth' });
      })()`);
      await sleep(260);
      const pos = await exec(wc, `({ scrollY: Math.round(window.scrollY), scrollH: document.documentElement.scrollHeight, viewportH: window.innerHeight })`);
      return { scrolled: true, direction: dir, ...pos };
    },

    async pressKey(input = {}, context = {}) {
      const wc = requireGuest(context);
      const key = String(input.key || 'Enter');
      onActivity?.({ action: 'key', label: `按键 ${key}` });
      wc.sendInputEvent({ type: 'keyDown', keyCode: key });
      if (key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: key });
      return { pressed: true, key };
    },

    async eval(input = {}, context = {}) {
      const wc = requireGuest(context);
      const script = String(input.script || '');
      if (!script.trim()) throw new Error('script 不能为空');
      onActivity?.({ action: 'eval', label: '执行页面脚本' });
      const result = await exec(wc, `(() => { ${script} })()`);
      return { result: result === undefined ? null : result };
    },

    async screenshot(_input = {}, context = {}) {
      const wc = requireGuest(context);
      onActivity?.({ action: 'screenshot', label: '截取页面画面' });
      const img = await withTimeout(wc.capturePage(), BROWSER_OP_TIMEOUT_MS, '截取页面画面');
      const buf = img.toPNG();
      const dir = join(dataDir, 'browser-shots');
      await mkdir(dir, { recursive: true });
      const filePath = join(dir, `shot-${Date.now()}-${randomUUID().slice(0, 6)}.png`);
      await writeFile(filePath, buf);
      return { path: filePath, bytes: buf.length, url: wc.getURL(), title: wc.getTitle() };
    },
  };
}
