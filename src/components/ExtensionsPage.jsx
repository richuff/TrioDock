import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Blocks,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Edit3,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { api } from '../client/api';
import { RenderedMarkdown } from './RenderedMarkdown';

const CLI_CLIENTS = [
  ['claude', 'Claude'],
  ['codex', 'Codex'],
  ['opencode', 'OpenCode'],
  ['codebuddy', 'CodeBuddy'],
];

const ALL_MCP_CLIENTS = [
  ['antigravity', 'Antigravity'],
  ...CLI_CLIENTS,
];

const SOURCE_LABELS = {
  all: '全部',
  triodock: 'TrioDock',
  plugin: 'Antigravity',
  builtin: '内置',
  claude: 'Claude',
  codex: 'Codex',
  agents: 'Agents',
  codebuddy: 'CodeBuddy',
};

const PLUGIN_SOURCE_LABELS = {
  triodock: 'TrioDock',
  antigravity: 'Antigravity',
  obsidian: 'Obsidian',
  all: '全部',
};

function pluginPortalTarget() {
  return (typeof document !== 'undefined' && document.querySelector('.app-shell')) || document.body;
}

export function ExtensionsPage({ initialTab = 'mcp', onNotice }) {
  const [tab, setTab] = useState(initialTab);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState('');
  const [query, setQuery] = useState('');
  const [pluginSource, setPluginSource] = useState('triodock');
  const [skillSource, setSkillSource] = useState('all');
  const [selectedSkill, setSelectedSkill] = useState(null);
  const [skillContent, setSkillContent] = useState('');
  const [skillLoading, setSkillLoading] = useState(false);
  const [specOpen, setSpecOpen] = useState(false);
  const [specContent, setSpecContent] = useState('');
  const [specLoading, setSpecLoading] = useState(false);
  const [creatingSample, setCreatingSample] = useState(false);

  // Obsidian vault state
  const [vaultCwd, setVaultCwd] = useState('');
  const [vaultEntries, setVaultEntries] = useState([]);
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultQuery, setVaultQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  const [activeNote, setActiveNote] = useState(null);
  const [noteEditing, setNoteEditing] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [newNoteOpen, setNewNoteOpen] = useState(false);
  const [newNotePath, setNewNotePath] = useState('');
  const vaultLoadedRef = useRef(false);
  const skillReqSeqRef = useRef(0);

  const notify = useCallback(msg => onNotice?.(msg), [onNotice]);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await api.extensionsSnapshot();
      setData(next);
    } catch (err) {
      setError(err?.message || '读取扩展信息失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadVaultDir = useCallback(async (relPath = '') => {
    setVaultLoading(true);
    try {
      const res = await api.obsidianList(relPath);
      setVaultCwd(res.cwd || '');
      setVaultEntries(Array.isArray(res.entries) ? res.entries : []);
      setSearchResults(null);
      if (relPath === '') vaultLoadedRef.current = true;
    } catch (err) {
      if (relPath === '') vaultLoadedRef.current = true;
      setError(err?.message || '读取 Obsidian 仓库失败');
    } finally {
      setVaultLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (tab === 'obsidian' && data?.obsidian?.vaultExists && !vaultLoadedRef.current && !vaultLoading) {
      void loadVaultDir('');
    }
  }, [tab, data?.obsidian?.vaultExists, vaultLoading, loadVaultDir]);

  useEffect(() => {
    if (!specOpen) return undefined;
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setSpecOpen(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [specOpen]);

  const handleSyncMcp = async (name, clients) => {
    if (!clients.length) return;
    setSyncing(name);
    setError('');
    try {
      const res = await api.extensionSyncMcp({ name, clients });
      if (res?.snapshot) setData(res.snapshot);
      notify(`已将 ${name} 同步至：${clients.join('、')}`);
    } catch (err) {
      setError(err?.message || `同步 ${name} 失败`);
    } finally {
      setSyncing('');
    }
  };

  const handleSelectSkill = async (skill) => {
    const seq = ++skillReqSeqRef.current;
    setSelectedSkill(skill);
    setSkillLoading(true);
    setSkillContent('');
    try {
      const res = await api.extensionReadSkill(skill.path);
      if (seq !== skillReqSeqRef.current) return;
      setSkillContent(res.content || '');
    } catch (err) {
      if (seq !== skillReqSeqRef.current) return;
      setSkillContent(`无法读取：${err?.message || '未知错误'}`);
    } finally {
      if (seq === skillReqSeqRef.current) setSkillLoading(false);
    }
  };

  const handleVaultSearch = async (e) => {
    e?.preventDefault();
    const q = vaultQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    setVaultLoading(true);
    try {
      const res = await api.obsidianSearch(q);
      setSearchResults(Array.isArray(res.results) ? res.results : []);
    } catch (err) {
      setError(err?.message || '搜索 Obsidian 失败');
    } finally {
      setVaultLoading(false);
    }
  };

  const handleOpenNote = async (relPath) => {
    setError('');
    try {
      const res = await api.obsidianRead(relPath);
      setActiveNote(res);
      setNoteDraft(res.content || '');
      setNoteEditing(false);
    } catch (err) {
      setError(err?.message || '读取笔记失败');
    }
  };

  const handleSaveNote = async () => {
    if (!activeNote) return;
    setNoteSaving(true);
    setError('');
    try {
      await api.obsidianWrite(activeNote.path, noteDraft);
      setActiveNote(prev => prev ? { ...prev, content: noteDraft } : null);
      setNoteEditing(false);
      notify(`已保存：${activeNote.path}`);
    } catch (err) {
      setError(err?.message || '保存笔记失败');
    } finally {
      setNoteSaving(false);
    }
  };

  const handleCreateNote = async (e) => {
    e.preventDefault();
    const raw = newNotePath.trim();
    if (!raw) return;
    const fullPath = vaultCwd ? `${vaultCwd}/${raw}` : raw;
    try {
      const title = raw.replace(/\.md$/i, '').split('/').pop();
      const res = await api.obsidianWrite(fullPath, `# ${title}\n\n`);
      setNewNotePath('');
      setNewNoteOpen(false);
      await loadVaultDir(vaultCwd);
      await handleOpenNote(res.path);
      setNoteEditing(true);
      notify(`已新建笔记：${res.path}`);
    } catch (err) {
      setError(err?.message || '新建笔记失败');
    }
  };

  const q = query.trim().toLocaleLowerCase();
  const mcpList = useMemo(() => {
    const items = data?.mcp || [];
    if (!q) return items;
    return items.filter(m => m.name.toLocaleLowerCase().includes(q) || (m.summary || '').toLocaleLowerCase().includes(q));
  }, [data?.mcp, q]);

  const handleOpenSpec = async () => {
    setSpecOpen(true);
    if (specContent) return;
    setSpecLoading(true);
    try {
      const res = await api.extensionPluginSpec();
      setSpecContent(res?.content || '');
    } catch (err) {
      setSpecContent(`无法读取接入规范：${err?.message || '未知错误'}`);
    } finally {
      setSpecLoading(false);
    }
  };

  const handleTogglePlugin = async (plugin) => {
    setError('');
    try {
      const next = await api.extensionTogglePlugin(plugin.rawId || plugin.id, !plugin.enabled);
      setData(next);
      notify(`${plugin.name} 已${plugin.enabled ? '停用' : '启用'}`);
    } catch (err) {
      setError(err?.message || '切换插件状态失败');
    }
  };

  const handleCreateSample = async () => {
    setCreatingSample(true);
    setError('');
    try {
      const res = await api.extensionCreateSamplePlugin();
      if (res?.snapshot) setData(res.snapshot);
      setPluginSource('triodock');
      notify('已创建示例插件 hello-triodock');
    } catch (err) {
      setError(err?.message || '创建示例插件失败');
    } finally {
      setCreatingSample(false);
    }
  };

  const pluginList = useMemo(() => {
    let items = data?.plugins || [];
    if (pluginSource !== 'all') items = items.filter(p => p.source === pluginSource);
    if (!q) return items;
    return items.filter(p => p.name.toLocaleLowerCase().includes(q) || (p.description || '').toLocaleLowerCase().includes(q) || (p.rawId || '').toLocaleLowerCase().includes(q) || p.source.includes(q));
  }, [data?.plugins, pluginSource, q]);

  const skillList = useMemo(() => {
    let items = data?.skills || [];
    if (skillSource !== 'all') items = items.filter(s => s.source === skillSource);
    if (q) items = items.filter(s => s.name.toLocaleLowerCase().includes(q) || (s.description || '').toLocaleLowerCase().includes(q) || (s.plugin || '').toLocaleLowerCase().includes(q));
    return items;
  }, [data?.skills, skillSource, q]);

  const obsidian = data?.obsidian || null;
  const obsMissingClients = obsidian
    ? CLI_CLIENTS.filter(([k]) => !obsidian.clients?.[k]).map(([k]) => k)
    : [];
  const cwdParts = vaultCwd ? vaultCwd.split('/').filter(Boolean) : [];

  return (
    <section className="page ext-page">
      <div className="page-heading">
        <div>
          <h1>扩展与知识库</h1>
          <p>统一管理 MCP 服务、插件、Skills，并直接浏览与同步本地 Obsidian 知识库。</p>
        </div>
        <div className="ext-head-actions">
          <div className="ext-counts">
            <span className="ext-count-pill">MCP <strong>{data?.counts?.mcp ?? 0}</strong></span>
            <span className="ext-count-pill">插件 <strong>{data?.counts?.plugins ?? 0}</strong></span>
            <span className="ext-count-pill">Skills <strong>{data?.counts?.skills ?? 0}</strong></span>
          </div>
          <button type="button" className="button" disabled={loading} onClick={loadSnapshot}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
            <span>刷新</span>
          </button>
        </div>
      </div>

      <div className="ext-toolbar">
        <div className="ext-tabs" role="tablist" aria-label="扩展分类">
          {[
            ['mcp', 'MCP 服务', Plug, data?.counts?.mcp],
            ['plugins', '插件', Blocks, data?.counts?.plugins],
            ['skills', 'Skills', Sparkles, data?.counts?.skills],
            ['obsidian', 'Obsidian 知识库', BookOpen, null],
          ].map(([key, label, Icon, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`ext-tab${tab === key ? ' is-active' : ''}`}
              onClick={() => { setTab(key); setQuery(''); }}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{label}</span>
              {typeof count === 'number' && <em className="ext-tab-badge">{count}</em>}
            </button>
          ))}
        </div>
        {tab !== 'obsidian' && (
          <div className="ext-search-box">
            <Search size={14} aria-hidden="true" />
            <input
              type="text"
              placeholder={tab === 'mcp' ? '搜索 MCP 服务...' : tab === 'plugins' ? '搜索插件...' : '搜索 Skill...'}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
        )}
      </div>

      {error && <div className="ext-error" role="alert">{error}</div>}

      {tab === 'mcp' && (
        <div className="ext-card-wrap">
          <div className="ext-table-scroll">
            <table className="ext-table">
              <thead>
                <tr>
                  <th>服务名</th>
                  <th>命令 / 地址</th>
                  <th>Antigravity</th>
                  <th>Claude</th>
                  <th>Codex</th>
                  <th>OpenCode</th>
                  <th>CodeBuddy</th>
                  <th>同步</th>
                </tr>
              </thead>
              <tbody>
                {mcpList.map(item => {
                  const missing = ALL_MCP_CLIENTS.filter(([k]) => !item.clients?.[k]).map(([k]) => k);
                  return (
                    <tr key={item.name}>
                      <td>
                        <div className="ext-mcp-name">
                          <strong>{item.name}</strong>
                          <span className="ext-transport">{item.transport}</span>
                        </div>
                        {item.envKeys?.length > 0 && (
                          <div className="ext-env-keys" title={`环境变量键名（不含密钥值）：${item.envKeys.join(', ')}`}>
                            env: {item.envKeys.slice(0, 3).join(', ')}{item.envKeys.length > 3 ? ` +${item.envKeys.length - 3}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="ext-mono-cell" title={item.summary}>{item.summary || '—'}</td>
                      {['antigravity', 'claude', 'codex', 'opencode', 'codebuddy'].map(client => (
                        <td key={client} className="ext-matrix-cell">
                          {item.clients?.[client]
                            ? <span className="ext-dot is-on" title="已接入"><Check size={12} /></span>
                            : <span className="ext-dot is-off" title="未接入">—</span>}
                        </td>
                      ))}
                      <td>
                        {missing.length > 0 && item.syncable ? (
                          <button
                            type="button"
                            className="ext-sync-btn"
                            title="同步到缺失的客户端（Antigravity / Claude / Codex / OpenCode / CodeBuddy）"
                            disabled={syncing === item.name}
                            onClick={() => handleSyncMcp(item.name, missing)}
                          >
                            {syncing === item.name ? <Loader2 size={12} className="spin" /> : null}
                            <span>补齐 ({missing.length})</span>
                          </button>
                        ) : (
                          <span className="ext-synced-tag">已全量接入</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {mcpList.length === 0 && (
                  <tr><td colSpan={8} className="ext-empty-cell">暂无匹配的 MCP 服务</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'plugins' && (
        <div className="ext-plugins-view">
          <div className="ext-plugin-toolbar">
            <div className="ext-filter-row">
              {[
                ['triodock', data?.counts?.plugins ?? 0],
                ['antigravity', data?.counts?.antigravityPlugins ?? 0],
                ['obsidian', data?.counts?.obsidianPlugins ?? 0],
                ['all', (data?.counts?.plugins ?? 0) + (data?.counts?.externalPlugins ?? 0)],
              ].map(([src, cnt]) => (
                <button
                  key={src}
                  type="button"
                  className={`ext-chip${pluginSource === src ? ' is-active' : ''}`}
                  onClick={() => setPluginSource(src)}
                >
                  {PLUGIN_SOURCE_LABELS[src]} ({cnt})
                </button>
              ))}
            </div>
            <div className="ext-head-actions">
              <button type="button" className="button" onClick={handleOpenSpec}>
                <FileCode2 size={13} />
                <span>接入规范</span>
              </button>
              <button type="button" className="button" disabled={creatingSample} onClick={handleCreateSample}>
                {creatingSample ? <Loader2 size={13} className="spin" /> : <Plus size={13} />}
                <span>创建示例插件</span>
              </button>
              {data?.triodockPluginsDir && (
                <button type="button" className="button" onClick={() => api.openPath(data.triodockPluginsDir)}>
                  <FolderOpen size={13} />
                  <span>打开插件目录</span>
                </button>
              )}
            </div>
          </div>

          {pluginSource === 'triodock' && data?.triodockPluginsDir && (
            <div className="ext-plugin-dir-bar">
              <span>TrioDock 插件目录：</span>
              <code>{data.triodockPluginsDir}</code>
            </div>
          )}

          {pluginSource !== 'triodock' && (
            <div className="ext-plugin-dir-bar">
              <span>外部插件（Antigravity / Obsidian）仅作只读展示，不计入 TrioDock 插件数量。</span>
            </div>
          )}

          <div className="ext-plugin-grid">
            {pluginList.map(p => {
              const isTd = p.source === 'triodock';
              return (
                <div key={p.id} className={`ext-plugin-card${isTd && !p.enabled ? ' is-disabled' : ''}`}>
                  <div className="ext-plugin-head">
                    <div>
                      <strong>{p.name}</strong>
                      {p.version && <span className="ext-version">v{p.version}</span>}
                    </div>
                    <span className={`ext-source-badge is-${p.source}`}>
                      {PLUGIN_SOURCE_LABELS[p.source] || p.source}
                    </span>
                  </div>
                  <p className="ext-plugin-desc">{p.description || (isTd ? 'TrioDock 本地插件' : '本地已安装插件')}</p>
                  {isTd && !p.valid && Array.isArray(p.issues) && p.issues.length > 0 && (
                    <div className="ext-plugin-issues" role="alert">
                      <AlertTriangle size={12} />
                      <span>{p.issues[0]}</span>
                    </div>
                  )}
                  <div className="ext-plugin-foot">
                    <div className="ext-plugin-tags">
                      {isTd && p.valid && <span className="ext-mini-tag is-ok"><CheckCircle2 size={10} /> 已校验</span>}
                      {p.skillCount > 0 && <span className="ext-mini-tag">{p.skillCount} Skill</span>}
                      {p.hasMcp && <span className="ext-mini-tag is-accent">MCP</span>}
                      {p.hasRules && <span className="ext-mini-tag">Rules</span>}
                      {p.hasPrompts && <span className="ext-mini-tag">Prompts</span>}
                    </div>
                    <div className="ext-head-actions">
                      {isTd && (
                        <button
                          type="button"
                          className={`ext-toggle-btn${p.enabled ? ' is-on' : ''}`}
                          onClick={() => handleTogglePlugin(p)}
                          title={p.enabled ? '停用插件' : '启用插件'}
                        >
                          {p.enabled ? '已启用' : '已停用'}
                        </button>
                      )}
                      <button type="button" className="ext-link-btn" onClick={() => api.openPath(p.path)}>
                        <FolderOpen size={12} />
                        <span>打开目录</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {pluginList.length === 0 && (
              <div className="ext-plugin-empty">
                {pluginSource === 'triodock' && !query.trim() ? (
                  <>
                    <Blocks size={22} />
                    <div>
                      <strong>尚未安装 TrioDock 原生插件</strong>
                      <p>将符合规范的插件目录（含 <code>plugin.json</code>）放入插件目录，或点击「创建示例插件」一键生成模板体验。Antigravity 与 Obsidian 插件已隔离到上方外部筛选中。</p>
                    </div>
                    <div className="ext-head-actions">
                      <button type="button" className="button" onClick={handleOpenSpec}>查看接入规范</button>
                      <button type="button" className="button" disabled={creatingSample} onClick={handleCreateSample}>创建示例插件</button>
                    </div>
                  </>
                ) : (
                  <div className="empty">暂无匹配的插件</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'skills' && (
        <div className="ext-skills-layout">
          <div className="ext-skills-main">
            <div className="ext-filter-row">
              {['all', 'triodock', 'plugin', 'builtin', 'claude', 'codex'].map(src => (
                <button
                  key={src}
                  type="button"
                  className={`ext-chip${skillSource === src ? ' is-active' : ''}`}
                  onClick={() => setSkillSource(src)}
                >
                  {SOURCE_LABELS[src] || src}
                </button>
              ))}
            </div>
            <div className="ext-skill-list">
              {skillList.map(s => (
                <button
                  key={s.id}
                  type="button"
                  className={`ext-skill-row${selectedSkill?.id === s.id ? ' is-selected' : ''}`}
                  onClick={() => handleSelectSkill(s)}
                >
                  <div className="ext-skill-top">
                    <strong>{s.name}</strong>
                    <span className="ext-mini-tag">{SOURCE_LABELS[s.source] || s.source}{s.plugin ? ` · ${s.plugin}` : ''}</span>
                  </div>
                  {s.description && <p>{s.description}</p>}
                </button>
              ))}
              {skillList.length === 0 && <div className="empty">暂无匹配的 Skill</div>}
            </div>
          </div>

          <div className="ext-skill-preview">
            {selectedSkill ? (
              <>
                <div className="ext-preview-head">
                  <div>
                    <strong>{selectedSkill.name}</strong>
                    <span className="ext-preview-sub">{selectedSkill.plugin || SOURCE_LABELS[selectedSkill.source]}</span>
                  </div>
                  <div className="ext-head-actions">
                    <button type="button" className="ext-link-btn" onClick={() => api.openPath(selectedSkill.path)}>
                      <ExternalLink size={12} />
                      <span>打开文件</span>
                    </button>
                    <button type="button" className="ext-icon-btn" onClick={() => setSelectedSkill(null)} aria-label="关闭预览">
                      <X size={14} />
                    </button>
                  </div>
                </div>
                <div className="ext-preview-body prose">
                  {skillLoading
                    ? <div className="ext-loading-inline"><Loader2 size={14} className="spin" /> 读取中…</div>
                    : <RenderedMarkdown diagrams={false}>{skillContent}</RenderedMarkdown>}
                </div>
              </>
            ) : (
              <div className="ext-preview-empty">
                <Sparkles size={20} aria-hidden="true" />
                <span>点击左侧任意 Skill 预览 `SKILL.md` 说明</span>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'obsidian' && (
        <div className="obs-wrap">
          <div className="obs-status-bar">
            <div className="obs-vault-info">
              <BookOpen size={15} aria-hidden="true" />
              <strong>{obsidian?.vaultName || '未检测到 Vault'}</strong>
              <span className="obs-vault-path" title={obsidian?.vaultPath}>{obsidian?.vaultPath || ''}</span>
              {obsidian?.restInstalled && (
                <span className="ext-mini-tag is-accent">REST :{obsidian.restPort}</span>
              )}
            </div>
            <div className="obs-status-actions">
              <div className="obs-client-pills">
                {[['antigravity', 'AGY'], ...CLI_CLIENTS.map(([k, l]) => [k, l])].map(([k, label]) => (
                  <span key={k} className={`obs-pill${obsidian?.clients?.[k] ? ' is-on' : ''}`}>
                    {obsidian?.clients?.[k] ? '●' : '○'} {label}
                  </span>
                ))}
              </div>
              {obsMissingClients.length > 0 && obsidian?.clients?.antigravity && (
                <button
                  type="button"
                  className="button primary"
                  disabled={syncing === 'obsidian'}
                  onClick={() => handleSyncMcp('obsidian', obsMissingClients)}
                >
                  {syncing === 'obsidian' ? <Loader2 size={13} className="spin" /> : <Plug size={13} />}
                  <span>一键接入 CLI ({obsMissingClients.length})</span>
                </button>
              )}
              <button
                type="button"
                className="button"
                onClick={() => api.obsidianOpen(activeNote?.path || '')}
              >
                <ExternalLink size={13} />
                <span>在 Obsidian 打开</span>
              </button>
            </div>
          </div>

          <div className="obs-split">
            <div className="obs-sidebar">
              <form className="obs-search-form" onSubmit={handleVaultSearch}>
                <Search size={13} aria-hidden="true" />
                <input
                  type="text"
                  placeholder="搜索笔记名称或正文..."
                  value={vaultQuery}
                  onChange={e => {
                    setVaultQuery(e.target.value);
                    if (!e.target.value.trim()) setSearchResults(null);
                  }}
                />
                {vaultQuery && (
                  <button type="button" className="ext-icon-btn" onClick={() => { setVaultQuery(''); setSearchResults(null); }}>
                    <X size={12} />
                  </button>
                )}
              </form>

              <div className="obs-dir-head">
                <div className="obs-breadcrumbs">
                  <button type="button" onClick={() => loadVaultDir('')}>根目录</button>
                  {cwdParts.map((part, idx) => {
                    const target = cwdParts.slice(0, idx + 1).join('/');
                    return (
                      <React.Fragment key={target}>
                        <ChevronRight size={11} />
                        <button type="button" onClick={() => loadVaultDir(target)}>{part}</button>
                      </React.Fragment>
                    );
                  })}
                </div>
                <button type="button" className="ext-icon-btn" title="新建笔记" aria-label="新建笔记" onClick={() => setNewNoteOpen(v => !v)}>
                  <Plus size={14} />
                </button>
              </div>

              {newNoteOpen && (
                <form className="obs-new-form" onSubmit={handleCreateNote}>
                  <input
                    type="text"
                    placeholder="笔记名称（例如 会议纪要）"
                    value={newNotePath}
                    onChange={e => setNewNotePath(e.target.value)}
                    autoFocus
                  />
                  <button type="submit" className="ext-sync-btn">创建</button>
                </form>
              )}

              <div className="obs-file-list">
                {vaultLoading && <div className="ext-loading-inline"><Loader2 size={13} className="spin" /> 加载中…</div>}
                {!vaultLoading && searchResults !== null && (
                  searchResults.length > 0 ? searchResults.map(hit => (
                    <button
                      key={hit.path}
                      type="button"
                      className={`obs-file-row${activeNote?.path === hit.path ? ' is-selected' : ''}`}
                      onClick={() => handleOpenNote(hit.path)}
                    >
                      <FileText size={13} aria-hidden="true" />
                      <div className="obs-hit-meta">
                        <strong>{hit.name}</strong>
                        <span>{hit.snippet || hit.path}</span>
                      </div>
                    </button>
                  )) : <div className="obs-empty">未找到匹配笔记</div>
                )}
                {!vaultLoading && searchResults === null && (
                  vaultEntries.length > 0 ? vaultEntries.map(entry => (
                    <button
                      key={entry.path}
                      type="button"
                      className={`obs-file-row${activeNote?.path === entry.path ? ' is-selected' : ''}`}
                      onClick={() => entry.isDir ? loadVaultDir(entry.path) : handleOpenNote(entry.path)}
                    >
                      {entry.isDir ? <Folder size={13} className="obs-folder-icon" /> : <FileText size={13} />}
                      <span className="obs-file-name">{entry.name}</span>
                    </button>
                  )) : <div className="obs-empty">当前目录为空</div>
                )}
              </div>
            </div>

            <div className="obs-note-pane">
              {activeNote ? (
                <>
                  <div className="ext-preview-head">
                    <div>
                      <strong>{activeNote.name}</strong>
                      {activeNote.path !== activeNote.name && (
                        <span className="ext-preview-sub">{activeNote.path}</span>
                      )}
                    </div>
                    <div className="ext-head-actions">
                      {noteEditing ? (
                        <>
                          <button type="button" className="ext-sync-btn" disabled={noteSaving} onClick={handleSaveNote}>
                            {noteSaving ? <Loader2 size={12} className="spin" /> : <Save size={12} />}
                            <span>保存</span>
                          </button>
                          <button type="button" className="ext-link-btn" onClick={() => { setNoteDraft(activeNote.content); setNoteEditing(false); }}>
                            取消
                          </button>
                        </>
                      ) : (
                        <button type="button" className="ext-link-btn" onClick={() => setNoteEditing(true)}>
                          <Edit3 size={12} />
                          <span>编辑</span>
                        </button>
                      )}
                      <button type="button" className="ext-link-btn" onClick={() => api.obsidianOpen(activeNote.path)}>
                        <ExternalLink size={12} />
                        <span>Obsidian</span>
                      </button>
                    </div>
                  </div>
                  {noteEditing ? (
                    <textarea
                      className="obs-editor"
                      value={noteDraft}
                      onChange={e => setNoteDraft(e.target.value)}
                      spellCheck={false}
                    />
                  ) : (
                    <div className="ext-preview-body prose">
                      <RenderedMarkdown>{activeNote.content}</RenderedMarkdown>
                    </div>
                  )}
                </>
              ) : (
                <div className="ext-preview-empty">
                  <BookOpen size={22} aria-hidden="true" />
                  <span>从左侧选择笔记浏览或编辑，也可一键将 Obsidian MCP 接入所有 CLI</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {specOpen && createPortal(
        <div className="dsh-modal-backdrop is-outer" role="presentation" onClick={e => { if (e.target === e.currentTarget) setSpecOpen(false); }}>
          <div className="dsh-modal is-wide" role="dialog" aria-modal="true" aria-label="TrioDock 插件接入规范">
            <div className="dsh-modal-head">
              <div>
                <h3>TrioDock 插件接入规范（v1）</h3>
                <p className="muted small-text">文档路径：<code>docs/plugin-spec.md</code></p>
              </div>
              <div className="ext-head-actions">
                {specContent && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      void api.copy(specContent).then(() => notify('已复制插件接入规范')).catch(() => {});
                    }}
                  >
                    <Copy size={13} />
                    <span>复制规范</span>
                  </button>
                )}
                <button type="button" className="icon-button" aria-label="关闭" onClick={() => setSpecOpen(false)}>
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="dsh-modal-body">
              {specLoading ? (
                <div className="empty"><Loader2 size={16} className="spin" /> 正在加载规范…</div>
              ) : (
                <div className="prose ext-spec-prose">
                  <RenderedMarkdown>{specContent}</RenderedMarkdown>
                </div>
              )}
            </div>
          </div>
        </div>,
        pluginPortalTarget(),
      )}
    </section>
  );
}
