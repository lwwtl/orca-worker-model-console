# orca-worker-model-console

Orca `trusted-worker` + HTML 面板插件：可视化管理 `~/.orca/worker-model.json`，内置零依赖 MCP Server、内嵌兼容 CLI、Skill/SOUL 托管接入与中英双语界面。

## 结构与边界
- `orca-plugin.json`：插件清单（面板 `worker-model`、状态栏项 `active-model`、命令 `panel.open`、内置 MCP Server `worker-model`）。
- `src/protocol.ts`：面板与 Worker 之间的强类型 RPC、事件契约与额度池映射纯函数。
- `src/config.ts`：`~/.orca/worker-model.json` 读写、首次动态初始化、四级优先级解析与参数格式化。
- `src/cli-exec.ts`：跨平台 `orca` / `agy` CLI 路径解析、安全子进程封装（`windowsHide` / 隔离 `cwd`）与 stderr 摘要提取。
- `src/discovery.ts`：自动发现 Orca Bots、已安装 Agents 与 `agent-model-catalog.db` 实时模型目录。
- `src/quota.ts`：Antigravity（`agy usage`）、Codex（`orca account list`）与中转站（`/v1/usage`）额度采集。
- `src/mcp.mjs`：零依赖、Node >= 18 纯 ESM，既是标准 stdio MCP Server 又是完整兼容的 `worker-model` CLI（插件启动时自动同步至 `~/.orca/worker-model/mcp.mjs`）。
- `src/integration.ts`：MCP 运行时同步、托管 CLI 包装器、Agent Skill 与 Bot `SOUL.md` 版本化托管块管理。
- `src/i18n.ts`：中英双语词典（支持跟随系统 / 简体中文 / English）。
- `src/prefs.ts`：面板偏好、池内模型置顶（Pin Models）与跨池自定义场景分组纯函数。
- `src/worker.ts`：Worker 入口、配置文件监听、后台额度轮询与状态栏同步。
- `src/panel.html` / `src/panel.css` / `src/panel.ts`：三套低饱和皮肤 HTML 面板 UI。
- `skills/worker-model/SKILL.md`：仓库内随版本维护的标准 Skill 源文件。

## 约束与验证
- 零外部 npm 运行时依赖，无构建步骤，直接使用 Node 内置模块与 Orca 宿主 API。
- 不修改 `.orca/`（由 `orca plugin types` 生成）。
- 验证命令：`orca plugin validate . --json`、`orca plugin test . --json`、`orca plugin check . --json`。

## 本地开发热重载与发版节奏
- **本地迭代不提前升版本**：在本地多轮调试、UI 打磨或修小 Bug 期间，**保持 `orca-plugin.json` 的 `version` 不变**，并在同一已授权的开发目录中运行 `orca plugin dev reload <dir>`，确保 Orca 维持 `already-approved` 自动热重载，避免每次改动都触发重新授权启用。
- **统一验收后再发版**：待用户本地验证通过、明确同意发布新版本时，再统一递增 `orca-plugin.json` 与 `src/mcp.mjs` 的 `version`、更新 `CHANGELOG.md`，并推送新 Git Tag / GitHub Release。
