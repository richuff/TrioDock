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
let reconnectAttempts = 0;
let hadDisconnect = false;
const changeListeners = new Set<() => void>();
const terminalListeners = new Set<(payload: any) => void>();
const browserListeners = new Set<(payload: any) => void>();

function closeEventSource() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  sharedSource?.close();
  sharedSource = null;
}

function ensureEventSource(forceReconnect = false) {
  if (typeof EventSource === 'undefined') return;
  if (forceReconnect) closeEventSource();
  if (sharedSource && sharedSource.readyState !== EventSource.CLOSED) return;
  if (sharedSource && sharedSource.readyState === EventSource.CLOSED) {
    sharedSource.close();
    sharedSource = null;
  }
  const source = new EventSource('/api/events', { withCredentials: true });
  source.addEventListener('connected', () => {
    reconnectAttempts = 0;
    if (hadDisconnect) {
      hadDisconnect = false;
      for (const listener of changeListeners) listener();
    }
  });
  source.addEventListener('changed', () => {
    for (const listener of changeListeners) listener();
  });
  source.addEventListener('claude-terminal', event => {
    try {
      const payload = JSON.parse((event as MessageEvent).data);
      for (const listener of terminalListeners) listener(payload);
    } catch {
      // Ignore malformed terminal chunk
    }
  });
  source.addEventListener('open-browser', event => {
    try {
      const payload = JSON.parse((event as MessageEvent).data);
      for (const listener of browserListeners) listener(payload);
    } catch {
      // Ignore malformed browser event
    }
  });
  source.onerror = () => {
    hadDisconnect = true;
    if (source.readyState === EventSource.CLOSED && sharedSource === source) {
      source.close();
      sharedSource = null;
      if (sourceRefCount > 0 && !reconnectTimer) {
        const delay = Math.min(15_000, 1500 * Math.pow(1.6, Math.min(reconnectAttempts++, 5)));
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          if (sourceRefCount > 0) ensureEventSource();
        }, delay);
      }
    }
  };
  sharedSource = source;
}

function releaseEventSource() {
  if (sourceRefCount > 0) return;
  closeEventSource();
}

async function invokeWeb(action: string, ...args: any[]) {
  const response = await fetch('/api/invoke', {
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
  const response = await fetch('/api/auth', {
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

function browserPickTextFiles(): Promise<Array<Record<string, any>>> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.onchange = async () => {
      const files = [...(input.files || [])];
      if (files.length > 8) {
        reject(new Error('一次最多选择 8 个附件'));
        return;
      }
      try {
        const items = await Promise.all(files.map(async file => {
          if (/^image\/(png|jpeg|jpg|gif|webp|bmp)$/i.test(file.type)) {
            if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} 图片超过 10MB 限制`);
            const dataUrl = await new Promise<string>((res, rej) => {
              const reader = new FileReader();
              reader.onload = () => res(String(reader.result || ''));
              reader.onerror = () => rej(new Error(`读取 ${file.name} 失败`));
              reader.readAsDataURL(file);
            });
            const comma = dataUrl.indexOf(',');
            const dataBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
            return invokeWeb('saveImageAttachment', { name: file.name, mimeType: file.type, dataBase64 });
          }
          if (file.size > 49152) throw new Error(`${file.name} 超过文本附件大小限制`);
          const text = await file.text();
          if (!text.trim() || text.includes('\0')) throw new Error(`${file.name} 不是可用的文本或图片附件`);
          return { name: file.name, text };
        }));
        resolve(items);
      } catch (error) {
        reject(error);
      }
    };
    input.oncancel = () => resolve([]);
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
