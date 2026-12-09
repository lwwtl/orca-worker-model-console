import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdDecompressSync } from 'node:zlib'
import { execCliFile, extractStderrSummary, resolveOrcaBin } from './cli-exec.ts'
import { getOrcaHome, getUserHome, isSafeConfigKey } from './config.ts'
import { inspectBotSoulContent } from './integration.ts'
import type { BotSoulStatus, DiscoveredAgent, DiscoveredChat, DiscoveredModel, EffortOption } from './protocol.ts'

export type RawDiscoveredBot = {
  key: string
  botUuid: string | null
  name: string
  botAgent: string
  online: boolean
  paused: boolean
  chatCount: number | null
  specialty: string | null
  hasSoulFile: boolean
  soulStatus: BotSoulStatus
}

function getOrcaAppSupportDir(): string {
  if (process.env.ORCA_APP_SUPPORT_DIR?.trim()) return process.env.ORCA_APP_SUPPORT_DIR.trim()
  const home = getUserHome()
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'orca')
  }
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'orca')
  }
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'orca')
}

function getModelCatalogDbPath(): string {
  return process.env.ORCA_MODEL_CATALOG_DB?.trim() || join(getOrcaAppSupportDir(), 'agent-model-catalog.db')
}

async function runOrcaJson(args: string[], timeoutMs = 5000): Promise<Record<string, unknown> | null> {
  if (process.env.ORCA_WORKER_MODEL_OFFLINE === '1') return null
  try {
    const { stdout } = await execCliFile(resolveOrcaBin(), [...args, '--json'], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024
    })
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    if (parsed && parsed.ok === true && typeof parsed.result === 'object' && parsed.result !== null) {
      return parsed.result as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

export async function discoverBots(): Promise<{ bots: RawDiscoveredBot[]; warnings: string[] }> {
  const warnings: string[] = []
  const botsRoot = join(getOrcaHome(), 'bots')

  // 1. Live bots from Orca runtime (`orca bot list --json`)
  type LiveBot = {
    id: string
    name: string
    agent: string
    paused: boolean
    specialty: string | null
    chatCount: number | null
  }
  const liveByUuid = new Map<string, LiveBot>()
  const liveResult = await runOrcaJson(['bot', 'list'])
  if (liveResult && Array.isArray(liveResult.bots)) {
    for (const item of liveResult.bots) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (typeof rec.id !== 'string' || !rec.id) continue
      const chats = typeof rec.chats === 'object' && rec.chats !== null ? (rec.chats as Record<string, unknown>) : null
      liveByUuid.set(rec.id, {
        id: rec.id,
        name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : rec.id,
        agent: typeof rec.agent === 'string' ? rec.agent : '',
        paused: rec.paused === true,
        specialty: typeof rec.specialty === 'string' && rec.specialty.trim() ? rec.specialty.trim() : null,
        chatCount: chats && typeof chats.count === 'number' ? chats.count : null
      })
    }
  } else if (process.env.ORCA_WORKER_MODEL_OFFLINE !== '1') {
    warnings.push('orca_bot_cli_fallback')
  }

  // 2. Local bot folders (~/.orca/bots/*/bot.json & SOUL.md)
  const bots: RawDiscoveredBot[] = []
  const matchedUuids = new Set<string>()

  if (existsSync(botsRoot)) {
    const entries = readdirSync(botsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const dir = join(botsRoot, entry.name)
      const metaPath = join(dir, 'bot.json')
      if (!existsSync(metaPath)) continue
      try {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
        const uuid = typeof meta.id === 'string' && meta.id.trim() ? meta.id.trim() : null
        const live = uuid ? liveByUuid.get(uuid) : undefined
        // 拿到 Orca 的 Bot 列表时以它为准：本地目录里已在 Orca 删除的 Bot 不再列出
        if (liveResult && !live) continue
        if (uuid && live) matchedUuids.add(uuid)

        const soulPath = join(dir, 'SOUL.md')
        const hasSoulFile = existsSync(soulPath)
        const soulStatus: BotSoulStatus = hasSoulFile ? inspectBotSoulContent(readFileSync(soulPath, 'utf8')) : 'none'

        bots.push({
          key: entry.name,
          botUuid: uuid,
          name: live?.name || (typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : entry.name),
          botAgent: live?.agent || (typeof meta.agent === 'string' ? meta.agent : ''),
          // 已暂停的 Bot 不接任务，按离线处理；离线单测无 CLI 时回退为本地目录可见
          online: liveResult ? Boolean(live) && !live?.paused : true,
          paused: live?.paused ?? false,
          chatCount: live?.chatCount ?? null,
          specialty: live?.specialty ?? null,
          hasSoulFile,
          soulStatus
        })
      } catch {
        // skip unreadable folder
      }
    }
  }

  // Include any live Orca bot that wasn't matched to a local folder
  const usedKeys = new Set(bots.map((b) => b.key))
  for (const [uuid, live] of liveByUuid.entries()) {
    if (matchedUuids.has(uuid)) continue
    const safeNameKey =
      isSafeConfigKey(live.name) &&
      !live.name.includes('/') &&
      !live.name.includes('\\') &&
      !/\s/.test(live.name) &&
      !usedKeys.has(live.name)
    const key = safeNameKey ? live.name : uuid
    usedKeys.add(key)
    bots.push({
      key,
      botUuid: uuid,
      name: live.name,
      botAgent: live.agent,
      online: !live.paused,
      paused: live.paused,
      chatCount: live.chatCount,
      specialty: live.specialty,
      hasSoulFile: false,
      soulStatus: 'none'
    })
  }

  // Sort: online first, then by key
  bots.sort((a, b) => Number(b.online) - Number(a.online) || a.key.localeCompare(b.key))
  return { bots, warnings }
}

/** 裁剪 `orca bot chats --json` 返回载荷，立即丢弃 `lastAsked` / `lastSaid` 等长文本，仅保留轻量元数据。 */
export function parseBotChatsPayload(rawChats: unknown): DiscoveredChat[] {
  if (!Array.isArray(rawChats)) return []
  const chats: DiscoveredChat[] = []
  const seen = new Set<string>()
  for (const item of rawChats) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (rec.closed === true) continue
    const rawId = typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!isSafeConfigKey(rawId) || /\s/.test(rawId) || rawId.startsWith('$') || rawId.includes('${') || seen.has(rawId)) continue
    seen.add(rawId)
    const rawTitle = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim().slice(0, 160) : rawId
    chats.push({
      id: rawId,
      title: rawTitle,
      home: rec.home === true,
      lastActivityAt: typeof rec.lastActivityAt === 'number' && Number.isFinite(rec.lastActivityAt) ? rec.lastActivityAt : null
    })
  }
  return chats
}

/** 按需拉取指定 Bot 的活跃聊天列表；严禁传 botKey 或重名 name，必须传 botUuid。 */
export async function discoverBotChats(
  botUuid: string
): Promise<{ chats: DiscoveredChat[]; supported: boolean; error: string | null }> {
  const cleanUuid = typeof botUuid === 'string' ? botUuid.trim() : ''
  if (!cleanUuid) {
    return { chats: [], supported: false, error: 'missing_bot_uuid' }
  }
  if (process.env.ORCA_WORKER_MODEL_OFFLINE === '1' && !process.env.ORCA_CLI_COMMAND?.trim()) {
    return { chats: [], supported: false, error: 'offline' }
  }
  try {
    const { stdout } = await execCliFile(resolveOrcaBin(), ['bot', 'chats', '--bot', cleanUuid, '--json'], {
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024
    })
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    if (!parsed || parsed.ok !== true || typeof parsed.result !== 'object' || parsed.result === null) {
      const errObj = parsed && typeof parsed.error === 'object' && parsed.error !== null ? (parsed.error as Record<string, unknown>) : null
      const msg =
        (errObj && typeof errObj.message === 'string' && errObj.message.trim()) ||
        (typeof parsed?.error === 'string' && parsed.error.trim()) ||
        'orca bot chats 返回异常结果'
      return { chats: [], supported: true, error: msg }
    }
    const result = parsed.result as Record<string, unknown>
    return {
      chats: parseBotChatsPayload(result.chats),
      supported: true,
      error: null
    }
  } catch (err) {
    const rec = err as { stderr?: unknown; message?: unknown }
    const stderrSummary = typeof rec?.stderr === 'string' ? extractStderrSummary(rec.stderr) : ''
    const message = stderrSummary || (err instanceof Error ? err.message : String(err))
    return { chats: [], supported: true, error: message || 'orca bot chats 执行失败' }
  }
}

function normalizeEfforts(raw: unknown): EffortOption[] {
  if (!Array.isArray(raw)) return []
  const out: EffortOption[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      const value = item.trim()
      if (!seen.has(value)) {
        seen.add(value)
        out.push({ value, label: value })
      }
      continue
    }
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const value = typeof rec.value === 'string' ? rec.value.trim() : typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push({
      value,
      label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : value,
      ...(typeof rec.description === 'string' && rec.description.trim() ? { description: rec.description.trim() } : {})
    })
  }
  return out
}

function normalizeSpeeds(rec: Record<string, unknown>): EffortOption[] {
  const tiers = normalizeEfforts(rec.serviceTiers)
  if (tiers.length > 0) return tiers
  return rec.supportsFastMode === true ? [{ value: 'fast', label: 'Fast' }] : []
}

function readOrcaModelCatalog(): Map<string, DiscoveredModel[]> {
  const map = new Map<string, DiscoveredModel[]>()
  const dbPath = getModelCatalogDbPath()
  if (!existsSync(dbPath)) return map

  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const rows = db.prepare('SELECT key, seq, value FROM rows ORDER BY seq DESC').all() as Array<{
      key: string
      seq: number
      value: string
    }>

    const seenAgent = new Set<string>()
    for (const row of rows) {
      if (typeof row.key !== 'string' || typeof row.value !== 'string') continue
      const sep = row.key.indexOf('\0')
      const agentId = (sep >= 0 ? row.key.slice(0, sep) : row.key).trim()
      if (!agentId || seenAgent.has(agentId)) continue

      let jsonText = row.value
      if (jsonText.startsWith('z1:')) {
        try {
          jsonText = zstdDecompressSync(Buffer.from(jsonText.slice(3), 'base64')).toString('utf8')
        } catch {
          continue
        }
      }

      try {
        const parsed = JSON.parse(jsonText) as Record<string, unknown>
        const discovered =
          typeof parsed.discovered === 'object' && parsed.discovered !== null
            ? (parsed.discovered as Record<string, unknown>)
            : parsed
        const rawModels = Array.isArray(discovered.models) ? discovered.models : []
        const models: DiscoveredModel[] = []
        const seenModelIds = new Set<string>()

        for (const item of rawModels) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          const id = typeof rec.id === 'string' ? rec.id.trim() : ''
          if (!id || seenModelIds.has(id)) continue
          seenModelIds.add(id)
          const speeds = normalizeSpeeds(rec)
          models.push({
            id,
            label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : id,
            ...(typeof rec.description === 'string' && rec.description.trim()
              ? { description: rec.description.trim() }
              : {}),
            isDefault: rec.isDefault === true,
            efforts: normalizeEfforts(rec.efforts),
            ...(speeds.length > 0 ? { speeds } : {})
          })
        }

        if (models.length > 0) {
          seenAgent.add(agentId)
          map.set(agentId, models)
        }
      } catch {
        // skip unreadable row
      }
    }
  } catch {
    // ignore sqlite failure cleanly
  } finally {
    try {
      db?.close()
    } catch {
      // ignore close error
    }
  }

  return map
}

function readLocalClaudePickerModels(): DiscoveredModel[] {
  const settingsPath = join(getUserHome(), '.claude', 'settings.json')
  if (!existsSync(settingsPath)) return []
  try {
    const data = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
    const picker = data.modelPicker as { options?: Array<Record<string, unknown>> } | undefined
    if (!picker || !Array.isArray(picker.options)) return []
    const defaultEfforts: EffortOption[] = [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' },
      { value: 'max', label: 'Max' }
    ]
    const models: DiscoveredModel[] = []
    const seen = new Set<string>()
    for (const opt of picker.options) {
      const id = typeof opt.model === 'string' ? opt.model.trim() : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      models.push({
        id,
        label: typeof opt.label === 'string' && opt.label.trim() ? opt.label.trim() : id,
        ...(typeof opt.description === 'string' && opt.description.trim()
          ? { description: opt.description.trim() }
          : {}),
        efforts: defaultEfforts
      })
    }
    return models
  } catch {
    return []
  }
}

function readLocalCodexModels(): DiscoveredModel[] {
  const path = join(getUserHome(), '.codex', 'magpie-desktop-models.json')
  if (!existsSync(path)) return []
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as { models?: Array<Record<string, unknown>> }
    if (!Array.isArray(data.models)) return []
    const models: DiscoveredModel[] = []
    const seen = new Set<string>()
    for (const m of data.models) {
      const id = typeof m.slug === 'string' ? m.slug.trim() : typeof m.id === 'string' ? m.id.trim() : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      const rawEfforts = Array.isArray(m.supported_reasoning_levels)
        ? m.supported_reasoning_levels.map((e: Record<string, unknown>) => ({
            value: String(e.effort || ''),
            label: String(e.effort || ''),
            ...(typeof e.description === 'string' ? { description: e.description } : {})
          }))
        : []
      models.push({
        id,
        label: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : id,
        ...(typeof m.description === 'string' && m.description.trim() ? { description: m.description.trim() } : {}),
        efforts: normalizeEfforts(rawEfforts)
      })
    }
    return models
  } catch {
    return []
  }
}

export async function discoverAgentsAndModels(): Promise<{
  agents: DiscoveredAgent[]
  warnings: string[]
}> {
  const warnings: string[] = []
  const catalog = readOrcaModelCatalog()

  const installedResult = await runOrcaJson(['agent', 'installed'])
  const discovered: DiscoveredAgent[] = []
  const seenIds = new Set<string>()

  const rawAgents: Array<{ id: string; name: string; isDefault: boolean }> = []
  if (installedResult && Array.isArray(installedResult.agents)) {
    for (const item of installedResult.agents) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (typeof rec.id !== 'string' || !rec.id.trim()) continue
      rawAgents.push({
        id: rec.id.trim(),
        name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : rec.id.trim(),
        isDefault: rec.default === true
      })
    }
  } else {
    if (process.env.ORCA_WORKER_MODEL_OFFLINE !== '1') {
      warnings.push('orca_agent_cli_fallback')
    }
    for (const agentId of catalog.keys()) {
      rawAgents.push({ id: agentId, name: agentId, isDefault: agentId === 'claude' })
    }
  }

  for (const agent of rawAgents) {
    if (seenIds.has(agent.id)) continue
    seenIds.add(agent.id)

    const catalogModels = catalog.get(agent.id) ?? []
    let models = [...catalogModels]
    let source: DiscoveredAgent['modelSource'] = catalogModels.length > 0 ? 'orca-catalog' : 'none'

    if (agent.id === 'claude') {
      const local = readLocalClaudePickerModels()
      const existing = new Set(models.map((m) => m.id))
      for (const m of local) {
        if (!existing.has(m.id)) {
          models.push(m)
          existing.add(m.id)
        }
      }
      if (source === 'none' && models.length > 0) source = 'local-config'
    } else if (agent.id === 'codex' && models.length === 0) {
      models = readLocalCodexModels()
      if (models.length > 0) source = 'local-config'
    }

    discovered.push({
      id: agent.id,
      name: agent.name,
      isDefault: agent.isDefault,
      models,
      modelSource: source
    })
  }

  for (const [agentId, models] of catalog.entries()) {
    if (seenIds.has(agentId)) continue
    discovered.push({
      id: agentId,
      name: agentId,
      isDefault: false,
      models,
      modelSource: 'orca-catalog'
    })
  }

  const priority = new Map([
    ['antigravity', 0],
    ['claude', 1],
    ['codex', 2],
    ['cursor', 3],
    ['opencode', 4],
    ['grok', 5],
    ['pi', 6],
    ['omp', 7]
  ])
  discovered.sort((a, b) => {
    const pa = priority.get(a.id) ?? 50
    const pb = priority.get(b.id) ?? 50
    if (pa !== pb) return pa - pb
    return a.id.localeCompare(b.id)
  })

  return { agents: discovered, warnings }
}

/** 打开当前运行中的 worker-model 面板（优先选择 running 状态实例，避免命中已禁用的旧版本）。 */
export async function openPluginPanel(signal?: AbortSignal): Promise<void> {
  const listRes = await runOrcaJson(['plugin', 'list'])
  let pluginKey = 'local.worker-model'
  if (listRes && Array.isArray(listRes.plugins)) {
    const candidates = listRes.plugins.filter((p): p is Record<string, unknown> => {
      if (!p || typeof p !== 'object') return false
      const key = String((p as Record<string, unknown>).pluginKey || (p as Record<string, unknown>).id || '')
      return key === 'worker-model' || key.endsWith('.worker-model')
    })
    const best =
      candidates.find((p) => p.status === 'running') ??
      candidates.find((p) => p.status !== 'disabled') ??
      candidates[0]
    if (best) {
      pluginKey = String(best.pluginKey || best.id || pluginKey)
    }
  }
  await execCliFile(resolveOrcaBin(), ['plugin', 'open', pluginKey, '--panel', 'worker-model'], {
    signal,
    timeout: 5000
  })
}
