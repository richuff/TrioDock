// Cua Driver (trycua/cua) adapter: lets TrioDock expose native computer-use MCP tools
// without requiring Electron. All actions are executed through the local `cua-driver` CLI.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const IS_WINDOWS = process.platform === 'win32';
export const DEFAULT_CUA_SESSION = 'triodock';
// Each `cua-driver call` is a separate CLI process; a shared daemon session label is required so
// element tokens minted by get_window_state stay valid in the follow-up click/type call.
const SESSION_SAFE_TOOLS = new Set([
  'list_apps', 'list_windows', 'active_context', 'get_desktop_state', 'get_window_state', 'launch_app',
  'click', 'type_text', 'press_key', 'scroll', 'set_value', 'drag', 'hover', 'bring_to_front',
]);
const CALL_TIMEOUT_MS = 40_000;
const STATUS_TIMEOUT_MS = 8_000;
const MAX_SHOTS = 60;
const BINARY_NAME = IS_WINDOWS ? 'cua-driver.exe' : 'cua-driver';

export const CUA_ACTIONS = new Set([
  'computer_status',
  'computer_list_apps',
  'computer_list_windows',
  'computer_active_context',
  'computer_get_desktop_state',
  'computer_get_window_state',
  'computer_launch_app',
  'computer_click',
  'computer_type_text',
  'computer_press_key',
  'computer_scroll',
  'computer_set_value',
  'computer_drag',
  'computer_hover',
  'computer_bring_to_front',
  'computer_call',
]);

// Escape hatch tools that should never be reachable through the generic computer_call proxy.
export const CUA_CALL_BLOCKLIST = new Set(['kill_app', 'clipboard_read', 'set_config', 'start_recording', 'stop_recording']);

export const CUA_INSTALL_HINT = '安装 Cua Driver（PowerShell）：irm https://cua.ai/driver/install.ps1 | iex；文档：https://cua.ai/docs/cua-driver/quickstart';

function delay(ms) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export function resolveCuaBinary({ env = process.env, home = homedir() } = {}) {
  const candidates = [];
  if (env.CUA_DRIVER_PATH) candidates.push(env.CUA_DRIVER_PATH);
  if (env.CUA_DRIVER_RS_INSTALL_DIR) candidates.push(join(env.CUA_DRIVER_RS_INSTALL_DIR, BINARY_NAME));
  const localAppData = env.LOCALAPPDATA || (env.USERPROFILE ? join(env.USERPROFILE, 'AppData', 'Local') : '');
  if (localAppData) candidates.push(join(localAppData, 'Programs', 'Cua', 'cua-driver', 'bin', BINARY_NAME));
  const homeDir = env.USERPROFILE || home;
  if (homeDir) {
    candidates.push(join(homeDir, '.cua-driver', 'packages', 'current', BINARY_NAME));
    candidates.push(join(homeDir, '.cua-driver', 'bin', BINARY_NAME));
    candidates.push(join(homeDir, '.local', 'bin', BINARY_NAME));
  }
  const pathValue = env.PATH || env.Path || '';
  for (const entry of String(pathValue).split(IS_WINDOWS ? ';' : ':')) {
    const dir = entry.trim().replace(/^"|"$/g, '');
    if (dir) candidates.push(join(dir, BINARY_NAME));
  }
  for (const candidate of candidates) {
    try {
      if (candidate && existsSync(candidate)) return candidate;
    } catch { /* ignore invalid candidates */ }
  }
  return BINARY_NAME;
}

function pick(source, keys) {
  const out = {};
  for (const key of keys) {
    const value = source?.[key];
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

function execCapture(bin, args, { input = '', timeoutMs = CALL_TIMEOUT_MS, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(new Error(`Cua Driver 调用超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    timer.unref?.();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => {
      if (error?.code === 'ENOENT') finish(new Error(`未找到 Cua Driver（${bin}）。请先安装。${CUA_INSTALL_HINT}`));
      else finish(error);
    });
    child.on('close', code => finish(null, { code: code ?? 1, stdout, stderr }));
    try {
      if (input) child.stdin.write(input);
      child.stdin.end();
    } catch { /* child may have exited early */ }
  });
}

function isDaemonNotRunning(result) {
  const text = `${result?.stderr || ''}\n${result?.stdout || ''}`;
  return /daemon\s+(?:is\s+)?not\s+running/i.test(text);
}

export function createCuaComputer({ dataDir, env = process.env, binary, shotDir, runner, home = homedir() } = {}) {
  const bin = binary || resolveCuaBinary({ env, home });
  const shotsDir = shotDir || join(dataDir || join(homedir(), '.triodock'), 'computer-shots');
  const run = runner || ((args, options = {}) => execCapture(bin, args, { env, ...options }));

  // Cua Driver draws a virtual "agent cursor" overlay that jumps between elements and looks robotic.
  // TrioDock hides it per daemon session by default; set CUA_AGENT_CURSOR=show to keep it visible.
  const showAgentCursor = /^(1|true|yes|on|show|visible)$/i.test(String(env.CUA_AGENT_CURSOR || '').trim());
  const hiddenCursorSessions = new Set();

  async function hideAgentCursor(session) {
    if (showAgentCursor || !session || hiddenCursorSessions.has(session)) return;
    hiddenCursorSessions.add(session);
    try {
      const result = await run(['call', 'set_agent_cursor'], {
        input: JSON.stringify({ session, enabled: false }),
        timeoutMs: STATUS_TIMEOUT_MS,
      });
      if (result.code !== 0) hiddenCursorSessions.delete(session);
    } catch {
      hiddenCursorSessions.delete(session);
    }
  }

  function withSession(args) {
    if (args.session !== undefined) return args;
    return { ...args, session: DEFAULT_CUA_SESSION };
  }

  function prepareShot(name) {
    try {
      mkdirSync(shotsDir, { recursive: true });
      const files = readdirSync(shotsDir)
        .filter(file => /\.(png|jpe?g)$/i.test(file))
        .map(file => {
          const full = join(shotsDir, file);
          try { return { full, mtime: statSync(full).mtimeMs }; } catch { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime);
      for (const file of files.slice(Math.max(0, MAX_SHOTS - 1))) {
        try { unlinkSync(file.full); } catch {}
      }
    } catch { /* best-effort cleanup */ }
    return join(shotsDir, name);
  }

  async function daemonProbe() {
    try {
      const result = await run(['status'], { timeoutMs: STATUS_TIMEOUT_MS });
      const text = `${result.stdout}\n${result.stderr}`.trim();
      const running = result.code === 0 && /daemon is running/i.test(text) && !/not running/i.test(text);
      return { running, text };
    } catch (error) {
      return { running: false, text: error?.message || String(error) };
    }
  }

  async function waitForDaemon(attempts) {
    for (let i = 0; i < attempts; i++) {
      const probe = await daemonProbe();
      if (probe.running) return true;
      await delay(250);
    }
    return false;
  }

  async function ensureDaemon() {
    try { await run(['autostart', 'kick'], { timeoutMs: 10_000 }); } catch { /* fall through to serve */ }
    if (await waitForDaemon(12)) return true;
    try {
      const child = spawn(bin, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true, env });
      child.on('error', () => {});
      child.unref();
    } catch { /* ignore */ }
    return waitForDaemon(20);
  }

  async function callTool(tool, args = {}, { screenshot = false, shotName = '' } = {}) {
    const cliArgs = ['call'];
    let savedPath = '';
    if (screenshot) {
      savedPath = prepareShot(shotName || `${tool}-${Date.now()}.png`);
      cliArgs.push('--screenshot-out-file', savedPath);
    }
    cliArgs.push(tool);
    const input = JSON.stringify(args && typeof args === 'object' && !Array.isArray(args) ? args : {});
    const session = args && typeof args.session === 'string' ? args.session : '';
    if (tool !== 'set_agent_cursor') await hideAgentCursor(session);
    let result = await run(cliArgs, { input, timeoutMs: CALL_TIMEOUT_MS });
    if (result.code !== 0 && isDaemonNotRunning(result)) {
      if (await ensureDaemon()) {
        if (tool !== 'set_agent_cursor') await hideAgentCursor(session);
        result = await run(cliArgs, { input, timeoutMs: CALL_TIMEOUT_MS });
      }
    }
    if (result.code !== 0) {
      const detail = `${result.stderr || ''}\n${result.stdout || ''}`.trim();
      throw new Error(`Cua Driver 调用失败（${tool}）：${detail || `退出码 ${result.code}`}`);
    }
    const stdout = String(result.stdout || '').trim();
    let payload = null;
    if (stdout) {
      try { payload = JSON.parse(stdout); }
      catch { payload = { text: stdout }; }
    }
    if (payload === null || payload === undefined) payload = {};
    if (savedPath && existsSync(savedPath)) {
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) return { ...payload, savedPath };
      return { result: payload, savedPath };
    }
    return payload;
  }

  async function status() {
    let installed = true;
    let version = '';
    let error = '';
    try {
      const result = await run(['--version'], { timeoutMs: STATUS_TIMEOUT_MS });
      const text = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
      if (result.code !== 0) {
        installed = false;
        error = text;
      } else {
        version = String(result.stdout || '').trim();
      }
    } catch (err) {
      installed = false;
      error = err?.message || String(err);
    }
    let daemonRunning = false;
    let detail = '';
    let autostart = null;
    if (installed) {
      const probe = await daemonProbe();
      daemonRunning = probe.running;
      if (!probe.running) detail = probe.text;
      try {
        const result = await run(['autostart', 'status'], { timeoutMs: STATUS_TIMEOUT_MS });
        autostart = `${result.stdout || ''}\n${result.stderr || ''}`.trim() || null;
      } catch { /* optional */ }
    }
    return {
      installed,
      version: version || null,
      binary: bin,
      daemonRunning,
      ready: installed && daemonRunning,
      autostart,
      ...(detail ? { detail } : {}),
      ...(!installed ? { error: error || 'Cua Driver 未安装', hint: CUA_INSTALL_HINT } : {}),
      ...(installed && !daemonRunning ? { hint: '守护进程未运行；调用桌面工具时会尝试自动启动（cua-driver autostart kick / serve）' } : {}),
    };
  }

  async function handle(action, rawInput = {}) {
    const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput : {};
    switch (action) {
      case 'computer_status':
        return status();
      case 'computer_call': {
        const tool = String(input.tool || '').trim();
        if (!/^[a-z][a-z0-9_]*$/.test(tool)) {
          throw new Error('computer_call 需要合法的 tool 名称（可通过 cua-driver list-tools 查看可用工具）');
        }
        if (CUA_CALL_BLOCKLIST.has(tool)) {
          throw new Error(`出于安全考虑，computer_call 不允许调用 ${tool}；请使用对应的专用 computer_* 工具`);
        }
        const args = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? { ...input.args } : {};
        if (SESSION_SAFE_TOOLS.has(tool) && args.session === undefined) args.session = DEFAULT_CUA_SESSION;
        const capture = tool === 'get_desktop_state' || tool === 'get_window_state';
        return callTool(tool, args, { screenshot: capture, shotName: `${tool}-${Date.now()}.png` });
      }
      case 'computer_list_apps':
        return callTool('list_apps', withSession(pick(input, ['defaults_only', 'session'])));
      case 'computer_list_windows':
        return callTool('list_windows', withSession(pick(input, ['app', 'pid', 'on_screen_only', 'session'])));
      case 'computer_active_context':
        return callTool('active_context', withSession(pick(input, ['session'])));
      case 'computer_get_desktop_state': {
        const args = withSession(pick(input, ['display_id', 'max_image_dimension', 'metadata_only', 'region', 'display_only', 'session']));
        return callTool('get_desktop_state', args, {
          screenshot: !args.metadata_only && !args.display_only,
          shotName: `desktop-${Date.now()}.png`,
        });
      }
      case 'computer_get_window_state': {
        const args = withSession(pick(input, [
          'pid', 'window_id', 'query', 'max_elements', 'include_screenshot', 'include_accessibility_tree',
          'max_image_dimension', 'since', 'session', 'tree_format', 'display_only', 'max_depth', 'timeout_ms', 'full_output', 'region',
        ]));
        return callTool('get_window_state', args, {
          screenshot: args.include_screenshot !== false && args.display_only !== true,
          shotName: `window-${args.pid ?? 'app'}-${args.window_id ?? 'win'}-${Date.now()}.png`,
        });
      }
      case 'computer_launch_app':
        return callTool('launch_app', withSession(pick(input, [
          'name', 'path', 'launch_path', 'bundle_id', 'aumid', 'urls', 'additional_arguments',
          'start_minimized', 'creates_new_application_instance', 'session',
        ])));
      case 'computer_click':
        return callTool('click', withSession(pick(input, [
          'pid', 'window_id', 'element_token', 'x', 'y', 'scope', 'button', 'count', 'action', 'modifier',
          'delivery_mode', 'session', 'ui_tree_revision', 'capture_id', 'coordinate_space', 'target',
        ])));
      case 'computer_type_text':
        return callTool('type_text', withSession(pick(input, [
          'pid', 'window_id', 'element_token', 'x', 'y', 'text', 'scope', 'literal', 'delay_ms', 'delivery_mode',
          'session', 'ui_tree_revision', 'capture_id', 'coordinate_space', 'target',
        ])));
      case 'computer_press_key':
        return callTool('press_key', withSession(pick(input, [
          'pid', 'window_id', 'element_token', 'x', 'y', 'key', 'modifiers', 'scope', 'delivery_mode',
          'session', 'ui_tree_revision', 'capture_id', 'coordinate_space', 'target',
        ])));
      case 'computer_scroll':
        return callTool('scroll', withSession(pick(input, [
          'pid', 'window_id', 'element_token', 'direction', 'amount', 'by', 'x', 'y', 'scope', 'delivery_mode',
          'session', 'ui_tree_revision', 'capture_id', 'coordinate_space', 'target',
        ])));
      case 'computer_set_value':
        return callTool('set_value', withSession(pick(input, [
          'element_token', 'pid', 'window_id', 'value', 'delivery_mode', 'session', 'ui_tree_revision',
        ])));
      case 'computer_drag':
        return callTool('drag', withSession(pick(input, [
          'pid', 'window_id', 'from_x', 'from_y', 'to_x', 'to_y', 'path', 'duration_ms', 'steps', 'button', 'modifier',
          'scope', 'delivery_mode', 'session', 'ui_tree_revision', 'capture_id', 'coordinate_space', 'target',
        ])));
      case 'computer_hover':
        return callTool('hover', withSession(pick(input, [
          'pid', 'window_id', 'x', 'y', 'scope', 'delivery_mode', 'session', 'capture_id', 'coordinate_space', 'target',
        ])));
      case 'computer_bring_to_front':
        return callTool('bring_to_front', withSession(pick(input, ['pid', 'window_id', 'session'])));
      default:
        throw new Error(`未知的 computer 操作: ${action}`);
    }
  }

  return { binary: bin, shotsDir, status, callTool, handle, ensureDaemon };
}
