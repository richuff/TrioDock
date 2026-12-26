import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';

const size = z.object({ rows: z.number().int().min(1).max(500), cols: z.number().int().min(1).max(1000) });
const processId = z.string().uuid();
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open'), argv: z.array(z.string().min(1).max(8192)).min(1).max(128), size }),
  z.object({ kind: z.literal('write'), processId, text: z.string().max(65536) }),
  z.object({ kind: z.literal('resize'), processId, size }),
  z.object({ kind: z.literal('stop'), processId }),
]);

export async function listModels(request) {
  const result = [];
  const seen = new Set();
  let cursor = null;
  do {
    const page = await request('model/list', { cursor, limit: 100 });
    for (const model of page.data) result.push({ id: model.id, label: model.displayName || model.id,
      efforts: (model.supportedReasoningEfforts || []).map(entry => entry.reasoningEffort), defaultEffort: model.defaultReasoningEffort, isDefault: model.isDefault === true });
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('模型列表返回了重复的分页游标');
    seen.add(cursor);
  } while (cursor);
  return result;
}

export class CodexControls {
  terminals = new Map();
  constructor(request, cwd, sandboxPolicy, context) {
    Object.assign(this, {request, cwd, sandboxPolicy, context});
  }

  onOutput({ processId, deltaBase64 }) {
    const terminal = this.terminals.get(processId);
    if (!terminal || typeof deltaBase64 !== 'string') return;
    const text = terminal.decoder.write(Buffer.from(deltaBase64, 'base64'));
    if (text) this.context.stream.terminal(processId, text);
  }

  execute(input) {
    const data = action.parse(input);
    if (data.kind === 'open') {
      if (this.terminals.size >= 4) throw new Error('此任务最多同时打开四个终端');
      const processId = randomUUID();
      const decoder = new StringDecoder('utf8');
      this.terminals.set(processId, { decoder });
      // command/exec replies only at exit. Writes and resize must be possible before that.
      const completed = this.request('command/exec', { processId, command: data.argv, size: data.size, cwd: this.cwd,
        sandboxPolicy: this.sandboxPolicy, tty: true, streamStdoutStderr: true, timeoutMs: 1200000 }, 1205000);
      const finish = message => {
        const tail = decoder.end();
        if (tail) this.context.stream.terminal(processId, tail);
        this.context.stream.put(processId + ':exit', { kind: 'notice', code: 'pty.exit', content: { text: message } });
        this.terminals.delete(processId);
      };
      completed.then(result => finish('退出码 ' + result.exitCode), error => finish(error.message));
      return { processId };
    }
    if (!this.terminals.has(data.processId)) throw new Error('终端已关闭');
    const id = { processId: data.processId };
    if (data.kind === 'write') return this.request('command/exec/write', { ...id, deltaBase64: Buffer.from(data.text).toString('base64') });
    if (data.kind === 'resize') return this.request('command/exec/resize', { ...id, size: data.size });
    return this.request('command/exec/terminate', id);
  }

  async close() {
    await Promise.allSettled([...this.terminals.keys()].map(processId => this.request('command/exec/terminate', { processId }, 1200)));
  }
}
