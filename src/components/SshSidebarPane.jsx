import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Square,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { api } from '../client/api';

function formatUptime(sec) {
  const s = Number(sec) || 0;
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export function SshSidebarPane({ visible }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');
  const [selectedServer, setSelectedServer] = useState('');
  const [testResults, setTestResults] = useState({});
  const [healthResults, setHealthResults] = useState({});
  const [command, setCommand] = useState('');
  const [runningCmd, setRunningCmd] = useState(false);
  const [logs, setLogs] = useState({});
  const [history, setHistory] = useState([]);
  const logEndRef = useRef(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await api.sshStatus();
      setStatus(next);
      setSelectedServer(prev => {
        if (prev && next?.servers?.some(s => s.name === prev)) return prev;
        return next?.servers?.[0]?.name || '';
      });
    } catch (err) {
      setError(err?.message || '读取 SSH 状态失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void loadStatus();
  }, [visible, loadStatus]);

  useEffect(() => {
    if (!visible || !selectedServer) return;
    let cancelled = false;
    api.sshHistory(selectedServer, 8)
      .then(items => { if (!cancelled && Array.isArray(items)) setHistory(items); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [visible, selectedServer, status?.running]);

  const activeSessions = Array.isArray(status?.sessions) ? status.sessions : [];
  const selectedSession = activeSessions.find(s => s.server === selectedServer) || null;
  const serverLogs = logs[selectedServer] || [];

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [serverLogs.length]);

  const handleStartBackend = async () => {
    setBusyAction('start');
    setError('');
    try {
      await api.sshStartBackend();
      await loadStatus();
    } catch (err) {
      setError(err?.message || '启动 agy-ssh-desktop 后端失败');
    } finally {
      setBusyAction('');
    }
  };

  const handleTest = async (serverName) => {
    setBusyAction(`test:${serverName}`);
    setError('');
    try {
      const res = await api.sshTest(serverName);
      setTestResults(prev => ({ ...prev, [serverName]: res }));
      if (!status?.running) await loadStatus();
    } catch (err) {
      setTestResults(prev => ({ ...prev, [serverName]: { ok: false, err: err?.message || '连接失败' } }));
    } finally {
      setBusyAction('');
    }
  };

  const handleHealth = async (serverName) => {
    setBusyAction(`health:${serverName}`);
    setError('');
    setSelectedServer(serverName);
    try {
      const res = await api.sshHealthCheck(serverName, false);
      setHealthResults(prev => ({ ...prev, [serverName]: res }));
      await loadStatus();
    } catch (err) {
      setHealthResults(prev => ({ ...prev, [serverName]: { ok: false, error: err?.message || '体检失败' } }));
    } finally {
      setBusyAction('');
    }
  };

  const handleStartSession = async (serverName) => {
    setBusyAction(`session:${serverName}`);
    setError('');
    setSelectedServer(serverName);
    try {
      await api.sshSessionStart(serverName);
      await loadStatus();
    } catch (err) {
      setError(err?.message || '打开持久会话失败');
    } finally {
      setBusyAction('');
    }
  };

  const handleCloseSession = async (sessionId) => {
    setBusyAction(`close:${sessionId}`);
    setError('');
    try {
      await api.sshSessionClose(sessionId);
      await loadStatus();
    } catch (err) {
      setError(err?.message || '关闭会话失败');
    } finally {
      setBusyAction('');
    }
  };

  const handleRunCommand = async (rawCmd) => {
    const cmd = String(rawCmd ?? command).trim();
    if (!cmd || !selectedServer || runningCmd) return;
    setRunningCmd(true);
    setError('');
    try {
      const res = await api.sshExec({
        server: selectedServer,
        session: selectedSession?.id || undefined,
        command: cmd,
      });
      setLogs(prev => ({
        ...prev,
        [selectedServer]: [
          ...(prev[selectedServer] || []).slice(-39),
          { id: `${Date.now()}-${Math.random()}`, command: cmd, ...res, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }) },
        ],
      }));
      setCommand('');
      void loadStatus();
      api.sshHistory(selectedServer, 8).then(items => { if (Array.isArray(items)) setHistory(items); }).catch(() => {});
    } catch (err) {
      setLogs(prev => ({
        ...prev,
        [selectedServer]: [
          ...(prev[selectedServer] || []).slice(-39),
          { id: `${Date.now()}-${Math.random()}`, command: cmd, ok: false, code: -1, stdout: '', stderr: err?.message || '执行失败', ms: 0, time: new Date().toLocaleTimeString('zh-CN', { hour12: false }) },
        ],
      }));
    } finally {
      setRunningCmd(false);
    }
  };

  const servers = Array.isArray(status?.servers) ? status.servers : [];
  const mcp = status?.mcp || {};

  return (
    <div className="ssh-pane" hidden={!visible}>
      <div className="ssh-pane-header">
        <span className={`ssh-status-pill${status?.running ? ' is-online' : status?.installed === false ? ' is-missing' : ''}`}>
          {status?.running ? <Wifi size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
          <span>
            {status?.running
              ? `已连接 :${status.port}`
              : status?.installed === false
                ? '未检测到服务'
                : '未启动'}
          </span>
          {status?.running && status?.uptime > 0 && <em className="ssh-uptime">{formatUptime(status.uptime)}</em>}
        </span>
        <div className="ssh-header-actions">
          {!status?.running && status?.installed !== false && (
            <button
              type="button"
              className="ssh-btn ssh-btn-primary"
              disabled={busyAction === 'start'}
              onClick={handleStartBackend}
            >
              {busyAction === 'start' ? <Loader2 size={12} className="spin" /> : <Play size={11} />}
              <span>启动</span>
            </button>
          )}
          <button
            type="button"
            className="ssh-icon-btn"
            title="刷新状态与服务器"
            aria-label="刷新 SSH 状态"
            disabled={loading}
            onClick={loadStatus}
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {error && <div className="ssh-error-banner" role="alert">{error}</div>}

      <div className="ssh-server-list" role="list" aria-label="SSH 服务器列表">
        {servers.length === 0 && !loading && (
          <div className="ssh-empty">
            <Server size={18} aria-hidden="true" />
            <span>{status?.installed === false ? '未找到 D:\\Mygit\\agy-ssh-desktop' : '~/.agy-ssh/servers.json 中暂无服务器'}</span>
          </div>
        )}
        {servers.map(srv => {
          const isSelected = srv.name === selectedServer;
          const srvSessions = activeSessions.filter(s => s.server === srv.name);
          const testRes = testResults[srv.name];
          const healthRes = healthResults[srv.name];
          return (
            <div
              key={srv.name}
              role="listitem"
              className={`ssh-server-card${isSelected ? ' is-selected' : ''}`}
              onClick={() => setSelectedServer(srv.name)}
            >
              <div className="ssh-server-top">
                <div className="ssh-server-meta">
                  <strong className="ssh-server-name">{srv.name}</strong>
                  <span className="ssh-server-endpoint">
                    {srv.user ? `${srv.user}@` : ''}{srv.host || '-'}{srv.port && srv.port !== 22 ? `:${srv.port}` : ''}
                  </span>
                </div>
                {srvSessions.length > 0 && (
                  <span className="ssh-session-badge" title="活跃持久会话数">
                    {srvSessions.length} 会话
                  </span>
                )}
              </div>
              {srv.note && <div className="ssh-server-note">{srv.note}</div>}
              <div className="ssh-server-actions" onClick={e => e.stopPropagation()}>
                <button
                  type="button"
                  className="ssh-mini-btn"
                  disabled={busyAction === `test:${srv.name}`}
                  onClick={() => handleTest(srv.name)}
                >
                  {busyAction === `test:${srv.name}` ? <Loader2 size={11} className="spin" /> : <Wifi size={11} />}
                  <span>测试</span>
                </button>
                <button
                  type="button"
                  className="ssh-mini-btn"
                  disabled={busyAction === `health:${srv.name}`}
                  onClick={() => handleHealth(srv.name)}
                >
                  {busyAction === `health:${srv.name}` ? <Loader2 size={11} className="spin" /> : <Activity size={11} />}
                  <span>体检</span>
                </button>
                <button
                  type="button"
                  className="ssh-mini-btn"
                  disabled={busyAction === `session:${srv.name}`}
                  onClick={() => handleStartSession(srv.name)}
                >
                  {busyAction === `session:${srv.name}` ? <Loader2 size={11} className="spin" /> : <Terminal size={11} />}
                  <span>会话</span>
                </button>
              </div>
              {testRes && (
                <div className={`ssh-inline-result${testRes.ok ? ' is-ok' : ' is-err'}`}>
                  {testRes.ok ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
                  <span>{testRes.ok ? '连通正常' : (testRes.err || '连接失败')}</span>
                </div>
              )}
              {healthRes && (
                <div className={`ssh-health-box${healthRes.ok ? '' : ' is-err'}`}>
                  {healthRes.ok ? (
                    <>
                      {healthRes.uptime && <div><strong>负载：</strong>{healthRes.uptime}</div>}
                      {healthRes.disk && <div><strong>磁盘：</strong>{healthRes.disk}</div>}
                      {healthRes.memory && <pre>{healthRes.memory}</pre>}
                    </>
                  ) : (
                    <span>{healthRes.error || '体检失败'}</span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {selectedServer && (
        <div className="ssh-terminal-box">
          <div className="ssh-terminal-head">
            <div className="ssh-terminal-title">
              <Terminal size={12} aria-hidden="true" />
              <strong>{selectedServer}</strong>
              {selectedSession && (
                <span className="ssh-session-alias" title={selectedSession.cwd || ''}>
                  {selectedSession.alias || selectedSession.name || 'session'}
                </span>
              )}
            </div>
            <div className="ssh-header-actions">
              {selectedSession && (
                <button
                  type="button"
                  className="ssh-icon-btn"
                  title="关闭当前持久会话"
                  aria-label="关闭持久会话"
                  disabled={busyAction === `close:${selectedSession.id}`}
                  onClick={() => handleCloseSession(selectedSession.id)}
                >
                  <Square size={11} />
                </button>
              )}
              {serverLogs.length > 0 && (
                <button
                  type="button"
                  className="ssh-icon-btn"
                  title="清空输出"
                  aria-label="清空输出"
                  onClick={() => setLogs(prev => ({ ...prev, [selectedServer]: [] }))}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="ssh-terminal-output" aria-live="polite">
            {serverLogs.length === 0 ? (
              <div className="ssh-terminal-placeholder">
                {selectedSession
                  ? `会话已就绪${selectedSession.cwd ? ` (${selectedSession.cwd})` : ''}，输入命令按 Enter 执行。`
                  : '输入命令后会自动连接并在远端执行。'}
              </div>
            ) : (
              serverLogs.map(entry => (
                <div key={entry.id} className="ssh-log-entry">
                  <div className="ssh-log-cmd">
                    <span className="ssh-log-prompt">$</span>
                    <code>{entry.command}</code>
                    <span className={`ssh-log-meta${entry.ok ? '' : ' is-err'}`}>
                      {entry.code !== undefined ? `exit ${entry.code}` : ''}{entry.ms ? ` · ${entry.ms}ms` : ''}
                    </span>
                    <button
                      type="button"
                      className="ssh-log-quote-btn"
                      title="引用此命令输出到主对话"
                      onClick={() => {
                        const out = [entry.stdout, entry.stderr].filter(Boolean).join('\n').trim().slice(0, 2200);
                        const snippet = `\`\`\`bash\n$ ${entry.command}\n${out}\n\`\`\``;
                        window.dispatchEvent(new CustomEvent('triodock:insert-composer', { detail: { text: snippet } }));
                      }}
                    >
                      引用
                    </button>
                  </div>
                  {entry.stdout && <pre className="ssh-log-stdout">{entry.stdout}</pre>}
                  {entry.stderr && <pre className="ssh-log-stderr">{entry.stderr}</pre>}
                </div>
              ))
            )}
            <div ref={logEndRef} />
          </div>

          <div className="ssh-history-chips" aria-label="快捷命令与历史">
            {['ls -la', 'git status', 'df -h', 'free -h', 'docker ps'].map(cmd => (
              <button
                key={`preset:${cmd}`}
                type="button"
                className="ssh-history-chip is-preset"
                title={`填入：${cmd}`}
                onClick={() => setCommand(cmd)}
              >
                {cmd}
              </button>
            ))}
            {history.slice(0, 4).map((item, idx) => (
              <button
                key={`${item.command}-${idx}`}
                type="button"
                className="ssh-history-chip"
                title={item.command}
                onClick={() => setCommand(item.command)}
              >
                {item.command}
              </button>
            ))}
          </div>

          <form
            className="ssh-cmd-form"
            onSubmit={e => {
              e.preventDefault();
              void handleRunCommand();
            }}
          >
            <input
              type="text"
              className="ssh-cmd-input"
              placeholder={`在 ${selectedServer} 上执行命令...`}
              value={command}
              disabled={runningCmd}
              onChange={e => setCommand(e.target.value)}
            />
            <button type="submit" className="ssh-btn ssh-btn-primary" disabled={runningCmd || !command.trim()}>
              {runningCmd ? <Loader2 size={12} className="spin" /> : <span>执行</span>}
            </button>
          </form>
        </div>
      )}

      <div className="ssh-mcp-footer">
        <span className="ssh-mcp-label">MCP 接入：</span>
        {[
          ['Claude', mcp.claude, ''],
          ['Codex', mcp.codex, ''],
          ['OpenCode', mcp.opencode, ''],
          ['CodeBuddy', mcp.codebuddy, ''],
          ['DeepSeek', Boolean(mcp.deepseek), mcp.deepseek ? '已在 DSH ACP 配置中检测到 agy-ssh' : '尚未在 DSH ACP 配置中检测到 agy-ssh'],
        ].map(([label, ok, tip]) => (
          <span key={label} className={`ssh-mcp-chip${ok ? ' is-ok' : ''}`} title={tip || undefined}>
            {ok ? '●' : '○'} {label}
          </span>
        ))}
      </div>
    </div>
  );
}
