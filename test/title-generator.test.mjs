import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  cleanGeneratedTitle,
  fallbackTitle,
  generateConversationTitle,
  resolveCommandSpawn,
  runCommandText,
} from '../desktop/title-generator.mjs';
import { Store } from '../desktop/store.mjs';
import { Scheduler } from '../desktop/scheduler.mjs';

function makeFakeCli(contents) {
  const dir = mkdtempSync(join(tmpdir(), 'triodock-title-'));
  const file = join(dir, process.platform === 'win32' ? 'fake-cli.js' : 'fake-cli');
  writeFileSync(file, contents, 'utf8');
  if (process.platform !== 'win32') chmodSync(file, 0o755);
  return { dir, file };
}

test('cleanGeneratedTitle strips quotes, prefixes, code fences, punctuation, and errors', () => {
  assert.equal(cleanGeneratedTitle('标题：“修复项目选择弹层溢出Bug。”'), '修复项目选择弹层溢出Bug');
  assert.equal(cleanGeneratedTitle('Title: Fix popup overflow\nExtra line'), 'Fix popup overflow');
  assert.equal(cleanGeneratedTitle('Error: unauthorized'), '');
  assert.equal(cleanGeneratedTitle('`优化 SSH 侧边栏布局`'), '优化 SSH 侧边栏布局');
  assert.equal(cleanGeneratedTitle('1. 接入 Obsidian 知识库'), '接入 Obsidian 知识库');
  assert.equal(cleanGeneratedTitle('```json\n修复登录接口超时\n```'), '修复登录接口超时');
});

test('fallbackTitle strips polite filler and repeated agent mentions', () => {
  assert.equal(fallbackTitle('请帮我修复一下弹层溢出的问题，有一部分超出页面了'), '修复一下弹层溢出的问题');
  assert.equal(fallbackTitle('@codebuddy 帮我排查登录接口超时'), '排查登录接口超时');
  assert.equal(fallbackTitle('@claude @codebuddy 帮我修复登录接口超时'), '修复登录接口超时');
  assert.equal(fallbackTitle('@deepseek 帮我排查构建报错'), '排查构建报错');
  assert.equal(fallbackTitle('@dsh @deepseek harness 帮我优化性能'), '优化性能');
});

test('generateConversationTitle skips very short prompts and falls back cleanly without CLIs', async () => {
  assert.equal(await generateConversationTitle({ prompt: '你好', commands: {}, skipOllama: true }), '');
  const title = await generateConversationTitle({
    prompt: '请帮我把 Obsidian 知识库接入到 TrioDock 的扩展管理入口里面',
    commands: {},
    skipOllama: true,
  });
  assert.ok(title.length >= 4 && title.length <= 24);
  assert.equal(title.includes('请帮我'), false);
});

test('resolveCommandSpawn enables ELECTRON_RUN_AS_NODE for packaged JS entrypoints only', () => {
  const script = 'C:\\Users\\me\\AppData\\Roaming\\npm\\codebuddy';
  const packaged = resolveCommandSpawn(script, ['--print'], {
    env: { PATH: 'x' }, nodePath: 'C:\\App\\TrioDock.exe', packagedRuntime: true, platform: 'win32',
  });
  assert.equal(packaged.command, 'C:\\App\\TrioDock.exe');
  assert.deepEqual(packaged.args, [script, '--print']);
  assert.equal(packaged.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(packaged.env.PATH, 'x');

  const unpackaged = resolveCommandSpawn(script, ['--print'], {
    env: {}, nodePath: 'C:\\App\\TrioDock.exe', packagedRuntime: false, platform: 'win32',
  });
  assert.equal(unpackaged.env.ELECTRON_RUN_AS_NODE, undefined);

  const exe = resolveCommandSpawn('C:\\Tools\\claude.exe', ['--print'], {
    env: {}, nodePath: 'C:\\App\\TrioDock.exe', packagedRuntime: true, platform: 'win32',
  });
  assert.equal(exe.command, 'C:\\Tools\\claude.exe');
  assert.equal(exe.env.ELECTRON_RUN_AS_NODE, undefined);
});

test('runCommandText returns stdout and terminates hung commands on timeout', async () => {
  const ok = await runCommandText(process.execPath, ['-e', 'process.stdout.write("ok")'], { timeoutMs: 5000 });
  assert.equal(ok, 'ok');
  const started = Date.now();
  const timedOut = await runCommandText(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 250 });
  assert.equal(timedOut, '');
  assert.ok(Date.now() - started < 5000, 'timed-out CLI should resolve promptly');
});

test('generateConversationTitle runs CLI backends with read-only flags within the deadline', async t => {
  const log = join(tmpdir(), `triodock-title-args-${randomUUID()}.json`);
  const fake = makeFakeCli(`#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write('修复弹层溢出');
`);
  t.after(() => {
    rmSync(fake.dir, { recursive: true, force: true });
    rmSync(log, { force: true });
  });
  const title = await generateConversationTitle({
    prompt: '请帮我修复项目选择弹层溢出的问题',
    commands: { claude: fake.file },
    skipOllama: true,
    timeoutMs: 5000,
    nodePath: process.execPath,
  });
  assert.equal(title, '修复弹层溢出');
  const args = JSON.parse(readFileSync(log, 'utf8'));
  assert.ok(args.includes('--permission-mode'));
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.ok(args.includes('--tools'));
});

test('generateConversationTitle falls back when the CLI hangs past timeoutMs', async t => {
  const fake = makeFakeCli('#!/usr/bin/env node\nsetTimeout(() => {}, 15000);\n');
  t.after(() => rmSync(fake.dir, { recursive: true, force: true }));
  const started = Date.now();
  const title = await generateConversationTitle({
    prompt: '请帮我排查登录接口超时的问题',
    commands: { claude: fake.file },
    skipOllama: true,
    timeoutMs: 300,
    nodePath: process.execPath,
  });
  assert.ok(Date.now() - started < 5000);
  assert.equal(title, '排查登录接口超时的问题');
});

test('Scheduler triggers onNewConversation for a new user conversation only', t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const workspaceId = randomUUID();
  store.set('workspaces', [{ id: workspaceId, path: tmpdir(), name: 'title-test', shared: ['claude', 'codex'] }]);
  const seen = [];
  const scheduler = new Scheduler(store, {
    changed() {},
    commands: () => ({}),
    taskMcp() {},
    releaseMcp() {},
    claudeKey: () => '',
    onNewConversation: job => seen.push(job),
  });
  const job = scheduler.submit(
    { agent: 'codex', workspaceId, title: '修复弹层溢出', prompt: '请帮我修复项目选择弹层溢出的问题' },
    { agent: 'user' },
    { deferStart: true },
  );
  assert.equal(job.conversationId, job.id);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].id, job.id);

  scheduler.submit(
    { agent: 'codex', workspaceId, title: '继续处理', prompt: '继续处理剩下的布局问题' },
    { agent: 'user' },
    { continuation: job, deferStart: true },
  );
  assert.equal(seen.length, 1, 'continuations must not regenerate the conversation title');
});
