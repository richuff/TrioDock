import { collectBrowserAttachments } from '../state/attachments';

export type TrioDockApi = Record<string, any> & {
  mode: 'desktop' | 'web';
  subscribe: (callback: () => void) => () => void;
  onClaudeTerminal: (callback: (payload: any) => void) => () => void;
  onOpenBrowser: (callback: (payload: any) => void) => () => void;
  onNavigateJob?: (callback: (payload: any) => void) => () => void;
  onBrowserActivity?: (callback: (payload: any) => void) => () => void;
};

const desktopBridge = typeof window !== 'undefined' ? (window as any).triodock : undefined;
export const isDesktop = Boolean(desktopBridge && (desktopBridge.mode === 'desktop' || typeof desktopBridge.chrome === 'function'));

let sharedSource: EventSource | null = null;
let sourceRefCount = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let reconnectAttempts = 0;
let lastEventAt = 0;
let hadDisconnect = false;
let lifecycleAttached = false;
const changeListeners = new Set<() => void>();
const terminalListeners = new Set<(payload: any) => void>();
const browserListeners = new Set<(payload: any) => void>();

function emitConnectionState(online: boolean) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('triodock:connection', { detail: { online } }));
}

function notifyChangeListeners() {
  for (const listener of changeListeners) listener();
}

function closeEventSource() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sharedSource) {
    sharedSource.onopen = null;
    sharedSource.onerror = null;
    sharedSource.close();
    sharedSource = null;
  }
}

function scheduleReconnect() {
  if (sourceRefCount <= 0 || reconnectTimer) return;
  const delay = Math.min(10_000, 1000 * Math.pow(1.5, Math.min(reconnectAttempts++, 6)));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (sourceRefCount <= 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      scheduleReconnect();
      return;
    }
    ensureEventSource(true);
  }, delay);
}

function forceReconnect() {
  if (sourceRefCount <= 0) return;
  reconnectAttempts = 0;
  hadDisconnect = true;
  ensureEventSource(true);
}

const onWindowOnline = () => {
  if (sourceRefCount <= 0) return;
  forceReconnect();
  notifyChangeListeners();
};
const onWindowOffline = () => {
  hadDisconnect = true;
  emitConnectionState(false);
};
const onVisibilityChange = () => {
  if (sourceRefCount <= 0 || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  const stale = lastEventAt > 0 && Date.now() - lastEventAt > 35_000;
  if (!sharedSource || sharedSource.readyState !== EventSource.OPEN || stale) {
    forceReconnect();
    notifyChangeListeners();
  }
};
const onPageShow = (event: PageTransitionEvent) => {
  if (sourceRefCount <= 0) return;
  if (event.persisted || !sharedSource || sharedSource.readyState !== EventSource.OPEN) {
    forceReconnect();
    notifyChangeListeners();
  }
};

function attachLifecycle() {
  if (lifecycleAttached || typeof window === 'undefined') return;
  lifecycleAttached = true;
  window.addEventListener('online', onWindowOnline);
  window.addEventListener('offline', onWindowOffline);
  window.addEventListener('pageshow', onPageShow);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  heartbeatTimer = setInterval(() => {
    if (sourceRefCount <= 0) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!sharedSource || sharedSource.readyState === EventSource.CLOSED) {
      forceReconnect();
      return;
    }
    if (lastEventAt > 0 && Date.now() - lastEventAt > 45_000) {
      forceReconnect();
    }
  }, 15_000);
}

function detachLifecycle() {
  if (!lifecycleAttached || typeof window === 'undefined') return;
  lifecycleAttached = false;
  window.removeEventListener('online', onWindowOnline);
  window.removeEventListener('offline', onWindowOffline);
  window.removeEventListener('pageshow', onPageShow);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function ensureEventSource(force = false) {
  if (typeof EventSource === 'undefined') return;
  attachLifecycle();
  if (force) closeEventSource();
  if (sharedSource && sharedSource.readyState !== EventSource.CLOSED) return;
  if (sharedSource && sharedSource.readyState === EventSource.CLOSED) {
    closeEventSource();
  }
  const source = new EventSource('./api/events', { withCredentials: true });
  lastEventAt = Date.now();
  const markAlive = () => {
    lastEventAt = Date.now();
    reconnectAttempts = 0;
  };
  source.addEventListener('connected', () => {
    if (sharedSource !== source) return;
    markAlive();
    emitConnectionState(true);
    if (hadDisconnect) {
      hadDisconnect = false;
      notifyChangeListeners();
    }
  });
  source.addEventListener('ping', () => {
    if (sharedSource !== source) return;
    markAlive();
  });
  source.addEventListener('changed', () => {
    if (sharedSource !== source) return;
    markAlive();
    notifyChangeListeners();
  });
  source.addEventListener('claude-terminal', event => {
    if (sharedSource !== source) return;
    markAlive();
    try {
      const payload = JSON.parse((event as MessageEvent).data);
      for (const listener of terminalListeners) listener(payload);
    } catch {
      // Ignore malformed terminal chunk
    }
  });
  source.addEventListener('open-browser', event => {
    if (sharedSource !== source) return;
    markAlive();
    try {
      const payload = JSON.parse((event as MessageEvent).data);
      for (const listener of browserListeners) listener(payload);
    } catch {
      // Ignore malformed browser event
    }
  });
  source.onerror = () => {
    if (sharedSource !== source) return;
    hadDisconnect = true;
    emitConnectionState(false);
    // Reconnect explicitly on both CLOSED and stuck CONNECTING states (common on mobile NAT / reverse proxies).
    scheduleReconnect();
  };
  sharedSource = source;
}

function releaseEventSource() {
  if (sourceRefCount > 0) return;
  closeEventSource();
  detachLifecycle();
  lastEventAt = 0;
  hadDisconnect = false;
  reconnectAttempts = 0;
}

async function invokeWeb(action: string, ...args: any[]) {
  const response = await fetch('./api/invoke', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, args }),
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) {
    window.dispatchEvent(new CustomEvent('triodock:unauthorized'));
    throw new Error(payload?.error || '未授权：请输入访问令牌');
  }
  if (!response.ok || payload?.error) {
    throw new Error(payload?.error || `请求失败（${response.status}）`);
  }
  return payload.value;
}

export async function authenticateWeb(token: string) {
  const response = await fetch('./api/auth', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: token.trim() }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error || '访问令牌无效');
  if (sourceRefCount > 0) {
    reconnectAttempts = 0;
    hadDisconnect = false;
    ensureEventSource(true);
  }
  return true;
}

function browserPickTextFiles(): Promise<{ items: Array<Record<string, any>>; errors: string[] }> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    let settled = false;
    let focusTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: { items: Array<Record<string, any>>; errors: string[] }) => {
      if (settled) return;
      settled = true;
      if (focusTimer) clearTimeout(focusTimer);
      window.removeEventListener('focus', onWindowFocus);
      resolve(value);
    };
    const onWindowFocus = () => {
      if (focusTimer) clearTimeout(focusTimer);
      focusTimer = setTimeout(() => finish({ items: [], errors: [] }), 400);
    };
    input.onchange = async () => {
      if (focusTimer) clearTimeout(focusTimer);
      const files = [...(input.files || [])];
      const result = await collectBrowserAttachments(
        files,
        payload => invokeWeb('saveImageAttachment', payload),
      );
      finish(result);
    };
    input.oncancel = () => finish({ items: [], errors: [] });
    window.addEventListener('focus', onWindowFocus, { once: true });
    input.click();
  });
}

function createWebApi(): TrioDockApi {
  const overrides: Record<string, (...args: any[]) => any> = {
    chrome: () => {},
    copy: async (text: string) => {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
      await invokeWeb('copy', text);
    },
    pasteAttachment: async () => {
      if (!navigator.clipboard?.readText) throw new Error('浏览器不支持直接读取剪贴板，请使用 Ctrl+V 粘贴');
      const text = await navigator.clipboard.readText();
      if (!text.trim()) throw new Error('剪贴板中没有可用的文本');
      if (text.length > 12000) throw new Error('剪贴板文本超过任务长度限制');
      return { name: '剪贴板文本', text };
    },
    pickAttachments: () => browserPickTextFiles(),
    pickWorkspace: async (agent?: string, explicitPath?: string) => {
      const target = explicitPath ?? window.prompt('请输入本地项目目录完整路径（例如 D:\\my-project）：');
      if (!target?.trim()) return null;
      return invokeWeb('pickWorkspace', agent, target.trim());
    },
    relocateWorkspace: async (workspaceId: string, explicitPath?: string) => {
      const target = explicitPath ?? window.prompt('请输入工作区搬家后的新本地目录完整路径：');
      if (!target?.trim()) return null;
      return invokeWeb('relocateWorkspace', workspaceId, target.trim());
    },
    pickClaudeExport: async (explicitFolder?: string) => {
      const target = explicitFolder ?? window.prompt('请输入已解压的 Claude 数据导出目录路径：');
      if (!target?.trim()) return false;
      return invokeWeb('pickClaudeExport', target.trim());
    },
    pickExecutable: async (agent: string, explicitPath?: string) => {
      const target = explicitPath ?? window.prompt(`请输入 ${agent} 执行程序路径（.exe）：`);
      if (!target?.trim()) return;
      return invokeWeb('pickExecutable', agent, target.trim());
    },
    knowledge: async (workspaceId: string, remove?: string, explicitFiles?: string[]) => {
      if (typeof remove === 'string' || Array.isArray(explicitFiles)) {
        return invokeWeb('knowledge', workspaceId, remove, explicitFiles);
      }
      const raw = window.prompt('请输入工程内的参考文件相对路径（多个用逗号分隔）：');
      if (!raw?.trim()) return undefined;
      const files = raw.split(',').map(item => item.trim()).filter(Boolean);
      return invokeWeb('knowledge', workspaceId, undefined, files);
    },
    subscribe(callback: () => void) {
      changeListeners.add(callback);
      sourceRefCount += 1;
      ensureEventSource();
      return () => {
        changeListeners.delete(callback);
        sourceRefCount = Math.max(0, sourceRefCount - 1);
        releaseEventSource();
      };
    },
    onClaudeTerminal(callback: (payload: any) => void) {
      terminalListeners.add(callback);
      sourceRefCount += 1;
      ensureEventSource();
      return () => {
        terminalListeners.delete(callback);
        sourceRefCount = Math.max(0, sourceRefCount - 1);
        releaseEventSource();
      };
    },
    onOpenBrowser(callback: (payload: any) => void) {
      browserListeners.add(callback);
      sourceRefCount += 1;
      ensureEventSource();
      return () => {
        browserListeners.delete(callback);
        sourceRefCount = Math.max(0, sourceRefCount - 1);
        releaseEventSource();
      };
    },
    onNavigateJob() {
      return () => {};
    },
    onBrowserActivity() {
      return () => {};
    },
    reconnect() {
      forceReconnect();
      notifyChangeListeners();
    },
  };

  return new Proxy({ mode: 'web' } as TrioDockApi, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop in overrides) return overrides[prop];
      return (...args: any[]) => invokeWeb(prop, ...args);
    },
  });
}

export const api: TrioDockApi = isDesktop
  ? (desktopBridge.mode ? desktopBridge : { ...desktopBridge, mode: 'desktop' })
  : createWebApi();
