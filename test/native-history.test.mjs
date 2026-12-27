import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectsFor } from '../src/state/conversations.js';
import { extractAntigravityUserText, mergeNativeHistory, readNativeHistory, scanNativeHistory } from '../desktop/native-history.mjs';

import { seedNativeHistory } from './fixtures/native-history.mjs';

test('native history imports three engines, merges existing workspaces and reads message bodies without modifying sources', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'triodock-native-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { codexLog, exportFolder, workspace } = await seedNativeHistory(home);
  const original = await readFile(codexLog);
  const existing = { id: randomUUID(), path: workspace, name: 'My project', shared: ['claude'] };
  const results = await scanNativeHistory({ home, codexRoot: join(home, '.codex'), exportFolder });
  const merged = await mergeNativeHistory(results, { home, workspaces: [existing], previous: [], uuid: randomUUID });
  assert.deepEqual(merged.errors, {});
  assert.deepEqual(merged.workspaces[0], { ...existing, nativeAgents: ['codex'] });
  assert.equal(merged.workspaces[1].path, join(workspace, 'nested'));
  assert.deepEqual(merged.workspaces[1].nativeAgents, ['claude', 'antigravity']);
  assert.deepEqual(merged.collections, ['Claude project']);
  assert.deepEqual(merged.chats.map(chat => chat.source), ['codex', 'claude-code', 'claude-desktop', 'agy-ide']);
  assert.equal(merged.chats.find(chat => chat.source === 'codex').workspaceId, existing.id);
  assert.ok(merged.chats.filter(chat => ['claude-code', 'agy-ide'].includes(chat.source)).every(chat => chat.workspaceId === merged.workspaces[1].id));
  const expected = ['Codex read it.', 'Claude reply', 'Cloud reply', 'Agy reply'];
  for (const [index, chat] of merged.chats.entries()) {
    assert.equal((await readNativeHistory(chat, null)).items.at(-1).text, expected[index]);
    assert.equal((await readNativeHistory(chat, 1)).items.length, 1);
  }
  const rescanned = await mergeNativeHistory(await scanNativeHistory({ home, codexRoot: join(home, '.codex'), exportFolder, previous: merged.chats }), {
    home, workspaces: merged.workspaces, previous: merged.chats, uuid: randomUUID,
  });
  assert.deepEqual(rescanned.chats.map(chat => chat.id), merged.chats.map(chat => chat.id));
  assert.deepEqual(await readFile(codexLog), original);
});

test('imported transcripts start at the newest messages and page backward without drifting after appends', async t => {
  const home = await mkdtemp(join(tmpdir(), 'triodock-native-recent-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const log = join(home, 'claude.jsonl');
  const chat = { source: 'claude-code', log };
  const numbers = Array.from({ length: 95 }, (_, index) => String(index));
  const save = items => writeFile(log, items.map(content => JSON.stringify({ type: 'user', message: { content } })).join('\n'));
  await save(numbers);
  const latest = await readNativeHistory(chat, null);
  assert.deepEqual(latest.items.map(item => item.text), numbers.slice(55));
  assert.equal(latest.next, 55);

  await save([...numbers, 'new message']);
  const earlier = await readNativeHistory(chat, latest.next);
  const first = await readNativeHistory(chat, earlier.next);
  assert.deepEqual([...first.items, ...earlier.items, ...latest.items].map(item => item.text), numbers);
  assert.equal(first.next, null);
});

test('a Codex project association wins over cwd and other clients cannot contribute Codex projects', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'triodock-project-scope-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const codex = join(home, 'codex-workspace'), agy = join(home, 'antigravity-workspace');
  await Promise.all([mkdir(codex), mkdir(agy)]);
  const codexRoot = join(home, '.codex');
  await mkdir(join(codexRoot, 'sessions'), { recursive: true });
  await writeFile(join(codexRoot, '.codex-global-state.json'), JSON.stringify({
    'local-projects': { root: { id: 'root', rootPaths: [codex] } },
    'thread-project-assignments': { explicit: { projectKind: 'local', projectId: 'root' } },
  }));
  for (const nativeId of ['explicit', 'unassigned']) {
    await writeFile(join(codexRoot, 'sessions', 'rollout-' + nativeId + '.jsonl'), JSON.stringify({
      type: 'session_meta', payload: { id: nativeId, cwd: agy },
    }) + '\n');
  }
  const results = await scanNativeHistory({ home, codexRoot });
  results[2] = { status: 'fulfilled', value: { projects: [{ path: agy }], chats: [] } };
  const data = await mergeNativeHistory(results, { home, workspaces: [], previous: [], uuid: randomUUID });
  const snapshot = { workspaces: data.workspaces, nativeChats: data.chats, jobs: [] };
  assert.deepEqual(projectsFor(snapshot, 'codex').map(item => item.path), [codex]);
  assert.deepEqual(projectsFor(snapshot, 'antigravity').map(item => item.path), [agy]);
  assert.equal(data.chats.find(chat => chat.nativeId === 'explicit').workspaceId, snapshot.workspaces[0].id);
  assert.equal(data.chats.find(chat => chat.nativeId === 'unassigned').workspaceId, null);
});

test('Antigravity readNativeHistory reads local brain transcript_full.jsonl without spawning ACP and refreshes on update', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'triodock-agy-fast-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cid = '11111111-2222-3333-4444-555555555555';
  const agyDir = join(home, '.gemini', 'antigravity');
  const logsDir = join(agyDir, 'brain', cid, '.system_generated', 'logs');
  await mkdir(logsDir, { recursive: true });
  const tfPath = join(logsDir, 'transcript_full.jsonl');

  const lines = [
    JSON.stringify({ step_index: 0, source: 'SYSTEM_SDK', type: 'SYSTEM_MESSAGE', content: 'hidden system prompt' }),
    JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n帮我检查一下性能\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-27.\n</ADDITIONAL_METADATA>' }),
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', thinking: 'internal thought', tool_calls: [{ name: 'read_file' }] }),
    JSON.stringify({ step_index: 3, source: 'MODEL', type: 'GENERIC', content: 'huge raw tool output' }),
    JSON.stringify({ step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '先定位到瓶颈了。' }),
    JSON.stringify({ step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '已优化完毕，速度提升 100 倍。' }),
  ];
  await writeFile(tfPath, lines.join('\n') + '\n');

  const chat = { source: 'agy-ide', nativeId: cid, path: home, library: join(agyDir, 'conversation_summaries.db') };
  // Pass an invalid agy binary path to prove local transcript_full.jsonl is read directly without spawning agy
  const first = await readNativeHistory(chat, null, { agy: join(home, 'non-existent-agy.exe'), home });
  assert.equal(first.partial, false);
  assert.deepEqual(first.items, [
    { role: 'user', text: '帮我检查一下性能' },
    { role: 'assistant', text: '先定位到瓶颈了。\n\n已优化完毕，速度提升 100 倍。' },
  ]);

  // Append a second turn and ensure mtime/size cache invalidates cleanly
  await writeFile(tfPath, [
    ...lines,
    JSON.stringify({ step_index: 6, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n还有别的吗？\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '都搞定了。' }),
  ].join('\n') + '\n');
  const second = await readNativeHistory(chat, null, { agy: join(home, 'non-existent-agy.exe'), home });
  assert.equal(second.items.length, 4);
  assert.equal(second.items[2].text, '还有别的吗？');
  assert.equal(second.items[3].text, '都搞定了。');

  // Cross-brain lookup: agy-cli chat whose transcript lives under .gemini/antigravity/brain/<cid>
  const cliChat = { source: 'agy-cli', nativeId: cid, path: home, library: join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db') };
  const fromCrossBrain = await readNativeHistory(cliChat, null, { agy: join(home, 'non-existent-agy.exe'), home });
  assert.equal(fromCrossBrain.partial, false);
  assert.equal(fromCrossBrain.items.length, 4);

  assert.equal(extractAntigravityUserText('<CONTEXT_SUMMARY>old</CONTEXT_SUMMARY><ADDITIONAL_METADATA>The user has uploaded 2 image(s):</ADDITIONAL_METADATA>'), '[已上传 2 张图片]');
});

