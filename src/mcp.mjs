// Zero-dependency MCP stdio server + unified `worker-model` CLI (Node >= 18 ESM).
// Synced automatically to ~/.orca/worker-model/mcp.mjs when the Orca plugin activates.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

export const MCP_VERSION = '1.3.0'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const FALLBACK_DEFAULT_CONFIG = {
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

export function parseWorktreePolicy(raw) {
  return raw === 'auto' || raw === 'new-child' || raw === 'new-top-level' ? raw : null
}

export function formatWorktreeFlag(policy) {
  return policy === 'new-child' || policy === 'new-top-level' ? `--worktree ${policy}` : null
}

export function parseSetupPolicy(raw) {
  return raw === 'inherit' || raw === 'run' || raw === 'skip' ? raw : null
}

export function formatKeepOpenFlag(keepOpen) {
  return keepOpen === true ? '--keep-open' : null
}

export function formatSetupFlag(setup) {
  return setup === 'run' || setup === 'skip' ? `--setup ${setup}` : null
}

function isSafeConfigKey(raw) {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || raw !== trimmed) return false
  if (FORBIDDEN_KEYS.has(trimmed)) return false
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false
  return true
}

function assertSafeChatId(raw) {
  if (typeof raw !== 'string') throw new Error('Invalid chat id.')
  const trimmed = raw.trim()
  if (
    !trimmed ||
    raw !== trimmed ||
    /\s/.test(raw) ||
    /[\u0000-\u001f\u007f]/.test(raw) ||
    FORBIDDEN_KEYS.has(trimmed) ||
    trimmed.startsWith('$') ||
    trimmed.includes('${')
  ) {
    throw new Error(`Invalid chat id [${String(raw)}].`)
  }
  return trimmed
}

function getSafeBotEntry(cfg, botId) {
  if (!botId || !isSafeConfigKey(botId) || !cfg?.bots || !Object.hasOwn(cfg.bots, botId)) return null
  const entry = cfg.bots[botId]
  return entry && typeof entry === 'object' ? entry : null
}

function getSafeChatEntry(cfg, botId, chatId) {
  const botCfg = getSafeBotEntry(cfg, botId)
  if (!botCfg?.chats || !chatId || !isSafeConfigKey(chatId) || !Object.hasOwn(botCfg.chats, chatId)) return null
  const entry = botCfg.chats[chatId]
  return entry && typeof entry === 'object' ? entry : null
}

export function resolveWorktree(cfg, botId = null, chatId = null) {
  const chatPolicy = parseWorktreePolicy(getSafeChatEntry(cfg, botId, chatId)?.worktree)
  if (chatPolicy) return { policy: chatPolicy, source: 'chat' }
  const botPolicy = parseWorktreePolicy(getSafeBotEntry(cfg, botId)?.worktree)
  if (botPolicy) return { policy: botPolicy, source: 'bot' }
  return { policy: parseWorktreePolicy(cfg?.worktree) ?? 'auto', source: 'global' }
}

export function resolveKeepOpen(cfg, botId = null, chatId = null) {
  const chatVal = getSafeChatEntry(cfg, botId, chatId)?.keepOpen
  if (typeof chatVal === 'boolean') return { value: chatVal, source: 'chat' }
  const botVal = getSafeBotEntry(cfg, botId)?.keepOpen
  if (typeof botVal === 'boolean') return { value: botVal, source: 'bot' }
  return { value: cfg?.keepOpen === true, source: 'global' }
}

export function resolveSetup(cfg, botId = null, chatId = null) {
  const chatPolicy = parseSetupPolicy(getSafeChatEntry(cfg, botId, chatId)?.setup)
  if (chatPolicy) return { policy: chatPolicy, source: 'chat' }
  const botPolicy = parseSetupPolicy(getSafeBotEntry(cfg, botId)?.setup)
  if (botPolicy) return { policy: botPolicy, source: 'bot' }
  return { policy: parseSetupPolicy(cfg?.setup) ?? 'inherit', source: 'global' }
}

export function resolveFallbackSource(cfg, botId = null, chatId = null) {
  const chatFb = getSafeChatEntry(cfg, botId, chatId)?.fallback
  if (chatFb && chatFb.agent) return { spec: chatFb, source: 'chat' }
  const botFb = getSafeBotEntry(cfg, botId)?.fallback
  if (botFb && botFb.agent) return { spec: botFb, source: 'bot' }
  return { spec: cfg.fallback, source: 'global' }
}

function scopeHasFields(entry) {
  return Boolean(
    entry &&
      typeof entry === 'object' &&
      (entry.default ||
        entry.override ||
        entry.fallback ||
        entry.worktree ||
        typeof entry.keepOpen === 'boolean' ||
        entry.setup)
  )
}

function chatEntryHasFields(entry) {
  return scopeHasFields(entry)
}

function botEntryHasFields(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (scopeHasFields(entry)) return true
  return Boolean(entry.chats && typeof entry.chats === 'object' && Object.keys(entry.chats).length > 0)
}

function chatHasEffectiveRules(entry, today = todayIso()) {
  if (!entry || typeof entry !== 'object') return false
  return Boolean(
    (entry.default && entry.default.agent) ||
      isOverrideActive(entry.override, today) ||
      (entry.fallback && entry.fallback.agent) ||
      parseWorktreePolicy(entry.worktree) ||
      typeof entry.keepOpen === 'boolean' ||
      parseSetupPolicy(entry.setup)
  )
}

function countConfiguredChatRules(cfg, botId) {
  const botCfg = getSafeBotEntry(cfg, botId)
  if (!botCfg?.chats || typeof botCfg.chats !== 'object') return 0
  let count = 0
  for (const [cid, entry] of Object.entries(botCfg.chats)) {
    if (!isSafeConfigKey(cid) || /\s/.test(cid) || cid.startsWith('$') || cid.includes('${')) continue
    if (chatEntryHasFields(entry)) count += 1
  }
  return count
}

function countEffectiveChatRules(cfg, botId, today = todayIso()) {
  const botCfg = getSafeBotEntry(cfg, botId)
  if (!botCfg?.chats || typeof botCfg.chats !== 'object') return 0
  let count = 0
  for (const [cid, entry] of Object.entries(botCfg.chats)) {
    if (!isSafeConfigKey(cid) || /\s/.test(cid) || cid.startsWith('$') || cid.includes('${')) continue
    if (chatHasEffectiveRules(entry, today)) count += 1
  }
  return count
}

export function getOrcaHome() {
  return process.env.ORCA_HOME?.trim() || join(homedir(), '.orca')
}

export function getConfigPath() {
  return process.env.ORCA_WORKER_MODEL_CONFIG?.trim() || join(getOrcaHome(), 'worker-model.json')
}

export function todayIso(now = new Date()) {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function isIsoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())
}

function sanitizeSpec(raw) {
  const obj = typeof raw === 'object' && raw !== null ? raw : {}
  const agent = typeof obj.agent === 'string' ? obj.agent.trim() : ''
  if (!agent) throw new Error('Missing valid agent identifier.')
  const spec = { agent }
  const model = typeof obj.model === 'string' ? obj.model.trim() : ''
  const effort = typeof obj.effort === 'string' ? obj.effort.trim() : ''
  if (model) {
    spec.model = model
    if (effort) spec.effort = effort
  }
  return spec
}

function sanitizeOverride(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.agent !== 'string' || !raw.agent.trim()) return null
  const out = { ...sanitizeSpec(raw) }
  if (isIsoDate(raw.expires)) out.expires = raw.expires.trim()
  else if (raw.expires === null) out.expires = null
  if (typeof raw.note === 'string' && raw.note.trim()) out.note = raw.note.trim().slice(0, 120)
  return out
}

function normalizeScopeFields(entry) {
  const normalized = {}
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

export function normalizeConfig(raw, seed = structuredClone(FALLBACK_DEFAULT_CONFIG)) {
  if (!raw || typeof raw !== 'object') return structuredClone(seed)
  const out = {
    version: typeof raw.version === 'number' ? raw.version : 1,
    default: safeSpec(raw.default, seed.default),
    fallback: safeSpec(raw.fallback, seed.fallback),
    override: sanitizeOverride(raw.override),
    worktree: parseWorktreePolicy(raw.worktree) ?? seed.worktree ?? 'auto',
    keepOpen: typeof raw.keepOpen === 'boolean' ? raw.keepOpen : (seed.keepOpen ?? false),
    setup: parseSetupPolicy(raw.setup) ?? seed.setup ?? 'inherit',
    bots: {},
    presets: {}
  }

  if (raw.bots && typeof raw.bots === 'object') {
    for (const [key, val] of Object.entries(raw.bots)) {
      const botKey = key.trim()
      if (!isSafeConfigKey(botKey) || !val || typeof val !== 'object') continue
      const normalized = normalizeScopeFields(val)

      if (val.chats && typeof val.chats === 'object') {
        const chats = {}
        for (const [rawChatId, chatVal] of Object.entries(val.chats)) {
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
          const normalizedChat = normalizeScopeFields(chatVal)
          if (!chatEntryHasFields(normalizedChat)) continue
          if (typeof chatVal.title === 'string' && chatVal.title.trim()) {
            normalizedChat.title = chatVal.title.trim().slice(0, 160)
          }
          if (typeof chatVal.updatedAt === 'string' && chatVal.updatedAt.trim()) {
            normalizedChat.updatedAt = chatVal.updatedAt.trim().slice(0, 40)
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

  if (raw.presets && typeof raw.presets === 'object') {
    for (const [name, val] of Object.entries(raw.presets)) {
      const presetName = name.trim()
      if (!isSafeConfigKey(presetName) || !val || typeof val !== 'object') continue
      try {
        out.presets[presetName] = sanitizeSpec(val)
      } catch {
        // ignore malformed preset
      }
    }
  } else {
    out.presets = { ...(seed.presets || {}) }
  }

  return out
}

export function loadConfig(configPath = getConfigPath()) {
  if (!existsSync(configPath)) return structuredClone(FALLBACK_DEFAULT_CONFIG)
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
    return normalizeConfig(parsed, structuredClone(FALLBACK_DEFAULT_CONFIG))
  } catch {
    return structuredClone(FALLBACK_DEFAULT_CONFIG)
  }
}

function safeSpec(raw, fallback) {
  try {
    return sanitizeSpec(raw)
  } catch {
    return { ...fallback }
  }
}

export function saveConfig(config, configPath = getConfigPath()) {
  mkdirSync(dirname(configPath), { recursive: true })
  const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  renameSync(tmpPath, configPath)
}

export function isOverrideActive(override, today = todayIso()) {
  if (!override || typeof override !== 'object' || !override.agent) return false
  if (!override.expires) return true
  return today <= String(override.expires)
}

function shellQuote(arg) {
  if (/^[A-Za-z0-9_./:@+=,-]+$/.test(arg)) return arg
  return `'${arg.replace(/'/g, "'\\''")}'`
}

export function formatFlags(spec) {
  const clean = sanitizeSpec(spec)
  const parts = ['--agent', clean.agent]
  if (clean.model) {
    parts.push('--model', clean.model)
    if (clean.effort) parts.push('--effort', clean.effort)
  }
  return parts.map(shellQuote).join(' ')
}

function formatSpecLabel(spec) {
  if (!spec || !spec.agent) return '-'
  let text = spec.agent
  if (spec.model) text += ` / ${spec.model}`
  if (spec.effort) text += ` (${spec.effort})`
  if (spec.expires) text += ` [until ${spec.expires}]`
  return text
}

function detectBotFromCwd() {
  try {
    const botsRoot = resolve(join(getOrcaHome(), 'bots'))
    const rel = relative(botsRoot, resolve(process.cwd()))
    if (!rel || rel.startsWith('..')) return null
    const first = rel.split(/[/\\]/)[0]
    return first || null
  } catch {
    return null
  }
}

export function discoverLocalBots() {
  const botsRoot = join(getOrcaHome(), 'bots')
  if (!existsSync(botsRoot)) return []
  const list = []
  for (const entry of readdirSync(botsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const metaPath = join(botsRoot, entry.name, 'bot.json')
    if (!existsSync(metaPath)) continue
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
      list.push({
        id: entry.name,
        name: typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : entry.name,
        botAgent: typeof meta.agent === 'string' ? meta.agent : ''
      })
    } catch {
      list.push({ id: entry.name, name: entry.name, botAgent: '' })
    }
  }
  return list
}

function isSafeBotSegment(raw) {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw !== '.' &&
    raw !== '..' &&
    !raw.includes('/') &&
    !raw.includes('\\') &&
    !/[\u0000-\u001f]/.test(raw) &&
    !/^[A-Za-z]:/.test(raw)
  )
}

export function resolveBotId(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return detectBotFromCwd()
  if (FORBIDDEN_KEYS.has(trimmed)) throw new Error(`Invalid bot key [${trimmed}].`)
  const botsRoot = join(getOrcaHome(), 'bots')
  if (isSafeBotSegment(trimmed) && existsSync(join(botsRoot, trimmed))) return trimmed
  const matches = discoverLocalBots().filter((b) => b.name === trimmed || b.id === trimmed)
  if (matches.length === 1) return matches[0].id
  if (!isSafeConfigKey(trimmed)) throw new Error(`Invalid bot key [${String(raw)}].`)
  return trimmed
}

function isKnownBot(cfg, botId) {
  if (!botId || !isSafeConfigKey(botId)) return false
  const botsRoot = join(getOrcaHome(), 'bots')
  if (isSafeBotSegment(botId) && existsSync(join(botsRoot, botId))) return true
  if (discoverLocalBots().some((b) => b.id === botId)) return true
  if (getSafeBotEntry(cfg, botId)) return true
  return false
}

export function resolveChatContext(rawChatArg, opts = {}) {
  const requireForCurrent = opts.requireForCurrent === true
  const rejectEmpty = opts.rejectEmpty === true
  if (rawChatArg !== undefined && rawChatArg !== null) {
    if (typeof rawChatArg !== 'string') throw new Error('Invalid chat id.')
    if (rawChatArg === '') {
      if (rejectEmpty) {
        throw new Error('chat cannot be empty; omit `chat` to target bot/global, or pass a chat ID or "current".')
      }
    } else if (rawChatArg === 'current') {
      const envChat = process.env.ORCA_AGENT_SESSION_ID?.trim() || ''
      if (!envChat) {
        if (requireForCurrent) {
          throw new Error(
            'chat="current" requires ORCA_AGENT_SESSION_ID in the process environment; pass an explicit chatId or run via CLI ($(worker-model ... --current-chat)).'
          )
        }
        return { chatId: null, chatSource: 'none', explicitChat: true }
      }
      return { chatId: assertSafeChatId(envChat), chatSource: 'env', explicitChat: true }
    } else {
      return { chatId: assertSafeChatId(rawChatArg), chatSource: 'arg', explicitChat: true }
    }
  }
  const envRaw = process.env.ORCA_AGENT_SESSION_ID
  if (typeof envRaw === 'string' && envRaw.trim()) {
    return { chatId: assertSafeChatId(envRaw.trim()), chatSource: 'env', explicitChat: false }
  }
  return { chatId: null, chatSource: 'none', explicitChat: false }
}

function buildChatContextMissingWarning(botId, effectiveChatCount) {
  const cliCmd = `$(worker-model flags --bot ${shellQuote(botId)} --with-dispatch)`
  return (
    `WARNING: Bot "${botId}" has ${effectiveChatCount} active chat-specific rule(s), but no chat ID was provided and ORCA_AGENT_SESSION_ID is absent in the MCP environment (expected under Codex or shared MCP servers). ` +
    `startFlags/reuseFlags/flags are null to prevent silent fallback. Run CLI \`${cliCmd}\` in the chat shell, or pass \`chat: "current"\` (when MCP inherits ORCA_AGENT_SESSION_ID) or the expanded actual chat ID. ` +
    `警告：Bot "${botId}" 存在 ${effectiveChatCount} 条生效中的聊天独立规则，但未传 chat 且当前 MCP 环境缺少 ORCA_AGENT_SESSION_ID（Codex 或共享 MCP 进程常见）。已置空 startFlags/reuseFlags/flags 以防静默回落；请改用 CLI \`${cliCmd}\`，或显式传入展开后的真实 chat ID（仅当 MCP 进程继承环境变量时可传 \`chat: "current"\`）。`
  )
}

export function resolveEffective(cfg, botId = null, fallback = false, today = todayIso(), chatId = null, explicit = null) {
  const botCfg = getSafeBotEntry(cfg, botId) || {}
  const chatCfg = getSafeChatEntry(cfg, botId, chatId) || {}

  if (fallback) {
    if (chatId && chatCfg.fallback && chatCfg.fallback.agent) {
      return { spec: chatCfg.fallback, source: 'chat.fallback' }
    }
    if (botId && botCfg.fallback && botCfg.fallback.agent) {
      return { spec: botCfg.fallback, source: 'bot.fallback' }
    }
    return { spec: cfg.fallback, source: 'global.fallback' }
  }

  if (explicit && explicit.agent) {
    return { spec: sanitizeSpec(explicit), source: 'explicit' }
  }
  if (botId && chatId && isOverrideActive(chatCfg.override, today)) {
    return { spec: chatCfg.override, source: 'chat.override' }
  }
  if (botId && isOverrideActive(botCfg.override, today)) {
    return { spec: botCfg.override, source: 'bot.override' }
  }
  if (isOverrideActive(cfg.override, today)) {
    return { spec: cfg.override, source: 'global.override' }
  }
  if (botId && chatId && chatCfg.default && chatCfg.default.agent) {
    return { spec: chatCfg.default, source: 'chat.default' }
  }
  if (botId && botCfg.default && botCfg.default.agent) {
    return { spec: botCfg.default, source: 'bot.default' }
  }
  return { spec: cfg.default, source: 'global.default' }
}

// ───────────────────────── MCP Tools ─────────────────────────

const MCP_TOOLS = [
  {
    name: 'resolve_worker_model',
    description:
      'Resolve the active sub-worker model (--agent / --model / --effort) and dispatch policies (--worktree, --keep-open, --setup) from Orca Worker Model Console (7-level precedence including per-chat rules). Call before `orca orchestration worker-start` instead of hardcoding flags. Auto-detects the current chat via ORCA_AGENT_SESSION_ID when `chat` is omitted; if `chatContextMissing: true` (and `requiresChat: true`) is returned, `startFlags`/`reuseFlags`/`flags` are null (with `chatlessStartFlags`/`chatlessReuseFlags` provided only as explicit chatless context) — switch to CLI `$(worker-model flags --bot <key> --with-dispatch)` or pass an expanded actual chat ID (never pass unexpanded "$ORCA_AGENT_SESSION_ID" in JSON). Use `startFlags` when creating a new worktree, or `reuseFlags` alongside `--worktree id:<existing>` when reusing an existing workspace. Always start every new task on the primary model (never pre-emptively pass or carry over fallback=true across tasks after past transient errors such as 503); pass fallback=true ONLY as a single retry for the current task after it actually fails due to primary-engine quota exhaustion or sustained unavailability.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: {
          type: 'string',
          description: 'Optional bot directory key or display name (auto-detected from cwd when omitted).'
        },
        chat: {
          type: 'string',
          description: 'Optional expanded chat ID (never an unexpanded "$VAR" literal); auto-detected from ORCA_AGENT_SESSION_ID when omitted.'
        },
        fallback: {
          type: 'boolean',
          description:
            'Default false. Every new task must start on the primary model; set true ONLY as a single-task retry for the current failed task after primary-engine quota exhaustion or sustained unavailability — never pre-emptively or carried over across tasks after past transient errors (e.g. 503).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_worker_model_status',
    description:
      'Inspect the current Worker Model configuration: active global model, default, fallback, overrides, presets, per-bot resolved models, and per-chat rules.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: {
          type: 'string',
          description: 'Optional bot directory key or display name to inspect chat context for.'
        },
        chat: {
          type: 'string',
          description: 'Optional chat ID (auto-detected from ORCA_AGENT_SESSION_ID when omitted).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'set_worker_model',
    description:
      'Update the global, per-bot, or per-chat sub-worker model and/or dispatch policies in ~/.orca/worker-model.json (immediately reflected in Orca panel and status bar). Use scope="today" for today-only override, "date" with expires="YYYY-MM-DD" for scheduled override, "locked" for an indefinite override until cleared, or "default" to change the baseline default. Pass `chat` (a chat ID or "current" for ORCA_AGENT_SESSION_ID) together with `bot` to scope changes to a single chat. You may pass `worktree`, `keepOpen`, or `setup` alone to update only dispatch policies.',
    inputSchema: {
      type: 'object',
      properties: {
        preset: { type: 'string', description: 'Optional preset alias defined in worker-model.json.' },
        agent: { type: 'string', description: 'Agent id (e.g. antigravity, claude, codex). Required when updating model without preset.' },
        model: { type: 'string', description: 'Optional model id.' },
        effort: { type: 'string', description: 'Optional reasoning effort (e.g. low, medium, high, max).' },
        scope: {
          type: 'string',
          enum: ['today', 'date', 'locked', 'default'],
          description: 'Switch scope. Defaults to "today".'
        },
        expires: { type: 'string', description: 'Expiry date YYYY-MM-DD (inclusive) when scope="date".' },
        bot: { type: 'string', description: 'Optional bot key or display name; omit to target all bots.' },
        chat: {
          type: 'string',
          description: 'Optional chat ID, or "current" to target ORCA_AGENT_SESSION_ID. Requires a target `bot`.'
        },
        note: { type: 'string', description: 'Optional short note explaining the override.' },
        keepOverride: {
          type: 'boolean',
          description: 'When scope="default" globally, keep any active global override instead of clearing it.'
        },
        worktree: {
          type: 'string',
          enum: ['auto', 'new-child', 'new-top-level', 'inherit'],
          description:
            'Optional new-worktree placement policy: "auto" (bot decides), "new-child" (under triggering Bot), "new-top-level" (under repo root), or "inherit" (clear current-level override when `bot`/`chat` is given).'
        },
        keepOpen: {
          type: ['boolean', 'string'],
          description:
            'Optional --keep-open policy: true (keep worker open after finish), false (auto-release), or "inherit" (clear current-level override when `bot`/`chat` is given).'
        },
        setup: {
          type: 'string',
          enum: ['inherit', 'run', 'skip', 'follow'],
          description:
            'Optional --setup hook policy for new worktrees: "inherit" (repo default), "run", "skip", or "follow" (clear current-level override when `bot`/`chat` is given).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'clear_worker_model_override',
    description:
      'Clear active global override, a specific bot or chat override (optionally its default), or all overrides across global, bots, and chats.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string', description: 'Optional bot key or display name to clear.' },
        chat: {
          type: 'string',
          description: 'Optional chat ID, or "current" to clear the current ORCA_AGENT_SESSION_ID chat for the target bot.'
        },
        clearDefault: { type: 'boolean', description: 'Also clear the bot-specific or chat-specific default.' },
        all: { type: 'boolean', description: 'Clear global override and all per-bot and per-chat overrides.' }
      },
      additionalProperties: false
    }
  }
]

function summarizeBotChats(cfg, botId, today) {
  const botCfg = getSafeBotEntry(cfg, botId)
  if (!botCfg?.chats || typeof botCfg.chats !== 'object') return []
  const list = []
  for (const [chatId, chatEntry] of Object.entries(botCfg.chats)) {
    if (!isSafeConfigKey(chatId) || /\s/.test(chatId) || !chatEntry || typeof chatEntry !== 'object') continue
    if (!chatEntryHasFields(chatEntry)) continue
    const resolved = resolveEffective(cfg, botId, false, today, chatId)
    const fb = resolveFallbackSource(cfg, botId, chatId)
    const wt = resolveWorktree(cfg, botId, chatId)
    const ko = resolveKeepOpen(cfg, botId, chatId)
    const st = resolveSetup(cfg, botId, chatId)
    list.push({
      chatId,
      title: typeof chatEntry.title === 'string' ? chatEntry.title : null,
      effective: resolved.spec,
      source: resolved.source,
      flags: formatFlags(resolved.spec),
      fallback: fb.spec,
      fallbackSource: fb.source,
      worktree: wt.policy,
      worktreeSource: wt.source,
      keepOpen: ko.value,
      keepOpenSource: ko.source,
      setup: st.policy,
      setupSource: st.source
    })
  }
  return list
}

function mutateChatConfigEntry(cfg, botId, chatId, mutator) {
  if (!cfg.bots || typeof cfg.bots !== 'object') cfg.bots = {}
  const botEntry = getSafeBotEntry(cfg, botId) ? { ...cfg.bots[botId] } : {}
  const chats = botEntry.chats && typeof botEntry.chats === 'object' ? { ...botEntry.chats } : {}
  const chatEntry = getSafeChatEntry(cfg, botId, chatId) ? { ...chats[chatId] } : {}

  mutator(chatEntry)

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
    cfg.bots[botId] = botEntry
  } else {
    delete cfg.bots[botId]
  }
}

function executeMcpTool(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
  const configPath = getConfigPath()
  const today = todayIso()

  if (name === 'resolve_worker_model') {
    const cfg = loadConfig(configPath)
    const explicitBotArg = typeof args.bot === 'string' && Boolean(args.bot.trim())
    const botId = resolveBotId(args.bot)
    const { chatId, chatSource, explicitChat } = resolveChatContext(args.chat, { rejectEmpty: true })
    if (explicitChat) {
      if (!botId) {
        throw new Error('Explicit `chat` requires a target `bot` (pass `bot` or run inside a bot directory).')
      }
      if (explicitBotArg && !isKnownBot(cfg, botId)) {
        throw new Error(`Unknown bot "${args.bot}". Pass a valid bot key or display name.`)
      }
    }

    const fallback = args.fallback === true
    const effectiveChatRuleCount = botId ? countEffectiveChatRules(cfg, botId, today) : 0
    const configuredChatCount = botId ? countConfiguredChatRules(cfg, botId) : 0
    const chatContextMissing = Boolean(botId && !chatId && effectiveChatRuleCount > 0)
    const warning = chatContextMissing ? buildChatContextMissingWarning(botId, effectiveChatRuleCount) : null

    const { spec, source } = resolveEffective(cfg, botId, fallback, today, chatId)
    const fb = resolveEffective(cfg, botId, true, today, chatId)
    const fbScope = resolveFallbackSource(cfg, botId, chatId)
    const wt = resolveWorktree(cfg, botId, chatId)
    const ko = resolveKeepOpen(cfg, botId, chatId)
    const st = resolveSetup(cfg, botId, chatId)
    const rawFlags = formatFlags(spec)
    const worktreeFlag = formatWorktreeFlag(wt.policy)
    const keepOpenFlag = formatKeepOpenFlag(ko.value)
    const setupFlag = formatSetupFlag(st.policy)
    const dispatchFlags = [worktreeFlag, keepOpenFlag, setupFlag].filter(Boolean).join(' ')
    const rawStartFlags = [rawFlags, worktreeFlag, keepOpenFlag, setupFlag].filter(Boolean).join(' ')
    const rawReuseFlags = [rawFlags, keepOpenFlag].filter(Boolean).join(' ')
    return {
      bot: botId,
      chatId,
      chatSource,
      chatContextMissing,
      requiresChat: chatContextMissing,
      effectiveChatRuleCount,
      configuredChatCount,
      warning,
      ...(chatContextMissing && botId
        ? {
            recommendedCli: `$(worker-model flags --bot ${shellQuote(botId)} --with-dispatch)`,
            chatlessFlags: rawFlags,
            chatlessStartFlags: rawStartFlags,
            chatlessReuseFlags: rawReuseFlags
          }
        : {}),
      agent: spec.agent,
      model: spec.model ?? null,
      effort: spec.effort ?? null,
      flags: chatContextMissing ? null : rawFlags,
      worktree: wt.policy,
      worktreeSource: wt.source,
      worktreeFlag,
      keepOpen: ko.value,
      keepOpenSource: ko.source,
      keepOpenFlag,
      setup: st.policy,
      setupSource: st.source,
      setupFlag,
      dispatchFlags: chatContextMissing ? null : dispatchFlags,
      startFlags: chatContextMissing ? null : rawStartFlags,
      reuseFlags: chatContextMissing ? null : rawReuseFlags,
      source,
      expires: spec.expires ?? null,
      note: spec.note ?? null,
      usingFallback: fallback,
      fallbackPolicy: fallback
        ? 'Single-retry fallback active for the current failed task only. Start subsequent new tasks on the primary model (omit fallback=true).'
        : 'Primary model active. Never pre-emptively pass or carry over fallback=true across tasks after past transient errors (e.g. 503); use fallback=true only as a single retry if the current task fails from quota exhaustion or sustained unavailability.',
      fallback: {
        agent: fb.spec.agent,
        model: fb.spec.model ?? null,
        effort: fb.spec.effort ?? null,
        flags: formatFlags(fb.spec),
        source: fbScope.source
      }
    }
  }

  if (name === 'get_worker_model_status') {
    const cfg = loadConfig(configPath)
    const explicitBotArg = typeof args.bot === 'string' && Boolean(args.bot.trim())
    const botId = resolveBotId(args.bot)
    const { chatId, chatSource, explicitChat } = resolveChatContext(args.chat, { rejectEmpty: true })
    if (explicitChat) {
      if (!botId) {
        throw new Error('Explicit `chat` requires a target `bot` (pass `bot` or run inside a bot directory).')
      }
      if (explicitBotArg && !isKnownBot(cfg, botId)) {
        throw new Error(`Unknown bot "${args.bot}". Pass a valid bot key or display name.`)
      }
    }
    const effectiveChatRuleCount = botId ? countEffectiveChatRules(cfg, botId, today) : 0
    const configuredChatCount = botId ? countConfiguredChatRules(cfg, botId) : 0
    const chatContextMissing = Boolean(botId && !chatId && effectiveChatRuleCount > 0)
    const warning = chatContextMissing ? buildChatContextMissingWarning(botId, effectiveChatRuleCount) : null

    const global = resolveEffective(cfg, null, false, today)
    const globalWt = resolveWorktree(cfg, null)
    const globalKo = resolveKeepOpen(cfg, null)
    const globalSt = resolveSetup(cfg, null)
    const discovered = discoverLocalBots()
    const knownIds = new Set(discovered.map((b) => b.id))
    const allBots = [...discovered]
    for (const cfgBotId of Object.keys(cfg.bots || {})) {
      if (!isSafeConfigKey(cfgBotId) || knownIds.has(cfgBotId)) continue
      allBots.push({ id: cfgBotId, name: cfgBotId, botAgent: '' })
    }

    const bots = allBots.map((b) => {
      const targetChat = (!botId || botId === b.id) ? chatId : null
      const resolved = resolveEffective(cfg, b.id, false, today, targetChat)
      const wt = resolveWorktree(cfg, b.id, targetChat)
      const ko = resolveKeepOpen(cfg, b.id, targetChat)
      const st = resolveSetup(cfg, b.id, targetChat)
      const chats = summarizeBotChats(cfg, b.id, today)
      const effCount = countEffectiveChatRules(cfg, b.id, today)
      return {
        id: b.id,
        name: b.name,
        botAgent: b.botAgent,
        effective: resolved.spec,
        source: resolved.source,
        flags: formatFlags(resolved.spec),
        worktree: wt.policy,
        worktreeSource: wt.source,
        worktreeFlag: formatWorktreeFlag(wt.policy),
        keepOpen: ko.value,
        keepOpenSource: ko.source,
        keepOpenFlag: formatKeepOpenFlag(ko.value),
        setup: st.policy,
        setupSource: st.source,
        setupFlag: formatSetupFlag(st.policy),
        configuredChatCount: chats.length,
        effectiveChatRuleCount: effCount,
        chatRuleCount: chats.length,
        chats
      }
    })
    return {
      configPath,
      today,
      bot: botId,
      chatId,
      chatSource,
      chatContextMissing,
      requiresChat: chatContextMissing,
      effectiveChatRuleCount,
      configuredChatCount,
      warning,
      global: {
        effective: global.spec,
        source: global.source,
        flags: formatFlags(global.spec),
        worktree: globalWt.policy,
        worktreeFlag: formatWorktreeFlag(globalWt.policy),
        keepOpen: globalKo.value,
        keepOpenFlag: formatKeepOpenFlag(globalKo.value),
        setup: globalSt.policy,
        setupFlag: formatSetupFlag(globalSt.policy),
        default: cfg.default,
        override: cfg.override,
        overrideActive: isOverrideActive(cfg.override, today),
        fallback: cfg.fallback
      },
      bots,
      presets: cfg.presets
    }
  }

  if (name === 'set_worker_model') {
    const cfg = loadConfig(configPath)
    const botId = typeof args.bot === 'string' && args.bot.trim() ? resolveBotId(args.bot) : detectBotFromCwd()
    const explicitBotArg = typeof args.bot === 'string' && Boolean(args.bot.trim())
    const targetBotId = explicitBotArg ? botId : null

    const hasChatKey = Object.hasOwn(args, 'chat') && args.chat !== undefined && args.chat !== null
    let chatId = null
    let chatSource = 'none'
    if (hasChatKey) {
      const chatCtx = resolveChatContext(args.chat, { requireForCurrent: true, rejectEmpty: true })
      const resolvedBot = explicitBotArg ? botId : detectBotFromCwd()
      if (!resolvedBot) {
        throw new Error('`chat` requires a target `bot` (pass `bot` or run inside a bot directory).')
      }
      chatId = chatCtx.chatId
      chatSource = chatCtx.chatSource
    }
    const effectiveBotId = chatId ? (explicitBotArg ? botId : detectBotFromCwd()) : targetBotId

    const hasPresetArg = typeof args.preset === 'string' && Boolean(args.preset.trim())
    const hasAgentArg = typeof args.agent === 'string' && Boolean(args.agent.trim())
    const hasModelOrEffortArg =
      (typeof args.model === 'string' && Boolean(args.model.trim())) ||
      (typeof args.effort === 'string' && Boolean(args.effort.trim()))
    if (hasModelOrEffortArg && !hasAgentArg && !hasPresetArg) {
      throw new Error('Providing `model` or `effort` requires `agent` (or `preset`).')
    }
    const hasModelUpdate = hasPresetArg || hasAgentArg
    const hasWorktreeUpdate = typeof args.worktree === 'string' && Boolean(args.worktree.trim())
    const hasKeepOpenUpdate = typeof args.keepOpen === 'boolean' || (typeof args.keepOpen === 'string' && Boolean(args.keepOpen.trim()))
    const hasSetupUpdate = typeof args.setup === 'string' && Boolean(args.setup.trim())
    if (!hasModelUpdate && !hasWorktreeUpdate && !hasKeepOpenUpdate && !hasSetupUpdate) {
      throw new Error('Provide preset/agent to update model or worktree/keepOpen/setup to update dispatch policy.')
    }

    if (hasWorktreeUpdate) {
      const rawWt = args.worktree.trim()
      if (rawWt === 'inherit') {
        if (!effectiveBotId) throw new Error('worktree="inherit" requires a bot or chat target.')
        if (chatId) {
          mutateChatConfigEntry(cfg, effectiveBotId, chatId, (entry) => {
            delete entry.worktree
          })
        } else {
          const entry = getSafeBotEntry(cfg, effectiveBotId)
          if (entry) {
            delete entry.worktree
            if (!botEntryHasFields(entry)) delete cfg.bots[effectiveBotId]
          }
        }
      } else {
        const policy = parseWorktreePolicy(rawWt)
        if (!policy) throw new Error(`Unsupported worktree policy "${rawWt}". Expected auto, new-child, new-top-level, or inherit.`)
        if (chatId) {
          mutateChatConfigEntry(cfg, effectiveBotId, chatId, (entry) => {
            entry.worktree = policy
          })
        } else if (effectiveBotId) {
          cfg.bots[effectiveBotId] = { ...(getSafeBotEntry(cfg, effectiveBotId) || {}), worktree: policy }
        } else {
          cfg.worktree = policy
        }
      }
    }

    if (hasKeepOpenUpdate) {
      if (args.keepOpen === 'inherit') {
        if (!effectiveBotId) throw new Error('keepOpen="inherit" requires a bot or chat target.')
        if (chatId) {
          mutateChatConfigEntry(cfg, effectiveBotId, chatId, (entry) => {
            delete entry.keepOpen
          })
        } else {
          const entry = getSafeBotEntry(cfg, effectiveBotId)
          if (entry) {
            delete entry.keepOpen
            if (!botEntryHasFields(entry)) delete cfg.bots[effectiveBotId]
          }
        }
      } else if (typeof args.keepOpen === 'boolean') {
        if (chatId) {
          mutateChatConfigEntry(cfg, effectiveBotId, chatId, (entry) => {
            entry.keepOpen = args.keepOpen
          })
        } else if (effectiveBotId) {
          cfg.bots[effectiveBotId] = { ...(getSafeBotEntry(cfg, effectiveBotId) || {}), keepOpen: args.keepOpen }
        } else {
          cfg.keepOpen = args.keepOpen
        }
      } else {
        throw new Error('keepOpen must be boolean true/false or "inherit".')
      }
    }

    if (hasSetupUpdate) {
      const rawSt = args.setup.trim()
      if (rawSt === 'follow') {
        if (!effectiveBotId) throw new Error('setup="follow" requires a bot or chat target.')
        if (chatId) {
          mutateChatConfigEntry(cfg, effectiveBotId, chatId, (entry) => {
            delete entry.setup
          })
        } else {
          const entry = getSafeBotEntry(cfg, effectiveBotId)
          if (entry) {
            delete entry.setup
            if (!botEntryHasFields(entry)) delete cfg.bots[effectiveBotId]
          }
        }
      } else {
        const policy = parseSetupPolicy(rawSt)
        if (!policy) throw new Error(`Unsupported setup policy "${rawSt}". Expected inherit, run, skip, or follow.`)
        if (chatId) {
          mutateChatConfigEntry(cfg, effectiveBotId, chatId, (entry) => {
            entry.setup = policy
          })
        } else if (effectiveBotId) {
          cfg.bots[effectiveBotId] = { ...(getSafeBotEntry(cfg, effectiveBotId) || {}), setup: policy }
        } else {
          cfg.setup = policy
        }
      }
    }

    let scope = typeof args.scope === 'string' ? args.scope : 'today'
    if (hasModelUpdate) {
      let spec
      if (typeof args.preset === 'string' && args.preset.trim()) {
        const hit = cfg.presets?.[args.preset.trim()]
        if (!hit) throw new Error(`Unknown preset "${args.preset.trim()}". Available: ${Object.keys(cfg.presets || {}).join(', ') || '(none)'}`)
        spec = sanitizeSpec(hit)
      } else {
        spec = sanitizeSpec({ agent: args.agent, model: args.model, effort: args.effort })
      }

      if (scope === 'default') {
        if (chatId) {
          mutateChatConfigEntry(cfg, effectiveBotId, chatId, (entry) => {
            entry.default = spec
          })
        } else if (effectiveBotId) {
          cfg.bots[effectiveBotId] = { ...(getSafeBotEntry(cfg, effectiveBotId) || {}), default: spec }
        } else {
          cfg.default = spec
          if (args.keepOverride !== true) cfg.override = null
        }
      } else {
        const override = { ...spec }
        if (scope === 'today') {
          override.expires = today
        } else if (scope === 'date') {
          if (!isIsoDate(args.expires)) throw new Error('expires must be YYYY-MM-DD when scope="date".')
          override.expires = args.expires.trim()
        } else if (scope === 'locked') {
          override.expires = null
        } else {
          throw new Error(`Unsupported scope "${scope}". Expected today, date, locked, or default.`)
        }
        if (typeof args.note === 'string' && args.note.trim()) override.note = args.note.trim().slice(0, 120)

        if (chatId) {
          mutateChatConfigEntry(cfg, effectiveBotId, chatId, (entry) => {
            entry.override = override
          })
        } else if (effectiveBotId) {
          cfg.bots[effectiveBotId] = { ...(getSafeBotEntry(cfg, effectiveBotId) || {}), override }
        } else {
          cfg.override = override
        }
      }
    } else {
      scope = 'dispatch'
    }

    saveConfig(cfg, configPath)
    const resolved = resolveEffective(cfg, effectiveBotId, false, today, chatId)
    const wt = resolveWorktree(cfg, effectiveBotId, chatId)
    const ko = resolveKeepOpen(cfg, effectiveBotId, chatId)
    const st = resolveSetup(cfg, effectiveBotId, chatId)
    return {
      ok: true,
      scope,
      bot: effectiveBotId,
      chatId,
      chatSource,
      effective: resolved.spec,
      flags: formatFlags(resolved.spec),
      worktree: wt.policy,
      worktreeSource: wt.source,
      worktreeFlag: formatWorktreeFlag(wt.policy),
      keepOpen: ko.value,
      keepOpenSource: ko.source,
      keepOpenFlag: formatKeepOpenFlag(ko.value),
      setup: st.policy,
      setupSource: st.source,
      setupFlag: formatSetupFlag(st.policy),
      source: resolved.source
    }
  }

  if (name === 'clear_worker_model_override') {
    const cfg = loadConfig(configPath)
    const hasBotKey = Object.hasOwn(args, 'bot') && args.bot !== undefined && args.bot !== null
    const hasChatKey = Object.hasOwn(args, 'chat') && args.chat !== undefined && args.chat !== null
    if (args.all === true) {
      if (hasBotKey || hasChatKey || args.clearDefault === true) {
        throw new Error('Cannot combine `all: true` with `bot`, `chat`, or `clearDefault`.')
      }
      cfg.override = null
      for (const [key, entry] of Object.entries(cfg.bots || {})) {
        if (!isSafeConfigKey(key) || !entry || typeof entry !== 'object') continue
        delete entry.override
        if (entry.chats && typeof entry.chats === 'object') {
          for (const [cid, chatEntry] of Object.entries(entry.chats)) {
            if (!isSafeConfigKey(cid) || !chatEntry || typeof chatEntry !== 'object') continue
            delete chatEntry.override
            if (!chatEntryHasFields(chatEntry)) delete entry.chats[cid]
          }
          if (Object.keys(entry.chats).length === 0) delete entry.chats
        }
        if (!botEntryHasFields(entry)) delete cfg.bots[key]
      }
      saveConfig(cfg, configPath)
      return { ok: true, cleared: 'all' }
    }

    if (hasChatKey) {
      const { chatId } = resolveChatContext(args.chat, { requireForCurrent: true, rejectEmpty: true })
      const botId = typeof args.bot === 'string' && args.bot.trim() ? resolveBotId(args.bot) : detectBotFromCwd()
      if (!botId) {
        throw new Error('`chat` requires a target `bot` (pass `bot` or run inside a bot directory).')
      }
      mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
        delete entry.override
        if (args.clearDefault === true) delete entry.default
      })
      saveConfig(cfg, configPath)
      return { ok: true, cleared: 'chat', bot: botId, chatId }
    }

    if (typeof args.bot === 'string' && args.bot.trim()) {
      const botId = resolveBotId(args.bot)
      const entry = getSafeBotEntry(cfg, botId)
      if (entry) {
        delete entry.override
        if (args.clearDefault === true) delete entry.default
        if (!botEntryHasFields(entry)) delete cfg.bots[botId]
      }
      saveConfig(cfg, configPath)
      return { ok: true, cleared: 'bot', bot: botId }
    }
    cfg.override = null
    saveConfig(cfg, configPath)
    return { ok: true, cleared: 'global' }
  }

  throw new Error(`Unknown tool: ${name}`)
}

export function handleMcpMessage(msg) {
  if (!msg || typeof msg !== 'object') return null
  const { id, method, params } = msg
  const isNotification = id === undefined || id === null

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null
  }
  if (method === 'initialize') {
    const requested = typeof params?.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : '2024-11-05'
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requested,
        capabilities: { tools: {} },
        serverInfo: { name: 'worker-model', version: MCP_VERSION }
      }
    }
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } }
  }
  if (method === 'tools/call') {
    const toolName = typeof params?.name === 'string' ? params.name : ''
    try {
      const data = executeMcpTool(toolName, params?.arguments)
      const content = [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      if (data && typeof data === 'object' && typeof data.warning === 'string' && data.warning) {
        content.push({ type: 'text', text: data.warning })
      }
      return {
        jsonrpc: '2.0',
        id,
        result: { content }
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }]
        }
      }
    }
  }

  if (isNotification) return null
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${String(method)}` }
  }
}

function startMcpStdioServer() {
  let buffer = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    let nl
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line) continue
      let parsed
      try {
        parsed = JSON.parse(line)
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`)
        continue
      }
      const res = handleMcpMessage(parsed)
      if (res) process.stdout.write(`${JSON.stringify(res)}\n`)
    }
  })
  process.stdin.resume()
}

// ───────────────────────── CLI Compatibility Layer ─────────────────────────

function parseCliFlags(argv) {
  const positionals = []
  const opts = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--bot' || token === '--chat' || token === '--expires' || token === '--note') {
      if (i + 1 >= argv.length) {
        throw new Error(`Flag ${token} requires a value.`)
      }
      opts[token.slice(2)] = argv[++i]
    } else if (
      token === '--fallback' ||
      token === '--json' ||
      token === '--today' ||
      token === '--default' ||
      token === '--all' ||
      token === '--keep-override' ||
      token === '--with-worktree' ||
      token === '--with-dispatch' ||
      token === '--reuse' ||
      token === '--current-chat'
    ) {
      opts[token.slice(2)] = true
    } else if (token.startsWith('--bot=')) {
      opts.bot = token.slice(6)
    } else if (token.startsWith('--chat=')) {
      opts.chat = token.slice(7)
    } else if (token.startsWith('--expires=')) {
      opts.expires = token.slice(10)
    } else if (token.startsWith('--note=')) {
      opts.note = token.slice(7)
    } else if (token.startsWith('--') || (token.startsWith('-') && token.length > 1)) {
      throw new Error(`Unknown flag "${token}". Run "worker-model --help" for usage.`)
    } else {
      positionals.push(token)
    }
  }
  if (opts['current-chat'] && opts.chat !== undefined) {
    throw new Error('Cannot combine --chat and --current-chat.')
  }
  return { positionals, opts }
}

function resolveCliReadChatId(opts, cfg) {
  const wantsChat = Boolean(opts['current-chat'] || opts.chat !== undefined)
  if (wantsChat) {
    const explicitBot = typeof opts.bot === 'string' && Boolean(opts.bot.trim())
    const botId = resolveBotId(opts.bot)
    if (!botId) {
      throw new Error('--chat / --current-chat requires --bot <key> (or running inside a bot directory).')
    }
    if (explicitBot && !isKnownBot(cfg, botId)) {
      throw new Error(`Unknown bot "${opts.bot}". Pass a valid bot key or display name.`)
    }
  }
  if (opts['current-chat']) return resolveChatContext('current', { requireForCurrent: true })
  if (opts.chat !== undefined) {
    return resolveChatContext(opts.chat, { requireForCurrent: true, rejectEmpty: true })
  }
  return resolveChatContext(undefined)
}

function resolveCliWriteChatTarget(opts) {
  const wantsChat = Boolean(opts['current-chat'] || opts.chat !== undefined)
  if (!wantsChat) return { botId: opts.bot ? resolveBotId(opts.bot) : null, chatId: null }
  const chatCtx = resolveChatContext(opts['current-chat'] ? 'current' : opts.chat, {
    requireForCurrent: true,
    rejectEmpty: true
  })
  const botId = resolveBotId(opts.bot)
  if (!botId) {
    throw new Error('--chat / --current-chat requires --bot <key> (or running inside a bot directory).')
  }
  return { botId, chatId: chatCtx.chatId }
}

function parseSpecPositionals(positionals, presets) {
  if (positionals.length === 0) {
    throw new Error('Missing model spec. Pass a preset name or <agent> [model] [effort].')
  }
  if (positionals.length === 1 && presets && presets[positionals[0]]) {
    return sanitizeSpec(presets[positionals[0]])
  }
  const spec = { agent: positionals[0] }
  if (positionals[1] && positionals[1] !== '-') spec.model = positionals[1]
  if (positionals[2] && positionals[2] !== '-') spec.effort = positionals[2]
  return sanitizeSpec(spec)
}

export function runCli(argv) {
  const cmd = argv[0]
  const rest = argv.slice(1)
  const { positionals, opts } = parseCliFlags(rest)
  const configPath = getConfigPath()
  const today = todayIso()

  if (!cmd || cmd === '--mcp') {
    startMcpStdioServer()
    return 0
  }
  if (cmd === '--version' || cmd === '-v') {
    process.stdout.write(`worker-model ${MCP_VERSION} (orca-worker-model managed)\n`)
    return 0
  }
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(
      [
        `worker-model ${MCP_VERSION} — Orca Bot sub-worker model resolver & switcher`,
        '',
        'Usage:',
        '  worker-model flags [--bot <key|name>] [--chat <id>] [--fallback] [--with-worktree | --with-dispatch] [--reuse]',
        '  worker-model dispatch-flags [--bot <key|name>] [--chat <id>] [--reuse]',
        '  worker-model worktree [--bot <key|name>] [--chat <id>]',
        '  worker-model worktree set <auto|new-child|new-top-level|inherit> [--bot <key>] [--chat <id> | --current-chat]',
        '  worker-model keep-open set <on|off|inherit> [--bot <key>] [--chat <id> | --current-chat]',
        '  worker-model setup set <inherit|run|skip|follow> [--bot <key>] [--chat <id> | --current-chat]',
        '  worker-model show [--bot <key|name>] [--chat <id>] [--json]',
        '  worker-model use <preset|agent [model] [effort]> [--bot <key>] [--chat <id> | --current-chat] [--today | --expires YYYY-MM-DD] [--note <text>]',
        '  worker-model default <preset|agent [model] [effort]> [--bot <key>] [--chat <id> | --current-chat] [--keep-override]',
        '  worker-model fallback <preset|agent [model] [effort]> [--bot <key>] [--chat <id> | --current-chat]',
        '  worker-model reset [--bot <key> [--chat <id> | --current-chat] [--default]] [--all]',
        '  worker-model --mcp   (run MCP JSON-RPC 2.0 server over stdio)',
        '',
        'Chat awareness: read commands automatically use ORCA_AGENT_SESSION_ID when --chat is omitted; write commands only target a chat when --chat or --current-chat is passed.',
        'Fallback rule: always start new tasks on the primary model; pass --fallback only as a single-task retry after quota exhaustion or sustained unavailability.'
      ].join('\n') + '\n'
    )
    return 0
  }

  const cfg = loadConfig(configPath)

  if (cmd === 'flags') {
    const botId = resolveBotId(opts.bot)
    const { chatId } = resolveCliReadChatId(opts, cfg)
    const { spec } = resolveEffective(cfg, botId, opts.fallback === true, today, chatId)
    const parts = [formatFlags(spec)]
    if (opts['with-dispatch']) {
      if (!opts.reuse) {
        const wtFlag = formatWorktreeFlag(resolveWorktree(cfg, botId, chatId).policy)
        if (wtFlag) parts.push(wtFlag)
      }
      const koFlag = formatKeepOpenFlag(resolveKeepOpen(cfg, botId, chatId).value)
      if (koFlag) parts.push(koFlag)
      if (!opts.reuse) {
        const stFlag = formatSetupFlag(resolveSetup(cfg, botId, chatId).policy)
        if (stFlag) parts.push(stFlag)
      }
    } else if (opts['with-worktree']) {
      const wtFlag = formatWorktreeFlag(resolveWorktree(cfg, botId, chatId).policy)
      if (wtFlag) parts.push(wtFlag)
    }
    process.stdout.write(`${parts.join(' ')}\n`)
    return 0
  }

  if (cmd === 'dispatch-flags') {
    const botId = resolveBotId(opts.bot)
    const { chatId } = resolveCliReadChatId(opts, cfg)
    const parts = []
    if (!opts.reuse) {
      const wtFlag = formatWorktreeFlag(resolveWorktree(cfg, botId, chatId).policy)
      if (wtFlag) parts.push(wtFlag)
    }
    const koFlag = formatKeepOpenFlag(resolveKeepOpen(cfg, botId, chatId).value)
    if (koFlag) parts.push(koFlag)
    if (!opts.reuse) {
      const stFlag = formatSetupFlag(resolveSetup(cfg, botId, chatId).policy)
      if (stFlag) parts.push(stFlag)
    }
    if (parts.length > 0) process.stdout.write(`${parts.join(' ')}\n`)
    return 0
  }

  if (cmd === 'keep-open') {
    if (positionals[0] !== 'set') {
      const botId = resolveBotId(opts.bot)
      const { chatId } = resolveCliReadChatId(opts, cfg)
      const koFlag = formatKeepOpenFlag(resolveKeepOpen(cfg, botId, chatId).value)
      if (koFlag) process.stdout.write(`${koFlag}\n`)
      return 0
    }
    const raw = (positionals[1] || '').trim().toLowerCase()
    const { botId, chatId } = resolveCliWriteChatTarget(opts)
    if (raw === 'inherit') {
      if (!botId) throw new Error('keep-open set inherit requires --bot <key> (and optional --chat).')
      if (chatId) {
        mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
          delete entry.keepOpen
        })
        saveConfig(cfg, configPath)
        process.stdout.write(`Cleared keep-open override for chat [${botId}/${chatId}]; now follows bot/global.\n`)
        return 0
      }
      const entry = getSafeBotEntry(cfg, botId)
      if (entry) {
        delete entry.keepOpen
        if (!botEntryHasFields(entry)) delete cfg.bots[botId]
      }
      saveConfig(cfg, configPath)
      process.stdout.write(`Cleared keep-open override for bot [${botId}]; now follows global.\n`)
      return 0
    }
    const val = raw === 'on' || raw === 'true' ? true : raw === 'off' || raw === 'false' ? false : null
    if (val === null) throw new Error('Invalid keep-open value. Expected: on, off, or inherit.')
    if (chatId) {
      mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
        entry.keepOpen = val
      })
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated keep-open for chat [${botId}/${chatId}]: ${val ? 'on' : 'off'}\n`)
    } else if (botId) {
      cfg.bots[botId] = { ...(getSafeBotEntry(cfg, botId) || {}), keepOpen: val }
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated keep-open for bot [${botId}]: ${val ? 'on' : 'off'}\n`)
    } else {
      cfg.keepOpen = val
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated global keep-open: ${val ? 'on' : 'off'}\n`)
    }
    return 0
  }

  if (cmd === 'setup') {
    if (positionals[0] !== 'set') {
      const botId = resolveBotId(opts.bot)
      const { chatId } = resolveCliReadChatId(opts, cfg)
      const stFlag = formatSetupFlag(resolveSetup(cfg, botId, chatId).policy)
      if (stFlag) process.stdout.write(`${stFlag}\n`)
      return 0
    }
    const raw = (positionals[1] || '').trim()
    const { botId, chatId } = resolveCliWriteChatTarget(opts)
    if (raw === 'follow') {
      if (!botId) throw new Error('setup set follow requires --bot <key> (and optional --chat).')
      if (chatId) {
        mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
          delete entry.setup
        })
        saveConfig(cfg, configPath)
        process.stdout.write(`Cleared setup hook override for chat [${botId}/${chatId}]; now follows bot/global.\n`)
        return 0
      }
      const entry = getSafeBotEntry(cfg, botId)
      if (entry) {
        delete entry.setup
        if (!botEntryHasFields(entry)) delete cfg.bots[botId]
      }
      saveConfig(cfg, configPath)
      process.stdout.write(`Cleared setup hook override for bot [${botId}]; now follows global.\n`)
      return 0
    }
    const policy = parseSetupPolicy(raw)
    if (!policy) throw new Error('Invalid setup policy. Expected: inherit, run, skip, or follow.')
    if (chatId) {
      mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
        entry.setup = policy
      })
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated setup hook policy for chat [${botId}/${chatId}]: ${policy}\n`)
    } else if (botId) {
      cfg.bots[botId] = { ...(getSafeBotEntry(cfg, botId) || {}), setup: policy }
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated setup hook policy for bot [${botId}]: ${policy}\n`)
    } else {
      cfg.setup = policy
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated global setup hook policy: ${policy}\n`)
    }
    return 0
  }

  if (cmd === 'worktree') {
    if (positionals[0] === 'set') {
      const rawPolicy = (positionals[1] || '').trim()
      const { botId, chatId } = resolveCliWriteChatTarget(opts)
      if (rawPolicy === 'inherit') {
        if (!botId) throw new Error('worktree set inherit requires --bot <key> (and optional --chat).')
        if (chatId) {
          mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
            delete entry.worktree
          })
          saveConfig(cfg, configPath)
          process.stdout.write(`Cleared worktree policy override for chat [${botId}/${chatId}]; now follows bot/global.\n`)
          return 0
        }
        const entry = getSafeBotEntry(cfg, botId)
        if (entry) {
          delete entry.worktree
          if (!botEntryHasFields(entry)) delete cfg.bots[botId]
        }
        saveConfig(cfg, configPath)
        process.stdout.write(`Cleared worktree policy override for bot [${botId}]; now follows global.\n`)
        return 0
      }
      const policy = parseWorktreePolicy(rawPolicy)
      if (!policy) throw new Error('Invalid worktree policy. Expected: auto, new-child, new-top-level, or inherit.')
      if (chatId) {
        mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
          entry.worktree = policy
        })
        saveConfig(cfg, configPath)
        process.stdout.write(`Updated worktree policy for chat [${botId}/${chatId}]: ${policy}\n`)
      } else if (botId) {
        cfg.bots[botId] = { ...(getSafeBotEntry(cfg, botId) || {}), worktree: policy }
        saveConfig(cfg, configPath)
        process.stdout.write(`Updated worktree policy for bot [${botId}]: ${policy}\n`)
      } else {
        cfg.worktree = policy
        saveConfig(cfg, configPath)
        process.stdout.write(`Updated global worktree policy: ${policy}\n`)
      }
      return 0
    }
    const botId = resolveBotId(opts.bot)
    const { chatId } = resolveCliReadChatId(opts, cfg)
    const wtFlag = formatWorktreeFlag(resolveWorktree(cfg, botId, chatId).policy)
    if (wtFlag) process.stdout.write(`${wtFlag}\n`)
    return 0
  }

  if (cmd === 'show') {
    const targetBotId = resolveBotId(opts.bot)
    const { chatId, chatSource } = resolveCliReadChatId(opts, cfg)
    const discovered = discoverLocalBots()
    const knownIds = new Set(discovered.map((b) => b.id))
    const allBots = [...discovered]
    for (const cfgBotId of Object.keys(cfg.bots || {})) {
      if (!isSafeConfigKey(cfgBotId) || knownIds.has(cfgBotId)) continue
      allBots.push({ id: cfgBotId, name: cfgBotId, botAgent: '' })
    }

    const bots = allBots.map((b) => {
      const scopedChat = (!targetBotId || targetBotId === b.id) ? chatId : null
      const { spec, source } = resolveEffective(cfg, b.id, false, today, scopedChat)
      const wt = resolveWorktree(cfg, b.id, scopedChat)
      const ko = resolveKeepOpen(cfg, b.id, scopedChat)
      const st = resolveSetup(cfg, b.id, scopedChat)
      const chats = summarizeBotChats(cfg, b.id, today)
      return {
        id: b.id,
        name: b.name,
        botAgent: b.botAgent,
        effective: spec,
        source,
        flags: formatFlags(spec),
        worktree: wt.policy,
        worktreeSource: wt.source,
        worktreeFlag: formatWorktreeFlag(wt.policy),
        keepOpen: ko.value,
        keepOpenSource: ko.source,
        keepOpenFlag: formatKeepOpenFlag(ko.value),
        setup: st.policy,
        setupSource: st.source,
        setupFlag: formatSetupFlag(st.policy),
        chatRuleCount: chats.length,
        chats
      }
    })
    const global = resolveEffective(cfg, null, false, today)
    const globalWt = resolveWorktree(cfg, null)
    const globalKo = resolveKeepOpen(cfg, null)
    const globalSt = resolveSetup(cfg, null)
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            configPath,
            today,
            bot: targetBotId,
            chatId,
            chatSource,
            global: {
              effective: global.spec,
              source: global.source,
              flags: formatFlags(global.spec),
              worktree: globalWt.policy,
              worktreeFlag: formatWorktreeFlag(globalWt.policy),
              keepOpen: globalKo.value,
              keepOpenFlag: formatKeepOpenFlag(globalKo.value),
              setup: globalSt.policy,
              setupFlag: formatSetupFlag(globalSt.policy),
              default: cfg.default,
              override: cfg.override,
              fallback: cfg.fallback
            },
            bots,
            presets: cfg.presets
          },
          null,
          2
        )}\n`
      )
      return 0
    }
    const lines = [
      `Config:   ${configPath}`,
      `Active:   ${formatSpecLabel(global.spec)} (${global.source})`,
      `Default:  ${formatSpecLabel(cfg.default)}`
    ]
    if (chatId) {
      lines.push(`Chat:     ${chatId} (${chatSource})`)
    }
    if (cfg.override) {
      lines.push(`Override: ${formatSpecLabel(cfg.override)} (${isOverrideActive(cfg.override, today) ? 'active' : 'expired'})`)
    }
    lines.push(
      `Fallback: ${formatSpecLabel(cfg.fallback)}`,
      `Dispatch: worktree=${globalWt.policy} · keepOpen=${globalKo.value ? 'on' : 'off'} · setup=${globalSt.policy}`,
      '',
      'Bots:'
    )
    for (const row of bots) {
      const extras = [
        row.worktreeSource !== 'global' ? `worktree=${row.worktree}(${row.worktreeSource})` : '',
        row.keepOpenSource !== 'global' ? `keepOpen=${row.keepOpen ? 'on' : 'off'}(${row.keepOpenSource})` : '',
        row.setupSource !== 'global' ? `setup=${row.setup}(${row.setupSource})` : '',
        row.chatRuleCount > 0 ? `chats=${row.chatRuleCount}` : ''
      ].filter(Boolean)
      const suffix = extras.length > 0 ? ` · ${extras.join(' · ')}` : ''
      lines.push(`  - ${row.id.padEnd(10)} ${row.name.padEnd(12)} -> ${formatSpecLabel(row.effective)} [${row.source}]${suffix}`)
      for (const chat of row.chats) {
        const label = chat.title ? `${chat.title} (${chat.chatId})` : chat.chatId
        lines.push(`      chat ${label} -> ${formatSpecLabel(chat.effective)} [${chat.source}]`)
      }
    }
    process.stdout.write(`${lines.join('\n')}\n`)
    return 0
  }

  if (cmd === 'use') {
    const spec = parseSpecPositionals(positionals, cfg.presets)
    const override = { ...spec }
    if (opts.today) override.expires = today
    else if (opts.expires) {
      if (!isIsoDate(opts.expires)) throw new Error('Invalid --expires format, expected YYYY-MM-DD.')
      override.expires = opts.expires.trim()
    } else {
      override.expires = null
    }
    if (opts.note) override.note = String(opts.note).trim().slice(0, 120)

    const { botId, chatId } = resolveCliWriteChatTarget(opts)
    if (chatId) {
      mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
        entry.override = override
      })
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated override for chat [${botId}/${chatId}]: ${formatSpecLabel(override)}\n`)
    } else if (botId) {
      cfg.bots[botId] = { ...(getSafeBotEntry(cfg, botId) || {}), override }
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated override for bot [${botId}]: ${formatSpecLabel(override)}\n`)
    } else {
      cfg.override = override
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated global override: ${formatSpecLabel(override)}\n`)
    }
    return 0
  }

  if (cmd === 'default') {
    const spec = parseSpecPositionals(positionals, cfg.presets)
    const { botId, chatId } = resolveCliWriteChatTarget(opts)
    if (chatId) {
      mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
        entry.default = spec
      })
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated default for chat [${botId}/${chatId}]: ${formatSpecLabel(spec)}\n`)
    } else if (botId) {
      cfg.bots[botId] = { ...(getSafeBotEntry(cfg, botId) || {}), default: spec }
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated default for bot [${botId}]: ${formatSpecLabel(spec)}\n`)
    } else {
      cfg.default = spec
      if (!opts['keep-override']) cfg.override = null
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated global default: ${formatSpecLabel(spec)}\n`)
    }
    return 0
  }

  if (cmd === 'fallback') {
    const spec = parseSpecPositionals(positionals, cfg.presets)
    const { botId, chatId } = resolveCliWriteChatTarget(opts)
    if (chatId) {
      mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
        entry.fallback = spec
      })
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated fallback for chat [${botId}/${chatId}]: ${formatSpecLabel(spec)}\n`)
    } else if (botId) {
      cfg.bots[botId] = { ...(getSafeBotEntry(cfg, botId) || {}), fallback: spec }
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated fallback for bot [${botId}]: ${formatSpecLabel(spec)}\n`)
    } else {
      cfg.fallback = spec
      saveConfig(cfg, configPath)
      process.stdout.write(`Updated global fallback: ${formatSpecLabel(spec)}\n`)
    }
    return 0
  }

  if (cmd === 'reset') {
    if (opts.all) {
      if (opts.bot !== undefined || opts.chat !== undefined || opts['current-chat'] || opts.default) {
        throw new Error('Cannot combine --all with --bot, --chat, --current-chat, or --default.')
      }
      cfg.override = null
      for (const [k, entry] of Object.entries(cfg.bots || {})) {
        if (!isSafeConfigKey(k) || !entry || typeof entry !== 'object') continue
        delete entry.override
        if (entry.chats && typeof entry.chats === 'object') {
          for (const [cid, chatEntry] of Object.entries(entry.chats)) {
            if (!isSafeConfigKey(cid) || !chatEntry || typeof chatEntry !== 'object') continue
            delete chatEntry.override
            if (!chatEntryHasFields(chatEntry)) delete entry.chats[cid]
          }
          if (Object.keys(entry.chats).length === 0) delete entry.chats
        }
        if (!botEntryHasFields(entry)) delete cfg.bots[k]
      }
      saveConfig(cfg, configPath)
      process.stdout.write('Cleared global, bot, and chat overrides.\n')
      return 0
    }
    const { botId, chatId } = resolveCliWriteChatTarget(opts)
    if (chatId) {
      mutateChatConfigEntry(cfg, botId, chatId, (entry) => {
        delete entry.override
        if (opts.default) delete entry.default
      })
      saveConfig(cfg, configPath)
      process.stdout.write(`Cleared ${opts.default ? 'override and default' : 'override'} for chat [${botId}/${chatId}].\n`)
      return 0
    }
    if (botId) {
      const entry = getSafeBotEntry(cfg, botId)
      if (entry) {
        delete entry.override
        if (opts.default) delete entry.default
        if (!botEntryHasFields(entry)) delete cfg.bots[botId]
      }
      saveConfig(cfg, configPath)
      process.stdout.write(`Cleared ${opts.default ? 'override and default' : 'override'} for bot [${botId}].\n`)
      return 0
    }
    cfg.override = null
    saveConfig(cfg, configPath)
    process.stdout.write('Cleared global override; restored default.\n')
    return 0
  }

  throw new Error(`Unknown subcommand "${cmd}". Run "worker-model --help" for usage.`)
}

if (process.env.ORCA_WORKER_MODEL_MCP_NO_AUTOSTART !== '1') {
  try {
    const code = runCli(process.argv.slice(2))
    if (process.argv.length > 2 && process.argv[2] !== '--mcp') {
      process.exitCode = code
    }
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 1
  }
}
