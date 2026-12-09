import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  shortModelLabel,
  type BotOverrideConfig,
  type ChatOverrideConfig,
  type ConfigAction,
  type DiscoveredAgent,
  type ModelSpec,
  type OverrideMode,
  type OverrideScopeConfig,
  type OverrideSpec,
  type ResolutionSource,
  type ScopeLevel,
  type SetupPolicy,
  type WorkerModelConfig,
  type WorktreePolicy
} from './protocol.ts'

export { shortModelLabel }

export const DEFAULT_CONFIG: WorkerModelConfig = {
  version: 1,
  default: { agent: 'claude', model: 'claude-sonnet-4-5', effort: 'high' },
  fallback: { agent: 'codex', effort: 'high' },
  override: null,
  worktree: 'auto',
  keepOpen: false,
  setup: 'inherit',
  bots: {},
  presets: {}
}

export function parseWorktreePolicy(raw: unknown): WorktreePolicy | null {
  return raw === 'auto' || raw === 'new-child' || raw === 'new-top-level' ? raw : null
}

export function formatWorktreeFlag(policy: WorktreePolicy): string | null {
  return policy === 'new-child' || policy === 'new-top-level' ? `--worktree ${policy}` : null
}

export function parseSetupPolicy(raw: unknown): SetupPolicy | null {
  return raw === 'inherit' || raw === 'run' || raw === 'skip' ? raw : null
}

export function formatKeepOpenFlag(keepOpen: boolean): string | null {
  return keepOpen ? '--keep-open' : null
}

export function formatSetupFlag(setup: SetupPolicy): string | null {
  return setup === 'run' || setup === 'skip' ? `--setup ${setup}` : null
}

const FORBIDDEN_CONFIG_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function isSafeConfigKey(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || raw !== trimmed) return false
  if (FORBIDDEN_CONFIG_KEYS.has(trimmed)) return false
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false
  return true
}

export function assertSafeChatId(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('无效的聊天 ID。')
  const trimmed = raw.trim()
  if (
    !trimmed ||
    raw !== trimmed ||
    /\s/.test(raw) ||
    /[\u0000-\u001f\u007f]/.test(raw) ||
    FORBIDDEN_CONFIG_KEYS.has(trimmed) ||
    trimmed.startsWith('$') ||
    trimmed.includes('${')
  ) {
    throw new Error(`无效的聊天 ID [${String(raw)}]。`)
  }
  return trimmed
}

function assertSafeBotKeyConfig(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Bot 标识不能为空。')
  const trimmed = raw.trim()
  if (!isSafeConfigKey(trimmed)) {
    throw new Error(`无效的 Bot 标识 [${String(raw)}]。`)
  }
  return trimmed
}

function getSafeBotEntry(config: WorkerModelConfig, botKey?: string | null): BotOverrideConfig | undefined {
  if (!botKey || !isSafeConfigKey(botKey) || !Object.hasOwn(config.bots, botKey)) return undefined
  return config.bots[botKey]
}

function getSafeChatEntry(
  config: WorkerModelConfig,
  botKey?: string | null,
  chatId?: string | null
): ChatOverrideConfig | undefined {
  const botEntry = getSafeBotEntry(config, botKey)
  if (!botEntry?.chats || !chatId || !isSafeConfigKey(chatId) || !Object.hasOwn(botEntry.chats, chatId)) {
    return undefined
  }
  return botEntry.chats[chatId]
}

export function resolveWorktree(
  config: WorkerModelConfig,
  botKey?: string | null,
  chatId?: string | null
): { policy: WorktreePolicy; source: ScopeLevel } {
  const chatPolicy = parseWorktreePolicy(getSafeChatEntry(config, botKey, chatId)?.worktree)
  if (chatPolicy) return { policy: chatPolicy, source: 'chat' }
  const botPolicy = parseWorktreePolicy(getSafeBotEntry(config, botKey)?.worktree)
  if (botPolicy) return { policy: botPolicy, source: 'bot' }
  return { policy: parseWorktreePolicy(config.worktree) ?? 'auto', source: 'global' }
}

export function resolveWorktreeForBot(
  config: WorkerModelConfig,
  botKey?: string | null
): { policy: WorktreePolicy; source: 'bot' | 'global' } {
  const botPolicy = parseWorktreePolicy(getSafeBotEntry(config, botKey)?.worktree)
  if (botPolicy) return { policy: botPolicy, source: 'bot' }
  return { policy: parseWorktreePolicy(config.worktree) ?? 'auto', source: 'global' }
}

export function resolveKeepOpen(
  config: WorkerModelConfig,
  botKey?: string | null,
  chatId?: string | null
): { value: boolean; source: ScopeLevel } {
  const chatVal = getSafeChatEntry(config, botKey, chatId)?.keepOpen
  if (typeof chatVal === 'boolean') return { value: chatVal, source: 'chat' }
  const botVal = getSafeBotEntry(config, botKey)?.keepOpen
  if (typeof botVal === 'boolean') return { value: botVal, source: 'bot' }
  return { value: config.keepOpen === true, source: 'global' }
}

export function resolveKeepOpenForBot(
  config: WorkerModelConfig,
  botKey?: string | null
): { value: boolean; source: 'bot' | 'global' } {
  const botVal = getSafeBotEntry(config, botKey)?.keepOpen
  if (typeof botVal === 'boolean') return { value: botVal, source: 'bot' }
  return { value: config.keepOpen === true, source: 'global' }
}

export function resolveSetup(
  config: WorkerModelConfig,
  botKey?: string | null,
  chatId?: string | null
): { policy: SetupPolicy; source: ScopeLevel } {
  const chatPolicy = parseSetupPolicy(getSafeChatEntry(config, botKey, chatId)?.setup)
  if (chatPolicy) return { policy: chatPolicy, source: 'chat' }
  const botPolicy = parseSetupPolicy(getSafeBotEntry(config, botKey)?.setup)
  if (botPolicy) return { policy: botPolicy, source: 'bot' }
  return { policy: parseSetupPolicy(config.setup) ?? 'inherit', source: 'global' }
}

export function resolveSetupForBot(
  config: WorkerModelConfig,
  botKey?: string | null
): { policy: SetupPolicy; source: 'bot' | 'global' } {
  const botPolicy = parseSetupPolicy(getSafeBotEntry(config, botKey)?.setup)
  if (botPolicy) return { policy: botPolicy, source: 'bot' }
  return { policy: parseSetupPolicy(config.setup) ?? 'inherit', source: 'global' }
}

export function resolveFallback(
  config: WorkerModelConfig,
  botKey?: string | null,
  chatId?: string | null
): { spec: ModelSpec; source: ScopeLevel } {
  const chatFb = getSafeChatEntry(config, botKey, chatId)?.fallback
  if (chatFb?.agent) return { spec: chatFb, source: 'chat' }
  const botFb = getSafeBotEntry(config, botKey)?.fallback
  if (botFb?.agent) return { spec: botFb, source: 'bot' }
  return { spec: config.fallback, source: 'global' }
}

export function resolveFallbackForBot(
  config: WorkerModelConfig,
  botKey?: string | null
): { spec: ModelSpec; source: 'bot' | 'global' } {
  const botFb = getSafeBotEntry(config, botKey)?.fallback
  if (botFb?.agent) return { spec: botFb, source: 'bot' }
  return { spec: config.fallback, source: 'global' }
}

export function scopeEntryHasFields(entry: OverrideScopeConfig | null | undefined): boolean {
  return Boolean(
    entry &&
      (entry.default ||
        entry.override ||
        entry.fallback ||
        entry.worktree ||
        typeof entry.keepOpen === 'boolean' ||
        entry.setup)
  )
}

export function chatEntryHasFields(entry: ChatOverrideConfig | null | undefined): boolean {
  return scopeEntryHasFields(entry)
}

export function botEntryHasFields(entry: BotOverrideConfig | null | undefined): boolean {
  if (!entry) return false
  if (scopeEntryHasFields(entry)) return true
  return Boolean(entry.chats && Object.keys(entry.chats).length > 0)
}

export function getUserHome(): string {
  return process.env.ORCA_WORKER_MODEL_HOME?.trim() || homedir()
}

export function getOrcaHome(): string {
  return process.env.ORCA_HOME?.trim() || join(getUserHome(), '.orca')
}

export function getConfigPath(): string {
  return process.env.ORCA_WORKER_MODEL_CONFIG?.trim() || join(getOrcaHome(), 'worker-model.json')
}

export function getLocalCliPath(): string {
  return join(getUserHome(), '.local', 'bin', 'worker-model')
}

export function todayIso(now = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function cloneDefault(): WorkerModelConfig {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as WorkerModelConfig
}

function preferredEffortFor(efforts: readonly { value: string }[]): string | undefined {
  return (
    efforts.find((e) => e.value === 'high')?.value ??
    efforts.find((e) => e.value === 'medium')?.value ??
    efforts[0]?.value
  )
}

function specFromAgent(agent: DiscoveredAgent): ModelSpec {
  const model = agent.models.find((m) => m.isDefault) ?? agent.models[0]
  if (!model) return { agent: agent.id }
  const effort = preferredEffortFor(model.efforts)
  return effort ? { agent: agent.id, model: model.id, effort } : { agent: agent.id, model: model.id }
}

/** 仅在配置文件尚不存在时，根据本机发现的已安装 Agent 与模型动态生成开箱即用的初始配置。 */
export function buildInitialConfig(agents: readonly DiscoveredAgent[]): WorkerModelConfig {
  if (agents.length === 0) return cloneDefault()
  const withModels = agents.filter((a) => a.models.length > 0)
  const primary = withModels.find((a) => a.isDefault) ?? withModels[0] ?? agents[0]
  const secondary = withModels.find((a) => a.id !== primary.id) ?? agents.find((a) => a.id !== primary.id) ?? primary

  const presets: Record<string, ModelSpec> = {}
  for (const agent of withModels.slice(0, 3)) {
    for (const model of agent.models.slice(0, 2)) {
      const slug = model.id
        .replace(/^[^/]+\//, '')
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 28)
      if (!slug || presets[slug]) continue
      const effort = preferredEffortFor(model.efforts)
      presets[slug] = effort ? { agent: agent.id, model: model.id, effort } : { agent: agent.id, model: model.id }
    }
  }

  return {
    version: 1,
    default: specFromAgent(primary),
    fallback: specFromAgent(secondary),
    override: null,
    worktree: 'auto',
    keepOpen: false,
    setup: 'inherit',
    bots: {},
    presets
  }
}

export function sanitizeSpec(raw: unknown): ModelSpec {
  const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const agent = typeof obj.agent === 'string' ? obj.agent.trim() : ''
  if (!agent) {
    throw new Error('缺少有效的 Agent 标识。')
  }
  const spec: ModelSpec = { agent }
  const model = typeof obj.model === 'string' ? obj.model.trim() : ''
  const effort = typeof obj.effort === 'string' ? obj.effort.trim() : ''
  if (model) {
    spec.model = model
    if (effort) spec.effort = effort
  }
  return spec
}

function sanitizeOverride(raw: unknown): OverrideSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.agent !== 'string' || !obj.agent.trim()) return null
  const base = sanitizeSpec(obj)
  const out: OverrideSpec = { ...base }
  if (typeof obj.expires === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.expires.trim())) {
    out.expires = obj.expires.trim()
  } else if (obj.expires === null) {
    out.expires = null
  }
  if (typeof obj.note === 'string' && obj.note.trim()) {
    out.note = obj.note.trim().slice(0, 120)
  }
  return out
}

function normalizeScopeFields(entry: Record<string, unknown>): OverrideScopeConfig {
  const normalized: OverrideScopeConfig = {}
  if (entry.default && typeof entry.default === 'object') {
    try {
      normalized.default = sanitizeSpec(entry.default)
    } catch {
      // ignore malformed entry
    }
  }
  const ov = sanitizeOverride(entry.override)
  if (ov) normalized.override = ov
  if (entry.fallback && typeof entry.fallback === 'object') {
    try {
      normalized.fallback = sanitizeSpec(entry.fallback)
    } catch {
      // ignore malformed entry
    }
  }
  const wt = parseWorktreePolicy(entry.worktree)
  if (wt) normalized.worktree = wt
  if (typeof entry.keepOpen === 'boolean') normalized.keepOpen = entry.keepOpen
  const st = parseSetupPolicy(entry.setup)
  if (st) normalized.setup = st
  return normalized
}

export function normalizeConfig(raw: unknown, seed: WorkerModelConfig = cloneDefault()): WorkerModelConfig {
  if (!raw || typeof raw !== 'object') return JSON.parse(JSON.stringify(seed)) as WorkerModelConfig
  const obj = raw as Record<string, unknown>

  const out: WorkerModelConfig = {
    version: typeof obj.version === 'number' ? obj.version : 1,
    default: safeSpecOr(obj.default, seed.default),
    fallback: safeSpecOr(obj.fallback, seed.fallback),
    override: sanitizeOverride(obj.override),
    worktree: parseWorktreePolicy(obj.worktree) ?? seed.worktree ?? 'auto',
    keepOpen: typeof obj.keepOpen === 'boolean' ? obj.keepOpen : seed.keepOpen ?? false,
    setup: parseSetupPolicy(obj.setup) ?? seed.setup ?? 'inherit',
    bots: {},
    presets: {}
  }

  if (obj.bots && typeof obj.bots === 'object') {
    for (const [key, val] of Object.entries(obj.bots as Record<string, unknown>)) {
      const botKey = key.trim()
      if (!isSafeConfigKey(botKey) || !val || typeof val !== 'object') continue
      const entry = val as Record<string, unknown>
      const normalized: BotOverrideConfig = normalizeScopeFields(entry)

      if (entry.chats && typeof entry.chats === 'object') {
        const chats: Record<string, ChatOverrideConfig> = {}
        for (const [rawChatId, chatVal] of Object.entries(entry.chats as Record<string, unknown>)) {
          if (
            !isSafeConfigKey(rawChatId) ||
            /\s/.test(rawChatId) ||
            rawChatId.startsWith('$') ||
            rawChatId.includes('${') ||
            !chatVal ||
            typeof chatVal !== 'object'
          ) {
            continue
          }
          const chatRec = chatVal as Record<string, unknown>
          const normalizedChat: ChatOverrideConfig = normalizeScopeFields(chatRec)
          if (!chatEntryHasFields(normalizedChat)) continue
          if (typeof chatRec.title === 'string' && chatRec.title.trim()) {
            normalizedChat.title = chatRec.title.trim().slice(0, 160)
          }
          if (typeof chatRec.updatedAt === 'string' && chatRec.updatedAt.trim()) {
            normalizedChat.updatedAt = chatRec.updatedAt.trim().slice(0, 40)
          }
          chats[rawChatId] = normalizedChat
        }
        if (Object.keys(chats).length > 0) {
          normalized.chats = chats
        }
      }

      if (botEntryHasFields(normalized)) {
        out.bots[botKey] = normalized
      }
    }
  }

  if (obj.presets && typeof obj.presets === 'object') {
    for (const [name, val] of Object.entries(obj.presets as Record<string, unknown>)) {
      const presetName = name.trim()
      if (!isSafeConfigKey(presetName) || !val || typeof val !== 'object') continue
      try {
        out.presets[presetName] = sanitizeSpec(val)
      } catch {
        // ignore malformed preset
      }
    }
  } else {
    out.presets = { ...seed.presets }
  }

  return out
}

function safeSpecOr(raw: unknown, fallback: ModelSpec): ModelSpec {
  try {
    return sanitizeSpec(raw)
  } catch {
    return { ...fallback }
  }
}

export function loadConfig(configPath = getConfigPath(), agents: readonly DiscoveredAgent[] = []): WorkerModelConfig {
  const seed = agents.length > 0 ? buildInitialConfig(agents) : cloneDefault()
  if (!existsSync(configPath)) return seed
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as unknown
    return normalizeConfig(parsed, seed)
  } catch {
    return seed
  }
}

export function saveConfig(config: WorkerModelConfig, configPath = getConfigPath()): void {
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  renameSync(tmpPath, configPath)
}

export function isOverrideActive(override: OverrideSpec | null | undefined, today = todayIso()): boolean {
  if (!override || !override.agent) return false
  if (!override.expires) return true
  return today <= override.expires
}

export function resolveEffective(
  config: WorkerModelConfig,
  opts: {
    botKey?: string | null
    chatId?: string | null
    explicit?: ModelSpec | null
    today?: string
  } = {}
): { spec: OverrideSpec; source: ResolutionSource } {
  const today = opts.today ?? todayIso()
  if (opts.explicit?.agent) {
    return { spec: sanitizeSpec(opts.explicit), source: 'explicit' }
  }
  const botCfg = getSafeBotEntry(config, opts.botKey)
  const chatCfg = getSafeChatEntry(config, opts.botKey, opts.chatId)

  if (chatCfg?.override && isOverrideActive(chatCfg.override, today)) {
    return { spec: chatCfg.override, source: 'chat.override' }
  }
  if (botCfg?.override && isOverrideActive(botCfg.override, today)) {
    return { spec: botCfg.override, source: 'bot.override' }
  }
  if (config.override && isOverrideActive(config.override, today)) {
    return { spec: config.override, source: 'global.override' }
  }
  if (chatCfg?.default?.agent) {
    return { spec: chatCfg.default, source: 'chat.default' }
  }
  if (botCfg?.default?.agent) {
    return { spec: botCfg.default, source: 'bot.default' }
  }
  return { spec: config.default, source: 'global.default' }
}

export function resolveEffectiveForBot(
  config: WorkerModelConfig,
  botKey?: string | null,
  today = todayIso(),
  chatId?: string | null,
  explicit?: ModelSpec | null
): { spec: OverrideSpec; source: ResolutionSource } {
  return resolveEffective(config, { botKey, chatId, explicit, today })
}

function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:@+=,-]+$/.test(arg)) return arg
  return `'${arg.replace(/'/g, "'\\''")}'`
}

export function formatFlags(spec: ModelSpec): string {
  const parts = ['--agent', spec.agent]
  if (spec.model) {
    parts.push('--model', spec.model)
    if (spec.effort) {
      parts.push('--effort', spec.effort)
    }
  }
  return parts.map(shellQuote).join(' ')
}

function buildOverride(
  spec: ModelSpec,
  mode: OverrideMode,
  expires: string | undefined,
  note: string | undefined,
  today: string
): OverrideSpec {
  const clean = sanitizeSpec(spec)
  const out: OverrideSpec = { ...clean }
  if (mode === 'today') {
    out.expires = today
  } else if (mode === 'date') {
    const cleanDate = (expires ?? '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      throw new Error('过期日期格式须为 YYYY-MM-DD。')
    }
    out.expires = cleanDate
  } else {
    out.expires = null
  }
  if (note && note.trim()) {
    out.note = note.trim().slice(0, 120)
  }
  return out
}

function mutateChatConfig(
  next: WorkerModelConfig,
  rawBotKey: string,
  rawChatId: string,
  title: string | undefined,
  mutator: (entry: ChatOverrideConfig) => void
): WorkerModelConfig {
  const botKey = assertSafeBotKeyConfig(rawBotKey)
  const chatId = assertSafeChatId(rawChatId)
  const botEntry = next.bots[botKey] ?? {}
  const chats = botEntry.chats ?? {}
  const chatEntry = chats[chatId] ?? {}

  mutator(chatEntry)

  if (typeof title === 'string' && title.trim()) {
    chatEntry.title = title.trim().slice(0, 160)
  }
  if (chatEntryHasFields(chatEntry)) {
    chatEntry.updatedAt = new Date().toISOString()
    chats[chatId] = chatEntry
  } else {
    delete chats[chatId]
  }

  if (Object.keys(chats).length > 0) {
    botEntry.chats = chats
  } else {
    delete botEntry.chats
  }

  if (botEntryHasFields(botEntry)) {
    next.bots[botKey] = botEntry
  } else {
    delete next.bots[botKey]
  }
  return next
}

export function applyConfigAction(
  current: WorkerModelConfig,
  action: ConfigAction,
  today = todayIso()
): WorkerModelConfig {
  const next = normalizeConfig(JSON.parse(JSON.stringify(current)))

  switch (action.type) {
    case 'setGlobalOverride': {
      next.override = buildOverride(action.spec, action.mode, action.expires, action.note, today)
      return next
    }
    case 'clearGlobalOverride': {
      next.override = null
      return next
    }
    case 'setGlobalDefault': {
      next.default = sanitizeSpec(action.spec)
      if (action.clearOverride) {
        next.override = null
      }
      return next
    }
    case 'setGlobalFallback': {
      next.fallback = sanitizeSpec(action.spec)
      return next
    }
    case 'setGlobalWorktree': {
      const policy = parseWorktreePolicy(action.worktree)
      if (!policy) throw new Error('无效的工作区挂载策略。')
      next.worktree = policy
      return next
    }
    case 'setGlobalKeepOpen': {
      next.keepOpen = action.keepOpen === true
      return next
    }
    case 'setGlobalSetup': {
      const policy = parseSetupPolicy(action.setup)
      if (!policy) throw new Error('无效的 Setup Hook 策略。')
      next.setup = policy
      return next
    }
    case 'setBotOverride': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      const entry = next.bots[botKey] ?? {}
      entry.override = buildOverride(action.spec, action.mode, action.expires, action.note, today)
      next.bots[botKey] = entry
      return next
    }
    case 'clearBotOverride': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      const entry = next.bots[botKey]
      if (entry) {
        delete entry.override
        if (!botEntryHasFields(entry)) delete next.bots[botKey]
      }
      return next
    }
    case 'setBotDefault': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      if (action.spec === null) {
        const entry = next.bots[botKey]
        if (entry) {
          delete entry.default
          if (!botEntryHasFields(entry)) delete next.bots[botKey]
        }
      } else {
        const entry = next.bots[botKey] ?? {}
        entry.default = sanitizeSpec(action.spec)
        next.bots[botKey] = entry
      }
      return next
    }
    case 'setBotFallback': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      if (action.spec === null) {
        const entry = next.bots[botKey]
        if (entry) {
          delete entry.fallback
          if (!botEntryHasFields(entry)) delete next.bots[botKey]
        }
      } else {
        const entry = next.bots[botKey] ?? {}
        entry.fallback = sanitizeSpec(action.spec)
        next.bots[botKey] = entry
      }
      return next
    }
    case 'setBotWorktree': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      if (action.worktree === null) {
        const entry = next.bots[botKey]
        if (entry) {
          delete entry.worktree
          if (!botEntryHasFields(entry)) delete next.bots[botKey]
        }
      } else {
        const policy = parseWorktreePolicy(action.worktree)
        if (!policy) throw new Error('无效的工作区挂载策略。')
        const entry = next.bots[botKey] ?? {}
        entry.worktree = policy
        next.bots[botKey] = entry
      }
      return next
    }
    case 'setBotKeepOpen': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      if (action.keepOpen === null) {
        const entry = next.bots[botKey]
        if (entry) {
          delete entry.keepOpen
          if (!botEntryHasFields(entry)) delete next.bots[botKey]
        }
      } else {
        const entry = next.bots[botKey] ?? {}
        entry.keepOpen = action.keepOpen === true
        next.bots[botKey] = entry
      }
      return next
    }
    case 'setBotSetup': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      if (action.setup === null) {
        const entry = next.bots[botKey]
        if (entry) {
          delete entry.setup
          if (!botEntryHasFields(entry)) delete next.bots[botKey]
        }
      } else {
        const policy = parseSetupPolicy(action.setup)
        if (!policy) throw new Error('无效的 Setup Hook 策略。')
        const entry = next.bots[botKey] ?? {}
        entry.setup = policy
        next.bots[botKey] = entry
      }
      return next
    }
    case 'setChatOverride': {
      return mutateChatConfig(next, action.botKey, action.chatId, action.title, (entry) => {
        entry.override = buildOverride(action.spec, action.mode, action.expires, action.note, today)
      })
    }
    case 'clearChatOverride': {
      return mutateChatConfig(next, action.botKey, action.chatId, undefined, (entry) => {
        delete entry.override
      })
    }
    case 'setChatDefault': {
      return mutateChatConfig(next, action.botKey, action.chatId, action.title, (entry) => {
        if (action.spec === null) delete entry.default
        else entry.default = sanitizeSpec(action.spec)
      })
    }
    case 'setChatFallback': {
      return mutateChatConfig(next, action.botKey, action.chatId, action.title, (entry) => {
        if (action.spec === null) delete entry.fallback
        else entry.fallback = sanitizeSpec(action.spec)
      })
    }
    case 'setChatWorktree': {
      return mutateChatConfig(next, action.botKey, action.chatId, action.title, (entry) => {
        if (action.worktree === null) {
          delete entry.worktree
        } else {
          const policy = parseWorktreePolicy(action.worktree)
          if (!policy) throw new Error('无效的工作区挂载策略。')
          entry.worktree = policy
        }
      })
    }
    case 'setChatKeepOpen': {
      return mutateChatConfig(next, action.botKey, action.chatId, action.title, (entry) => {
        if (action.keepOpen === null) delete entry.keepOpen
        else entry.keepOpen = action.keepOpen === true
      })
    }
    case 'setChatSetup': {
      return mutateChatConfig(next, action.botKey, action.chatId, action.title, (entry) => {
        if (action.setup === null) {
          delete entry.setup
        } else {
          const policy = parseSetupPolicy(action.setup)
          if (!policy) throw new Error('无效的 Setup Hook 策略。')
          entry.setup = policy
        }
      })
    }
    case 'clearChatConfig': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      const chatId = assertSafeChatId(action.chatId)
      const entry = next.bots[botKey]
      if (entry?.chats) {
        delete entry.chats[chatId]
        if (Object.keys(entry.chats).length === 0) delete entry.chats
        if (!botEntryHasFields(entry)) delete next.bots[botKey]
      }
      return next
    }
    case 'syncChatTitles': {
      const botKey = assertSafeBotKeyConfig(action.botKey)
      const entry = next.bots[botKey]
      if (!entry?.chats) return next
      for (const [chatId, rawTitle] of Object.entries(action.titles)) {
        if (!isSafeConfigKey(chatId) || /\s/.test(chatId) || !Object.hasOwn(entry.chats, chatId)) continue
        const cleanTitle = typeof rawTitle === 'string' ? rawTitle.trim().slice(0, 160) : ''
        if (!cleanTitle) continue
        const chatEntry = entry.chats[chatId]
        if (chatEntry && chatEntryHasFields(chatEntry) && chatEntry.title !== cleanTitle) {
          chatEntry.title = cleanTitle
        }
      }
      return next
    }
    case 'resetAllOverrides': {
      next.override = null
      for (const [botKey, entry] of Object.entries(next.bots)) {
        delete entry.override
        if (entry.chats) {
          for (const [chatId, chatEntry] of Object.entries(entry.chats)) {
            delete chatEntry.override
            if (!chatEntryHasFields(chatEntry)) delete entry.chats[chatId]
          }
          if (Object.keys(entry.chats).length === 0) delete entry.chats
        }
        if (!botEntryHasFields(entry)) delete next.bots[botKey]
      }
      return next
    }
    case 'savePreset': {
      const name = action.name.trim()
      if (!name || name.length > 32 || FORBIDDEN_CONFIG_KEYS.has(name)) {
        throw new Error('预设名称长度需在 1–32 字符内。')
      }
      next.presets[name] = sanitizeSpec(action.spec)
      return next
    }
    case 'deletePreset': {
      const name = action.name.trim()
      if (isSafeConfigKey(name)) delete next.presets[name]
      return next
    }
    case 'wireBotSoul':
    case 'wireAllBotSouls':
    case 'unwireBotSoul': {
      return next
    }
  }
}
