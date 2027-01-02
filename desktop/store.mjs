import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const agents = ['claude', 'antigravity', 'codex', 'opencode', 'codebuddy', 'deepseek'];
export const activeStates = ['queued', 'running', 'approval', 'stopping'];
export const labels = {
  claude: 'Claude Desktop',
  antigravity: 'Antigravity',
  codex: 'Codex',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  deepseek: 'DeepSeek',
};

export class Store {
  constructor(filename) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY, job TEXT NOT NULL, time TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS event_job ON events (job, seq DESC);
      CREATE TABLE IF NOT EXISTS timeline_events (
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, session TEXT NOT NULL,
        turn TEXT NOT NULL, attempt INTEGER NOT NULL, source TEXT NOT NULL,
        time TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(turn, attempt, source)
      );
      CREATE INDEX IF NOT EXISTS timeline_session ON timeline_events(session,seq);
      CREATE TABLE IF NOT EXISTS pipeline_definitions (
        id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(id,version)
      );
      CREATE TABLE IF NOT EXISTS pipeline_runs (
        id TEXT PRIMARY KEY, workspace TEXT NOT NULL, request TEXT NOT NULL, definition TEXT NOT NULL,
        UNIQUE(workspace,request)
      );
      CREATE TABLE IF NOT EXISTS hub_agents (
        id TEXT PRIMARY KEY, client TEXT NOT NULL, name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '', workspace TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'working', current_task_id TEXT,
        current_action TEXT NOT NULL DEFAULT '', last_seen_at TEXT NOT NULL,
        meta TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS hub_tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        workspace TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'in_progress',
        priority TEXT NOT NULL DEFAULT 'normal', progress INTEGER NOT NULL DEFAULT 0,
        assignee_agent_id TEXT, assignee_client TEXT, assignee_name TEXT,
        handoff_to TEXT, target_files TEXT NOT NULL DEFAULT '[]',
        artifacts TEXT NOT NULL DEFAULT '[]', summary TEXT NOT NULL DEFAULT '',
        current_action TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS hub_reports (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        task_id TEXT, agent_id TEXT, client TEXT NOT NULL DEFAULT 'user',
        agent_name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'progress',
        message TEXT NOT NULL, progress INTEGER, artifacts TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_hub_reports_task ON hub_reports(task_id, seq DESC);
      CREATE TABLE IF NOT EXISTS prompt_queue (
        id TEXT PRIMARY KEY,
        queue_key TEXT NOT NULL,
        position INTEGER NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_prompt_queue_key ON prompt_queue(queue_key, position, created_at);
    `);
  }

  transaction(action) {
    if (this.db.isTransaction) {
      const sp = `sp_${randomUUID().replaceAll('-', '')}`;
      this.db.exec(`SAVEPOINT ${sp}`);
      try {
        const result = action();
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (error) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
        throw error;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get(key, fallback) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  }

  set(key, value) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(key, JSON.stringify(value));
    return value;
  }

  job(id) {
    const row = this.db.prepare('SELECT body FROM jobs WHERE id = ?').get(id);
    return row ? JSON.parse(row.body) : null;
  }

  jobs() {
    return this.db.prepare('SELECT body FROM jobs ORDER BY rowid DESC').all().map(row => JSON.parse(row.body));
  }

  activeJobs(agent) {
    const sql = agent
      ? `SELECT body FROM jobs WHERE json_extract(body, '$.agent') = ? AND json_extract(body, '$.state') IN ('queued','running','stopping','approval','permission','gate') ORDER BY rowid DESC`
      : `SELECT body FROM jobs WHERE json_extract(body, '$.state') IN ('queued','running','stopping','approval','permission','gate') ORDER BY rowid DESC`;
    const rows = agent ? this.db.prepare(sql).all(agent) : this.db.prepare(sql).all();
    return rows.map(row => JSON.parse(row.body));
  }

  save(job) {
    const data = { ...job, updated: new Date().toISOString() };
    this.db.prepare(`INSERT INTO jobs VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET body=excluded.body`)
      .run(data.id, JSON.stringify(data));
    return data;
  }

  create(fields) {
    const id = fields.id || randomUUID();
    const job = this.save({ id, conversationId: fields.conversationId || id, state: 'queued', created: new Date().toISOString(), ...fields });
    if (job.prompt) this.append(job, 'prompt', { op: 'put', blockId: 'prompt', block: { kind: 'message', role: 'user', content: { text: job.prompt } } });
    return job;
  }

  append(job, source, data) {
    const attempt = job.attempt || 0;
    const payload = data.blockId ? { ...data, blockId: [job.id, attempt, data.blockId].join('/') } : data;
    return this.db.prepare(`INSERT INTO timeline_events(id,session,turn,attempt,source,time,payload)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(turn,attempt,source) DO NOTHING`)
      .run(randomUUID(), job.conversationId || job.id, job.id, attempt, source, new Date().toISOString(), JSON.stringify(payload)).changes;
  }

  handoffContext(job, selection) {
    const latest = this.db.prepare('SELECT max(seq) AS seq FROM timeline_events WHERE turn=?').get(job.id).seq || 0;
    const throughSeq = Math.min(selection?.throughSeq ?? latest, latest);
    const blockIds = [...new Set(selection?.blockIds || [])];
    const fragments = [];
    for (const blockId of blockIds) {
      const rows = this.db.prepare(`SELECT payload FROM timeline_events WHERE turn=? AND seq<=?
        AND json_extract(payload,'$.blockId')=? ORDER BY seq`).iterate(job.id, throughSeq, blockId);
      let text;
      for (const row of rows) {
        const op = JSON.parse(row.payload);
        if (op.op === 'put') {
          const block = op.block;
          if (!['message','summary','terminal','diff','tool','artifact','notice'].includes(block.kind)) throw new Error('此记录无法引用');
          text = block.content?.text ?? block.patch?.text ?? block.output?.text ?? JSON.stringify(block);
        } else if (op.op === 'append') text = ((text || '') + op.text).slice(-12000);
      }
      if (text === undefined) throw new Error('引用的记录不属于该回合或已失效');
      fragments.push(text);
    }
    return { sourceSessionId: job.conversationId || job.id, sourceTurnId: job.id, throughSeq, blockIds,
      text: fragments.length ? fragments.join('\n\n') : [job.prompt, job.output, job.error].filter(Boolean).join('\n\n') };
  }

  expireApprovals(job) {
    const rows = this.db.prepare(`SELECT payload FROM timeline_events WHERE turn=? AND attempt=?
      AND json_extract(payload,'$.block.kind')='approval' ORDER BY seq`).all(job.id, job.attempt || 0);
    const approvals = new Map();
    for (const row of rows) {
      const { block } = JSON.parse(row.payload);
      approvals.set(block.requestId, block);
    }
    for (const [id, block] of approvals) if (block.state === 'pending') {
      this.append(job, 'expired:' + id, { op: 'put', blockId: 'approval:' + id, block: { ...block, state: 'expired' } });
    }
  }

  replay(sessionId, after = 0, limit = 100) {
    const rows = this.db.prepare(`SELECT seq,id,session,turn,attempt,source,time,payload FROM timeline_events
      WHERE session=? AND seq>? ORDER BY seq LIMIT ?`).all(sessionId, after, limit + 1);
    const more = rows.length > limit;
    if (more) rows.pop();
    const items = rows.map(row => ({
      schemaVersion: 1, seq: row.seq, id: row.id, sessionId: row.session, turnId: row.turn,
      runId: row.turn + '/' + row.attempt, sourceKey: row.turn + '/' + row.attempt + '/' + row.source,
      time: row.time, data: JSON.parse(row.payload),
    }));
    return { items, next: more ? String(items.at(-1).seq) : null };
  }

  turnBlocks(turnId, limit = 400) {
    const rows = this.db.prepare(`SELECT payload FROM timeline_events
      WHERE turn=? ORDER BY seq DESC LIMIT ?`).all(turnId, limit).reverse();
    const byId = new Map();
    for (const row of rows) {
      let op;
      try { op = JSON.parse(row.payload); } catch { continue; }
      if (!op?.blockId) continue;
      if (op.op === 'put' && op.block) {
        byId.set(op.blockId, { ...op.block, id: op.blockId });
      } else if (op.op === 'append') {
        const prev = byId.get(op.blockId);
        if (prev) {
          byId.set(op.blockId, {
            ...prev,
            content: { text: ((prev.content?.text || '') + (op.text || '')).slice(-6000) },
          });
        }
      }
    }
    return [...byId.values()];
  }

  event(id, kind, message) {
    if (!message) return;
    this.db.prepare('INSERT INTO events(job, time, kind, text) VALUES (?, ?, ?, ?)')
      .run(id, new Date().toISOString(), kind, String(message).slice(0, 8000));
  }

  events(id) {
    return this.db.prepare('SELECT seq, time, kind, text FROM events WHERE job = ? ORDER BY seq DESC LIMIT 250')
      .all(id).reverse();
  }

  listPromptQueue(queueKey) {
    const rows = queueKey
      ? this.db.prepare('SELECT position, body FROM prompt_queue WHERE queue_key = ? ORDER BY position ASC, created_at ASC').all(queueKey)
      : this.db.prepare('SELECT position, body FROM prompt_queue ORDER BY queue_key ASC, position ASC, created_at ASC').all();
    return rows.map(row => ({ ...JSON.parse(row.body), position: row.position }));
  }

  getPromptQueueItem(id) {
    const row = this.db.prepare('SELECT position, body FROM prompt_queue WHERE id = ?').get(id);
    return row ? { ...JSON.parse(row.body), position: row.position } : null;
  }

  insertPromptQueueItem(item, position) {
    this.db.prepare('INSERT INTO prompt_queue(id, queue_key, position, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(item.id, item.queueKey, position, JSON.stringify(item), item.createdAt);
    return item;
  }

  updatePromptQueueItem(item) {
    return this.db.prepare('UPDATE prompt_queue SET body = ? WHERE id = ?')
      .run(JSON.stringify(item), item.id).changes;
  }

  deletePromptQueueItem(id) {
    return this.db.prepare('DELETE FROM prompt_queue WHERE id = ?').run(id).changes;
  }

  clearPromptQueue(queueKey) {
    return this.db.prepare('DELETE FROM prompt_queue WHERE queue_key = ?').run(queueKey).changes;
  }

  reorderPromptQueue(queueKey, orderedIds) {
    this.transaction(() => {
      const stmt = this.db.prepare('UPDATE prompt_queue SET position = ? WHERE id = ? AND queue_key = ?');
      orderedIds.forEach((id, idx) => stmt.run(idx + 1, id, queueKey));
    });
  }
}
