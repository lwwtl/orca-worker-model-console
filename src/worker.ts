import { existsSync, watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  applyConfigAction,
  formatFlags,
  formatKeepOpenFlag,
  formatSetupFlag,
  formatWorktreeFlag,
  getConfigPath,
  isOverrideActive,
  isSafeConfigKey,
  loadConfig,
  resolveEffective,
  resolveEffectiveForBot,
  resolveFallback,
  resolveFallbackForBot,
  resolveKeepOpen,
  resolveKeepOpenForBot,
  resolveSetup,
  resolveSetupForBot,
  resolveWorktree,
  resolveWorktreeForBot,
  saveConfig,
  shortModelLabel,
  todayIso
} from './config.ts'
import { discoverAgentsAndModels, discoverBotChats, discoverBots, openPluginPanel, type RawDiscoveredBot } from './discovery.ts'
import {
  buildBotSoulBlock,
  getPluginVersion,
  inspectBotSoulFile,
  inspectIntegrationStatus,
  installManagedCli,
  installSkill,
  syncMcpRuntime,
  uninstallManagedCli,
  uninstallSkill,
  unwireBotSoulFile,
  wireBotSoulFile
} from './integration.ts'
import {
  chatDefaultShadowed,
  DEFAULT_QUOTA_INTERVAL_MINUTES,
  findQuotaPool,
  formatMoney,
  poolHeadline,
  poolRemainingPercent,
  QUOTA_INTERVAL_OPTIONS,
  type BotChatsResult,
  type ConfiguredChatView,
  type DashboardSnapshot,
  type DiscoveredAgent,
  type DiscoveredBotView,
  type Locale,
  type LocalePref,
  type ProviderAccountsState,
  type QuotaProviderState,
  type QuotaState,
  type QuotaWindowKind,
  type RelayConfigView
} from './protocol.ts'
import {
  fetchAntigravityQuota,
  fetchCodexQuotaAndAccounts,
  fetchRelayQuota,
  pendingProviders,
  selectOrcaAccount
} from './quota.ts'

const STATUS_BAR_ID = 'active-model'
const OPEN_COMMAND_ID = 'panel.open'

const RELAY_URL_KEY = 'relay.url'
const RELAY_SECRET_KEY = 'relay.key'
const SEEN_MODELS_KEY = 'seenModels'
const QUOTA_INTERVAL_KEY = 'quota.intervalMinutes'
const LOCALE_PREF_KEY = 'panel.localePref'
const DETECTED_LOCALE_KEY = 'panel.detectedLocale'
const LAST_SEEN_VERSION_KEY = 'plugin.lastSeenVersion'
const NEW_MODEL_WINDOW_MS = 7 * 86_400_000
const BOT_CHATS_TTL_MS = 30_000

type DiscoveryResult = { bots: RawDiscoveredBot[]; agents: DiscoveredAgent[]; warnings: string[] }

let discovery: Promise<DiscoveryResult> | null = null
const botChatsCache = new Map<string, { result: BotChatsResult; fetchedAt: number }>()
const botChatsInFlight = new Map<string, Promise<BotChatsResult>>()
const botChatsSeq = new Map<string, number>()
let botChatsEpoch = 0
let configWriteQueue: Promise<void> = Promise.resolve()
let suppressWatcherUntil = 0
let watcher: FSWatcher | null = null
let watchTimer: ReturnType<typeof setTimeout> | null = null

let quotaIntervalMinutes: number = DEFAULT_QUOTA_INTERVAL_MINUTES
let relayView: RelayConfigView = { url: null, hasKey: false }
let quotaState: QuotaState = { refreshing: false, providers: pendingProviders(false) }
let accountsState: ProviderAccountsState = {}
let quotaInFlight: Promise<void> | null = null
let agyRefreshSeq = 0
let agyInFlightCount = 0
let codexRefreshSeq = 0
let quotaTimer: ReturnType<typeof setInterval> | null = null
let localePref: LocalePref = 'auto'
let detectedLocale: Locale = detectSystemLocale()
let pluginVersion = getPluginVersion()
let updatedFromVersion: string | null = null
let mcpRuntimeUpdated = false
let initStoragePromise: Promise<void> | null = null

function detectSystemLocale(): Locale {
  const env = (process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || '').toLowerCase()
  return env.startsWith('zh') ? 'zh' : 'en'
}

function activeLocale(): Locale {
  return localePref === 'auto' ? detectedLocale : localePref
}

function parseLocalePref(raw: unknown): LocalePref {
  return raw === 'zh' || raw === 'en' || raw === 'auto' ? raw : 'auto'
}

/**
 * 记录每个模型首次被发现的时间，7 天内的标记为「新」。首次运行时已有的模型记为 0，不算新模型，
 * 这样后续 Orca 探测到新版本模型时会自动标出。
 */
async function markNewModels(orca: OrcaWorkerApi, agents: DiscoveredAgent[]): Promise<DiscoveredAgent[]> {
  const stored = await orca.storage.get(SEEN_MODELS_KEY)
  const storedRecord =
    stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, number>) : null
  const firstRun = !storedRecord || Object.keys(storedRecord).length === 0
  const seen: Record<string, number> = firstRun ? {} : { ...storedRecord }
  const now = Date.now()
  let changed = false
  const marked = agents.map((agent) => ({
    ...agent,
    models: agent.models.map((model) => {
      const id = `${agent.id}\u0000${model.id}`
      if (!(id in seen)) {
        seen[id] = firstRun ? 0 : now
        changed = true
      }
      const at = seen[id]
      return at > 0 && now - at < NEW_MODEL_WINDOW_MS ? { ...model, isNew: true } : model
    })
  }))
  if (changed && Object.keys(seen).length > 0) await orca.storage.set(SEEN_MODELS_KEY, seen)
  return marked
}

/** 缓存发现结果（含进行中的请求），并发调用只跑一次 `orca bot list` / `agent installed`。 */
function ensureDiscovery(orca: OrcaWorkerApi, force: boolean): Promise<DiscoveryResult> {
  if (!force && discovery) return discovery
  const next = Promise.all([discoverBots(), discoverAgentsAndModels()]).then(async ([botRes, agentRes]) => ({
    bots: botRes.bots,
    agents: await markNewModels(orca, agentRes.agents),
    warnings: [...botRes.warnings, ...agentRes.warnings]
  }))
  discovery = next
  next.catch(() => {
    if (discovery === next) discovery = null
  })
  return next
}

function latestQuotaUpdatedAt(quota: QuotaState): number | null {
  const times = quota.providers.map((p) => p.updatedAt).filter((t): t is number => typeof t === 'number' && t > 0)
  return times.length > 0 ? Math.max(...times) : null
}

async function buildSnapshot(orca: OrcaWorkerApi, forceDiscovery: boolean): Promise<DashboardSnapshot> {
  if (initStoragePromise) await initStoragePromise
  const configPath = getConfigPath()
  const configExists = existsSync(configPath)
  const today = todayIso()
  const locale = activeLocale()
  const { bots: rawBots, agents, warnings } = await ensureDiscovery(orca, forceDiscovery)
  const config = loadConfig(configPath, agents)

  const globalOverrideActive = isOverrideActive(config.override, today)
  const globalEffective = globalOverrideActive && config.override ? config.override : config.default
  const globalSource = globalOverrideActive ? 'global.override' : 'global.default'

  const botViews: DiscoveredBotView[] = rawBots.map((bot) => {
    const resolved = resolveEffectiveForBot(config, bot.key, today)
    const resolvedFb = resolveFallbackForBot(config, bot.key)
    const resolvedWt = resolveWorktreeForBot(config, bot.key)
    const resolvedKo = resolveKeepOpenForBot(config, bot.key)
    const resolvedSetup = resolveSetupForBot(config, bot.key)
    const botCfg = config.bots[bot.key]

    const chats: ConfiguredChatView[] = Object.entries(botCfg?.chats ?? {})
      .map(([chatId, chatCfg]) => {
        const chatEff = resolveEffective(config, { botKey: bot.key, chatId, today })
        const chatFb = resolveFallback(config, bot.key, chatId)
        const chatWt = resolveWorktree(config, bot.key, chatId)
        const chatKo = resolveKeepOpen(config, bot.key, chatId)
        const chatSt = resolveSetup(config, bot.key, chatId)
        const chatOverrideActive = isOverrideActive(chatCfg.override, today)
        const chatDefault = chatCfg.default ?? null
        return {
          chatId,
          title: chatCfg.title ?? null,
          updatedAt: chatCfg.updatedAt ?? null,
          effective: chatEff.spec,
          source: chatEff.source,
          flags: formatFlags(chatEff.spec),
          chatDefault,
          chatOverride: chatCfg.override ?? null,
          chatOverrideActive,
          chatFallback: chatCfg.fallback ?? null,
          fallback: chatFb.spec,
          fallbackSource: chatFb.source,
          worktree: chatWt.policy,
          worktreeSource: chatWt.source,
          chatWorktree: chatCfg.worktree ?? null,
          keepOpen: chatKo.value,
          keepOpenSource: chatKo.source,
          chatKeepOpen: typeof chatCfg.keepOpen === 'boolean' ? chatCfg.keepOpen : null,
          setup: chatSt.policy,
          setupSource: chatSt.source,
          chatSetup: chatCfg.setup ?? null,
          defaultShadowed: chatDefaultShadowed({
            chatDefault,
            chatOverrideActive,
            source: chatEff.source
          })
        }
      })
      .sort((a, b) => {
        if (a.chatOverrideActive !== b.chatOverrideActive) return Number(b.chatOverrideActive) - Number(a.chatOverrideActive)
        const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0
        const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0
        if (ta !== tb) return tb - ta
        return (a.title || a.chatId).localeCompare(b.title || b.chatId)
      })

    return {
      ...bot,
      effective: resolved.spec,
      source: resolved.source,
      flags: formatFlags(resolved.spec),
      botDefault: botCfg?.default ?? null,
      botOverride: botCfg?.override ?? null,
      botOverrideActive: isOverrideActive(botCfg?.override, today),
      botFallback: botCfg?.fallback ?? null,
      fallback: resolvedFb.spec,
      fallbackSource: resolvedFb.source,
      worktree: resolvedWt.policy,
      worktreeSource: resolvedWt.source,
      botWorktree: botCfg?.worktree ?? null,
      keepOpen: resolvedKo.value,
      keepOpenSource: resolvedKo.source,
      botKeepOpen: typeof botCfg?.keepOpen === 'boolean' ? botCfg.keepOpen : null,
      setup: resolvedSetup.policy,
      setupSource: resolvedSetup.source,
      botSetup: botCfg?.setup ?? null,
      chats,
      chatRuleCount: chats.length
    }
  })

  let chatRuleCount = 0
  let activeChatOverrideCount = 0
  for (const botCfg of Object.values(config.bots)) {
    if (!botCfg.chats) continue
    for (const chatCfg of Object.values(botCfg.chats)) {
      chatRuleCount += 1
      if (isOverrideActive(chatCfg.override, today)) activeChatOverrideCount += 1
    }
  }

  return {
    pluginVersion,
    updatedFromVersion,
    mcpRuntimeUpdated,
    configPath,
    configExists,
    today,
    refreshedAt: Date.now(),
    locale,
    localePref,
    config,
    globalEffective,
    globalSource,
    globalFlags: formatFlags(globalEffective),
    globalOverrideActive,
    globalWorktree: config.worktree,
    globalWorktreeFlag: formatWorktreeFlag(config.worktree),
    globalKeepOpen: config.keepOpen,
    globalKeepOpenFlag: formatKeepOpenFlag(config.keepOpen),
    globalSetup: config.setup,
    globalSetupFlag: formatSetupFlag(config.setup),
    accounts: accountsState,
    fallbackFlags: formatFlags(config.fallback),
    bots: botViews,
    chatRuleCount,
    activeChatOverrideCount,
    agents,
    integration: inspectIntegrationStatus(locale),
    discoveryWarnings: warnings,
    quota: quotaState,
    quotaUpdatedAt: latestQuotaUpdatedAt(quotaState),
    relay: relayView,
    quotaIntervalMinutes
  }
}

async function publish(orca: OrcaWorkerApi, forceDiscovery = false): Promise<DashboardSnapshot> {
  const snap = await buildSnapshot(orca, forceDiscovery)
  await syncStatusBar(orca, snap)
  orca.panels.post('state.changed', snap)
  return snap
}

async function loadRelayView(orca: OrcaWorkerApi): Promise<void> {
  const url = await orca.storage.get(RELAY_URL_KEY)
  const key = await orca.secrets.get(RELAY_SECRET_KEY)
  relayView = { url: typeof url === 'string' && url ? url : null, hasKey: Boolean(key) }
}

function isQuotaInterval(minutes: unknown): minutes is number {
  return typeof minutes === 'number' && (QUOTA_INTERVAL_OPTIONS as readonly number[]).includes(minutes)
}

async function loadQuotaInterval(orca: OrcaWorkerApi): Promise<void> {
  const stored = await orca.storage.get(QUOTA_INTERVAL_KEY)
  quotaIntervalMinutes = isQuotaInterval(stored) ? stored : DEFAULT_QUOTA_INTERVAL_MINUTES
}

async function loadLocale(orca: OrcaWorkerApi): Promise<void> {
  const pref = await orca.storage.get(LOCALE_PREF_KEY)
  const det = await orca.storage.get(DETECTED_LOCALE_KEY)
  localePref = parseLocalePref(pref)
  if (det === 'zh' || det === 'en') detectedLocale = det
}

async function loadVersionState(orca: OrcaWorkerApi): Promise<void> {
  const stored = await orca.storage.get(LAST_SEEN_VERSION_KEY)
  const prev = typeof stored === 'string' && stored.trim() ? stored.trim() : null
  if (!prev) {
    updatedFromVersion = null
    await orca.storage.set(LAST_SEEN_VERSION_KEY, pluginVersion)
    return
  }
  if (prev !== pluginVersion) {
    updatedFromVersion = prev
    orca.log(`检测到插件已从 v${prev} 更新至 v${pluginVersion}${mcpRuntimeUpdated ? '（内置 MCP 运行时已自动同步）' : ''}`)
  } else {
    updatedFromVersion = null
  }
}

/** 按当前频率重建额度定时器；0 表示只允许手动刷新。 */
function scheduleQuotaTimer(orca: OrcaWorkerApi): void {
  if (quotaTimer) {
    clearInterval(quotaTimer)
    quotaTimer = null
  }
  if (quotaIntervalMinutes > 0) {
    quotaTimer = setInterval(() => void refreshQuota(orca), quotaIntervalMinutes * 60_000)
  }
}

async function fetchRelay(orca: OrcaWorkerApi): Promise<QuotaProviderState> {
  const key = await orca.secrets.get(RELAY_SECRET_KEY)
  if (!relayView.url || !key) return pendingProviders(false).find((p) => p.id === 'relay')!
  return fetchRelayQuota(relayView.url, key)
}

function isAnyQuotaRefreshing(): boolean {
  return Boolean(quotaInFlight) || agyInFlightCount > 0
}

/** 并行拉取 Antigravity、Codex（含多账号状态）与中转站额度；进行中的刷新会被复用，不重复起进程。 */
function refreshQuota(orca: OrcaWorkerApi): Promise<void> {
  if (quotaInFlight) return quotaInFlight
  const agySeq = agyRefreshSeq
  const codexSeq = codexRefreshSeq
  quotaState = { ...quotaState, refreshing: true }
  void publish(orca).catch((err) => orca.log(`额度刷新状态推送失败: ${String(err)}`))
  quotaInFlight = Promise.all([fetchAntigravityQuota(), fetchCodexQuotaAndAccounts(), fetchRelay(orca)])
    .then(async ([agy, codexRes, relay]) => {
      const curAgy = quotaState.providers.find((p) => p.id === 'antigravity')
      const curCodex = quotaState.providers.find((p) => p.id === 'codex')
      const nextAgy = agySeq === agyRefreshSeq ? agy : (curAgy ?? agy)
      const nextCodex = codexSeq === codexRefreshSeq ? codexRes.codex : (curCodex ?? codexRes.codex)
      const providers = [nextAgy, nextCodex, relay]
      for (const p of providers) {
        if (p.status === 'error') orca.log(`${p.name} 额度获取失败: ${p.error ?? '未知错误'}`)
      }
      if (codexSeq === codexRefreshSeq) {
        accountsState = codexRes.accounts
      }
      quotaState = { refreshing: agyInFlightCount > 0, providers }
      await publish(orca)
      if (codexSeq === codexRefreshSeq && codexRes.fetching) {
        void settleCodexFetching(orca, codexSeq)
      }
    })
    .finally(() => {
      quotaInFlight = null
      const nextRefreshing = isAnyQuotaRefreshing()
      if (quotaState.refreshing !== nextRefreshing) {
        quotaState = { ...quotaState, refreshing: nextRefreshing }
      }
    })
  return quotaInFlight
}

/** 切换 Antigravity 账号后强制单池刷新（绕过旧 quotaInFlight，防止旧账号额度覆盖新账号）。 */
function refreshAntigravityAfterSwitch(orca: OrcaWorkerApi): Promise<void> {
  const seq = ++agyRefreshSeq
  agyInFlightCount += 1
  quotaState = {
    refreshing: true,
    providers: quotaState.providers.map((p) =>
      p.id === 'antigravity' ? { ...p, status: 'pending', error: null, pools: [] } : p
    )
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 350))
    .then(() => (seq === agyRefreshSeq ? fetchAntigravityQuota() : null))
    .then(async (agy) => {
      if (!agy || seq !== agyRefreshSeq) return
      if (agy.status === 'error') orca.log(`${agy.name} 额度获取失败: ${agy.error ?? '未知错误'}`)
      else orca.log(`已刷新切换后的 Antigravity 额度（${agy.pools.length} 个额度池）`)
      quotaState = {
        refreshing: Boolean(quotaInFlight) || agyInFlightCount > 1,
        providers: quotaState.providers.map((p) => (p.id === 'antigravity' ? agy : p))
      }
      await publish(orca)
    })
    .catch((err) => orca.log(`Antigravity 切号后刷新额度失败: ${String(err)}`))
    .finally(() => {
      agyInFlightCount = Math.max(0, agyInFlightCount - 1)
      const nextRefreshing = isAnyQuotaRefreshing()
      if (quotaState.refreshing !== nextRefreshing) {
        quotaState = { ...quotaState, refreshing: nextRefreshing }
        void publish(orca).catch(() => {})
      }
    })
}

function settleCodexFetching(orca: OrcaWorkerApi, expectedSeq = codexRefreshSeq): Promise<void> {
  return fetchCodexQuotaAndAccounts({ maxAttempts: 6 })
    .then(async (settled) => {
      if (expectedSeq !== codexRefreshSeq) return
      accountsState = settled.accounts
      quotaState = {
        ...quotaState,
        providers: quotaState.providers.map((p) => (p.id === 'codex' ? settled.codex : p))
      }
      await publish(orca)
    })
    .catch((err) => orca.log(`Codex 额度补刷失败: ${String(err)}`))
}

const WINDOW_SHORT: Record<Locale, Record<QuotaWindowKind, string>> = {
  zh: { '5h': '5h', daily: '日', weekly: '周', monthly: '月' },
  en: { '5h': '5h', daily: '1d', weekly: '7d', monthly: '30d' }
}

function shortDateMd(iso: string): string {
  return iso.length >= 10 ? iso.slice(5) : iso
}

async function syncStatusBar(orca: OrcaWorkerApi, snap: DashboardSnapshot): Promise<void> {
  const zh = snap.locale === 'zh'
  const activeBotOverrides = snap.bots.filter((b) => b.botOverrideActive).length
  const activeChatOverrides = snap.activeChatOverrideCount
  const totalChatRules = snap.chatRuleCount
  const modelShort = shortModelLabel(snap.globalEffective)

  const pool = findQuotaPool(snap.quota, snap.globalEffective)
  const headline = pool ? poolHeadline(pool) : null
  const pct = pool ? poolRemainingPercent(pool) : null
  const quotaSuffix = headline ? (zh ? ` · 剩 ${headline}` : ` · ${headline}`) : ''

  let text = `Worker: ${modelShort}${quotaSuffix}`
  let tone: 'neutral' | 'accent' | 'warning' | 'danger' = 'neutral'
  const lines = [zh ? `全员生效: ${snap.globalFlags}` : `Active: ${snap.globalFlags}`]

  if (snap.globalOverrideActive) {
    const exp = snap.globalEffective.expires
    if (exp === snap.today) {
      text = zh ? `今日临切: ${modelShort}${quotaSuffix}` : `Today: ${modelShort}${quotaSuffix}`
    } else if (exp) {
      text = zh ? `临切至 ${shortDateMd(exp)}: ${modelShort}${quotaSuffix}` : `Until ${shortDateMd(exp)}: ${modelShort}${quotaSuffix}`
    } else {
      text = zh ? `覆盖中: ${modelShort}${quotaSuffix}` : `Pinned: ${modelShort}${quotaSuffix}`
    }
    tone = 'warning'
    if (snap.globalEffective.note) {
      lines.push(zh ? `备注: ${snap.globalEffective.note}` : `Note: ${snap.globalEffective.note}`)
    }
  } else if (activeBotOverrides > 0 && activeChatOverrides > 0) {
    text = zh
      ? `Worker: ${modelShort}${quotaSuffix} (+${activeBotOverrides} Bot · ${activeChatOverrides} 聊天)`
      : `Worker: ${modelShort}${quotaSuffix} (+${activeBotOverrides} bot · ${activeChatOverrides} chat)`
    tone = 'accent'
  } else if (activeBotOverrides > 0) {
    text = zh
      ? `Worker: ${modelShort}${quotaSuffix} (+${activeBotOverrides} Bot 独立)`
      : `Worker: ${modelShort}${quotaSuffix} (+${activeBotOverrides} bot)`
    tone = 'accent'
  } else if (activeChatOverrides > 0) {
    text = zh
      ? `Worker: ${modelShort}${quotaSuffix} (+${activeChatOverrides} 聊天独立)`
      : `Worker: ${modelShort}${quotaSuffix} (+${activeChatOverrides} chat)`
    tone = 'accent'
  } else if (totalChatRules > 0) {
    text = zh
      ? `Worker: ${modelShort}${quotaSuffix} (+${totalChatRules} 聊天)`
      : `Worker: ${modelShort}${quotaSuffix} (+${totalChatRules} chat)`
    tone = 'accent'
  }
  if (activeBotOverrides > 0) {
    lines.push(zh ? `单 Bot 覆盖中: ${activeBotOverrides} 个` : `Bot overrides active: ${activeBotOverrides}`)
  }
  if (activeChatOverrides > 0) {
    lines.push(zh ? `单聊天覆盖中: ${activeChatOverrides} 个` : `Chat overrides active: ${activeChatOverrides}`)
  }
  if (totalChatRules > 0) {
    const botBreakdown = snap.bots
      .filter((b) => b.chatRuleCount > 0)
      .map((b) => `${b.name}(${b.chatRuleCount})`)
      .join(', ')
    lines.push(
      zh
        ? `聊天独立规则: ${totalChatRules} 个${botBreakdown ? ` [${botBreakdown}]` : ''}`
        : `Chat rules: ${totalChatRules}${botBreakdown ? ` [${botBreakdown}]` : ''}`
    )
  }
  if (pct !== null && pct < 10) tone = 'danger'
  else if (pct !== null && pct < 20 && tone === 'neutral') tone = 'warning'

  for (const provider of snap.quota.providers) {
    for (const p of provider.pools) {
      const parts = p.windows.map((w) => `${WINDOW_SHORT[snap.locale][w.kind]} ${Math.round(w.remainingPercent)}%`)
      if (p.money) parts.unshift(formatMoney(p.money.remaining, p.money.unit))
      const name =
        provider.id === 'relay'
          ? zh
            ? '中转站'
            : 'Relay'
          : provider.name === p.title
            ? p.title
            : `${provider.name} ${p.title}`
      lines.push(zh ? `${name} 剩余 ${parts.join(' / ') || '—'}` : `${name}: ${parts.join(' / ') || '—'} left`)
    }
  }

  try {
    await orca.host.call('statusBar.update', {
      id: STATUS_BAR_ID,
      text,
      icon: snap.globalOverrideActive ? 'zap' : 'bot',
      tone,
      tooltip: lines.join('\n')
    })
  } catch (err) {
    orca.log(`状态栏更新失败: ${String(err)}`)
  }
}

function startConfigWatcher(orca: OrcaWorkerApi): void {
  const configPath = getConfigPath()
  const dir = dirname(configPath)
  const targetName = basename(configPath)
  if (!existsSync(dir)) return
  try {
    watcher = watch(dir, (_event, filename) => {
      if (filename && filename !== targetName) return
      if (Date.now() < suppressWatcherUntil) return
      if (watchTimer) clearTimeout(watchTimer)
      watchTimer = setTimeout(() => {
        void publish(orca).catch((err) => orca.log(`配置文件变更刷新失败: ${String(err)}`))
      }, 150)
    })
  } catch (err) {
    orca.log(`无法监听配置文件变更: ${String(err)}`)
  }
}

function enqueueConfigWrite<T>(fn: () => Promise<T>): Promise<T> {
  const next = configWriteQueue.then(fn, fn)
  configWriteQueue = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

function saveConfigFromWorker(config: ReturnType<typeof loadConfig>, configPath: string): void {
  suppressWatcherUntil = Date.now() + 300
  if (watchTimer) {
    clearTimeout(watchTimer)
    watchTimer = null
  }
  saveConfig(config, configPath)
}

function invalidParams(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

export default function activate(orca: OrcaWorkerApi): void {
  discovery = null
  quotaIntervalMinutes = DEFAULT_QUOTA_INTERVAL_MINUTES
  relayView = { url: null, hasKey: false }
  quotaState = { refreshing: false, providers: pendingProviders(false) }
  accountsState = {}
  agyRefreshSeq = 0
  agyInFlightCount = 0
  codexRefreshSeq = 0
  localePref = 'auto'
  detectedLocale = detectSystemLocale()
  pluginVersion = getPluginVersion()
  updatedFromVersion = null
  mcpRuntimeUpdated = false

  const synced = syncMcpRuntime()
  mcpRuntimeUpdated = synced.updated
  if (!synced.synced) {
    orca.log(`同步内置 MCP 运行时脚本失败: ${synced.error ?? '未知原因'}`)
  } else if (synced.updated) {
    orca.log(`已自动同步内置 MCP 运行时脚本至 ${synced.path}`)
  }

  orca.commands.register(OPEN_COMMAND_ID, async (_args, { signal }) => {
    await openPluginPanel(signal)
  })

  orca.panels.handle('state.get', async () => {
    const snap = await buildSnapshot(orca, false)
    await syncStatusBar(orca, snap)
    return snap
  })

  orca.panels.handle('state.refresh', async () => {
    botChatsEpoch += 1
    botChatsCache.clear()
    botChatsInFlight.clear()
    botChatsSeq.clear()
    syncMcpRuntime()
    void refreshQuota(orca)
    return publish(orca, true)
  })

  orca.panels.handle('bot.chats', async (input) => {
    const botKey = input.botKey?.trim() ?? ''
    if (!isSafeConfigKey(botKey)) throw invalidParams('无效的 Bot 标识')
    const force = input.force === true
    const { bots, agents } = await ensureDiscovery(orca, false)
    const bot = bots.find((b) => b.key === botKey)
    if (!bot || !bot.botUuid) {
      return {
        botKey,
        botUuid: null,
        supported: false,
        chats: [],
        cachedAt: Date.now(),
        error: bot ? 'missing_bot_uuid' : 'bot_not_found'
      }
    }

    if (!force) {
      const cached = botChatsCache.get(botKey)
      if (cached && Date.now() - cached.fetchedAt < BOT_CHATS_TTL_MS) {
        return cached.result
      }
      const inFlight = botChatsInFlight.get(botKey)
      if (inFlight) return inFlight
    }

    const epoch = botChatsEpoch
    const seq = (botChatsSeq.get(botKey) ?? 0) + 1
    botChatsSeq.set(botKey, seq)

    const fetchPromise = discoverBotChats(bot.botUuid)
      .then(async (fetched): Promise<BotChatsResult> => {
        const result: BotChatsResult = {
          botKey,
          botUuid: bot.botUuid,
          supported: fetched.supported,
          chats: fetched.chats,
          cachedAt: Date.now(),
          error: fetched.error
        }
        const isLatest = epoch === botChatsEpoch && botChatsSeq.get(botKey) === seq
        if (!fetched.error && isLatest) {
          botChatsCache.set(botKey, { result, fetchedAt: result.cachedAt })
          // 串行化读改写并在仅标题实际变化时才写盘，抑制自身 watcher 重复推送
          await enqueueConfigWrite(async () => {
            if (epoch !== botChatsEpoch || botChatsSeq.get(botKey) !== seq) return
            const configPath = getConfigPath()
            const current = loadConfig(configPath, agents)
            const existingChats = current.bots[botKey]?.chats
            if (!existingChats) return
            const changedTitles: Record<string, string> = {}
            for (const chat of fetched.chats) {
              const cfgEntry = Object.hasOwn(existingChats, chat.id) ? existingChats[chat.id] : undefined
              if (cfgEntry && chat.title && cfgEntry.title !== chat.title) {
                changedTitles[chat.id] = chat.title
              }
            }
            if (Object.keys(changedTitles).length > 0) {
              const next = applyConfigAction(current, { type: 'syncChatTitles', botKey, titles: changedTitles }, todayIso())
              saveConfigFromWorker(next, configPath)
              await publish(orca)
            }
          })
        }
        return result
      })
      .finally(() => {
        if (botChatsInFlight.get(botKey) === fetchPromise) {
          botChatsInFlight.delete(botKey)
        }
      })

    botChatsInFlight.set(botKey, fetchPromise)
    return fetchPromise
  })

  orca.panels.handle('quota.refresh', async () => {
    void refreshQuota(orca)
    return buildSnapshot(orca, false)
  })

  orca.panels.handle('quota.configure', async (input) => {
    if (!isQuotaInterval(input.intervalMinutes)) throw invalidParams('额度刷新间隔不在可选范围内')
    await orca.storage.set(QUOTA_INTERVAL_KEY, input.intervalMinutes)
    quotaIntervalMinutes = input.intervalMinutes
    scheduleQuotaTimer(orca)
    orca.log(`额度刷新频率已改为${input.intervalMinutes === 0 ? '仅手动' : `每 ${input.intervalMinutes} 分钟`}`)
    return publish(orca)
  })

  orca.panels.handle('locale.configure', async (input) => {
    if (initStoragePromise) await initStoragePromise
    const pref = parseLocalePref(input.pref)
    localePref = pref
    await orca.storage.set(LOCALE_PREF_KEY, pref)
    if (input.detected === 'zh' || input.detected === 'en') {
      detectedLocale = input.detected
      await orca.storage.set(DETECTED_LOCALE_KEY, input.detected)
    }
    return publish(orca)
  })

  orca.panels.handle('relay.configure', async (input) => {
    const zh = activeLocale() === 'zh'
    let url: URL
    try {
      url = new URL(input.url.trim())
    } catch {
      throw invalidParams(zh ? '中转站地址不是有效的 URL' : 'Relay URL is invalid')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw invalidParams(zh ? '中转站地址需以 http:// 或 https:// 开头' : 'Relay URL must start with http:// or https://')
    }
    await orca.storage.set(RELAY_URL_KEY, url.origin)
    const key = input.key?.trim()
    if (key) await orca.secrets.set(RELAY_SECRET_KEY, key)
    await loadRelayView(orca)
    if (!relayView.hasKey) throw invalidParams(zh ? '请填写中转站查询密钥' : 'Please enter the relay API key')
    void refreshQuota(orca)
    return publish(orca)
  })

  orca.panels.handle('relay.clear', async () => {
    await orca.storage.delete(RELAY_URL_KEY)
    await orca.secrets.delete(RELAY_SECRET_KEY)
    relayView = { url: null, hasKey: false }
    quotaState = {
      ...quotaState,
      providers: quotaState.providers.map((p) =>
        p.id === 'relay' ? pendingProviders(false).find((x) => x.id === 'relay')! : p
      )
    }
    orca.log('已清除中转站地址与查询密钥')
    return publish(orca)
  })

  orca.panels.handle('integration.cli', async (input) => {
    if (input.action === 'install') {
      installManagedCli()
      orca.log('已安装插件托管版 worker-model CLI')
    } else if (input.action === 'uninstall') {
      uninstallManagedCli()
      orca.log('已卸载插件托管版 worker-model CLI')
    } else {
      throw invalidParams('无效的 CLI 操作类型')
    }
    return publish(orca)
  })

  orca.panels.handle('integration.skill', async (input) => {
    if (input.target !== 'agents' && input.target !== 'claude') {
      throw invalidParams('无效的 Skill 目标目录')
    }
    if (input.action === 'install') {
      installSkill(input.target, activeLocale())
      orca.log(`已安装/同步 worker-model Skill 至 ${input.target}`)
    } else if (input.action === 'uninstall') {
      uninstallSkill(input.target)
      orca.log(`已移除 ${input.target} 下的托管 Skill`)
    } else {
      throw invalidParams('无效的 Skill 操作类型')
    }
    return publish(orca)
  })

  orca.panels.handle('integration.soulPreview', async (input) => {
    const botKey = input.botKey?.trim()
    if (!botKey) throw invalidParams('缺少 Bot 标识')
    const status = inspectBotSoulFile(botKey)
    return {
      block: buildBotSoulBlock(botKey, activeLocale()),
      status
    }
  })

  orca.panels.handle('integration.syncAll', async (input) => {
    if (initStoragePromise) await initStoragePromise
    const loc = activeLocale()
    const syncedNow = syncMcpRuntime()
    if (syncedNow.updated) mcpRuntimeUpdated = true

    const status = inspectIntegrationStatus(loc)
    let syncedSkills = 0
    for (const s of status.skills) {
      if (s.state === 'outdated') {
        installSkill(s.id, loc)
        syncedSkills += 1
      }
    }

    const { bots } = await ensureDiscovery(orca, true)
    const includeUnwired = input?.includeUnwiredBots === true
    let syncedBots = 0
    for (const b of bots) {
      if (!b.online || !b.hasSoulFile) continue
      const needSync = b.soulStatus === 'outdated' || b.soulStatus === 'legacy' || (includeUnwired && b.soulStatus === 'none')
      if (needSync) {
        wireBotSoulFile(b.key, loc)
        syncedBots += 1
      }
    }

    if (updatedFromVersion !== null) {
      await orca.storage.set(LAST_SEEN_VERSION_KEY, pluginVersion)
      updatedFromVersion = null
    }
    orca.log(`已一键同步全部托管组件：Skill ${syncedSkills} 个，Bot SOUL.md ${syncedBots} 个`)
    return publish(orca, true)
  })

  orca.panels.handle('account.select', async (input) => {
    if (input.agent !== 'codex' && input.agent !== 'claude' && input.agent !== 'antigravity') {
      throw invalidParams('不支持的账号提供方')
    }
    const account = input.account?.trim()
    if (!account) throw invalidParams('缺少账号标识')
    await selectOrcaAccount(input.agent, account)
    orca.log(`已将 ${input.agent} 切换为账号 ${account}`)
    const seqCodex = ++codexRefreshSeq
    // 先把最新账号列表与正在刷新的状态立即推给面板，再等待后台拉取新账号额度并推送
    const immediate = await fetchCodexQuotaAndAccounts({ maxAttempts: 1 })
    if (seqCodex === codexRefreshSeq) {
      accountsState = immediate.accounts
      quotaState = {
        ...quotaState,
        providers: quotaState.providers.map((p) => (p.id === 'codex' ? immediate.codex : p))
      }
    }
    if (input.agent === 'codex' && immediate.fetching) {
      void settleCodexFetching(orca, seqCodex)
    } else if (input.agent === 'antigravity') {
      void refreshAntigravityAfterSwitch(orca)
    }
    return publish(orca)
  })

  orca.panels.handle('update.ack', async () => {
    if (initStoragePromise) await initStoragePromise
    await orca.storage.set(LAST_SEEN_VERSION_KEY, pluginVersion)
    updatedFromVersion = null
    return publish(orca)
  })

  orca.panels.handle('config.apply', async (action) => {
    if (action.type === 'wireBotSoul') {
      wireBotSoulFile(action.botKey, activeLocale())
      return publish(orca, true)
    }
    if (action.type === 'wireAllBotSouls') {
      const keys = [...new Set(action.botKeys.map((k) => k.trim()).filter(Boolean))]
      if (keys.length === 0) return publish(orca, false)
      const loc = activeLocale()
      for (const key of keys) {
        inspectBotSoulFile(key)
      }
      for (const key of keys) {
        wireBotSoulFile(key, loc)
      }
      orca.log(`已批量同步 ${keys.length} 个 Bot 的 SOUL.md 托管规则`)
      return publish(orca, true)
    }
    if (action.type === 'unwireBotSoul') {
      unwireBotSoulFile(action.botKey, activeLocale())
      return publish(orca, true)
    }
    return enqueueConfigWrite(async () => {
      const configPath = getConfigPath()
      const { agents } = await ensureDiscovery(orca, false)
      const current = loadConfig(configPath, agents)
      const next = applyConfigAction(current, action, todayIso())
      saveConfigFromWorker(next, configPath)
      return publish(orca)
    })
  })

  startConfigWatcher(orca)

  initStoragePromise = Promise.all([
    loadRelayView(orca),
    loadQuotaInterval(orca),
    loadLocale(orca),
    loadVersionState(orca)
  ]).then(() => undefined)

  void initStoragePromise
    .then(() => {
      quotaState = { refreshing: false, providers: pendingProviders(Boolean(relayView.url && relayView.hasKey)) }
      if (process.env.ORCA_WORKER_MODEL_OFFLINE === '1') return publish(orca).then(() => undefined)
      scheduleQuotaTimer(orca)
      return refreshQuota(orca)
    })
    .catch((err) => orca.log(`初始化失败: ${String(err)}`))
}

export function deactivate(): void {
  if (quotaTimer) {
    clearInterval(quotaTimer)
    quotaTimer = null
  }
  if (watchTimer) {
    clearTimeout(watchTimer)
    watchTimer = null
  }
  if (watcher) {
    watcher.close()
    watcher = null
  }
  discovery = null
  botChatsEpoch += 1
  botChatsCache.clear()
  botChatsInFlight.clear()
  botChatsSeq.clear()
  configWriteQueue = Promise.resolve()
  suppressWatcherUntil = 0
  initStoragePromise = null
  updatedFromVersion = null
  mcpRuntimeUpdated = false
  quotaState = { refreshing: false, providers: pendingProviders(false) }
  accountsState = {}
  agyRefreshSeq = 0
  agyInFlightCount = 0
  codexRefreshSeq = 0
}
