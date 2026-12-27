import assert from 'node:assert/strict';
import test from 'node:test';
import { extractClaudeTurnCost, runClaude } from '../desktop/adapters/claude.mjs';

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
  assert.equal(capturedArgs[capturedArgs.indexOf('--max-turns') + 1], '200');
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

test('extractClaudeTurnCost extracts USD cost and tokens, and unhandled control_request returns error', async () => {
  const cost = extractClaudeTurnCost({
    total_cost_usd: 0.04231,
    duration_ms: 8200,
    usage: { input_tokens: 15000, output_tokens: 600, cache_read_input_tokens: 4000 },
    modelUsage: { 'claude-sonnet-4': {} },
  });
  assert.deepEqual(cost, {
    credits: null,
    costUsd: 0.04231,
    inputTokens: 15000,
    outputTokens: 600,
    cacheReadTokens: 4000,
    inputIncludesCache: false,
    durationMs: 8200,
    model: 'claude-sonnet-4',
  });

  const sent = [];
  let recordedCost = null;
  await runClaude('claude.exe', {
    cwd: process.cwd(),
    prompt: 'hi',
    write: true,
    review: 'request-review',
  }, {
    launch: (_file, _args, opts) => {
      queueMicrotask(() => {
        opts.onMessage({ type: 'system', subtype: 'init', session_id: 'c-2' });
        opts.onMessage({ type: 'control_request', request_id: 'unhandled-1', request: { subtype: 'hook_callback' } });
        opts.onMessage({
          type: 'result', subtype: 'success', result: 'ok', is_error: false,
          total_cost_usd: 0.01, usage: { input_tokens: 100, output_tokens: 10 },
        });
      });
      return {
        done: Promise.resolve({ code: 0, signal: null, diagnostic: '' }),
        send: frame => sent.push(frame),
        end() {},
        stop() {},
      };
    },
    stream: { claude() {} },
    session() {},
    cost: c => { recordedCost = c; },
    output() {},
    log() {},
    cancel() {},
    approval() {},
  }, '');
  const errReply = sent.find(f => f.type === 'control_response' && f.response?.request_id === 'unhandled-1');
  assert.equal(errReply?.response?.subtype, 'error');
  assert.equal(recordedCost?.costUsd, 0.01);

  let resumeCalled = null;
  await assert.rejects(
    runClaude('claude.exe', { cwd: process.cwd(), prompt: 'refactor', write: true, review: 'full-access', policy: { access: 'full-access' } }, {
      launch: (_file, _args, opts) => {
        queueMicrotask(() => {
          opts.onMessage({ type: 'system', subtype: 'init', session_id: 'c-max-1' });
          opts.onMessage({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Max turns (200) exceeded'] });
        });
        return { done: Promise.resolve({ code: 0, signal: null, diagnostic: '' }), send() {}, end() {}, stop() {} };
      },
      stream: { claude() {} },
      session() {},
      resumeSupport: (ok, transport) => { resumeCalled = { ok, transport }; },
      output() {},
      log() {},
      cancel() {},
    }, ''),
    /已达到单轮最大工具步数上限（Max turns \(200\) exceeded）/,
  );
  assert.deepEqual(resumeCalled, { ok: true, transport: 'stream-json' });
});
