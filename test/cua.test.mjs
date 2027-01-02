import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  CUA_ACTIONS,
  CUA_CALL_BLOCKLIST,
  DEFAULT_CUA_SESSION,
  createCuaComputer,
  resolveCuaBinary,
} from '../desktop/cua.mjs';
import { createTrioDockService } from '../server/service.mjs';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function createFakeCua() {
  const calls = [];
  let mode = 'ok';
  let lastKick = 0;
  const runner = async (args, options = {}) => {
    calls.push({ args: [...args], input: options.input || '' });
    const [first, second] = args;
    if (first === '--version') return { code: 0, stdout: 'cua-driver 0.91.0\n', stderr: '' };
    if (first === 'status') {
      const running = mode !== 'stopped';
      return running
        ? { code: 0, stdout: 'Cua Driver daemon is running\n', stderr: '' }
        : { code: 1, stdout: '', stderr: 'Cua Driver daemon is not running\n' };
    }
    if (first === 'autostart' && second === 'status') return { code: 0, stdout: 'registered (running)\n', stderr: '' };
    if (first === 'autostart' && second === 'kick') {
      lastKick += 1;
      mode = 'ok';
      return { code: 0, stdout: 'started\n', stderr: '' };
    }
    if (first === 'call') {
      if (mode === 'stopped') return { code: 1, stdout: '', stderr: 'Cua Driver daemon is not running\n' };
      const shotIndex = args.indexOf('--screenshot-out-file');
      const shotPath = shotIndex >= 0 ? args[shotIndex + 1] : '';
      const tool = args[args.length - 1];
      if (tool === 'kill_app') return { code: 0, stdout: '{}', stderr: '' };
      if (shotPath) {
        mkdirSync(join(shotPath, '..'), { recursive: true });
        writeFileSync(shotPath, TINY_PNG);
      }
      if (tool === 'get_window_state') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            app_name: 'Calculator', pid: 123, window_id: 456, snapshot_id: 's00000001',
            tree_markdown: '- Window "Calculator"\n  - [7] Button "Six"\n  - [8] Button "Equals"',
            screenshot_width: 10, screenshot_height: 10,
          }),
        };
      }
      if (tool === 'get_desktop_state') {
        return {
          code: 0, stderr: '',
          stdout: JSON.stringify({ display: 'primary', screen_width: 2560, screen_height: 1600, screenshot_width: 10, screenshot_height: 10 }),
        };
      }
      if (tool === 'click') return { code: 0, stderr: '', stdout: JSON.stringify({ ok: true, summary: 'performed UIA Invoke' }) };
      if (tool === 'list_windows') {
        return { code: 0, stderr: '', stdout: JSON.stringify({ windows: mode === 'stopped' ? [] : [{ pid: 123, window_id: 456, title: 'Calculator' }] }) };
      }
      return { code: 0, stderr: '', stdout: JSON.stringify({ ok: true, tool }) };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { runner, calls, setMode: next => { mode = next; }, get lastKick() { return lastKick; } };
}

test('resolveCuaBinary honors CUA_DRIVER_PATH and the Windows default install layout', () => {
  const root = mkdtempSync(join(tmpdir(), 'triodock-cua-bin-'));
  try {
    const installDir = join(root, 'Local', 'Programs', 'Cua', 'cua-driver', 'bin');
    mkdirSync(installDir, { recursive: true });
    const exe = join(installDir, 'cua-driver.exe');
    writeFileSync(exe, '');
    assert.equal(resolveCuaBinary({ env: { LOCALAPPDATA: join(root, 'Local') }, home: root }), exe);
    const custom = join(root, 'custom', 'cua-driver.exe');
    mkdirSync(join(root, 'custom'), { recursive: true });
    writeFileSync(custom, '');
    assert.equal(resolveCuaBinary({ env: { CUA_DRIVER_PATH: custom, LOCALAPPDATA: join(root, 'Local') }, home: root }), custom);
    assert.equal(resolveCuaBinary({ env: { LOCALAPPDATA: join(root, 'none') }, home: join(root, 'empty') }), 'cua-driver.exe');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cua controller maps computer_* actions, keeps a stable daemon session, and inlines screenshots', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triodock-cua-unit-'));
  try {
    const fake = createFakeCua();
    const cua = createCuaComputer({ dataDir: join(root, 'data'), runner: fake.runner, binary: 'cua-driver.exe', env: {} });
    assert.ok(CUA_ACTIONS.has('computer_click'));
    assert.ok(CUA_CALL_BLOCKLIST.has('kill_app'));

    const st = await cua.status();
    assert.equal(st.installed, true);
    assert.equal(st.version, 'cua-driver 0.91.0');
    assert.equal(st.daemonRunning, true);
    assert.equal(st.ready, true);

    const windowState = await cua.handle('computer_get_window_state', { pid: 123, window_id: 456 });
    assert.equal(windowState.snapshot_id, 's00000001');
    assert.ok(windowState.savedPath && existsSync(windowState.savedPath));
    assert.equal(readFileSync(windowState.savedPath).length, TINY_PNG.length);
    const stateCall = fake.calls.find(c => c.args.includes('get_window_state'));
    assert.equal(JSON.parse(stateCall.input).session, DEFAULT_CUA_SESSION);
    assert.equal(JSON.parse(stateCall.input).pid, 123);
    assert.ok(stateCall.args.includes('--screenshot-out-file'));

    // The virtual agent cursor overlay is hidden once per session before the first real tool call.
    const hideCall = fake.calls.find(c => c.args.at(-1) === 'set_agent_cursor');
    assert.ok(hideCall);
    assert.deepEqual(JSON.parse(hideCall.input), { session: DEFAULT_CUA_SESSION, enabled: false });
    const hideCount = () => fake.calls.filter(c => c.args.at(-1) === 'set_agent_cursor').length;
    assert.equal(hideCount(), 1);

    const clicked = await cua.handle('computer_click', { element_token: 's00000001:7' });
    assert.equal(clicked.ok, true);
    const clickCall = fake.calls.find(c => c.args.includes('click'));
    assert.deepEqual(JSON.parse(clickCall.input), { element_token: 's00000001:7', session: DEFAULT_CUA_SESSION });
    assert.equal(hideCount(), 1);

    const clearSession = await cua.handle('computer_click', { element_token: 's00000001:8', session: 'custom' });
    assert.equal(clearSession.ok, true);
    const customCall = fake.calls.filter(c => c.args.includes('click'))[1];
    assert.deepEqual(JSON.parse(customCall.input), { element_token: 's00000001:8', session: 'custom' });
    assert.equal(hideCount(), 2);
    assert.deepEqual(JSON.parse(fake.calls.filter(c => c.args.at(-1) === 'set_agent_cursor')[1].input), { session: 'custom', enabled: false });

    const desktop = await cua.handle('computer_get_desktop_state', { max_image_dimension: 800 });
    assert.ok(desktop.savedPath && existsSync(desktop.savedPath));
    assert.equal(desktop.screen_width, 2560);
    const desktopMeta = await cua.handle('computer_get_desktop_state', { metadata_only: 'display' });
    assert.equal(desktopMeta.savedPath, undefined);
    assert.ok(!fake.calls.filter(c => c.args.includes('get_desktop_state')).at(-1).args.includes('--screenshot-out-file'));

    const generic = await cua.handle('computer_call', { tool: 'run_steps', args: { actions: [] } });
    assert.equal(generic.tool, 'run_steps');
    const genericCall = fake.calls.find(c => c.args.includes('run_steps'));
    assert.deepEqual(JSON.parse(genericCall.input), { actions: [] });

    const genericDesktop = await cua.handle('computer_call', { tool: 'get_desktop_state', args: {} });
    assert.ok(genericDesktop.savedPath && existsSync(genericDesktop.savedPath));
    assert.equal(JSON.parse(fake.calls.find(c => c.args.includes('get_desktop_state') && c.args.includes('call')).input).session, DEFAULT_CUA_SESSION);

    await assert.rejects(() => cua.handle('computer_call', { tool: 'kill_app', args: { pid: 1 } }), /不允许/);
    await assert.rejects(() => cua.handle('computer_call', { tool: 'Bad Tool!' }), /合法的 tool/);
    await assert.rejects(() => cua.handle('computer_unknown', {}), /未知的 computer 操作/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cua controller auto-starts a stopped Cua Driver daemon and retries once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triodock-cua-daemon-'));
  try {
    const fake = createFakeCua();
    fake.setMode('stopped');
    const cua = createCuaComputer({ dataDir: join(root, 'data'), runner: fake.runner, binary: 'cua-driver.exe', env: {} });
    const result = await cua.handle('computer_list_windows', { app: 'Calculator' });
    assert.equal(result.windows.length, 1);
    assert.equal(fake.lastKick, 1);
    const callCount = fake.calls.filter(c => c.args[0] === 'call' && c.args.at(-1) !== 'set_agent_cursor').length;
    assert.equal(callCount, 2);
    const cursorCalls = fake.calls.filter(c => c.args.at(-1) === 'set_agent_cursor');
    assert.equal(cursorCalls.length, 2);
    assert.deepEqual(JSON.parse(cursorCalls[1].input), { session: DEFAULT_CUA_SESSION, enabled: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CUA_AGENT_CURSOR=show keeps the Cua agent cursor overlay visible', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triodock-cua-cursor-'));
  try {
    const fake = createFakeCua();
    const cua = createCuaComputer({ dataDir: join(root, 'data'), runner: fake.runner, binary: 'cua-driver.exe', env: { CUA_AGENT_CURSOR: 'show' } });
    await cua.handle('computer_get_window_state', { pid: 123, window_id: 456 });
    assert.equal(fake.calls.filter(c => c.args.at(-1) === 'set_agent_cursor').length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('TrioDock MCP exposes computer_* tools, injects per-agent sessions, and returns screenshot images', async t => {
  const root = mkdtempSync(join(tmpdir(), 'triodock-cua-e2e-'));
  const dataDir = join(root, 'data');
  const pngPath = join(root, 'shot.png');
  writeFileSync(pngPath, TINY_PNG);
  const cuaCalls = [];
  const computerUse = {
    async handle(action, input) {
      cuaCalls.push({ action, input });
      if (action === 'computer_status') return { installed: true, ready: true, version: 'fake 0.91.0' };
      if (action === 'computer_get_desktop_state') return { display: 'primary', screen_width: 2560, screenshot_width: 10, savedPath: pngPath };
      if (action === 'computer_get_window_state') {
        return { snapshot_id: 's00000001', tree_markdown: '- [7] Button "Six"', screenshot_width: 10, savedPath: pngPath };
      }
      if (action === 'computer_click' && input.element_token === 'stale:1') throw new Error('stale_element_token');
      return { ok: true, action };
    },
  };
  const service = createTrioDockService({
    dataDir,
    nodeExecutable: process.execPath,
    autoDiscover: false,
    platform: { computerUse },
    env: { ...process.env, TRIODOCK_NATIVE_HISTORY_HOME: join(root, 'home') },
  });
  await service.start();
  const config = JSON.parse(await service.invoke('mcpConfig', 'claude')).mcpServers.triodock;
  const client = new Client({ name: 'triodock-cua-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await service.stop();
    rmSync(root, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: { ...process.env, ...config.env },
  }));

  const toolNames = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of ['computer_status', 'computer_list_windows', 'computer_get_window_state', 'computer_click', 'computer_type_text', 'computer_call']) {
    assert.ok(toolNames.includes(name), `missing tool ${name}`);
  }
  assert.match(client.getInstructions() || '', /Cua Driver/);

  const statusRes = await client.callTool({ name: 'computer_status', arguments: {} });
  assert.equal(JSON.parse(statusRes.content[0].text).ready, true);
  assert.equal(cuaCalls.at(-1).input.session, undefined);

  const stateRes = await client.callTool({ name: 'computer_get_window_state', arguments: { pid: 123, window_id: 456 } });
  assert.equal(stateRes.content.length, 2);
  assert.equal(stateRes.content[1].type, 'image');
  assert.equal(stateRes.content[1].mimeType, 'image/png');
  assert.equal(JSON.parse(stateRes.content[0].text).savedPath, pngPath);
  assert.equal(cuaCalls.at(-1).input.session, 'triodock-claude');

  const clickRes = await client.callTool({ name: 'computer_click', arguments: { element_token: 's00000001:7' } });
  assert.equal(JSON.parse(clickRes.content[0].text).ok, true);
  assert.equal(cuaCalls.at(-1).input.session, 'triodock-claude');

  const errorRes = await client.callTool({ name: 'computer_click', arguments: { element_token: 'stale:1' } });
  assert.equal(errorRes.isError, true);
  assert.match(errorRes.content[0].text, /stale_element_token/);
});
