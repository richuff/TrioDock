import React from 'react';
import {
  ArrowRight,
  ArrowRightLeft,
  Bookmark,
  Coins,
  Copy,
  Download,
  FileDiff,
  FolderOpen,
  Layers3,
  Search,
  Settings2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePen,
  SunMoon,
} from 'lucide-react';
import { loadPromptTemplates } from './PromptTemplatesModal';

export const SLASH_COMMANDS = [
  { name: 'new', desc: '新建对话', hint: 'Ctrl+N', icon: SquarePen },
  { name: 'continue', desc: '从中断处继续当前会话', icon: ArrowRight, onlyResumable: true },
  { name: 'stop', desc: '停止当前生成', hint: 'Esc', icon: Square, onlyRunning: true },
  { name: 'prompts', desc: '打开常用提示词模板库', icon: Bookmark },
  { name: 'review', desc: '打开 / 关闭审阅与预览侧栏', hint: 'Ctrl+\\', icon: FileDiff },
  { name: 'files', desc: '打开右侧项目目录栏', icon: FolderOpen },
  { name: 'side', desc: '打开右侧侧问面板', hint: 'Ctrl+E', icon: Bookmark },
  { name: 'find', desc: '在当前对话中查找关键词', hint: 'Ctrl+F', icon: Search, needTurns: true },
  { name: 'copy', desc: '复制最近一条回复', icon: Copy, needReply: true },
  { name: 'export', desc: '复制整段对话 Markdown', icon: Copy, needTurns: true },
  { name: 'download', desc: '下载当前对话为 .md 文件', icon: Download, needTurns: true },
  { name: 'model', desc: '打开模型选择菜单', icon: Sparkles },
  { name: 'perm', desc: '打开权限档位菜单', icon: Shield },
  { name: 'providers', desc: '管理 DeepSeek 供应商与模型', icon: SlidersHorizontal, onlyAgent: 'deepseek' },
  { name: 'handoff', desc: '填入 @ 委派 / 接力给其他 Agent', icon: ArrowRightLeft },
  { name: 'balance', desc: '刷新当前引擎余额与额度', icon: Coins },
  { name: 'theme', desc: '切换深色 / 浅色外观', icon: SunMoon },
  { name: 'board', desc: '打开多 Agent 进度看板', icon: Layers3 },
  { name: 'settings', desc: '打开设置', icon: Settings2 },
];

export function filterSlashCommands(query, { agent = '', running = false, canContinue = false, hasReply = false, hasTurns = false } = {}) {
  const q = String(query || '').trim().toLocaleLowerCase();
  const builtins = SLASH_COMMANDS.filter(cmd => {
    if (cmd.onlyRunning && !running) return false;
    if (cmd.onlyResumable && !canContinue) return false;
    if (cmd.onlyAgent && cmd.onlyAgent !== agent) return false;
    if (cmd.needReply && !hasReply) return false;
    if (cmd.needTurns && !hasTurns) return false;
    if (!q) return true;
    return cmd.name.includes(q) || cmd.desc.toLocaleLowerCase().includes(q);
  });
  const templateItems = loadPromptTemplates()
    .filter(tpl => !q || tpl.name.toLocaleLowerCase().includes(q) || tpl.title.toLocaleLowerCase().includes(q))
    .slice(0, 6)
    .map(tpl => ({
      name: tpl.name,
      desc: `模板 · ${tpl.title}`,
      icon: Bookmark,
      isTemplate: true,
      prompt: tpl.prompt,
    }));
  return [...builtins, ...templateItems];
}

export function SlashMenu({ items, activeIndex, onHover, onSelect }) {
  if (!items.length) return null;
  return (
    <div className="slash-menu" role="listbox" aria-label="快捷斜杠命令">
      {items.map((cmd, idx) => {
        const Icon = cmd.icon;
        return (
          <button
            key={cmd.name}
            type="button"
            role="option"
            aria-selected={idx === activeIndex}
            className={`slash-menu-item${idx === activeIndex ? ' is-active' : ''}`}
            onMouseEnter={() => onHover(idx)}
            onMouseDown={e => { e.preventDefault(); onSelect(cmd); }}
          >
            <Icon size={14} aria-hidden="true" />
            <code className="slash-cmd-name">/{cmd.name}</code>
            <span className="slash-cmd-desc">{cmd.desc}</span>
            {cmd.hint && <kbd className="slash-cmd-hint">{cmd.hint}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
