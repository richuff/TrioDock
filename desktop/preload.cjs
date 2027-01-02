const { contextBridge, ipcRenderer } = require('electron');

const allowed = [
  'readFile', 'listWorkspaceFiles', 'openPath', 'openExternal', 'externalBrowserStatus', 'serverInfo',
  'preview', 'releasePreview', 'snapshot', 'readNativeHistory', 'readNativeCodexChanges', 'setConversationArchive', 'refreshNativeHistory', 'pickClaudeExport', 'events', 'connect', 'discover', 'pickWorkspace', 'knowledge', 'gitState', 'gitWorkspaceStatus', 'gitWorkspaceDiff', 'workspaceSharing', 'removeWorkspace', 'relocateWorkspace', 'pickExecutable',
  'route', 'preferences', 'claudeKey', 'claudeTerminal', 'openClaudeDesktop', 'prefillClaudeDesktop', 'loginCodex', 'cancelCodexLogin', 'mcpConfig', 'configureNativeMcp', 'submit', 'continueCodex', 'continueAgent', 'continueImported', 'cancel', 'retry', 'approve', 'promptQueue', 'searchConversations',
  'pickAttachments', 'removeAttachment', 'pasteAttachment', 'saveImageAttachment', 'claudeModels', 'antigravityModels', 'codexModels', 'opencodeModels', 'codebuddyModels', 'deepseekModels',
  'claudeProviders', 'claudeSaveProvider', 'claudeDeleteProvider', 'claudeSetActiveProvider', 'claudeTestProvider',
  'codexProviders', 'codexHomeProviders', 'codexSaveProvider', 'codexDeleteProvider', 'codexSetActiveProvider', 'codexTestProvider',
  'deepseekProviders', 'deepseekSaveProvider', 'deepseekDeleteProvider', 'deepseekSyncProviders', 'deepseekSetDefaultModel', 'deepseekFetchProviderModels',
  'terminal', 'pipelines', 'savePipeline', 'startPipeline', 'handoff', 'startHandoff', 'replay', 'manualOpen', 'manualComplete', 'openFolder', 'copy', 'chrome',
  'balances', 'balance', 'contextStats', 'predictNextPrompt',
  'remoteStatus', 'remoteConfigure', 'remoteResetToken',
  'sshStatus', 'sshStartBackend', 'sshTest', 'sshHealthCheck', 'sshSessionStart', 'sshSessionClose', 'sshExec', 'sshHistory',
  'extensionsSnapshot', 'extensionTogglePlugin', 'extensionCreateSamplePlugin', 'extensionPluginSpec', 'extensionReadSkill', 'extensionSyncMcp',
  'obsidianList', 'obsidianSearch', 'obsidianRead', 'obsidianWrite', 'obsidianOpen',
  'hubSnapshot', 'hubCheckin', 'hubCreateTask', 'hubClaimTask', 'hubReportProgress', 'hubFinishTask', 'hubUpdateTask', 'hubDeleteTask', 'hubRestoreTask', 'hubClearOffline',
];

contextBridge.exposeInMainWorld('triodock', {
  mode: 'desktop',
  ...Object.fromEntries(allowed.map(action => [action, (...args) => ipcRenderer.invoke(`triodock:${action}`, ...args)])),
  subscribe(callback) {
    const listener = () => callback();
    ipcRenderer.on('triodock:changed', listener);
    return () => ipcRenderer.removeListener('triodock:changed', listener);
  },
  onClaudeTerminal(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('triodock:claude-terminal', listener);
    return () => ipcRenderer.removeListener('triodock:claude-terminal', listener);
  },
  onOpenBrowser(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('triodock:open-browser', listener);
    return () => ipcRenderer.removeListener('triodock:open-browser', listener);
  },
  onNavigateJob(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('triodock:navigate-job', listener);
    return () => ipcRenderer.removeListener('triodock:navigate-job', listener);
  },
  setTaskbarBadge(count, dataUrl) {
    return ipcRenderer.invoke('triodock:set-taskbar-badge', count, dataUrl);
  },
  onBrowserActivity(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('triodock:browser-activity', listener);
    return () => ipcRenderer.removeListener('triodock:browser-activity', listener);
  },
});
