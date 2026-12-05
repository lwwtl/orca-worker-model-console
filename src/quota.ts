// 额度采集：Antigravity 读 `agy usage --json`，Codex 读 Orca 自带的 `orca account list --json`，
// Claude Code 中转站（sub2api）读 `GET <url>/v1/usage`。
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { getUserHome } from './config.ts'
import type {
  AccountProviderId,
  ManagedAccountView,
  ProviderAccountsState,
  QuotaMoney,
  QuotaPool,
  QuotaProviderState,
  QuotaWindow,
  QuotaWindowKind
} from './protocol.ts'

const execFileAsync = promisify(execFile)

const AGY_TIMEOUT_MS = 60_000
const ORCA_TIMEOUT_MS = 10_000
const RELAY_TIMEOUT_MS = 15_000

export function pendingProviders(relayConfigured: boolean): QuotaProviderState[] {
  return [
    { id: 'antigravity', name: 'Antigravity', status: 'pending', error: null, plan: null, updatedAt: null, pools: [] },
    { id: 'codex', name: 'Codex', status: 'pending', error: null, plan: null, updatedAt: null, pools: [] },
    {
      id: 'relay',
      name: 'Relay',
      status: relayConfigured ? 'pending' : 'unconfigured',
      error: null,
      plan: null,
      updatedAt: null,
      pools: []
    }
  ]
}

function resolveAgyBin(): string {
  const fromEnv = process.env.AGY_COMMAND?.trim()
  if (fromEnv) return fromEnv
  const installed = join(getUserHome(), '.local', 'bin', 'agy')
  return existsSync(installed) ? installed : 'agy'
}

function resolveOrcaBin(): string {
  return process.env.ORCA_CLI_COMMAND?.trim() || 'orca'
}

function isCommandNotFound(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: unknown }).code === 'ENOENT')
}

function errorText(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; killed?: unknown; stderr?: unknown; message?: unknown }
    if (rec.code === 'ENOENT') return 'Command not found in PATH'
    if (rec.killed === true) return 'Command timed out'
    if (typeof rec.stderr === 'string' && rec.stderr.trim()) return rec.stderr.trim().split('\n').slice(-1)[0]
    if (typeof rec.message === 'string') return rec.message
  }
  return String(err)
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10))
}

const AGY_POOL_TITLES: Record<string, { id: QuotaPool['id']; title: string }> = {
  gemini: { id: 'antigravity:gemini', title: 'Gemini' },
  '3p': { id: 'antigravity:3p', title: 'Claude / GPT' }
}

/** 解析 `agy usage --json` 的输出；结构不符时抛错，由调用方展示。 */
export function parseAgyUsage(raw: unknown): QuotaPool[] {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!root) throw new Error('agy usage output is not a JSON object')
  if (root.status !== 'SUCCESS') {
    const reason = typeof root.response === 'string' && root.response.trim() ? root.response.trim() : String(root.status)
    throw new Error(`agy usage failed: ${reason}`)
  }
  const command = root.command as { data?: { groups?: unknown } } | undefined
  const groups = command?.data?.groups
  if (!Array.isArray(groups)) throw new Error('agy usage output missing command.data.groups')

  const pools: QuotaPool[] = []
  for (const group of groups) {
    const g = group as { name?: unknown; buckets?: unknown }
    if (!Array.isArray(g.buckets) || g.buckets.length === 0) continue
    const firstId = String((g.buckets[0] as { id?: unknown }).id ?? '')
    const prefix = firstId.slice(0, firstId.lastIndexOf('-'))
    const known = AGY_POOL_TITLES[prefix]
    if (!known) continue
    const windows: QuotaWindow[] = []
    for (const bucket of g.buckets) {
      const b = bucket as { window?: unknown; remaining_fraction?: unknown; reset_time?: unknown; disabled?: unknown }
      if (b.disabled === true) continue
      const kind: QuotaWindowKind | null = b.window === '5h' ? '5h' : b.window === 'weekly' ? 'weekly' : null
      if (!kind || typeof b.remaining_fraction !== 'number') continue
      const resetMs = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : Number.NaN
      windows.push({
        kind,
        remainingPercent: clampPercent(b.remaining_fraction * 100),
        // 1970-01-01 表示该窗口尚未开始计时（额度满）
        resetsAt: Number.isFinite(resetMs) && resetMs > 0 ? resetMs : null
      })
    }
    windows.sort((a, b) => windowOrder(a.kind) - windowOrder(b.kind))
    pools.push({ id: known.id, title: known.title, windows, money: null })
  }
  return pools
}

const WINDOW_ORDER: Record<QuotaWindowKind, number> = { '5h': 0, daily: 1, weekly: 2, monthly: 3 }

function windowOrder(kind: QuotaWindowKind): number {
  return WINDOW_ORDER[kind]
}

type CodexParsed = { pools: QuotaPool[]; plan: string | null; updatedAt: number | null }

/** 解析 `orca account list --json` 中 `rateLimits.codex`；不可用时抛出原因。 */
export function parseCodexRateLimits(result: unknown): CodexParsed {
  const rateLimits = (result as { rateLimits?: Record<string, unknown> } | null)?.rateLimits
  const codex = rateLimits?.codex as Record<string, unknown> | undefined
  if (!codex) throw new Error('Orca did not return Codex quota')
  if (codex.status !== 'ok') {
    throw new Error(typeof codex.error === 'string' && codex.error ? codex.error : `status ${String(codex.status)}`)
  }
  const windows: QuotaWindow[] = []
  const slots: Array<[string, QuotaWindowKind]> = [
    ['session', '5h'],
    ['weekly', 'weekly'],
    ['monthly', 'monthly']
  ]
  for (const [key, kind] of slots) {
    const w = codex[key] as { usedPercent?: unknown; resetsAt?: unknown } | null | undefined
    if (!w || typeof w.usedPercent !== 'number') continue
    windows.push({
      kind,
      remainingPercent: clampPercent(100 - w.usedPercent),
      resetsAt: typeof w.resetsAt === 'number' && w.resetsAt > 0 ? w.resetsAt : null
    })
  }
  const plan = typeof codex.planType === 'string' && codex.planType ? codex.planType : null
  return {
    pools: [{ id: 'codex', title: 'Codex', windows, money: null }],
    plan: plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null,
    updatedAt: typeof codex.updatedAt === 'number' ? codex.updatedAt : null
  }
}

export async function fetchAntigravityQuota(): Promise<QuotaProviderState> {
  const base: QuotaProviderState = {
    id: 'antigravity',
    name: 'Antigravity',
    status: 'ok',
    error: null,
    plan: null,
    updatedAt: Date.now(),
    pools: []
  }
  try {
    const { stdout } = await execFileAsync(resolveAgyBin(), ['usage', '--json'], {
      timeout: AGY_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024
    })
    return { ...base, pools: parseAgyUsage(JSON.parse(stdout)) }
  } catch (err) {
    if (isCommandNotFound(err)) {
      return { ...base, status: 'unavailable', error: 'agy_not_installed', updatedAt: null }
    }
    return { ...base, status: 'error', error: errorText(err) }
  }
}

function tightestRemainingFromRateLimit(rl: Record<string, unknown> | null | undefined): {
  remainingPercent: number | null
  plan: string | null
} {
  if (!rl || rl.status !== 'ok') return { remainingPercent: null, plan: null }
  const values: number[] = []
  for (const key of ['session', 'weekly', 'monthly']) {
    const w = rl[key] as { usedPercent?: unknown } | null | undefined
    if (w && typeof w.usedPercent === 'number' && Number.isFinite(w.usedPercent)) {
      values.push(clampPercent(100 - w.usedPercent))
    }
  }
  const rawPlan = typeof rl.planType === 'string' && rl.planType.trim() ? rl.planType.trim() : null
  return {
    remainingPercent: values.length > 0 ? Math.min(...values) : null,
    plan: rawPlan ? rawPlan.charAt(0).toUpperCase() + rawPlan.slice(1) : null
  }
}

function assignAccountShortLabels(entries: ManagedAccountView[]): ManagedAccountView[] {
  const prefixCounts = new Map<string, number>()
  const prefixes = entries.map((e) => {
    const raw = e.label.trim()
    const at = raw.indexOf('@')
    const p = at > 0 ? raw.slice(0, at) : raw
    prefixCounts.set(p, (prefixCounts.get(p) ?? 0) + 1)
    return p
  })
  return entries.map((e, i) => {
    const p = prefixes[i]
    const label = (prefixCounts.get(p) ?? 0) > 1 ? e.label : p
    return { ...e, label: label.length > 18 ? `${label.slice(0, 17)}…` : label }
  })
}

/** 从 `orca account list --json` 的 result 中解析各 Provider 的多账号与对应剩余额度。 */
export function parseManagedAccounts(result: unknown): ProviderAccountsState {
  const root = result && typeof result === 'object' ? (result as Record<string, unknown>) : null
  if (!root) return {}
  const rateLimits = (root.rateLimits && typeof root.rateLimits === 'object'
    ? (root.rateLimits as Record<string, unknown>)
    : {}) as Record<string, unknown>

  const out: ProviderAccountsState = {}

  const parseStandardProvider = (
    providerId: 'codex' | 'claude',
    inactiveKey: 'inactiveCodexAccounts' | 'inactiveClaudeAccounts',
    systemInactiveId: string
  ) => {
    const sec = root[providerId] as Record<string, unknown> | undefined
    if (!sec || typeof sec !== 'object') return
    const rawAccounts = Array.isArray(sec.accounts) ? (sec.accounts as Array<Record<string, unknown>>) : []
    const sys = sec.systemDefault as Record<string, unknown> | undefined
    const hasSystem = Boolean(sys && sys.hasAuth === true)
    const activeId = typeof sec.activeAccountId === 'string' && sec.activeAccountId.trim() ? sec.activeAccountId.trim() : null

    const inactiveMap = new Map<string, Record<string, unknown>>()
    const inactiveList = Array.isArray(rateLimits[inactiveKey])
      ? (rateLimits[inactiveKey] as Array<Record<string, unknown>>)
      : []
    for (const item of inactiveList) {
      if (item && typeof item.accountId === 'string' && item.rateLimits && typeof item.rateLimits === 'object') {
        inactiveMap.set(item.accountId, item.rateLimits as Record<string, unknown>)
      }
    }
    const activeRl = rateLimits[providerId] as Record<string, unknown> | undefined

    const list: ManagedAccountView[] = []
    for (const acc of rawAccounts) {
      const id = typeof acc.id === 'string' ? acc.id.trim() : ''
      if (!id) continue
      const email = typeof acc.email === 'string' && acc.email.trim() ? acc.email.trim() : ''
      const ws = typeof acc.workspaceLabel === 'string' && acc.workspaceLabel.trim() ? acc.workspaceLabel.trim() : ''
      const active = activeId === id
      const rl = active ? activeRl : inactiveMap.get(id)
      const q = tightestRemainingFromRateLimit(rl)
      const baseLabel = email || ws || id.slice(0, 8)
      const detail = [email || id, ws].filter(Boolean).join(' · ')
      list.push({
        id,
        label: baseLabel,
        detail,
        isSystem: false,
        active,
        remainingPercent: q.remainingPercent,
        plan: q.plan
      })
    }

    if (hasSystem) {
      const email = typeof sys?.email === 'string' && sys.email.trim() ? sys.email.trim() : ''
      const ws = typeof sys?.workspaceLabel === 'string' && sys.workspaceLabel.trim() ? sys.workspaceLabel.trim() : ''
      const active = activeId === null
      const rl = active ? activeRl : inactiveMap.get(systemInactiveId)
      const q = tightestRemainingFromRateLimit(rl)
      const baseLabel = email || 'System'
      const detail = [email || 'System default', ws].filter(Boolean).join(' · ')
      list.push({
        id: 'system',
        label: baseLabel,
        detail,
        isSystem: true,
        active,
        remainingPercent: q.remainingPercent,
        plan: q.plan
      })
    }

    if (list.length > 0) {
      out[providerId] = assignAccountShortLabels(list)
    }
  }

  parseStandardProvider('codex', 'inactiveCodexAccounts', 'codex-system-default')
  parseStandardProvider('claude', 'inactiveClaudeAccounts', 'claude-system-default')

  const agy = root.antigravity as Record<string, unknown> | undefined
  if (agy && typeof agy === 'object' && Array.isArray(agy.accounts)) {
    const selectedId =
      (typeof agy.selectedAccountId === 'string' && agy.selectedAccountId.trim()) ||
      (typeof agy.activeAccountId === 'string' && agy.activeAccountId.trim()) ||
      null
    const list: ManagedAccountView[] = []
    for (const raw of agy.accounts as Array<Record<string, unknown>>) {
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      if (!id) continue
      const email = typeof raw.email === 'string' && raw.email.trim() ? raw.email.trim() : ''
      const method = typeof raw.authMethod === 'string' && raw.authMethod.trim() ? raw.authMethod.trim() : ''
      list.push({
        id,
        label: email || id.slice(0, 8),
        detail: [email || id, method].filter(Boolean).join(' · '),
        isSystem: false,
        active: selectedId === id,
        remainingPercent: null,
        plan: null
      })
    }
    if (list.length > 0) {
      out.antigravity = assignAccountShortLabels(list)
    }
  }

  return out
}

const FETCHING_STATUSES = new Set(['fetching', 'loading', 'pending'])

export function isCodexRateLimitFetching(result: unknown): boolean {
  const rateLimits = (result as { rateLimits?: Record<string, unknown> } | null)?.rateLimits
  const codex = rateLimits?.codex as { status?: unknown } | undefined
  return typeof codex?.status === 'string' && FETCHING_STATUSES.has(codex.status)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function fetchCodexQuotaAndAccounts(opts: { maxAttempts?: number } = {}): Promise<{
  codex: QuotaProviderState
  accounts: ProviderAccountsState
  fetching: boolean
}> {
  const base: QuotaProviderState = {
    id: 'codex',
    name: 'Codex',
    status: 'ok',
    error: null,
    plan: null,
    updatedAt: Date.now(),
    pools: []
  }
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 2)
  let lastAccounts: ProviderAccountsState = {}

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const { stdout } = await execFileAsync(resolveOrcaBin(), ['account', 'list', '--json'], {
        timeout: ORCA_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024
      })
      const parsed = JSON.parse(stdout) as { ok?: unknown; result?: unknown; error?: { message?: unknown } }
      if (parsed.ok !== true) {
        throw new Error(typeof parsed.error?.message === 'string' ? parsed.error.message : 'orca account list failed')
      }
      lastAccounts = parseManagedAccounts(parsed.result)
      if (isCodexRateLimitFetching(parsed.result)) {
        if (attempt + 1 < maxAttempts) {
          await sleep(1200)
          continue
        }
        return {
          codex: { ...base, status: 'pending', error: null, updatedAt: null },
          accounts: lastAccounts,
          fetching: true
        }
      }
      try {
        const codex = parseCodexRateLimits(parsed.result)
        return {
          codex: { ...base, ...codex, updatedAt: codex.updatedAt ?? base.updatedAt },
          accounts: lastAccounts,
          fetching: false
        }
      } catch (err) {
        return { codex: { ...base, status: 'error', error: errorText(err) }, accounts: lastAccounts, fetching: false }
      }
    } catch (err) {
      if (isCommandNotFound(err)) {
        return {
          codex: { ...base, status: 'unavailable', error: 'orca_not_installed', updatedAt: null },
          accounts: {},
          fetching: false
        }
      }
      return { codex: { ...base, status: 'error', error: errorText(err) }, accounts: lastAccounts, fetching: false }
    }
  }

  return {
    codex: { ...base, status: 'pending', error: null, updatedAt: null },
    accounts: lastAccounts,
    fetching: true
  }
}

export async function fetchCodexQuota(): Promise<QuotaProviderState> {
  return (await fetchCodexQuotaAndAccounts()).codex
}

export async function selectOrcaAccount(agent: AccountProviderId, account: string): Promise<void> {
  const { stdout } = await execFileAsync(
    resolveOrcaBin(),
    ['account', 'select', '--agent', agent, '--account', account, '--json'],
    { timeout: ORCA_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 }
  )
  const parsed = JSON.parse(stdout) as { ok?: unknown; error?: { message?: unknown } }
  if (parsed.ok !== true) {
    throw new Error(typeof parsed.error?.message === 'string' ? parsed.error.message : 'orca account select failed')
  }
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const RELAY_WINDOWS: Record<string, QuotaWindowKind> = { '5h': '5h', '1d': 'daily', '7d': 'weekly' }

/**
 * 解析 sub2api `GET /v1/usage`：密钥设了限额（quota_limited）时是该密钥自身的额度与 5h/1d/7d 速率窗口；
 * 不设限额（unrestricted）时是账户钱包余额或订阅分组剩余。
 */
export function parseRelayUsage(raw: unknown, title: string): QuotaPool {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!r) throw new Error('/v1/usage did not return a JSON object')
  if (r.isValid !== true) {
    throw new Error(typeof r.status === 'string' ? `key status: ${r.status}` : 'invalid key')
  }
  const unit = typeof r.unit === 'string' && r.unit ? r.unit : 'USD'
  const quota = (r.quota ?? null) as Record<string, unknown> | null
  const remaining = num(quota?.remaining) ?? num(r.remaining)

  const windows: QuotaWindow[] = []
  if (Array.isArray(r.rate_limits)) {
    for (const item of r.rate_limits) {
      const w = item as Record<string, unknown>
      const kind = typeof w.window === 'string' ? RELAY_WINDOWS[w.window] : undefined
      const limit = num(w.limit)
      const left = num(w.remaining)
      if (!kind || !limit || left === null) continue
      const resetMs = typeof w.reset_at === 'string' ? Date.parse(w.reset_at) : Number.NaN
      windows.push({
        kind,
        remainingPercent: clampPercent((left / limit) * 100),
        resetsAt: Number.isFinite(resetMs) ? resetMs : null
      })
    }
    windows.sort((a, b) => windowOrder(a.kind) - windowOrder(b.kind))
  }

  const today = ((r.usage as Record<string, unknown> | undefined)?.today ?? null) as Record<string, unknown> | null
  const money: QuotaMoney | null =
    remaining === null
      ? null
      : {
          unit,
          remaining,
          limit: num(quota?.limit),
          basis: r.mode === 'quota_limited' ? 'quota_limited' : typeof r.planName === 'string' && r.planName ? r.planName : 'balance',
          todayCost: num(today?.actual_cost) ?? num(today?.cost),
          todayRequests: num(today?.requests)
        }
  if (!money && windows.length === 0) throw new Error('/v1/usage returned no quota or balance fields')
  return { id: 'relay', title, windows, money }
}

export async function fetchRelayQuota(url: string, key: string): Promise<QuotaProviderState> {
  const base: QuotaProviderState = {
    id: 'relay',
    name: 'Relay',
    status: 'ok',
    error: null,
    plan: null,
    updatedAt: Date.now(),
    pools: []
  }
  try {
    const endpoint = new URL('/v1/usage', url)
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS)
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 120)}`)
    return { ...base, pools: [parseRelayUsage(JSON.parse(text), endpoint.host)] }
  } catch (err) {
    return { ...base, status: 'error', error: errorText(err) }
  }
}
