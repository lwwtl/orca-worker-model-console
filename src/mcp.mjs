// Zero-dependency MCP stdio server + unified `worker-model` CLI (Node >= 18 ESM).
// Synced automatically to ~/.orca/worker-model/mcp.mjs when the Orca plugin activates.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

export const MCP_VERSION = '1.2.0'

const FALLBACK_DEFAULT_CONFIG = {
  version: 1,
  default: { agent: 'claude', model: 'claude-sonnet-4-5', effort: 'high' },
  fallback: { agent: 'codex', effort: 'high' },
  override: null,
  worktree: 'auto',
  bots: {},
  presets: {}
}

export function parseWorktreePolicy(raw) {
  return raw === 'auto' || raw === 'new-child' || raw === 'new-top-level' ? raw : null
}

export function formatWorktreeFlag(policy) {
  return policy === 'new-child' || policy === 'new-top-level' ? `--worktree ${policy}` : null
}

export function resolveWorktree(cfg, botId = null) {
  const botPolicy = botId ? parseWorktreePolicy(cfg?.bots?.[botId]?.worktree) : null
  if (botPolicy) return { policy: botPolicy, source: 'bot' }
  return { policy: parseWorktreePolicy(cfg?.worktree) ?? 'auto', source: 'global' }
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

export function loadConfig(configPath = getConfigPath()) {
  if (!existsSync(configPath)) return structuredClone(FALLBACK_DEFAULT_CONFIG)
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return structuredClone(FALLBACK_DEFAULT_CONFIG)
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      default: safeSpec(parsed.default, FALLBACK_DEFAULT_CONFIG.default),
      fallback: safeSpec(parsed.fallback, FALLBACK_DEFAULT_CONFIG.fallback),
      override: sanitizeOverride(parsed.override),
      worktree: parseWorktreePolicy(parsed.worktree) ?? 'auto',
      bots: parsed.bots && typeof parsed.bots === 'object' ? parsed.bots : {},
      presets: parsed.presets && typeof parsed.presets === 'object' ? parsed.presets : {}
    }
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

export function resolveBotId(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return detectBotFromCwd()
  const botsRoot = join(getOrcaHome(), 'bots')
  if (existsSync(join(botsRoot, trimmed))) return trimmed
  const matches = discoverLocalBots().filter((b) => b.name === trimmed || b.id === trimmed)
  if (matches.length === 1) return matches[0].id
  return trimmed
}

export function resolveEffective(cfg, botId = null, fallback = false, today = todayIso()) {
  const bots = cfg.bots || {}
  const botCfg = botId ? bots[botId] || {} : {}

  if (fallback) {
    if (botCfg.fallback && botCfg.fallback.agent) {
      return { spec: botCfg.fallback, source: `bot:${botId}.fallback` }
    }
    return { spec: cfg.fallback, source: 'global.fallback' }
  }

  if (botId && isOverrideActive(botCfg.override, today)) {
    return { spec: botCfg.override, source: `bot:${botId}.override` }
  }
  if (isOverrideActive(cfg.override, today)) {
    return { spec: cfg.override, source: 'global.override' }
  }
  if (botId && botCfg.default && botCfg.default.agent) {
    return { spec: botCfg.default, source: `bot:${botId}.default` }
  }
  return { spec: cfg.default, source: 'global.default' }
}

// ───────────────────────── MCP Tools ─────────────────────────

const MCP_TOOLS = [
  {
    name: 'resolve_worker_model',
    description:
      'Resolve the active sub-worker model (--agent / --model / --effort) and new-worktree placement policy (--worktree new-child | new-top-level) from Orca Worker Model Console. Call this before spawning a sub-worker (e.g. `orca orchestration worker-start`) instead of hardcoding model or worktree placement flags, unless the owner explicitly requested one for this turn. Apply worktreeFlag only when creating a new worktree (keep --worktree id:<existing> when reusing). Pass fallback=true when the primary engine is unavailable.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: {
          type: 'string',
          description: 'Optional bot directory key or display name (auto-detected from cwd when omitted).'
        },
        fallback: {
          type: 'boolean',
          description: 'When true, return the configured fallback model instead of the primary model.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_worker_model_status',
    description:
      'Inspect the current Worker Model configuration: active global model, default, fallback, overrides, presets, and per-bot resolved models.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'set_worker_model',
    description:
      'Update the global or per-bot sub-worker model and/or new-worktree placement policy in ~/.orca/worker-model.json (immediately reflected in Orca panel and status bar). Use scope="today" for today-only override, "date" with expires="YYYY-MM-DD" for scheduled override, "locked" for an indefinite override until cleared, or "default" to change the baseline default. You may pass `worktree` alone to update only the worktree placement policy.',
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
        note: { type: 'string', description: 'Optional short note explaining the override.' },
        keepOverride: {
          type: 'boolean',
          description: 'When scope="default" globally, keep any active global override instead of clearing it.'
        },
        worktree: {
          type: 'string',
          enum: ['auto', 'new-child', 'new-top-level', 'inherit'],
          description:
            'Optional new-worktree placement policy: "auto" (bot decides), "new-child" (under triggering Bot), "new-top-level" (under repo root), or "inherit" (clear per-bot override when `bot` is given).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'clear_worker_model_override',
    description:
      'Clear active global override, a specific bot override (optionally its bot default), or all overrides across global and bots.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string', description: 'Optional bot key or display name to clear.' },
        clearDefault: { type: 'boolean', description: 'Also clear the bot-specific default when bot is specified.' },
        all: { type: 'boolean', description: 'Clear global override and all per-bot overrides.' }
      },
      additionalProperties: false
    }
  }
]

function executeMcpTool(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
  const configPath = getConfigPath()
  const today = todayIso()

  if (name === 'resolve_worker_model') {
    const cfg = loadConfig(configPath)
    const botId = resolveBotId(args.bot)
    const fallback = args.fallback === true
    const { spec, source } = resolveEffective(cfg, botId, fallback, today)
    const fb = resolveEffective(cfg, botId, true, today)
    const wt = resolveWorktree(cfg, botId)
    const flags = formatFlags(spec)
    const worktreeFlag = formatWorktreeFlag(wt.policy)
    return {
      bot: botId,
      agent: spec.agent,
      model: spec.model ?? null,
      effort: spec.effort ?? null,
      flags,
      worktree: wt.policy,
      worktreeSource: wt.source,
      worktreeFlag,
      startFlags: worktreeFlag ? `${flags} ${worktreeFlag}` : flags,
      source,
      expires: spec.expires ?? null,
      note: spec.note ?? null,
      fallback: {
        agent: fb.spec.agent,
        model: fb.spec.model ?? null,
        effort: fb.spec.effort ?? null,
        flags: formatFlags(fb.spec)
      }
    }
  }

  if (name === 'get_worker_model_status') {
    const cfg = loadConfig(configPath)
    const global = resolveEffective(cfg, null, false, today)
    const globalWt = resolveWorktree(cfg, null)
    const bots = discoverLocalBots().map((b) => {
      const resolved = resolveEffective(cfg, b.id, false, today)
      const wt = resolveWorktree(cfg, b.id)
      return {
        id: b.id,
        name: b.name,
        botAgent: b.botAgent,
        effective: resolved.spec,
        source: resolved.source,
        flags: formatFlags(resolved.spec),
        worktree: wt.policy,
        worktreeSource: wt.source,
        worktreeFlag: formatWorktreeFlag(wt.policy)
      }
    })
    return {
      configPath,
      today,
      global: {
        effective: global.spec,
        source: global.source,
        flags: formatFlags(global.spec),
        worktree: globalWt.policy,
        worktreeFlag: formatWorktreeFlag(globalWt.policy),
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
    const botId = typeof args.bot === 'string' && args.bot.trim() ? resolveBotId(args.bot) : null

    const hasModelUpdate =
      (typeof args.preset === 'string' && Boolean(args.preset.trim())) ||
      (typeof args.agent === 'string' && Boolean(args.agent.trim()))
    const hasWorktreeUpdate = typeof args.worktree === 'string' && Boolean(args.worktree.trim())
    if (!hasModelUpdate && !hasWorktreeUpdate) {
      throw new Error('Provide either preset/agent to update model or worktree to update placement policy.')
    }

    if (hasWorktreeUpdate) {
      const rawWt = args.worktree.trim()
      if (rawWt === 'inherit') {
        if (!botId) throw new Error('worktree="inherit" requires a bot target.')
        const entry = cfg.bots?.[botId]
        if (entry && typeof entry === 'object') {
          delete entry.worktree
          if (!entry.default && !entry.override && !entry.fallback) delete cfg.bots[botId]
        }
      } else {
        const policy = parseWorktreePolicy(rawWt)
        if (!policy) throw new Error(`Unsupported worktree policy "${rawWt}". Expected auto, new-child, new-top-level, or inherit.`)
        if (botId) {
          cfg.bots[botId] = { ...(cfg.bots[botId] || {}), worktree: policy }
        } else {
          cfg.worktree = policy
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
        if (botId) {
          cfg.bots[botId] = { ...(cfg.bots[botId] || {}), default: spec }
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

        if (botId) {
          cfg.bots[botId] = { ...(cfg.bots[botId] || {}), override }
        } else {
          cfg.override = override
        }
      }
    } else {
      scope = 'worktree'
    }

    saveConfig(cfg, configPath)
    const resolved = resolveEffective(cfg, botId, false, today)
    const wt = resolveWorktree(cfg, botId)
    return {
      ok: true,
      scope,
      bot: botId,
      effective: resolved.spec,
      flags: formatFlags(resolved.spec),
      worktree: wt.policy,
      worktreeSource: wt.source,
      worktreeFlag: formatWorktreeFlag(wt.policy),
      source: resolved.source
    }
  }

  if (name === 'clear_worker_model_override') {
    const cfg = loadConfig(configPath)
    if (args.all === true) {
      cfg.override = null
      for (const [key, entry] of Object.entries(cfg.bots || {})) {
        if (!entry || typeof entry !== 'object') continue
        delete entry.override
        if (!entry.default && !entry.fallback && !entry.worktree) delete cfg.bots[key]
      }
      saveConfig(cfg, configPath)
      return { ok: true, cleared: 'all' }
    }
    if (typeof args.bot === 'string' && args.bot.trim()) {
      const botId = resolveBotId(args.bot)
      const entry = botId ? cfg.bots?.[botId] : null
      if (entry && typeof entry === 'object') {
        delete entry.override
        if (args.clearDefault === true) delete entry.default
        if (!entry.default && !entry.override && !entry.fallback && !entry.worktree) delete cfg.bots[botId]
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
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
        }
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
    if (token === '--bot' || token === '--expires' || token === '--note') {
      opts[token.slice(2)] = argv[++i] ?? ''
    } else if (
      token === '--fallback' ||
      token === '--json' ||
      token === '--today' ||
      token === '--default' ||
      token === '--all' ||
      token === '--keep-override' ||
      token === '--with-worktree'
    ) {
      opts[token.slice(2)] = true
    } else if (token.startsWith('--bot=')) {
      opts.bot = token.slice(6)
    } else if (token.startsWith('--expires=')) {
      opts.expires = token.slice(10)
    } else if (token.startsWith('--note=')) {
      opts.note = token.slice(7)
    } else {
      positionals.push(token)
    }
  }
  return { positionals, opts }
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
        '  worker-model flags [--bot <key|name>] [--fallback] [--with-worktree]',
        '  worker-model worktree [--bot <key|name>]',
        '  worker-model worktree set <auto|new-child|new-top-level|inherit> [--bot <key>]',
        '  worker-model show [--json]',
        '  worker-model use <preset|agent [model] [effort]> [--bot <key>] [--today | --expires YYYY-MM-DD] [--note <text>]',
        '  worker-model default <preset|agent [model] [effort]> [--bot <key>] [--keep-override]',
        '  worker-model fallback <preset|agent [model] [effort]>',
        '  worker-model reset [--bot <key> [--default]] [--all]',
        '  worker-model --mcp   (run MCP JSON-RPC 2.0 server over stdio)'
      ].join('\n') + '\n'
    )
    return 0
  }

  const cfg = loadConfig(configPath)

  if (cmd === 'flags') {
    const botId = resolveBotId(opts.bot)
    const { spec } = resolveEffective(cfg, botId, opts.fallback === true, today)
    let out = formatFlags(spec)
    if (opts['with-worktree']) {
      const wtFlag = formatWorktreeFlag(resolveWorktree(cfg, botId).policy)
      if (wtFlag) out = `${out} ${wtFlag}`
    }
    process.stdout.write(`${out}\n`)
    return 0
  }

  if (cmd === 'worktree') {
    if (positionals[0] === 'set') {
      const rawPolicy = (positionals[1] || '').trim()
      if (rawPolicy === 'inherit') {
        if (!opts.bot) throw new Error('worktree set inherit requires --bot <key>.')
        const botId = resolveBotId(opts.bot)
        const entry = cfg.bots?.[botId]
        if (entry && typeof entry === 'object') {
          delete entry.worktree
          if (!entry.default && !entry.override && !entry.fallback) delete cfg.bots[botId]
        }
        saveConfig(cfg, configPath)
        process.stdout.write(`Cleared worktree policy override for bot [${botId}]; now follows global.\n`)
        return 0
      }
      const policy = parseWorktreePolicy(rawPolicy)
      if (!policy) throw new Error('Invalid worktree policy. Expected: auto, new-child, new-top-level, or inherit.')
      if (opts.bot) {
        const botId = resolveBotId(opts.bot)
        cfg.bots[botId] = { ...(cfg.bots[botId] || {}), worktree: policy }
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
    const wtFlag = formatWorktreeFlag(resolveWorktree(cfg, botId).policy)
    if (wtFlag) process.stdout.write(`${wtFlag}\n`)
    return 0
  }

  if (cmd === 'show') {
    const bots = discoverLocalBots().map((b) => {
      const { spec, source } = resolveEffective(cfg, b.id, false, today)
      const wt = resolveWorktree(cfg, b.id)
      return {
        id: b.id,
        name: b.name,
        botAgent: b.botAgent,
        effective: spec,
        source,
        flags: formatFlags(spec),
        worktree: wt.policy,
        worktreeSource: wt.source,
        worktreeFlag: formatWorktreeFlag(wt.policy)
      }
    })
    const global = resolveEffective(cfg, null, false, today)
    const globalWt = resolveWorktree(cfg, null)
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            configPath,
            today,
            global: {
              effective: global.spec,
              source: global.source,
              flags: formatFlags(global.spec),
              worktree: globalWt.policy,
              worktreeFlag: formatWorktreeFlag(globalWt.policy),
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
    if (cfg.override) {
      lines.push(`Override: ${formatSpecLabel(cfg.override)} (${isOverrideActive(cfg.override, today) ? 'active' : 'expired'})`)
    }
    lines.push(`Fallback: ${formatSpecLabel(cfg.fallback)}`, `Worktree: ${globalWt.policy}`, '', 'Bots:')
    for (const row of bots) {
      const wtSuffix = row.worktreeSource === 'bot' ? ` · worktree=${row.worktree}` : ''
      lines.push(`  - ${row.id.padEnd(10)} ${row.name.padEnd(12)} -> ${formatSpecLabel(row.effective)} [${row.source}]${wtSuffix}`)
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

    if (opts.bot) {
      const botId = resolveBotId(opts.bot)
      cfg.bots[botId] = { ...(cfg.bots[botId] || {}), override }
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
    if (opts.bot) {
      const botId = resolveBotId(opts.bot)
      cfg.bots[botId] = { ...(cfg.bots[botId] || {}), default: spec }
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
    cfg.fallback = spec
    saveConfig(cfg, configPath)
    process.stdout.write(`Updated global fallback: ${formatSpecLabel(spec)}\n`)
    return 0
  }

  if (cmd === 'reset') {
    if (opts.all) {
      cfg.override = null
      for (const [k, entry] of Object.entries(cfg.bots || {})) {
        if (!entry || typeof entry !== 'object') continue
        delete entry.override
        if (!entry.default && !entry.fallback && !entry.worktree) delete cfg.bots[k]
      }
      saveConfig(cfg, configPath)
      process.stdout.write('Cleared global and all bot overrides.\n')
      return 0
    }
    if (opts.bot) {
      const botId = resolveBotId(opts.bot)
      const entry = cfg.bots?.[botId]
      if (entry && typeof entry === 'object') {
        delete entry.override
        if (opts.default) delete entry.default
        if (!entry.default && !entry.override && !entry.fallback && !entry.worktree) delete cfg.bots[botId]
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
