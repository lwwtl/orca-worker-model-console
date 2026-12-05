<p align="center">
  <img src="assets/cover.png" alt="Worker Model Console for Orca" width="100%" />
</p>

<h1 align="center">Worker Model Console（Worker 模型控制台）</h1>

<p align="center">
  面向 <strong>Orca Bot 子 Worker</strong> 的额度感知型可视化模型控制台 —— 支持跨池自定义场景分组、零依赖内置 MCP Server、托管 Skill / <code>SOUL.md</code> 路由与中英双语界面。
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

---

## 为什么需要它？

当你同时维护多个会派发子 Worker（`orca orchestration worker-start`）的 Orca Bot 时，在每个 Bot 的 `SOUL.md` 里手写 `--agent / --model / --effort` 很快会遇到痛点：

- 某个模型池额度告急，另一个池子还很充裕，却要逐个改配置；
- 今天做大型重构想临时切一天高阶模型，或者给某个 Bot 单独指定模型，不希望改乱长期默认配置；
- 希望所有 Bot 与 Agent 通过 MCP（或 CLI）自动读取同一份配置真源（`~/.orca/worker-model.json`）。

**Worker Model Console** 直接集成在 Orca 右侧边栏与状态栏中，**零外部 npm 依赖、无需构建步骤**，开箱即用。

---

## 界面预览

<p align="center">
  <img src="assets/screenshot-dark.png" alt="Worker Model Console 深色主题" width="100%" />
</p>
<p align="center">
  <img src="assets/screenshot-light.png" alt="Worker Model Console 浅色主题" width="100%" />
</p>

---

## 核心能力

- **按额度池直观切模型与多账号一键切换**：实时展示 **Antigravity**（Gemini / Claude &amp; GPT 池，来自 `agy usage`）、**Codex**（来自 `orca account list`）与 **Claude Code 中转站**（兼容 sub2api `GET <url>/v1/usage`）的剩余额度与重置时间；同一提供方检测到 ≥2 个 Orca 账号时，池卡内自动露出多账号切换条与各自剩余额度，点击即可切号。
- **子 Worker 派发策略总控（`--worktree` / `--keep-open` / `--setup`）**：在首页总控主卡底栏或单 Bot 编辑器即可一键设置新建工作区挂载位置（`自选` / `挂在 Bot 下` / `挂在项目根下`）、完工后是否保留现场（`--keep-open`）及仓库 Setup Hook 策略（`跟随仓库` / `执行` / `跳过`）；MCP 返回区分 `startFlags`（新建工作区）与 `reuseFlags`（复用已有工作区时安全保持 `--worktree id:<id>`）。
- **池内模型置顶与跨池自定义场景分组**：支持在任意额度池内星标置顶常用模型到池卡首屏；支持按任务场景创建跨池自定义分组（如「重度重构」「日常轻量」），一屏对比各池余量并就地切换。
- **清晰的四态切换语义**：
  - **仅今日（Today）**：当日生效，次日自动恢复默认；
  - **指定日期（Until date）**：生效至指定 `YYYY-MM-DD`（含当天），到期自动恢复；
  - **持续覆盖（Pin override）**：持续生效（高于 Bot 专属默认），直到手动点「恢复默认」；
  - **设为默认（Set default）**：更新长期默认配置（支持全员或单 Bot）。
- **四级优先级解析**（高 → 低）：
  1. Owner 本轮对话显式指定的模型
  2. 单 Bot 临时/持续覆盖
  3. 全局临时/持续覆盖
  4. 单 Bot 专属默认 → 全局默认
- **内置零依赖 MCP Server（`worker-model`）**：通过 `contributes.mcpServers` 自动注册到 Orca `Settings → MCP servers → From plugins`，插件激活或升级时自动同步 `~/.orca/worker-model/mcp.mjs`，跨 macOS / Linux / Windows 免手工部署。
- **一站式接入中心（设置 → 接入）**：
  - **Bot `SOUL.md` 托管规则**：写入带版本标记的注释区块，支持预览、一键批量升级/接入全部在线 Bot 与无损移除；
  - **Agent Skill 托管安装**：一键同步或卸载内置 `SKILL.md` 至 `~/.agents/skills/worker-model` 或 `~/.claude/skills/worker-model`；
  - **可选 CLI 兼容包装器**：一键安装 `~/.local/bin/worker-model`，与 MCP 共用同一份运行时脚本，兼容 `$(worker-model flags --bot <key>)` 工作流。
- **新用户快速开始引导与版本热更新提示**：首次使用在首页展示 3 步「快速开始」引导卡（MCP 就绪确认 → 一键接入 Bot `SOUL.md` → 选模型与可选安装 Skill），全部完成后自动隐藏；插件升级/热更新时自动弹出版本更新横幅，提示内置 MCP 自动同步结果，并支持一键同步待更新的 Skill 与 Bot 托管规则。
- **中英双语与三套低饱和皮肤**：支持 `跟随系统 / 简体中文 / English`（面板与状态栏联动），内置 **灰绿（Sage）/ 暖灰（Warm）/ 雾灰（Mist）** 三套皮肤，明暗自动跟随 Orca 主题。

---

## 安装方式

### 从 Orca 社区插件市场安装

在 Orca **Settings → Plugins**（Community catalog）中搜索 **Worker Model Console**，或通过命令行安装：

```sh
orca plugin install lwwtl.worker-model
```

### 从 GitHub 仓库直接安装

```sh
orca plugin install lwwtl/orca-worker-model-console
```

> **权限说明**：本插件使用 `trusted-worker` 在本地读写 `~/.orca/worker-model.json`、调用本机额度查询命令（`orca` 与可选 `agy`）并同步内置 MCP 脚本 `~/.orca/worker-model/mcp.mjs`。首次安装时 Orca 会展示完整权限清单并由你一次性确认授权。

---

## 内置 MCP 工具

插件启用后，`worker-model` MCP Server 会向 Orca Agent 与 Bot 暴露以下 4 个工具：

| 工具名 | 说明 |
| --- | --- |
| `resolve_worker_model` | 按 Bot 或全局解析当前生效的 `--agent / --model / --effort` 参数及回退模型。 |
| `get_worker_model_status` | 查看全局生效状态、默认/回退配置、覆盖状态、预设及各 Bot 解析结果。 |
| `set_worker_model` | 切换全局或单 Bot 模型（支持 `today` / `date` / `locked` / `default` 或预设别名）。 |
| `clear_worker_model_override` | 清除全局覆盖、单 Bot 覆盖（可选清除单 Bot 默认）或恢复全部默认。 |

### 可选 CLI 命令

在「设置 → 接入」安装托管版 CLI 后，也可在终端直接使用：

```sh
worker-model flags --bot my-bot --with-dispatch
worker-model flags --bot my-bot --with-dispatch --reuse
worker-model flags --bot my-bot --fallback
worker-model worktree set new-child
worker-model keep-open set on
worker-model setup set skip --bot reviewer
worker-model show --json
worker-model use claude claude-opus-4-5 high --today --note "重构"
worker-model default antigravity gemini-2.5-pro high
worker-model reset --all
```

---

## 隐私与安全

- **完全本地运行**：所有模型规则、Bot 配置与面板偏好均保存在本机（`~/.orca/worker-model.json` 与 Orca 插件存储），不上传任何数据。
- **中转站密钥加密存储**：可选配置的中转站查询密钥仅存放在 Orca 加密存储（`secrets:own`）中，仅用于请求你填写的 `GET <url>/v1/usage`。
- **零遥测、零第三方依赖**：无任何外部 npm 依赖包，仅使用 Node.js 内置模块与 Orca 插件 API。

---

## 本地开发与验证

需要 **Orca >= 1.4.276** 与 **Node.js >= 22**（无需 `npm install` 或构建）：

```sh
orca plugin types .
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```

以本地开发插件加载：

```sh
orca plugin dev load .
```

## 许可证

[MIT](LICENSE)
