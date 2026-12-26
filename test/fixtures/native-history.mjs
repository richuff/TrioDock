import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

export async function seedNativeHistory(home, withChanges = false) {
  const workspace = join(home, 'native-project');
  const cwd = join(workspace, 'nested');
  await mkdir(cwd, { recursive: true });
  const codexRoot = join(home, '.codex');
  const codexLog = join(codexRoot, 'sessions', 'rollout-fixture.jsonl');
  await mkdir(dirname(codexLog), { recursive: true });
  const timestamp = '2026-09-07T14:30:00Z';
  const codexRecords = [
    { type: 'session_meta', payload: { id: 'codex-fixture', cwd, timestamp } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Read this project' }] } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Read this project' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex read it.' }] } },
  ];
  await writeFile(codexLog, codexRecords.map(item => JSON.stringify(item)).join('\n') + '\n{"partial":');
  await writeFile(join(codexRoot, 'session_index.jsonl'), JSON.stringify({ id: 'codex-fixture', thread_name: 'Imported Codex conversation', updated_at: timestamp }));
  await writeJson(join(codexRoot, '.codex-global-state.json'), { 'local-projects': { one: { id: 'one', name: 'Native workspace', rootPaths: [workspace] } } });

  if (withChanges) {
    const library = new DatabaseSync(join(codexRoot, 'thread_history_1.sqlite'));
    library.exec('CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_type TEXT, item_json TEXT, rollout_ordinal INTEGER)');
    const insert = library.prepare("INSERT INTO thread_items VALUES ('codex-fixture', 'first-turn', ?, ?, ?)");
    insert.run('userMessage', JSON.stringify({ content: [{ type: 'text', text: '请检查这个项目，说明运行方式，并总结这次改动。' }] }), 1);
    insert.run('agentMessage', JSON.stringify({ text: 'Codex read it.\n\n- 整理了 **运行说明**。\n- 更新了示例与配置。' }), 2);
    insert.run('fileChange', JSON.stringify({ changes: ['README.md', 'examples/demo.js', 'config.json', 'test/demo.test.js'].map(path => ({
      path, diff: '@@ -1 +1 @@\n-old\n+new',
    })) }), 3);
    library.close();
  }

  const claudeLog = join(home, '.claude', 'projects', 'fixture', 'claude.jsonl');
  await mkdir(dirname(claudeLog), { recursive: true });
  const base = { cwd, sessionId: 'claude-fixture', timestamp };
  await writeFile(claudeLog, [
    { ...base, type: 'custom-title', customTitle: 'Imported Claude Code conversation' },
    { ...base, type: 'user', message: { content: 'Claude question' } },
    { ...base, type: 'assistant', message: { content: [{ type: 'text', text: 'Claude reply' }] } },
  ].map(item => JSON.stringify(item)).join('\n'));

  for (const folder of ['antigravity', 'antigravity-cli']) {
    const target = join(home, '.gemini', folder, 'conversation_summaries.db');
    await mkdir(dirname(target), { recursive: true });
    const db = new DatabaseSync(target);
    db.exec(`CREATE TABLE conversation_summaries (conversation_id TEXT,title TEXT,preview TEXT,workspace_uris TEXT,last_modified_time TEXT,parent_conversation_id TEXT);
      CREATE TABLE conversations_fts (conversation_id TEXT,chunk_index INTEGER,user_body TEXT,agent_body TEXT)`);
    db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,NULL)').run('agy-fixture', 'Imported Antigravity conversation', 'Agy question', JSON.stringify([pathToFileURL(cwd).href]), timestamp);
    const add = db.prepare('INSERT INTO conversations_fts VALUES (?,?,?,?)');
    if (withChanges) {
      for (let index = 0; index < 25; index++) add.run('agy-fixture', index, 'Archived question ' + index, 'Archived answer ' + index);
    }
    add.run('agy-fixture', 25, 'Agy question', 'Agy reply');
    db.close();
  }
  const exportFolder = join(home, 'claude-export');
  await writeJson(join(exportFolder, 'conversations.json'), [{ uuid: 'cloud-fixture', name: 'Claude cloud', project_uuid: 'cloud-project', chat_messages: [{ sender: 'human', text: 'Cloud question' }, { sender: 'assistant', content: [{ type: 'text', text: 'Cloud reply' }] }] }]);
  await writeJson(join(exportFolder, 'projects.json'), [{ uuid: 'cloud-project', name: 'Claude project' }]);
  return { codexLog, exportFolder, workspace };
}
