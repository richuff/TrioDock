import { setTimeout as delay } from 'node:timers/promises';
import { run } from './process.mjs';

const app = 'Claude.exe';
const submitNames = new Set(['send', 'send message', 'send prompt', '发送', '发送消息', '傳送', '傳送訊息']);
const blockedStates = new Set(['disabled', 'offscreen', 'hidden', 'readonly', 'secure']);
const reviewText = /use caution before running this prompt|malicious content could trick claude|运行此提示(?:词)?前请谨慎|執行此提示(?:詞)?前請謹慎|恶意内容可能诱使\s*Claude|惡意內容可能誘使\s*Claude/i;
const normalize = text => typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : null;

function actionable(node) {
  return typeof node.ref === 'string' && /^@[\w-]+:e\d+$/.test(node.ref) &&
    !node.states?.some(state => blockedStates.has(state));
}

function *walk(node, document) {
  if (!node) return;
  const scope = node.role === 'document' ? node : document;
  yield { node, scope };
  for (const child of node.children || []) yield *walk(child, scope);
}

function requiresReview({ node }) {
  if (node.states?.some(state => state === 'hidden' || state === 'offscreen')) return false;
  return node.role === 'alertdialog' || node.states?.includes('modal') ||
    [node.name, node.description, node.hint, ...(['textfield', 'textarea'].includes(node.role) ? [] : [node.value])]
      .some(value => typeof value === 'string' && reviewText.test(value));
}

export function agentDesktopClient(executable, stateRoot) {
  const env = { ...process.env, AGENT_DESKTOP_HOME: stateRoot };
  delete env.AGENT_DESKTOP_SESSION;
  delete env.AGENT_DESKTOP_AGENT_ID;
  return async args => {
    let stdout;
    try { ({ stdout } = await run(executable, args, { env, maxBuffer: 4 * 1024 * 1024, timeout: 8500 })); }
    catch (error) { stdout = error.stdout; }
    try { return JSON.parse(stdout); }
    catch { return null; }
  };
}

// The official link supplies the text. UI Automation only invokes a uniquely identified send button.
export async function submitPrefilledClaudeDraft(invoke, prompt, { attempts = 3, pause = delay } = {}) {
  const expected = normalize(prompt);
  if (!expected) return 'prefilled';

  async function inspect(windowId) {
    // Inspect static text too. Claude can render the review banner outside the composer.
    const snapshot = await invoke(['snapshot', '--app', app, '--window-id', windowId, '--compact', '--max-depth', '50', '--timeout-ms', '5500']);
    if (!snapshot?.ok || snapshot.data?.window?.id !== windowId) return {};
    const nodes = [...walk(snapshot.data.tree)];
    if (nodes.some(requiresReview)) return { review: true };
    if (!snapshot.data.complete) return {};
    const buttons = nodes.filter(({ node }) => node.role === 'button' && actionable(node) && submitNames.has(node.name?.trim().toLowerCase()));
    if (buttons.length !== 1 || !buttons[0].scope) return {};
    const composers = nodes.filter(({ node, scope }) => scope === buttons[0].scope &&
      ['textfield', 'textarea'].includes(node.role) && actionable(node) && (node.value == null || normalize(node.value) === expected));
    if (composers.length !== 1) return {};
    return { composerRef: composers[0].node.ref, buttonRef: buttons[0].node.ref };
  }

  async function draftMatches(composerRef) {
    const current = await invoke(['get', composerRef, '--property', 'value']);
    return current?.ok && normalize(current.data?.value) === expected;
  }

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await pause(350);
    const inventory = await invoke(['list-windows', '--app', app, '--timeout-ms', '2500']);
    if (!inventory?.ok || !Array.isArray(inventory.data)) continue;
    const windows = inventory.data.filter(window => window.app_name?.toLowerCase() === app.toLowerCase() && window.visible);
    if (windows.length > 1) return 'prefilled';
    const window = windows[0];
    if (!window?.accessible || window.minimized || !window.id) continue;

    const initial = await inspect(window.id);
    if (initial.review) return 'review-required';
    if (!initial.composerRef) continue;
    if (!await draftMatches(initial.composerRef)) continue;
    const { review, composerRef, buttonRef } = await inspect(window.id);
    if (review) return 'review-required';
    if (!composerRef || !await draftMatches(composerRef)) continue;
    const action = await invoke(['click', buttonRef, '--timeout-ms', '2500']);
    if (action?.ok) {
      const after = await invoke(['get', composerRef, '--property', 'value']);
      if (after?.ok && normalize(after.data?.value) === '') return 'submitted';
      return (await inspect(window.id)).review ? 'review-required' : 'clicked';
    }
    // A timeout or uncertain delivery must never trigger a second click.
    return action?.error?.disposition?.delivery === 'not_delivered' ? 'prefilled' : 'unverified';
  }
  return 'prefilled';
}
