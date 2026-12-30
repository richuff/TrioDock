# TrioDock 插件接入规范（v1）

本文档定义 **TrioDock 原生插件** 的目录结构、清单格式（`plugin.json`）、能力声明、启停生命周期与安全边界。  
TrioDock 插件与 **Antigravity / Obsidian** 插件相互独立管理：在「扩展与知识库 → 插件」中默认只展示和统计 TrioDock 插件。

---

## 1. 插件目录位置

| 用途 | 路径 |
| :--- | :--- |
| 默认用户插件目录 | `<TrioDock dataDir>/plugins/<plugin-id>/`（Windows 通常为 `%APPDATA%\TrioDock\plugins\<plugin-id>\`） |
| 自定义扩展目录（可选） | 通过环境变量 `TRIODOCK_PLUGINS_DIR` 指定（多目录用系统路径分隔符 `;` / `:` 拼接） |
| 启停状态文件 | `<plugins>/\.state.json`（由 TrioDock 自动维护，插件不要自行改写） |

> 提示：可以在 TrioDock「扩展与知识库 → 插件」点击 **「打开目录」** 直接定位，或点击 **「创建示例插件」** 一键生成最小可运行模板 `hello-triodock`。

---

## 2. 标准目录结构

```text
<plugin-id>/
├── plugin.json          # 必填：插件清单与能力声明
├── README.md            # 推荐：使用说明与配置步骤
├── mcp.json             # 可选：声明该插件提供的 MCP 服务
├── skills/              # 可选：技能文档（每个子目录包含 SKILL.md）
│   └── <skill-name>/
│       └── SKILL.md
├── rules/               # 可选：Markdown 行为规则文件
│   └── default.md
└── prompts/             # 可选：可复用的提示词模板（JSON 数组）
    └── templates.json
```

---

## 3. 清单规范（`plugin.json`）

```json
{
  "schemaVersion": 1,
  "id": "hello-triodock",
  "name": "Hello TrioDock",
  "version": "1.0.0",
  "description": "最小 TrioDock 插件示例，包含一条 Skill 与规则说明。",
  "author": "your-name",
  "homepage": "https://github.com/example/hello-triodock",
  "license": "MIT",
  "minTrioDockVersion": "0.1.0",
  "capabilities": ["skills"],
  "engines": ["claude", "codex", "antigravity", "opencode", "codebuddy", "deepseek"],
  "entry": {
    "mcp": "mcp.json",
    "skillsDir": "skills",
    "rulesDir": "rules",
    "prompts": "prompts/templates.json"
  },
  "permissions": {
    "network": false,
    "fsWrite": false,
    "env": []
  }
}
```

### 字段说明与校验规则

| 字段 | 必填 | 类型 | 校验规则 |
| :--- | :---: | :--- | :--- |
| `schemaVersion` | 推荐 | `number` | 当前规范为 `1` |
| `id` | **是** | `string` | 仅允许小写字母、数字、`.`、`_`、`-`，1–64 位，须以字母或数字开头（建议与目录名一致） |
| `name` | **是** | `string` | 插件显示名称，1–80 字符 |
| `version` | **是** | `string` | 语义化版本号（如 `1.0.0`、`0.2.0-beta.1`） |
| `description` | 推荐 | `string` | 简短中文/英文描述（界面截取前 180 字符展示） |
| `author` | 否 | `string` | 作者或组织名称 |
| `homepage` | 否 | `string` | `https://` 或 `http://` 链接 |
| `license` | 否 | `string` | SPDX 许可标识（如 `MIT`） |
| `minTrioDockVersion` | 否 | `string` | 最低兼容的 TrioDock 版本号 |
| `capabilities` | 否 | `string[]` | 可选值：`mcp`、`skills`、`rules`、`prompts`、`ui` |
| `engines` | 否 | `string[]` | 适用引擎：`claude`、`codex`、`antigravity`、`opencode`、`codebuddy`、`deepseek` |
| `entry` | 否 | `object` | 各能力相对路径，**禁止包含 `..` 或绝对路径** |
| `permissions` | 否 | `object` | 声明是否需要网络、写文件及读取哪些环境变量名（仅声明变量名，不写值） |

---

## 4. 各能力接入规范

### 4.1 MCP 服务（`mcp.json`）

采用标准 `mcpServers` 结构（支持 `stdio` 与 `http`）：

```json
{
  "mcpServers": {
    "my-tool": {
      "command": "node",
      "args": ["./server.mjs"],
      "env": {
        "MY_API_KEY": "${MY_API_KEY}"
      }
    }
  }
}
```

- 凭证与令牌**严禁硬编码**，统一使用 `${ENV_VAR}` 占位符并在 `permissions.env` 中声明。
- `args` 中的相对路径以插件根目录为基准。

### 4.2 Skills（`skills/<skill-name>/SKILL.md`）

每个 Skill 目录下放置 `SKILL.md`，顶部使用 YAML Frontmatter：

```markdown
---
name: my-skill
description: 说明何时使用此 Skill 以及它能完成什么任务。
---

# My Skill

这里写给 Agent 的具体步骤、约束与输出格式……
```

TrioDock 会自动发现启用插件的 `SKILL.md`，归入「扩展与知识库 → Skills」的 `TrioDock` 来源分组，并支持只读预览。

### 4.3 Rules（`rules/*.md`）

放入 `rules/` 下的 `.md` 文件用于描述插件行为规范、代码风格或安全护栏。插件根目录存在 `rules/` 目录且包含 `.md` 文件时，卡片会自动标记 `Rules` 能力徽章。

### 4.4 Prompts（`prompts/templates.json`）

JSON 数组格式，字段与 TrioDock 提示词模板兼容：

```json
[
  {
    "id": "code-review",
    "title": "快速代码审查",
    "category": "开发",
    "content": "请按 P0/P1/P2 分级审查当前变更并指出最小修复方案。"
  }
]
```

---

## 5. 启停与生命周期

1. **自动发现**：打开「扩展与知识库」或点击 **刷新** 时重新扫描 `<plugins>/` 下的子目录。
2. **清单校验**：`plugin.json` 缺失或字段不合规时仍会列出卡片，并标记 `待修正` 与具体原因，便于开发者排查。
3. **启停控制**：切换开关仅更新 `<plugins>/.state.json` 中对应 `id` 的 `enabled` 布尔值，不会删除或修改插件自身文件。
4. **零自执行**：TrioDock 不会在扫描或预览阶段执行插件目录中的任意脚本；只有用户明确接入 MCP 后才按需启动。

---

## 6. 安全红线

- **禁止明文密钥**：不得在 `plugin.json`、`mcp.json`、`SKILL.md` 或 `README.md` 中写入 API Key、Token、Cookie 或私密内网域名。
- **禁止路径越界**：`entry.*` 与 Skill 预览均做根目录边界校验，包含 `..` 或绝对路径会被判定为不合规。
- **最小权限原则**：只声明实际需要的 `capabilities` 和 `permissions.env`。
- **来源隔离**：Antigravity 插件（`~/.gemini/config/plugins`）与 Obsidian 插件（`<vault>/.obsidian/plugins`）仅作只读展示，不会与 TrioDock 原生插件混算。

---

## 7. 验收检查清单

- [ ] 插件位于 `<dataDir>/plugins/<plugin-id>/`
- [ ] `plugin.json` 为合法 UTF-8 JSON，包含 `schemaVersion: 1`、`id`、`name`、`version`
- [ ] `id` 为合法 slug，`entry.*` 不含 `..` 或绝对路径
- [ ] 未包含任何明文密钥、私有路径或个人凭据
- [ ] 在 TrioDock「扩展与知识库 → 插件」点击 **刷新** 后卡片显示 `TrioDock` 与 `已校验`
- [ ] 若提供 Skills，切换至「Skills」页签可筛选并预览 `SKILL.md`
