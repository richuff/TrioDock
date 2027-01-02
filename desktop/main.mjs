import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, safeStorage, session, shell, Tray } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTrioDockService } from '../server/service.mjs';
import { startHttpServer } from '../server/http.mjs';
import { normalizeAllowedHosts, probeTailscale, resolveBindHost } from './remote-access.mjs';
import { createPreviewStore } from '../server/preview-builder.mjs';
import { installPreviews, createPreview, releasePreview } from './preview.mjs';
import { createSidebarBrowserController } from './sidebar-browser-ctl.mjs';
import { launchExternalBrowser } from './browser-bridge.mjs';

const packagedRuntime = app.isPackaged || process.env.TRIODOCK_PORTABLE === '1';
const distDir = join(import.meta.dirname, '../dist');

let win;
let service;
let httpServer;
let httpWarning = null;
let quitting = false;
let allowQuit = false;
let tray = null;
let activeSidebarWebContents = null;

function resolveTrayIcon() {
  const candidates = [
    app.isPackaged ? join(process.resourcesPath, 'triodock.ico') : join(import.meta.dirname, '../build/icon.ico'),
    join(distDir, 'icons/icon-192.png'),
  ];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    const img = nativeImage.createFromPath(p);
    if (!img.isEmpty()) {
      return p.endsWith('.ico') ? img : img.resize({ width: 32, height: 32, quality: 'best' });
    }
  }
  return nativeImage.createEmpty();
}

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    void createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function ensureTray() {
  if (tray && !tray.isDestroyed()) return tray;
  tray = new Tray(resolveTrayIcon());
  tray.setToolTip('TrioDock');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 TrioDock', click: () => showMainWindow() },
    { type: 'separator' },
    { label: '退出 TrioDock', click: () => { allowQuit = true; app.quit(); } },
  ]));
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  return tray;
}
const MAX_BG_BROWSER_WINDOWS = 6;
const bgBrowserWindows = new Map();

function destroyBgBrowserWindows() {
  for (const [, entry] of bgBrowserWindows) {
    try {
      if (entry.win && !entry.win.isDestroyed()) entry.win.destroy();
    } catch {}
  }
  bgBrowserWindows.clear();
}

function getOrCreateBgBrowserWindow(rawKey) {
  const key = String(rawKey || 'default').slice(0, 180) || 'default';
  const existing = bgBrowserWindows.get(key);
  if (existing?.win && !existing.win.isDestroyed()) {
    existing.lastUsedAt = Date.now();
    bgBrowserWindows.delete(key);
    bgBrowserWindows.set(key, existing);
    return existing.win;
  }
  if (existing) bgBrowserWindows.delete(key);

  while (bgBrowserWindows.size >= MAX_BG_BROWSER_WINDOWS) {
    const oldestKey = bgBrowserWindows.keys().next().value;
    const oldest = bgBrowserWindows.get(oldestKey);
    bgBrowserWindows.delete(oldestKey);
    try {
      if (oldest?.win && !oldest.win.isDestroyed()) oldest.win.destroy();
    } catch {}
  }

  const bgWin = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: {
      partition: 'persist:triodock-browser',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });
  const wc = bgWin.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void wc.loadURL(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  wc.on('will-navigate', (ev, url) => {
    if (!/^(?:https?:|about:blank)/i.test(url)) ev.preventDefault();
  });
  bgWin.on('closed', () => {
    const curr = bgBrowserWindows.get(key);
    if (curr?.win === bgWin) bgBrowserWindows.delete(key);
  });
  bgBrowserWindows.set(key, { win: bgWin, lastUsedAt: Date.now() });
  return bgWin;
}

function resolveSidebarWebContents(sessionKey) {
  const key = String(sessionKey || '').trim();
  if (key) {
    const entry = bgBrowserWindows.get(key);
    if (entry?.win && !entry.win.isDestroyed() && !entry.win.webContents.isDestroyed()) {
      entry.lastUsedAt = Date.now();
      return entry.win.webContents;
    }
    if (entry) bgBrowserWindows.delete(key);
  }
  if (activeSidebarWebContents && !activeSidebarWebContents.isDestroyed()) {
    return activeSidebarWebContents;
  }
  return null;
}

async function openSidebarBackgroundUrl(url, { sessionKey } = {}) {
  const bgWin = getOrCreateBgBrowserWindow(sessionKey);
  const wc = bgWin.webContents;
  const loadPromise = wc.loadURL(url).catch(err => {
    // Electron throws ERR_ABORTED when a site immediately redirects during initial load.
    if (err?.code === 'ERR_ABORTED') return;
    throw err;
  });
  let timer = null;
  await Promise.race([
    loadPromise,
    new Promise(resolve => {
      timer = setTimeout(resolve, 12_000);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
  return {
    url: wc.getURL() || url,
    title: wc.getTitle() || '',
    sessionKey: String(sessionKey || 'default'),
    background: true,
    ready: !wc.isDestroyed(),
  };
}

const sidebarBrowser = createSidebarBrowserController({
  getWebContents: resolveSidebarWebContents,
  openUrl: openSidebarBackgroundUrl,
  dataDir: app.getPath('userData'),
  onActivity: payload => {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('triodock:browser-activity', payload);
    }
  },
});

const desktopPlatform = {
  secretBox: {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: value => safeStorage.encryptString(value).toString('base64'),
    decrypt: value => safeStorage.decryptString(Buffer.from(value, 'base64')),
  },
  pickDirectory: async ({ title } = {}) => {
    const result = await dialog.showOpenDialog(win, { title, properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  },
  pickFiles: async ({ title, defaultPath, multi = false, filters } = {}) => {
    const result = await dialog.showOpenDialog(win, {
      title,
      defaultPath,
      filters,
      properties: ['openFile', ...(multi ? ['multiSelections'] : [])],
    });
    return result.canceled ? null : result.filePaths;
  },
  openExternal: url => shell.openExternal(url),
  openPath: path => shell.openPath(path),
  showItemInFolder: path => shell.showItemInFolder(path),
  sidebarBrowser,
  clipboardRead: () => clipboard.readText(),
  clipboardWrite: text => clipboard.writeText(text),
  browserFetch: async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'https:' || (parsed.hostname !== 'www.codebuddy.cn' && !parsed.hostname.endsWith('.codebuddy.cn'))) {
      throw new Error('Blocked browserFetch origin');
    }
    const ses = session.fromPartition('persist:triodock-browser');
    return ses.fetch(parsed.href, {
      ...init,
      credentials: 'include',
    });
  },
  chrome: command => {
    if (!win || win.isDestroyed()) return;
    if (command === 'min') win.minimize();
    if (command === 'max') win.isMaximized() ? win.unmaximize() : win.maximize();
    if (command === 'close') win.close();
  },
};

function registerIpc() {
  for (const action of service.allowedActions) {
    ipcMain.handle(`triodock:${action}`, (event, ...args) => {
      if (!win || event.sender.id !== win.webContents.id || event.senderFrame !== win.webContents.mainFrame) {
        throw new Error('Invalid caller');
      }
      return service.invoke(action, ...args);
    });
  }
  ipcMain.handle('triodock:set-taskbar-badge', (event, rawCount, dataUrl) => {
    if (!win || win.isDestroyed() || event.sender.id !== win.webContents.id || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Invalid caller');
    }
    const count = Math.max(0, Math.min(999, Math.floor(Number(rawCount) || 0)));
    if (process.platform === 'win32') {
      if (count <= 0) {
        win.setOverlayIcon(null, '');
      } else if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,')) {
        const img = nativeImage.createFromDataURL(dataUrl);
        if (!img.isEmpty()) win.setOverlayIcon(img, `${count} 条未读或待处理任务`);
      }
    } else if (typeof app.setBadgeCount === 'function') {
      app.setBadgeCount(count);
    }
    return true;
  });
}

async function reloadFocusedTarget(ignoreCache = false) {
  if (!win || win.isDestroyed()) return;
  const wv = activeSidebarWebContents && !activeSidebarWebContents.isDestroyed() ? activeSidebarWebContents : null;
  let targetWebview = Boolean(wv && wv.isFocused());
  if (!targetWebview && wv) {
    try {
      targetWebview = Boolean(await win.webContents.executeJavaScript(
        'Boolean(document.activeElement?.closest?.(".sidebar-browser"))',
        false,
      ));
    } catch {
      targetWebview = false;
    }
  }
  const target = targetWebview && wv ? wv : win.webContents;
  if (ignoreCache) target.reloadIgnoringCache();
  else target.reload();
}

function installAppMenu() {
  const template = [
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => { void reloadFocusedTarget(false); } },
        { label: 'Force Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => { void reloadFocusedTarget(true); } },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  installAppMenu();
  win = new BrowserWindow({
    title: 'TrioDock', width: 1312, height: 850, minWidth: 900, minHeight: 620,
    frame: false, show: false, backgroundColor: '#fbf8ff',
    icon: app.isPackaged ? join(process.resourcesPath, 'triodock.ico') : join(import.meta.dirname, '../build/icon.ico'),
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    delete params.allowpopups;
    params.partition = 'persist:triodock-browser';
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    const src = String(params.src || '');
    if (src && !/^https?:\/\//i.test(src)) event.preventDefault();
  });
  win.webContents.on('will-frame-navigate', event => {
    if (!event.isMainFrame && !event.url.startsWith('triodock-artifact://')) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      const preferred = service?.store?.get?.('preferences')?.externalBrowser === 'edge' ? 'edge' : 'chrome';
      void launchExternalBrowser(url, { preferred, fallbackOpen: shell.openExternal }).catch(() => void shell.openExternal(url));
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('did-attach-webview', (_event, contents) => {
    activeSidebarWebContents = contents;
    contents.on('destroyed', () => {
      if (activeSidebarWebContents === contents) activeSidebarWebContents = null;
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        // Keep window.open / target="_blank" links inside the sidebar webview so login & WebVPN cookies stay intact.
        void contents.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });
    contents.on('will-navigate', (ev, url) => {
      if (!/^https?:\/\//i.test(url)) ev.preventDefault();
    });
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.alt) return;
      const isReload = (input.key.toLowerCase() === 'r' && (input.control || input.meta)) || input.key === 'F5';
      if (!isReload) return;
      event.preventDefault();
      if (input.shift) contents.reloadIgnoringCache();
      else contents.reload();
    });
  });
  win.on('focus', () => {
    if (win && !win.isDestroyed()) win.flashFrame(false);
  });
  win.on('show', () => {
    if (win && !win.isDestroyed()) win.flashFrame(false);
  });
  win.on('close', event => {
    if (!allowQuit && !quitting) {
      event.preventDefault();
      ensureTray();
      win.hide();
    }
  });
  win.once('ready-to-show', () => {
    if (win && !win.isDestroyed()) {
      win.maximize();
      win.show();
    }
  });
  return win.loadFile(join(distDir, 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  app.on('second-instance', () => showMainWindow());
  app.whenReady().then(async () => {
    service = createTrioDockService({
      dataDir: app.getPath('userData'),
      tempDir: app.getPath('temp'),
      mode: 'desktop',
      nodeExecutable: packagedRuntime ? process.execPath : undefined,
      packagedRuntime,
      mcpScriptPath: join(import.meta.dirname, 'mcp.mjs'),
      platform: desktopPlatform,
      preview: { build: createPreview, release: releasePreview },
      getServerInfo: () => ({
        mode: 'desktop',
        httpEnabled: Boolean(httpServer),
        httpUrl: httpServer?.url || null,
        accessUrl: httpServer?.accessUrl || null,
        host: httpServer?.host || null,
        port: httpServer?.port || null,
        allowedHosts: httpServer?.allowedHosts || [],
        warning: httpWarning,
      }),
      onWebTokenReset: nextToken => {
        httpServer?.setToken?.(nextToken);
      },
      onRemoteConfigure: async (config, tailscale) => {
        await restartEmbeddedHttp(config, tailscale);
      },
    });

    service.events.on('changed', () => {
      if (win && !win.isDestroyed()) win.webContents.send('triodock:changed');
    });
    service.events.on('claude-terminal', payload => {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('triodock:claude-terminal', payload);
      }
    });
    service.events.on('open-browser', payload => {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('triodock:open-browser', payload);
      }
    });
    const attentionAgentNames = {
      claude: 'Claude', antigravity: 'Antigravity', codex: 'Codex', opencode: 'OpenCode', codebuddy: 'CodeBuddy', deepseek: 'DeepSeek',
    };
    service.events.on('job-attention', payload => {
      if (!win || win.isDestroyed() || win.isFocused()) return;
      // Quiet by default (Muse-style): rely on the subtle taskbar dot / in-app indicator
      // instead of firing Windows toast banners that flash the taskbar button.
      if (service?.store?.get?.('preferences')?.desktopNotifications !== true) return;
      try {
        if (!Notification.isSupported()) return;
        const name = attentionAgentNames[payload?.agent] || payload?.agent || 'Agent';
        const title = payload?.kind === 'done' ? `${name} 已完成`
          : payload?.kind === 'failed' ? `${name} 执行失败`
          : payload?.kind === 'approval' ? `${name} 等待审批`
          : `${name} 等待写入授权`;
        const body = [payload?.title, payload?.detail].filter(Boolean).join(' · ').slice(0, 140) || '点击返回 TrioDock 查看详情';
        const note = new Notification({ title, body, silent: true });
        note.on('click', () => {
          if (!win || win.isDestroyed()) return;
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
          const targetJob = payload?.job;
          if (targetJob?.id && targetJob?.agent && !win.webContents.isDestroyed()) {
            win.webContents.send('triodock:navigate-job', {
              jobId: targetJob.id,
              conversationId: targetJob.conversationId || targetJob.id,
              agent: targetJob.agent,
              workspaceId: targetJob.workspaceId || '',
              kind: payload?.kind || '',
              openApproval: payload?.kind === 'approval' || payload?.kind === 'permission',
              nonce: Date.now(),
            });
          }
        });
        note.show();
      } catch {}
    });

    await service.start();

    async function restartEmbeddedHttp(config, tailscale) {
      if (process.env.TRIODOCK_DISABLE_HTTP === '1') return;
      const port = Number(process.env.TRIODOCK_PORT || 3777);
      const webPreview = createPreviewStore({
        scheme: 'http',
        baseUrl: '',
        distDir: new URL('./', pathToFileURL(distDir).href + '/'),
      });
      const resolved = resolveBindHost({
        bindMode: config?.bindMode || 'loopback',
        tailscaleIpv4: tailscale?.ipv4 || null,
        envHost: process.env.TRIODOCK_HOST || '',
      });
      httpWarning = resolved.warning;
      const allowedHosts = [
        ...normalizeAllowedHosts(process.env.TRIODOCK_ALLOWED_HOSTS || ''),
        ...normalizeAllowedHosts(config?.allowedHosts || ''),
      ];
      const prevServer = httpServer;
      httpServer = null;
      if (prevServer) {
        try { await prevServer.close(); } catch {}
      }
      try {
        httpServer = await startHttpServer({
          service,
          preview: webPreview,
          distDir,
          host: resolved.host,
          port,
          allowedHosts,
          allowTailscale: process.env.TRIODOCK_ALLOW_TAILSCALE !== '0',
        });
      } catch (error) {
        if (resolved.host !== '127.0.0.1') {
          httpWarning = `无法绑定 ${resolved.host}:${port}（${error.code || error.message}），已安全回退至 127.0.0.1`;
          try {
            httpServer = await startHttpServer({
              service,
              preview: webPreview,
              distDir,
              host: '127.0.0.1',
              port,
              allowedHosts,
              allowTailscale: process.env.TRIODOCK_ALLOW_TAILSCALE !== '0',
            });
          } catch (fallbackError) {
            console.warn('Embedded HTTP server unavailable:', fallbackError.code || fallbackError.message);
          }
        } else {
          httpWarning = error.code || error.message;
          console.warn('Embedded HTTP server unavailable:', error.code || error.message);
        }
      }
    }

    if (process.env.TRIODOCK_DISABLE_HTTP !== '1') {
      const initialConfig = service.getRemoteConfig();
      const initialTailscale = initialConfig.bindMode === 'tailscale' ? await probeTailscale() : null;
      await restartEmbeddedHttp(initialConfig, initialTailscale);
    }

    installPreviews();
    registerIpc();
    ensureTray();
    await createWindow();
  }).catch(error => {
    dialog.showErrorBox('TrioDock 启动失败', error.stack || error.message);
    app.quit();
  });

  app.on('window-all-closed', () => {
    if (allowQuit || !tray) app.quit();
  });
  app.on('before-quit', event => {
    allowQuit = true;
    destroyBgBrowserWindows();
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
      tray = null;
    }
    if (quitting || !service) return;
    event.preventDefault();
    Promise.allSettled([httpServer?.close(), service.stop()]).finally(() => {
      quitting = true;
      app.quit();
    });
  });
}
