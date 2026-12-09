// Panel <-> Worker typed RPC contract shared by src/panel.ts and src/worker.ts（含额度池映射与状态判断纯函数）。

export type Locale = 'zh' | 'en'
export type LocalePref = 'auto' | Locale
export type WorktreePolicy = 'auto' | 'new-child' | 'new-top-level'
export type SetupPolicy = 'inherit' | 'run' | 'skip'
export type AccountProviderId = 'codex' | 'claude' | 'antigravity'
export type ScopeLevel = 'chat' | 'bot' | 'global'

export type ManagedAccountView = {
  /** 传给 `orca account select --account` 的标识（账号 UUID 或 `'system'`）。 */
  id: string
  /** 展示名（如邮箱或工作区标签）。 */
  label: string
  /** 完整标识/说明，用于 hover 提示。 */
  detail: string
  /** 是否为系统默认登录态（`--account system`）。 */
  isSystem: boolean
  /** 当前是否为 Orca 选中的活跃账号。 */
  active: boolean
  /** 账号自身的剩余额度百分比（取最紧时间窗口，未知时为 null）。 */
  remainingPercent: number | null
  /** 套餐计划（如 Pro）。 */
  plan: string | null
}

export type ProviderAccountsState = Partial<Record<AccountProviderId, ManagedAccountView[]>>

export type ModelSpec = {
  agent: string
  model?: string
  effort?: string
}

export type OverrideSpec = ModelSpec & {
  expires?: string | null
  note?: string
}

export type OverrideScopeConfig = {
  default?: ModelSpec
  override?: OverrideSpec | null
  fallback?: ModelSpec
  /** 新建子 Worker 工作区的挂载位置策略；缺省时沿用上层设置。 */
  worktree?: WorktreePolicy
  /** 子 Worker 完工后是否保留工作区/终端（--keep-open）；缺省时沿用上层设置。 */
  keepOpen?: boolean
  /** 新建工作区的 setup hook 策略（--setup）；缺省时沿用上层设置。 */
  setup?: SetupPolicy
}

export type ChatOverrideConfig = OverrideScopeConfig & {
  /** 仅用于面板展示的聊天标题缓存（不作为配置有效性依据）。 */
  title?: string
  /** 最近一次更新该聊天配置的时间戳（ISO 字符串）。 */
  updatedAt?: string
}

export type BotOverrideConfig = OverrideScopeConfig & {
  /** 按聊天（chatId）独立配置的覆盖、默认、回退与派发策略。 */
  chats?: Record<string, ChatOverrideConfig>
}

export type WorkerModelConfig = {
  version: number
  default: ModelSpec
  fallback: ModelSpec
  override: OverrideSpec | null
  /** 全局新建子 Worker 工作区的挂载位置策略（auto 由 Bot 自选 / new-child 挂在 Bot 下 / new-top-level 挂在项目根下）。 */
  worktree: WorktreePolicy
  /** 全局子 Worker 完工后是否默认保持工作区/终端打开（--keep-open）。 */
  keepOpen: boolean
  /** 全局新建工作区的 setup hook 策略（inherit 跟随仓库 / run 始终执行 / skip 跳过）。 */
  setup: SetupPolicy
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
  | 'explicit'
  | 'chat.override'
  | 'bot.override'
  | 'global.override'
  | 'chat.default'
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

export type DiscoveredChat = {
  id: string
  title: string
  home: boolean
  lastActivityAt: number | null
}

export type BotChatsResult = {
  botKey: string
  botUuid: string | null
  supported: boolean
  chats: DiscoveredChat[]
  cachedAt: number
  error: string | null
}

/** 面板与状态栏用的简短模型展示名（零 Node 依赖，供 Worker 与浏览器面板共享）。 */
export function shortModelLabel(spec: ModelSpec): string {
  const model = spec.model || spec.agent
  return model.replace(/^cc2\//, '').replace(/^magpie\//, '')
}

export type ConfiguredChatView = {
  chatId: string
  title: string | null
  updatedAt: string | null
  effective: OverrideSpec
  source: ResolutionSource
  flags: string
  chatDefault: ModelSpec | null
  chatOverride: OverrideSpec | null
  chatOverrideActive: boolean
  chatFallback: ModelSpec | null
  fallback: ModelSpec
  fallbackSource: ScopeLevel
  worktree: WorktreePolicy
  worktreeSource: ScopeLevel
  chatWorktree: WorktreePolicy | null
  keepOpen: boolean
  keepOpenSource: ScopeLevel
  chatKeepOpen: boolean | null
  setup: SetupPolicy
  setupSource: ScopeLevel
  chatSetup: SetupPolicy | null
  defaultShadowed: boolean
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
  botFallback: ModelSpec | null
  fallback: ModelSpec
  fallbackSource: 'bot' | 'global'
  worktree: WorktreePolicy
  worktreeSource: 'bot' | 'global'
  botWorktree: WorktreePolicy | null
  keepOpen: boolean
  keepOpenSource: 'bot' | 'global'
  botKeepOpen: boolean | null
  setup: SetupPolicy
  setupSource: 'bot' | 'global'
  botSetup: SetupPolicy | null
  chats: ConfiguredChatView[]
  chatRuleCount: number
}

/** 该 Bot 是否存在独立配置（含单 Bot 模型覆盖、专属默认、回退、独立派发策略或聊天级独立规则）。 */
export function botHasOwnSetting(
  bot: Pick<DiscoveredBotView, 'botOverrideActive' | 'botDefault'> & {
    botFallback?: ModelSpec | null
    botWorktree?: WorktreePolicy | null
    botKeepOpen?: boolean | null
    botSetup?: SetupPolicy | null
    chatRuleCount?: number
    chats?: readonly unknown[]
  }
): boolean {
  return (
    bot.botOverrideActive ||
    bot.botDefault !== null ||
    Boolean(bot.botFallback) ||
    Boolean(bot.botWorktree) ||
    (bot.botKeepOpen !== undefined && bot.botKeepOpen !== null) ||
    Boolean(bot.botSetup) ||
    (typeof bot.chatRuleCount === 'number' && bot.chatRuleCount > 0) ||
    (Array.isArray(bot.chats) && bot.chats.length > 0)
  )
}

/** 该 Bot 的专属默认是否正被全局覆盖暂时压住。 */
export function botDefaultShadowed(bot: Pick<DiscoveredBotView, 'botDefault' | 'botOverrideActive' | 'source'>): boolean {
  return bot.botDefault !== null && !bot.botOverrideActive && bot.source === 'global.override'
}

/** 该聊天的专属默认是否正被更高优先级的 Bot 覆盖或全局覆盖暂时压住。 */
export function chatDefaultShadowed(
  chat: Pick<ConfiguredChatView, 'chatDefault' | 'chatOverrideActive' | 'source'>
): boolean {
  return (
    chat.chatDefault !== null &&
    !chat.chatOverrideActive &&
    (chat.source === 'bot.override' || chat.source === 'global.override' || chat.source === 'explicit')
  )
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
  globalKeepOpen: boolean
  globalKeepOpenFlag: string | null
  globalSetup: SetupPolicy
  globalSetupFlag: string | null
  accounts: ProviderAccountsState
  fallbackFlags: string
  bots: DiscoveredBotView[]
  chatRuleCount: number
  activeChatOverrideCount: number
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
  | { type: 'setGlobalKeepOpen'; keepOpen: boolean }
  | { type: 'setGlobalSetup'; setup: SetupPolicy }
  | { type: 'setBotOverride'; botKey: string; spec: ModelSpec; mode: OverrideMode; expires?: string; note?: string }
  | { type: 'clearBotOverride'; botKey: string }
  | { type: 'setBotDefault'; botKey: string; spec: ModelSpec | null }
  | { type: 'setBotFallback'; botKey: string; spec: ModelSpec | null }
  | { type: 'setBotWorktree'; botKey: string; worktree: WorktreePolicy | null }
  | { type: 'setBotKeepOpen'; botKey: string; keepOpen: boolean | null }
  | { type: 'setBotSetup'; botKey: string; setup: SetupPolicy | null }
  | { type: 'setChatOverride'; botKey: string; chatId: string; title?: string; spec: ModelSpec; mode: OverrideMode; expires?: string; note?: string }
  | { type: 'clearChatOverride'; botKey: string; chatId: string }
  | { type: 'setChatDefault'; botKey: string; chatId: string; title?: string; spec: ModelSpec | null }
  | { type: 'setChatFallback'; botKey: string; chatId: string; title?: string; spec: ModelSpec | null }
  | { type: 'setChatWorktree'; botKey: string; chatId: string; title?: string; worktree: WorktreePolicy | null }
  | { type: 'setChatKeepOpen'; botKey: string; chatId: string; title?: string; keepOpen: boolean | null }
  | { type: 'setChatSetup'; botKey: string; chatId: string; title?: string; setup: SetupPolicy | null }
  | { type: 'clearChatConfig'; botKey: string; chatId: string }
  | { type: 'syncChatTitles'; botKey: string; titles: Record<string, string> }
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
    'account.select': { input: { agent: AccountProviderId; account: string }; output: DashboardSnapshot }
    'bot.chats': { input: { botKey: string; force?: boolean }; output: BotChatsResult }
    'update.ack': { output: DashboardSnapshot }
  }
  interface PluginPanelEvents {
    'state.changed': DashboardSnapshot
  }
}
