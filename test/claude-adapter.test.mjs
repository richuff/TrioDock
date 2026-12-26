import assert from 'node:assert/strict';
import test from 'node:test';
import { runClaude } from '../desktop/adapters/claude.mjs';

test('runClaude supports local config without key and routes stdio tool approvals', async () => {
  let capturedArgs;
  let capturedEnv;
  const sent = [];
  let onMessage;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });

  const launch = (_file, args, options) => {
    capturedArgs = args;
    capturedEnv = options.env;
    onMessage = options.onMessage;
    return {
      done,
      send(frame) {
        sent.push(frame);
        if (frame.type === 'user') {
          onMessage({ type: 'system', subtype: 'init', session_id: 'claude-sess-1' });
          onMessage({
            type: 'control_request',
            request_id: 'req-1',
            request: {
              subtype: 'can_use_tool',
              tool_name: 'Write',
              tool_use_id: 'tool-1',
              input: { file_path: 'a.txt', content: 'hi' },
              description: 'Write a.txt',
            },
          });
        } else if (frame.type === 'control_response' && frame.response?.request_id === 'req-1') {
          onMessage({
            type: 'assistant',
            message: { id: 'm1', content: [{ type: 'text', text: 'Done!' }] },
          });
          onMessage({ type: 'result', subtype: 'success', result: 'Done!', is_error: false });
          resolveDone({ code: 0, signal: null, diagnostic: '' });
        }
      },
      end() {},
      stop() {},
    };
  };

  let approvalRequest;
  const result = await runClaude('claude.exe', {
    cwd: process.cwd(),
    prompt: 'Create a.txt',
    write: true,
    review: 'request-review',
    modelId: 'sonnet',
    effort: 'high',
  }, {
    launch,
    stream: { claude() {} },
    session() {},
    output() {},
    log() {},
    cancel() {},
    approval(detail, reply) {
      approvalRequest = detail;
      reply(true);
    },
  }, '');

  assert.equal(result, 'Done!');
  assert.ok(!capturedArgs.includes('--bare'));
  assert.ok(!capturedArgs.includes('--restricted'));
  assert.ok(capturedArgs.includes('--permission-prompt-tool'));
  assert.ok(capturedArgs.includes('stdio'));
  assert.ok(capturedArgs.includes('--effort'));
  assert.equal(approvalRequest.method, 'claude/Write');
  assert.equal(approvalRequest.command, 'a.txt');
  assert.equal(sent[0].type, 'control_request');
  assert.equal(sent[0].request.subtype, 'initialize');
  assert.equal(sent.at(-1).response.response.behavior, 'allow');
  assert.equal(capturedEnv.ANTHROPIC_API_KEY, process.env.ANTHROPIC_API_KEY);
});
