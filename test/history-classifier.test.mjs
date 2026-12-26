import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanChatTitle,
  classifyConversation,
  displayProjectName,
  isNoiseRawMessage,
  isUtilityDirectory,
  stripInjectedXml,
} from '../desktop/history-classifier.mjs';
import { conversationsFor, groupConversations } from '../src/state/conversations.js';

test('stripInjectedXml and cleanChatTitle remove XML wrappers and shorten internal prefixes', () => {
  assert.equal(stripInjectedXml('<command-name>/model</command-name> <command-message>model</command-message>'), '/model');
  assert.equal(stripInjectedXml('<ide_opened_file>The user opened d:\\foo.ts</ide_opened_file> 帮我修复这个报错'), '帮我修复这个报错');
  assert.equal(cleanChatTitle('<system-reminder>secret</system-reminder> 重构鉴权模块'), '重构鉴权模块');
  assert.equal(
    cleanChatTitle('用户要求接续本机CLI对话跑完任务。你负责 C:/Users/pifeiy/.codex-cli。 修复登录'),
    '接续 CLI 任务 · 修复登录',
  );
  assert.equal(classifyConversation({ source: 'antigravity', title: '系统消息 · hook' }, 1).kind, 'noise');
  assert.equal(isNoiseRawMessage('<command-name>/model</command-name>'), true);
  assert.equal(isNoiseRawMessage('Generate a title that will help the user recognize this conversation'), true);
  assert.equal(isNoiseRawMessage('帮我重构用户鉴权逻辑'), false);
});

test('classifyConversation separates scheduled jobs, internal noise, and normal user chats', () => {
  assert.equal(classifyConversation({ source: 'claude-code', title: '每小时检查 Gerrit -1 并修复提交' }, 19).kind, 'scheduled');
  assert.equal(classifyConversation({ source: 'claude-code', title: '每日构建巡检' }, 1).kind, 'scheduled');
  assert.equal(classifyConversation({ source: 'codex', title: '某重复任务名称' }, 4).kind, 'scheduled');

  assert.equal(classifyConversation({ source: 'codex', title: 'Guardian review' }, 29).kind, 'noise');
  assert.equal(classifyConversation({ source: 'claude-code', title: 'Generate a title that will help the user recognize this' }, 3).kind, 'noise');
  assert.equal(classifyConversation({ source: 'claude-code', title: '<command-name>/model</command-name> <command-message>model</command-message>' }, 6).kind, 'noise');
  assert.equal(classifyConversation({ source: 'claude-code', title: 'Reply with exactly: pong' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'claude-code', title: 'test' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'codex', title: 'Reply exactly with TRIO_READY. Do not use tools.' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'antigravity', title: 'The following system message was injected by a System' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'antigravity', title: '/plan TrioDock 只读任务' }, 3).kind, 'noise');
  assert.equal(classifyConversation({ source: 'codebuddy', title: 'D:/git/Git/login' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'codebuddy', title: 'D:/git/Git/status' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'codebuddy', title: 'login' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'codebuddy', title: '只回复 CB_OK，不要修改任何文件' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'codebuddy', title: '直接回答:1+1=?' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'codebuddy', title: '这是一次连通性测试。请不要读取或修改任何文件' }, 1).kind, 'noise');
  assert.equal(classifyConversation({ source: 'opencode', title: 'OpenCode 连通性测试' }, 1).kind, 'noise');
  assert.equal(stripInjectedXml('<system-reminder data-role="command-caveat">Caveat: DO NOT respond</system-reminder>'), '');
  assert.equal(isNoiseRawMessage('<system-reminder data-role="command-caveat">Caveat: DO NOT respond</system-reminder>'), true);
  assert.equal(isNoiseRawMessage('D:/git/Git/login'), true);
  assert.equal(isNoiseRawMessage('<command-name>/stats</command-name>'), true);

  assert.equal(classifyConversation({ source: 'claude-code', title: '帮我看看这个项目还有什么bug和优化项' }, 1).kind, 'normal');
  assert.equal(classifyConversation({ source: 'codex', title: '修复 GPT额度挂件无法打开' }, 1).kind, 'normal');
  assert.equal(classifyConversation({ source: 'antigravity', title: 'LLM-KB Knowledge Base Optimization' }, 1).kind, 'normal');
});

test('groupConversations collapses repeated scheduled tasks into one entry with all runs', () => {
  const nativeChats = [
    ...Array.from({ length: 19 }, (_, idx) => ({
      id: `native-claude-sched-${idx}`,
      agent: 'claude',
      source: 'claude-code',
      title: '每小时检查 Gerrit -1 并修复提交',
      workspaceId: 'ws-1',
      workspaceName: 'nms-facade',
      updated: new Date(Date.now() - idx * 3600_000).toISOString(),
    })),
    { id: 'native-claude-noise-1', agent: 'claude', source: 'claude-code', title: '<command-name>/model</command-name>', updated: new Date().toISOString() },
    { id: 'native-claude-noise-2', agent: 'claude', source: 'claude-code', title: 'test', updated: new Date().toISOString() },
    { id: 'native-claude-real-1', agent: 'claude', source: 'claude-code', title: 'Superpowers plugin installation', workspaceId: 'ws-2', workspaceName: 'Myscript', updated: new Date().toISOString() },
  ];

  const grouped = groupConversations(conversationsFor('claude', [], nativeChats, {}));
  assert.equal(grouped.normal.length, 1);
  assert.equal(grouped.normal[0].title, 'Superpowers plugin installation');
  assert.equal(grouped.scheduled.length, 1);
  assert.equal(grouped.scheduled[0].items.length, 19);
  assert.equal(grouped.noise.length, 2);
});

test('displayProjectName disambiguates colliding long workspace names and detects utility folders', () => {
  const all = [
    { id: '1', name: 'study_room_management_backend' },
    { id: '2', name: 'study_room_management_UI' },
    { id: '3', name: 'a_very_unique_long_project_name_here' },
    { id: '4', name: 'Myscript' },
  ];
  const n1 = displayProjectName(all[0], all);
  const n2 = displayProjectName(all[1], all);
  assert.notEqual(n1, n2);
  assert.match(n1, /backend/);
  assert.match(n2, /UI/);
  assert.equal(displayProjectName(all[2], all), 'a_very_unique_long_project_name_here');
  assert.equal(displayProjectName(all[3], all), 'Myscript');

  assert.equal(isUtilityDirectory('C:\\Users\\pifeiy\\Downloads'), true);
  assert.equal(isUtilityDirectory('D:\\download_chrome'), true);
  assert.equal(isUtilityDirectory('D:\\Myscript\\TrioDock'), false);
});
