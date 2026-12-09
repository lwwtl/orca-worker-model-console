// Bot、MCP 运行时、内嵌 CLI 与 Skill 托管接入：统一维护版本标记，支持安装、同步升级与干净卸载。
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getLocalCliPath, getOrcaHome, getUserHome } from './config.ts'
import type {
  BotSoulStatus,
  CliIntegrationStatus,
  IntegrationStatus,
  Locale,
  SkillTargetId,
  SkillTargetStatus
} from './protocol.ts'

export const MANAGED_VERSION = 5

const SOUL_START_RE = /<!--\s*orca-worker-model:start(?:\s+v(\d+))?(?:\s+(zh|en))?\s*-->/
const SOUL_BLOCK_RE = /\n?<!--\s*orca-worker-model:start(?:\s+v\d+)?(?:\s+(?:zh|en))?\s*-->[\s\S]*?<!--\s*orca-worker-model:end\s*-->\n?/
const LEGACY_SOUL_LINE_RE = /^[^\n]*worker-model flags[^\n]*$/m
const SKILL_MARKER_RE = /<!--\s*orca-worker-model-skill:v(\d+):(zh|en|bilingual)\s*-->/
const CLI_MANAGED_MARKER = '# orca-worker-model:managed'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = dirname(MODULE_DIR)

/** 读取当前插件清单中的语义化版本号。 */
export function getPluginVersion(): string {
  try {
    const raw = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as { version?: unknown }
    if (typeof raw.version === 'string' && raw.version.trim()) return raw.version.trim()
  } catch {
    // ignore
  }
  return '0.0.0'
}

export function getManagedMcpPath(): string {
  return join(getOrcaHome(), 'worker-model', 'mcp.mjs')
}

function getSourceMcpPath(): string {
  return join(MODULE_DIR, 'mcp.mjs')
}

function pathExistsOnDisk(filePath: string): boolean {
  try {
    lstatSync(filePath)
    return true
  } catch {
    return false
  }
}

function writeAtomic(filePath: string, content: string, mode?: number): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmpPath, content, 'utf8')
  if (mode !== undefined) chmodSync(tmpPath, mode)
  renameSync(tmpPath, filePath)
}

/** 将插件内置的 mcp.mjs 同步到 ~/.orca/worker-model/mcp.mjs，供 MCP Server 与托管 CLI 共享。 */
export function syncMcpRuntime(): { path: string; synced: boolean; updated: boolean; error: string | null } {
  const dest = getManagedMcpPath()
  const src = getSourceMcpPath()
  if (!existsSync(src)) {
    return { path: dest, synced: false, updated: false, error: `未找到内置 MCP 脚本：${src}` }
  }
  try {
    const next = readFileSync(src, 'utf8')
    const current = existsSync(dest) ? readFileSync(dest, 'utf8') : null
    const updated = current !== next
    if (updated) {
      writeAtomic(dest, next, 0o644)
    }
    return { path: dest, synced: true, updated, error: null }
  } catch (err) {
    return { path: dest, synced: false, updated: false, error: err instanceof Error ? err.message : String(err) }
  }
}

// ───────────────────────── CLI 托管 ─────────────────────────

function buildManagedCliScript(): string {
  return [
    '#!/usr/bin/env sh',
    `${CLI_MANAGED_MARKER} v${MANAGED_VERSION}`,
    'ORCA_DIR="${ORCA_HOME:-$HOME/.orca}"',
    'exec node "$ORCA_DIR/worker-model/mcp.mjs" "$@"',
    ''
  ].join('\n')
}

export function inspectCliStatus(): CliIntegrationStatus {
  const path = getLocalCliPath()
  if (!pathExistsOnDisk(path)) return { state: 'missing', path }
  try {
    const content = readFileSync(path, 'utf8')
    if (content.includes(CLI_MANAGED_MARKER)) {
      return { state: 'managed', path }
    }
    return { state: 'external', path }
  } catch {
    return { state: 'external', path }
  }
}

export function installManagedCli(): CliIntegrationStatus {
  const status = inspectCliStatus()
  if (status.state === 'external') {
    throw new Error('当前 CLI 并非插件托管版本，为避免覆盖外部脚本已取消安装。')
  }
  const runtime = syncMcpRuntime()
  if (!runtime.synced) throw new Error(runtime.error ?? 'MCP 运行时脚本同步失败。')
  writeAtomic(status.path, buildManagedCliScript(), 0o755)
  return inspectCliStatus()
}

export function uninstallManagedCli(): CliIntegrationStatus {
  const status = inspectCliStatus()
  if (status.state !== 'managed') {
    throw new Error('当前 CLI 并非插件托管版本，为避免误删已取消卸载。')
  }
  rmSync(status.path, { force: true })
  return inspectCliStatus()
}

// ───────────────────────── Skill 托管 ─────────────────────────

function skillTargetPath(target: SkillTargetId): string {
  if (target !== 'agents' && target !== 'claude') {
    throw new Error(`无效的 Skill 目标目录：${String(target)}`)
  }
  const home = getUserHome()
  if (target === 'agents') return join(home, '.agents', 'skills', 'worker-model', 'SKILL.md')
  return join(home, '.claude', 'skills', 'worker-model', 'SKILL.md')
}

export function buildSkillContent(locale: Locale): string {
  if (locale === 'zh') {
    return [
      '---',
      'name: worker-model',
      'description: 通过 Worker 模型控制台 MCP 或 CLI 解析并切换 Orca Bot 子 Worker 模型。在派发子 worker（如 orca orchestration worker-start）前，或当 owner 要求查询、切换、重置模型时使用。',
      '---',
      '',
      `<!-- orca-worker-model-skill:v${MANAGED_VERSION}:zh -->`,
      '',
      '# Worker 模型路由（Orca Bot 子 Worker）',
      '',
      '用于在派发子 Worker 前获取当前生效模型参数，并与 `~/.orca/worker-model.json` 及 Orca 控制台面板保持一致。',
      '',
      '## 核心规则',
      '',
      '1. **不手写 `--agent / --model / --effort`**：除非 owner 本轮对话显式指定模型，否则一律动态解析。',
      '2. **派发前解析参数（支持按聊天独立配置）**：',
      '   - **Antigravity / Claude Bot（优先 MCP）**：调用 `worker-model` MCP 的 `resolve_worker_model(bot: "<botKey>")`（进程会自动继承 `ORCA_AGENT_SESSION_ID` 识别当前聊天）。新建工作区使用返回的 `startFlags`（含 `--agent / --model / --effort` 与适用的 `--worktree` / `--keep-open` / `--setup`），复用已有工作区使用 `reuseFlags` 并保持 `--worktree id:<id>`。',
      '   - **Codex 引擎或 `chatContextMissing: true` 告警（优先 CLI）**：Codex 仅向 Shell 注入 `ORCA_AGENT_SESSION_ID` 而不注入 MCP 进程；若当前为 Codex Bot，或 MCP 返回 `chatContextMissing: true` / `requiresChat: true`（此时 `startFlags` / `reuseFlags` / `flags` 会置为 `null` 以防静默回落，`chatlessStartFlags` / `chatlessReuseFlags` 仅作无聊天参考），请改用 CLI `$(worker-model flags --bot <botKey> --with-dispatch)`（复用已有工作区加 `--reuse`），或在 MCP 传入已展开的真实 chat ID（仅当 MCP 进程继承环境变量时可传 `chat: "current"`，切勿在 JSON 中写未展开的 `"$ORCA_AGENT_SESSION_ID"` 字面量）。',
      '3. **主引擎回退红线（严禁提前或跨任务降级）**：',
      '   - **新任务必走默认主模型**：每个新派发任务必须严格按默认主模型起跑（不传 `fallback`），严禁因历史瞬时报错（如上游 503、偶发超时）提前或跨任务沿用 `fallback: true` / `--fallback`。',
      '   - **仅限当前失败任务单次重试**：只有当**当前任务**实测因主引擎配额耗尽或持续不可用而失败时，才允许仅对该次失败任务单次改用 `resolve_worker_model(bot, fallback: true)` 或 `$(worker-model flags --bot <botKey> --with-dispatch --fallback)`（复用工作区加 `--reuse`），且不得影响后续任何新任务。',
      '4. **生效优先级**（7 级，高 → 低）：',
      '   1. owner 本轮显式指定模型',
      '   2. 单聊天覆盖（仅今日 / 指定日期 / 持续覆盖）',
      '   3. 单 Bot 覆盖（仅今日 / 指定日期 / 持续覆盖）',
      '   4. 全局覆盖（仅今日 / 指定日期 / 持续覆盖）',
      '   5. 单聊天专属默认',
      '   6. 单 Bot 专属默认',
      '   7. 全局默认',
      '   - `fallback` 与派发策略（`--worktree`、`--keep-open`、`--setup`）统一按 `chat → bot → global` 三层继承。',
      '',
      '## 对话切换模型',
      '',
      '当 owner 要求切换、查看或恢复模型时，优先调用 `set_worker_model`、`clear_worker_model_override`、`get_worker_model_status`（面板与状态栏会自动同步）：',
      '',
      '- 仅今天有效：`scope: "today"`',
      '- 临切到某天：`scope: "date"` + `expires: "YYYY-MM-DD"`',
      '- 持续覆盖直到手动恢复：`scope: "locked"`',
      '- 修改长期默认：`scope: "default"`',
      '- 仅针对当前聊天或指定聊天：传入 `bot` 与 `chat: "current"`（要求 MCP 携带 `ORCA_AGENT_SESSION_ID`）或具体 `chat: "<chatId>"`；无 `ORCA_AGENT_SESSION_ID` 时用 CLI `worker-model use ... --bot <botKey> --current-chat` 或 `--chat <chatId>`。',
      '- 调整新建工作区挂载位置：传 `worktree: "new-child"`（挂在 Bot 下）/ `"new-top-level"`（挂在项目根下）/ `"auto"`（自选）/ `"inherit"`（清除当前层级覆盖）',
      '- 调整完工保留与 Setup Hook：传 `keepOpen: true | false | "inherit"`、`setup: "inherit" | "run" | "skip" | "follow"`',
      ''
    ].join('\n')
  }

  const repoSkill = join(PLUGIN_ROOT, 'skills', 'worker-model', 'SKILL.md')
  if (existsSync(repoSkill)) {
    const raw = readFileSync(repoSkill, 'utf8')
    return raw.replace(SKILL_MARKER_RE, `<!-- orca-worker-model-skill:v${MANAGED_VERSION}:en -->`)
  }
  return [
    '---',
    'name: worker-model',
    'description: Resolve and switch Orca Bot sub-worker models via the Worker Model Console MCP server or CLI.',
    '---',
    '',
    `<!-- orca-worker-model-skill:v${MANAGED_VERSION}:en -->`,
    '',
    '# Worker Model Routing',
    '',
    'Call `resolve_worker_model` from the `worker-model` MCP server (or splice `$(worker-model flags --bot <botKey> --with-dispatch)`) before starting a sub-worker unless the owner explicitly named a model for this turn. Always start every new task on the primary model (never pre-emptively pass or carry over `fallback: true` / `--fallback` after past transient errors such as 503); use fallback only as a single-task retry after the current task fails due to quota exhaustion or sustained unavailability.',
    ''
  ].join('\n')
}

function inspectSkillTarget(id: SkillTargetId, preferredLocale: Locale): SkillTargetStatus {
  const path = skillTargetPath(id)
  if (!pathExistsOnDisk(path)) {
    return { id, path, state: 'missing', installedVersion: null, installedLocale: null }
  }
  try {
    const content = readFileSync(path, 'utf8')
    const match = content.match(SKILL_MARKER_RE)
    if (!match) {
      return { id, path, state: 'unmanaged', installedVersion: null, installedLocale: null }
    }
    const ver = Number(match[1])
    const loc = match[2] === 'zh' || match[2] === 'en' ? match[2] : null
    const upToDate = ver >= MANAGED_VERSION && (!loc || loc === preferredLocale)
    return {
      id,
      path,
      state: upToDate ? 'current' : 'outdated',
      installedVersion: ver,
      installedLocale: loc
    }
  } catch {
    return { id, path, state: 'unmanaged', installedVersion: null, installedLocale: null }
  }
}

export function inspectSkillTargets(preferredLocale: Locale): SkillTargetStatus[] {
  const targets: SkillTargetId[] = ['agents', 'claude']
  return targets.map((id) => inspectSkillTarget(id, preferredLocale))
}

export function installSkill(target: SkillTargetId, locale: Locale): void {
  const status = inspectSkillTarget(target, locale)
  if (status.state === 'unmanaged') {
    throw new Error('该目录中的 SKILL.md 不是插件托管文件，为避免覆盖外部文件已取消安装。')
  }
  writeAtomic(status.path, buildSkillContent(locale), 0o644)
}

export function uninstallSkill(target: SkillTargetId): void {
  const status = inspectSkillTarget(target, 'en')
  if (status.state === 'missing') return
  if (status.state === 'unmanaged') {
    throw new Error('该目录中的 SKILL.md 不是插件托管文件，已取消移除。')
  }
  rmSync(dirname(status.path), { recursive: true, force: true })
}

// ───────────────────────── Bot SOUL.md 托管区块 ─────────────────────────

function assertSafeBotKey(botKey: string, locale: Locale = 'zh'): string {
  const trimmed = typeof botKey === 'string' ? botKey.trim() : ''
  if (
    typeof botKey !== 'string' ||
    !trimmed ||
    botKey !== trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    botKey.includes('/') ||
    botKey.includes('\\') ||
    /[\u0000-\u001f]/.test(botKey) ||
    isAbsolute(trimmed) ||
    /^[A-Za-z]:/.test(trimmed)
  ) {
    throw new Error(locale === 'en' ? `Invalid bot key [${String(botKey)}].` : `无效的 Bot 标识 [${String(botKey)}]。`)
  }
  return trimmed
}

function resolveBotSoulPath(botKey: string, locale: Locale = 'zh'): string {
  const safeKey = assertSafeBotKey(botKey, locale)
  const botsRoot = resolve(join(getOrcaHome(), 'bots'))
  const botDir = resolve(botsRoot, safeKey)
  const rel = relative(botsRoot, botDir)
  if (rel === '' || rel === '.' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(locale === 'en' ? `Invalid bot key [${String(botKey)}].` : `无效的 Bot 标识 [${String(botKey)}]。`)
  }
  return join(botDir, 'SOUL.md')
}

function readBotAgentFromDisk(botKey: string): string {
  try {
    const metaPath = join(dirname(resolveBotSoulPath(botKey)), 'bot.json')
    if (!existsSync(metaPath)) return ''
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { agent?: unknown }
    return typeof meta.agent === 'string' ? meta.agent.trim() : ''
  } catch {
    return ''
  }
}

export function buildBotSoulBlock(botKey: string, locale: Locale, botAgent?: string): string {
  const safeKey = assertSafeBotKey(botKey, locale)
  const resolvedAgent = (botAgent ?? readBotAgentFromDisk(safeKey)).trim().toLowerCase()
  const isCodexBot = resolvedAgent === 'codex'

  let body: string
  if (isCodexBot) {
    body =
      locale === 'en'
        ? `- Sub-worker model & dispatch routing (chat-scoped 7-level precedence): never hardcode \`--agent / --model / --effort\`. Because Codex injects \`ORCA_AGENT_SESSION_ID\` into shell subprocesses rather than MCP, prefer the CLI \`$(worker-model flags --bot ${safeKey} --with-dispatch)\` when creating a new worktree, and \`$(worker-model flags --bot ${safeKey} --with-dispatch --reuse)\` alongside \`--worktree id:<id>\` when reusing an existing workspace (if calling MCP \`resolve_worker_model\` instead, pass the expanded actual chat ID rather than a literal \`"$ORCA_AGENT_SESSION_ID"\`, and use \`startFlags\` / \`reuseFlags\`). Always start every new task on the primary model — never pre-emptively pass or carry over \`fallback: true\` / \`--fallback\` across tasks after past transient errors (e.g. 503); only use \`fallback: true\` / \`--fallback\` as a single retry for the current failed task after the primary engine actually fails due to quota exhaustion or sustained unavailability (without affecting subsequent new tasks). Override only when the owner explicitly specifies flags for the current turn.`
        : `- 派 worker 的默认模型与派发策略（支持按聊天 7 级优先级）：不手写 \`--agent / --model / --effort\`；由于 Codex 仅向 Shell 注入 \`ORCA_AGENT_SESSION_ID\` 而不透传给 MCP，派发前优先使用 CLI \`$(worker-model flags --bot ${safeKey} --with-dispatch)\` 新建工作区，复用已有工作区使用 \`$(worker-model flags --bot ${safeKey} --with-dispatch --reuse)\` 并保持 \`--worktree id:<id>\`（若改调 MCP \`resolve_worker_model(bot: "${safeKey}")\` 须传入已展开的真实 chat ID，切勿传 \`"$ORCA_AGENT_SESSION_ID"\` 字面量，并使用 \`startFlags\` / \`reuseFlags\`）；每个新派发任务必须严格按默认主模型起跑，严禁因历史瞬时报错（如 503）提前或跨任务沿用 \`fallback: true\` / \`--fallback\`；仅当当前任务实测因主引擎配额耗尽或持续不可用而失败时，才允许仅对该次失败任务单次改用 \`fallback: true\` / \`--fallback\`（且不影响后续新任务）；仅当 owner 本轮显式指定时覆盖。`
  } else {
    body =
      locale === 'en'
        ? `- Sub-worker model & dispatch routing (chat-scoped 7-level precedence): never hardcode \`--agent / --model / --effort\`. Call the \`worker-model\` MCP tool \`resolve_worker_model\` with \`bot: "${safeKey}"\` before dispatching a worker (auto-detects the current chat via \`ORCA_AGENT_SESSION_ID\`); if it returns \`chatContextMissing: true\` (\`requiresChat: true\`, where \`startFlags\`/\`reuseFlags\` are \`null\`), immediately switch to \`$(worker-model flags --bot ${safeKey} --with-dispatch)\` or pass the expanded actual chat ID. Use \`startFlags\` when creating a new worktree, and \`reuseFlags\` alongside \`--worktree id:<id>\` when reusing an existing workspace. Always start every new task on the primary model — never pre-emptively pass or carry over \`fallback: true\` / \`--fallback\` across tasks after past transient errors (e.g. 503); only use \`fallback: true\` / \`--fallback\` as a single retry for the current failed task after the primary engine actually fails due to quota exhaustion or sustained unavailability (without affecting subsequent new tasks). Override only when the owner explicitly specifies flags for the current turn.`
        : `- 派 worker 的默认模型与派发策略（支持按聊天 7 级优先级）：不手写 \`--agent / --model / --effort\`；派发前优先调用 \`worker-model\` MCP 工具 \`resolve_worker_model(bot: "${safeKey}")\`（自动通过 \`ORCA_AGENT_SESSION_ID\` 识别当前聊天；若返回 \`chatContextMissing: true\` / \`requiresChat: true\` 且 \`startFlags\`/\`reuseFlags\` 为 \`null\`，请改用 CLI \`$(worker-model flags --bot ${safeKey} --with-dispatch)\` 或传入已展开的真实 chat ID），新建工作区直接使用返回的 \`startFlags\`（含 \`--worktree\` / \`--keep-open\` / \`--setup\`），复用已有工作区使用 \`reuseFlags\` 并保持 \`--worktree id:<id>\`；每个新派发任务必须严格按默认主模型起跑，严禁因历史瞬时报错（如 503）提前或跨任务沿用 \`fallback: true\` / \`--fallback\`；仅当当前任务实测因主引擎配额耗尽或持续不可用而失败时，才允许仅对该次失败任务单次改用 \`fallback: true\` / \`--fallback\`（且不影响后续新任务）；仅当 owner 本轮显式指定时覆盖。`
  }
  return `<!-- orca-worker-model:start v${MANAGED_VERSION} ${locale} -->\n${body}\n<!-- orca-worker-model:end -->`
}

export function inspectBotSoulContent(content: string): BotSoulStatus {
  const match = content.match(SOUL_START_RE)
  if (match) {
    const version = match[1] ? Number(match[1]) : 1
    return version >= MANAGED_VERSION ? 'managed' : 'outdated'
  }
  if (content.includes('worker-model flags') || content.includes('resolve_worker_model')) {
    return 'legacy'
  }
  return 'none'
}

export function inspectBotSoulFile(botKey: string): BotSoulStatus {
  const soulPath = resolveBotSoulPath(botKey)
  if (!existsSync(soulPath)) return 'none'
  try {
    return inspectBotSoulContent(readFileSync(soulPath, 'utf8'))
  } catch {
    return 'none'
  }
}

/** 写入或无损升级 Bot SOUL.md 中的托管接入区块；若存在旧版单行规则则就地替换为托管区块。 */
export function wireBotSoulFile(botKey: string, locale: Locale, botAgent?: string): BotSoulStatus {
  const soulPath = resolveBotSoulPath(botKey, locale)
  if (!existsSync(soulPath)) {
    throw new Error(locale === 'en' ? `SOUL.md not found for bot [${botKey}].` : `未找到 Bot [${botKey}] 的 SOUL.md 文件。`)
  }
  const content = readFileSync(soulPath, 'utf8')
  const block = buildBotSoulBlock(botKey, locale, botAgent)

  let next: string
  if (SOUL_BLOCK_RE.test(content)) {
    next = content.replace(SOUL_BLOCK_RE, `\n${block}\n`)
  } else if (LEGACY_SOUL_LINE_RE.test(content)) {
    next = content.replace(LEGACY_SOUL_LINE_RE, block)
  } else {
    next = `${content.trimEnd()}\n\n${block}\n`
  }

  writeAtomic(soulPath, `${next.trimEnd()}\n`)
  return 'managed'
}

/** 从 Bot SOUL.md 中移除插件托管区块（或旧版单行接入规则），保留其余内容。 */
export function unwireBotSoulFile(botKey: string, locale: Locale): BotSoulStatus {
  const soulPath = resolveBotSoulPath(botKey, locale)
  if (!existsSync(soulPath)) {
    throw new Error(locale === 'en' ? `SOUL.md not found for bot [${botKey}].` : `未找到 Bot [${botKey}] 的 SOUL.md 文件。`)
  }
  const content = readFileSync(soulPath, 'utf8')
  let next = content
  if (SOUL_BLOCK_RE.test(next)) {
    next = next.replace(SOUL_BLOCK_RE, '\n')
  } else if (LEGACY_SOUL_LINE_RE.test(next)) {
    next = next.replace(LEGACY_SOUL_LINE_RE, '')
  } else {
    return 'none'
  }
  next = next.replace(/\n{3,}/g, '\n\n')
  writeAtomic(soulPath, `${next.trimEnd()}\n`)
  return inspectBotSoulFile(botKey)
}

export function inspectIntegrationStatus(locale: Locale): IntegrationStatus {
  const mcpPath = getManagedMcpPath()
  const mcpReady = existsSync(mcpPath)
  return {
    mcpServerName: 'worker-model',
    mcpPath,
    mcpReady,
    cli: inspectCliStatus(),
    skills: inspectSkillTargets(locale),
    managedVersion: MANAGED_VERSION
  }
}
