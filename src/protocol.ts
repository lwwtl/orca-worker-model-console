// Panel <-> Worker typed RPC contract shared by src/panel.ts and src/worker.ts（含额度池映射与状态判断纯函数）。

export type Locale = 'zh' | 'en'
export type LocalePref = 'auto' | Locale
export type WorktreePolicy = 'auto' | 'new-child' | 'new-top-level'

export type ModelSpec = {
  agent: string
  model?: string
  effort?: string
}

export type OverrideSpec = ModelSpec & {
  expires?: string | null
  note?: string
}

export type BotOverrideConfig = {
  default?: ModelSpec
  override?: OverrideSpec | null
  fallback?: ModelSpec
  /** 单 Bot 新建子 Worker 工作区的挂载位置策略；缺省时跟随全局 worktree 设置。 */
  worktree?: WorktreePolicy
}

export type WorkerModelConfig = {
  version: number
  default: ModelSpec
  fallback: ModelSpec
  override: OverrideSpec | null
  /** 全局新建子 Worker 工作区的挂载位置策略（auto 由 Bot 自选 / new-child 挂在 Bot 下 / new-top-level 挂在项目根下）。 */
  worktree: WorktreePolicy
  bots: Record<string, BotOverrideConfig>
  presets: Record<string, ModelSpec>
}

export type EffortOption = {
  value: string
  label: string
  description?: string
}

export type DiscoveredModel = {
  id: string
  label: string
  description?: string
  isDefault?: boolean
  efforts: EffortOption[]
  /** 速度档位（Codex 的 serviceTiers、Claude 的快速模式）；目前只展示，Orca 不支持随 Worker 启动传入。 */
  speeds?: EffortOption[]
  /** 最近 7 天内首次被发现的模型（插件首次运行时已存在的模型不算）。 */
  isNew?: boolean
}

export type DiscoveredAgent = {
  id: string
  name: string
  isDefault: boolean
  models: DiscoveredModel[]
  modelSource: 'orca-catalog' | 'local-config' | 'none'
}

export type ResolutionSource =
  | 'bot.override'
  | 'global.override'
  | 'bot.default'
  | 'global.default'

/** Bot SOUL.md 的接入状态：none 未接入 / legacy 旧版单行 / outdated 旧版托管块 / managed 最新托管块。 */
export type BotSoulStatus = 'none' | 'legacy' | 'outdated' | 'managed'

export type CliIntegrationStatus = {
  state: 'missing' | 'external' | 'managed'
  path: string
}

export type SkillTargetId = 'agents' | 'claude'

export type SkillTargetStatus = {
  id: SkillTargetId
  path: string
  state: 'missing' | 'outdated' | 'unmanaged' | 'current'
  installedVersion: number | null
  installedLocale: Locale | null
}

export type IntegrationStatus = {
  mcpServerName: string
  mcpPath: string
  mcpReady: boolean
  cli: CliIntegrationStatus
  skills: SkillTargetStatus[]
  managedVersion: number
}

export type DiscoveredBotView = {
  /** Folder key under ~/.orca/bots (used by MCP `bot` arg and `worker-model flags --bot <key>`). */
  key: string
  /** Orca bot UUID from bot.json or `orca bot list`. */
  botUuid: string | null
  name: string
  /** The agent powering the bot itself (e.g. antigravity / claude). */
  botAgent: string
  /** 在 Orca 中存在且未暂停；已暂停的 Bot 按离线处理。 */
  online: boolean
  paused: boolean
  chatCount: number | null
  specialty: string | null
  /** Whether a local SOUL.md file exists under ~/.orca/bots/<key>. */
  hasSoulFile: boolean
  /** SOUL.md 接入状态。 */
  soulStatus: BotSoulStatus
  effective: OverrideSpec
  source: ResolutionSource
  flags: string
  botDefault: ModelSpec | null
  botOverride: OverrideSpec | null
  botOverrideActive: boolean
  worktree: WorktreePolicy
  worktreeSource: 'bot' | 'global'
  botWorktree: WorktreePolicy | null
}

/** 该 Bot 是否存在独立配置（含单 Bot 覆盖、专属默认或独立工作区挂载策略）。 */
export function botHasOwnSetting(
  bot: Pick<DiscoveredBotView, 'botOverrideActive' | 'botDefault'> & { botWorktree?: WorktreePolicy | null }
): boolean {
  return bot.botOverrideActive || bot.botDefault !== null || Boolean(bot.botWorktree)
}

/** 该 Bot 的专属默认是否正被全局覆盖暂时压住。 */
export function botDefaultShadowed(bot: Pick<DiscoveredBotView, 'botDefault' | 'botOverrideActive' | 'source'>): boolean {
  return bot.botDefault !== null && !bot.botOverrideActive && bot.source === 'global.override'
}

export type QuotaProviderId = 'antigravity' | 'codex' | 'relay'

export type QuotaWindowKind = '5h' | 'daily' | 'weekly' | 'monthly'

export type QuotaWindow = {
  kind: QuotaWindowKind
  /** 0–100，剩余额度百分比。 */
  remainingPercent: number
  /** 毫秒时间戳；窗口尚未开始计时时为 null。 */
  resetsAt: number | null
}

/** 中转站按金额计量的额度；`limit` 为 null 表示钱包余额模式，没有上限。 */
export type QuotaMoney = {
  unit: string
  remaining: number
  limit: number | null
  /** 计量口径：quota_limited / balance / 订阅分组名。 */
  basis: string
  todayCost: number | null
  todayRequests: number | null
}

export type QuotaPoolId = 'antigravity:gemini' | 'antigravity:3p' | 'codex' | 'relay'

/** 一个共享额度池：Antigravity 的 Gemini 组、Claude/GPT 组、Codex 账号或 Claude Code 中转站。 */
export type QuotaPool = {
  id: QuotaPoolId
  title: string
  windows: QuotaWindow[]
  money: QuotaMoney | null
}

export type QuotaProviderState = {
  id: QuotaProviderId
  name: string
  status: 'pending' | 'ok' | 'error' | 'unconfigured' | 'unavailable'
  error: string | null
  /** 计划类型等附加信息（如 Codex 的 Pro）。 */
  plan: string | null
  updatedAt: number | null
  pools: QuotaPool[]
}

export type QuotaState = {
  refreshing: boolean
  providers: QuotaProviderState[]
}

export type RelayConfigView = {
  url: string | null
  hasKey: boolean
}

/** 池卡片元信息：所属额度提供方、消耗该池的 Agent，以及卡片副标题。 */
export const QUOTA_POOLS: Record<QuotaPoolId, { provider: QuotaProviderId; agent: string; subtitle: string | null }> = {
  'antigravity:gemini': { provider: 'antigravity', agent: 'antigravity', subtitle: null },
  'antigravity:3p': { provider: 'antigravity', agent: 'antigravity', subtitle: null },
  codex: { provider: 'codex', agent: 'codex', subtitle: null },
  relay: { provider: 'relay', agent: 'claude', subtitle: 'Claude Code' }
}

export const DEFAULT_POOL_ORDER: QuotaPoolId[] = ['antigravity:gemini', 'antigravity:3p', 'codex', 'relay']

/**
 * 一个模型配置消耗哪个额度池：Antigravity 的 Gemini 与 Claude/GPT 分组计量；Codex 原生模型按账号计量
 * （带 `/` 的路由模型走其他网关，不计入）；Claude Code 走中转站。
 */
export function quotaPoolIdForSpec(spec: ModelSpec): QuotaPoolId | null {
  if (spec.agent === 'claude') return 'relay'
  if (spec.agent === 'codex') return spec.model?.includes('/') ? null : 'codex'
  if (spec.agent !== 'antigravity') return null
  return !spec.model || spec.model.startsWith('gemini') ? 'antigravity:gemini' : 'antigravity:3p'
}

export function findQuotaPool(quota: QuotaState, spec: ModelSpec): QuotaPool | null {
  const id = quotaPoolIdForSpec(spec)
  if (!id) return null
  for (const provider of quota.providers) {
    const pool = provider.pools.find((p) => p.id === id)
    if (pool) return pool
  }
  return null
}

/** 额度池的剩余百分比：取最紧的时间窗口，金额池有上限时一并参与；钱包余额模式没有百分比。 */
export function poolRemainingPercent(pool: QuotaPool): number | null {
  const values = pool.windows.map((w) => w.remainingPercent)
  if (pool.money?.limit) values.push(Math.max(0, Math.min(100, (pool.money.remaining / pool.money.limit) * 100)))
  return values.length > 0 ? Math.min(...values) : null
}

export function formatMoney(amount: number, unit: string): string {
  const text = amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return unit === 'USD' ? `$${text}` : `${text} ${unit}`
}

/** 状态栏与徽标用的简短额度文本，例如「48%」或「$123.45」。 */
export function poolHeadline(pool: QuotaPool): string | null {
  const pct = poolRemainingPercent(pool)
  if (pct !== null) return `${Math.round(pct)}%`
  return pool.money ? formatMoney(pool.money.remaining, pool.money.unit) : null
}

/** 额度自动刷新间隔可选值（分钟），0 表示仅手动刷新。最短 5 分钟：`agy usage` 单次耗时 5–13 秒。 */
export const QUOTA_INTERVAL_OPTIONS = [5, 15, 30, 60, 0] as const
export const DEFAULT_QUOTA_INTERVAL_MINUTES = 15

export type DashboardSnapshot = {
  pluginVersion: string
  updatedFromVersion: string | null
  mcpRuntimeUpdated: boolean
  configPath: string
  configExists: boolean
  today: string
  refreshedAt: number
  locale: Locale
  localePref: LocalePref
  config: WorkerModelConfig
  globalEffective: OverrideSpec
  globalSource: 'global.override' | 'global.default'
  globalFlags: string
  globalOverrideActive: boolean
  globalWorktree: WorktreePolicy
  globalWorktreeFlag: string | null
  fallbackFlags: string
  bots: DiscoveredBotView[]
  agents: DiscoveredAgent[]
  integration: IntegrationStatus
  discoveryWarnings: string[]
  quota: QuotaState
  quotaUpdatedAt: number | null
  relay: RelayConfigView
  /** 额度自动刷新间隔（分钟），0 表示仅手动刷新。 */
  quotaIntervalMinutes: number
}

export type OverrideMode = 'today' | 'permanent' | 'date'

export type ConfigAction =
  | { type: 'setGlobalOverride'; spec: ModelSpec; mode: OverrideMode; expires?: string; note?: string }
  | { type: 'clearGlobalOverride' }
  | { type: 'setGlobalDefault'; spec: ModelSpec; clearOverride?: boolean }
  | { type: 'setGlobalFallback'; spec: ModelSpec }
  | { type: 'setGlobalWorktree'; worktree: WorktreePolicy }
  | { type: 'setBotOverride'; botKey: string; spec: ModelSpec; mode: OverrideMode; expires?: string; note?: string }
  | { type: 'clearBotOverride'; botKey: string }
  | { type: 'setBotDefault'; botKey: string; spec: ModelSpec | null }
  | { type: 'setBotWorktree'; botKey: string; worktree: WorktreePolicy | null }
  | { type: 'resetAllOverrides' }
  | { type: 'savePreset'; name: string; spec: ModelSpec }
  | { type: 'deletePreset'; name: string }
  | { type: 'wireBotSoul'; botKey: string }
  | { type: 'wireAllBotSouls'; botKeys: string[] }
  | { type: 'unwireBotSoul'; botKey: string }

declare module 'orca' {
  interface PluginRequests {
    'state.get': { output: DashboardSnapshot }
    'state.refresh': { output: DashboardSnapshot }
    'config.apply': { input: ConfigAction; output: DashboardSnapshot }
    'quota.refresh': { output: DashboardSnapshot }
    'relay.configure': { input: { url: string; key?: string }; output: DashboardSnapshot }
    'relay.clear': { output: DashboardSnapshot }
    'quota.configure': { input: { intervalMinutes: number }; output: DashboardSnapshot }
    'locale.configure': { input: { pref: LocalePref; detected?: Locale }; output: DashboardSnapshot }
    'integration.cli': { input: { action: 'install' | 'uninstall' }; output: DashboardSnapshot }
    'integration.skill': { input: { target: SkillTargetId; action: 'install' | 'uninstall' }; output: DashboardSnapshot }
    'integration.soulPreview': { input: { botKey: string }; output: { block: string; status: BotSoulStatus } }
    'integration.syncAll': { input: { includeUnwiredBots?: boolean }; output: DashboardSnapshot }
    'update.ack': { output: DashboardSnapshot }
  }
  interface PluginPanelEvents {
    'state.changed': DashboardSnapshot
  }
}
