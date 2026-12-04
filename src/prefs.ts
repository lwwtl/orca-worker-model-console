// 面板偏好与模型组织纯函数：配色皮肤、池显示与顺序、池内模型置顶（Pin Models）及自定义场景分组。
import type { Skin } from './i18n.ts'
import {
  DEFAULT_POOL_ORDER,
  QUOTA_POOLS,
  type DiscoveredModel,
  type ModelSpec,
  type QuotaPoolId
} from './protocol.ts'

export type CustomGroupItem = {
  agent: string
  model: string
  effort?: string
}

export type CustomModelGroup = {
  id: string
  name: string
  items: CustomGroupItem[]
}

export type PanelPrefs = {
  skin: Skin
  hiddenPools: QuotaPoolId[]
  poolOrder: QuotaPoolId[]
  showOffline: boolean
  showAllBots: boolean
  /** 用户是否已手动关闭首页新用户接入引导卡片。 */
  onboardingDismissed: boolean
  /** 每个额度池用户手动置顶的模型 ID 列表（按置顶顺序排列）。 */
  pinnedModels: Partial<Record<QuotaPoolId, string[]>>
  /** 用户自定义的模型场景分组（可跨额度池组合模型与常用档位）。 */
  groups: CustomModelGroup[]
}

export const DEFAULT_PREFS: PanelPrefs = {
  skin: 'sage',
  hiddenPools: [],
  poolOrder: [...DEFAULT_POOL_ORDER],
  showOffline: false,
  showAllBots: false,
  onboardingDismissed: false,
  pinnedModels: {},
  groups: []
}

export function isPoolId(v: unknown): v is QuotaPoolId {
  return typeof v === 'string' && v in QUOTA_POOLS
}

function parseGroupItem(raw: unknown): CustomGroupItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const agent = typeof r.agent === 'string' ? r.agent.trim() : ''
  const model = typeof r.model === 'string' ? r.model.trim() : ''
  const effort = typeof r.effort === 'string' ? r.effort.trim() : ''
  if (!agent || !model) return null
  return effort ? { agent, model, effort } : { agent, model }
}

function parseGroups(raw: unknown): CustomModelGroup[] {
  if (!Array.isArray(raw)) return []
  const out: CustomModelGroup[] = []
  const seenIds = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const r = entry as Record<string, unknown>
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : ''
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 24) : ''
    if (!id || !name || seenIds.has(id)) continue
    seenIds.add(id)
    const items: CustomGroupItem[] = []
    const seenModels = new Set<string>()
    if (Array.isArray(r.items)) {
      for (const rawItem of r.items) {
        const item = parseGroupItem(rawItem)
        if (!item) continue
        const k = `${item.agent}\u0000${item.model}`
        if (seenModels.has(k)) continue
        seenModels.add(k)
        items.push(item)
      }
    }
    out.push({ id, name, items })
  }
  return out
}

function parsePinnedModels(raw: unknown): Partial<Record<QuotaPoolId, string[]>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Partial<Record<QuotaPoolId, string[]>> = {}
  for (const [poolId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!isPoolId(poolId) || !Array.isArray(list)) continue
    const seen = new Set<string>()
    const cleaned: string[] = []
    for (const item of list) {
      if (typeof item !== 'string') continue
      const id = item.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      cleaned.push(id)
    }
    if (cleaned.length > 0) out[poolId] = cleaned
  }
  return out
}

export function parsePrefs(raw: unknown, base: PanelPrefs = DEFAULT_PREFS): PanelPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return structuredClone(base)
  const r = raw as Record<string, unknown>
  return {
    skin: r.skin === 'sage' || r.skin === 'warm' || r.skin === 'mist' ? r.skin : base.skin,
    hiddenPools: Array.isArray(r.hiddenPools) ? r.hiddenPools.filter(isPoolId) : [...base.hiddenPools],
    poolOrder: Array.isArray(r.poolOrder) ? r.poolOrder.filter(isPoolId) : [...base.poolOrder],
    showOffline: typeof r.showOffline === 'boolean' ? r.showOffline : base.showOffline,
    showAllBots: typeof r.showAllBots === 'boolean' ? r.showAllBots : base.showAllBots,
    onboardingDismissed: typeof r.onboardingDismissed === 'boolean' ? r.onboardingDismissed : base.onboardingDismissed,
    pinnedModels: r.pinnedModels !== undefined ? parsePinnedModels(r.pinnedModels) : structuredClone(base.pinnedModels),
    groups: r.groups !== undefined ? parseGroups(r.groups) : structuredClone(base.groups)
  }
}

// ───────────────────────── 池内模型置顶 ─────────────────────────

export function getManualPins(prefs: PanelPrefs, poolId: QuotaPoolId): string[] {
  return prefs.pinnedModels[poolId] ?? []
}

export function isModelPinned(prefs: PanelPrefs, poolId: QuotaPoolId, modelId: string): boolean {
  return getManualPins(prefs, poolId).includes(modelId)
}

export function togglePinnedModel(
  prefs: PanelPrefs,
  poolId: QuotaPoolId,
  modelId: string
): { prefs: PanelPrefs; pinned: boolean } {
  const cleanId = modelId.trim()
  if (!cleanId) return { prefs, pinned: false }
  const current = getManualPins(prefs, poolId)
  const exists = current.includes(cleanId)
  const nextList = exists ? current.filter((id) => id !== cleanId) : [...current, cleanId]
  const nextPins: Partial<Record<QuotaPoolId, string[]>> = { ...prefs.pinnedModels }
  if (nextList.length > 0) nextPins[poolId] = nextList
  else delete nextPins[poolId]
  return {
    prefs: { ...prefs, pinnedModels: nextPins },
    pinned: !exists
  }
}

export function resetPoolPins(prefs: PanelPrefs, poolId: QuotaPoolId): PanelPrefs {
  if (!prefs.pinnedModels[poolId]) return prefs
  const nextPins = { ...prefs.pinnedModels }
  delete nextPins[poolId]
  return { ...prefs, pinnedModels: nextPins }
}

/**
 * 计算某个额度池卡片首屏应露出的模型芯片：
 * - 一旦用户在该池手动置顶过模型：按用户置顶顺序展示，同时保证当前正在使用的模型与 7 天内新模型始终可见；
 * - 未手动置顶时：沿用智能默认（预设 / 正在使用 / 新模型；都没有时取目录前 3 个）。
 */
export function selectPoolChips(args: {
  poolId: QuotaPoolId
  agentId: string
  models: readonly DiscoveredModel[]
  prefs: PanelPrefs
  activeSpecs: readonly ModelSpec[]
  referencedSpecs: readonly ModelSpec[]
}): DiscoveredModel[] {
  const { poolId, agentId, models, prefs, activeSpecs, referencedSpecs } = args
  const manual = getManualPins(prefs, poolId)
  const byId = new Map(models.map((m) => [m.id, m]))

  if (manual.length > 0) {
    const out: DiscoveredModel[] = []
    const seen = new Set<string>()
    for (const id of manual) {
      if (seen.has(id)) continue
      seen.add(id)
      out.push(byId.get(id) ?? { id, label: id, efforts: [] })
    }
    const activeIds = new Set(activeSpecs.filter((s) => s.agent === agentId && s.model).map((s) => s.model as string))
    for (const m of models) {
      if (seen.has(m.id)) continue
      if (activeIds.has(m.id) || m.isNew) {
        seen.add(m.id)
        out.push(m)
      }
    }
    return out
  }

  const used = new Set(referencedSpecs.filter((s) => s.agent === agentId && s.model).map((s) => s.model as string))
  const auto = models.filter((m) => m.isNew || used.has(m.id))
  return auto.length > 0 ? auto : models.slice(0, 3)
}

// ───────────────────────── 自定义模型分组 ─────────────────────────

function makeGroupId(existing: readonly CustomModelGroup[]): string {
  const used = new Set(existing.map((g) => g.id))
  let id = `grp-${Date.now().toString(36)}`
  let seq = 1
  while (used.has(id)) {
    id = `grp-${Date.now().toString(36)}-${seq++}`
  }
  return id
}

export function createModelGroup(
  prefs: PanelPrefs,
  rawName: string,
  initialItem?: CustomGroupItem
): { prefs: PanelPrefs; group: CustomModelGroup } {
  const name = rawName.trim().slice(0, 24)
  if (!name) throw new Error('分组名称不能为空')
  const items: CustomGroupItem[] = []
  if (initialItem && initialItem.agent.trim() && initialItem.model.trim()) {
    const clean: CustomGroupItem = {
      agent: initialItem.agent.trim(),
      model: initialItem.model.trim(),
      ...(initialItem.effort?.trim() ? { effort: initialItem.effort.trim() } : {})
    }
    items.push(clean)
  }
  const group: CustomModelGroup = { id: makeGroupId(prefs.groups), name, items }
  return {
    prefs: { ...prefs, groups: [...prefs.groups, group] },
    group
  }
}

export function renameModelGroup(prefs: PanelPrefs, groupId: string, rawName: string): PanelPrefs {
  const name = rawName.trim().slice(0, 24)
  if (!name) throw new Error('分组名称不能为空')
  return {
    ...prefs,
    groups: prefs.groups.map((g) => (g.id === groupId ? { ...g, name } : g))
  }
}

export function deleteModelGroup(prefs: PanelPrefs, groupId: string): PanelPrefs {
  return {
    ...prefs,
    groups: prefs.groups.filter((g) => g.id !== groupId)
  }
}

export function moveModelGroup(prefs: PanelPrefs, groupId: string, delta: -1 | 1): PanelPrefs {
  const idx = prefs.groups.findIndex((g) => g.id === groupId)
  const target = idx + delta
  if (idx < 0 || target < 0 || target >= prefs.groups.length) return prefs
  const next = [...prefs.groups]
  const [moved] = next.splice(idx, 1)
  next.splice(target, 0, moved)
  return { ...prefs, groups: next }
}

export function groupHasModel(group: CustomModelGroup, agent: string, model: string): boolean {
  return group.items.some((item) => item.agent === agent && item.model === model)
}

export function addGroupItem(
  prefs: PanelPrefs,
  groupId: string,
  rawItem: CustomGroupItem
): { prefs: PanelPrefs; status: 'added' | 'updated' | 'missing' } {
  const agent = rawItem.agent.trim()
  const model = rawItem.model.trim()
  const effort = rawItem.effort?.trim()
  if (!agent || !model) throw new Error('请选择有效的 Agent 与模型')
  const clean: CustomGroupItem = effort ? { agent, model, effort } : { agent, model }

  let status: 'added' | 'updated' | 'missing' = 'missing'
  const groups = prefs.groups.map((g) => {
    if (g.id !== groupId) return g
    const existingIdx = g.items.findIndex((it) => it.agent === agent && it.model === model)
    if (existingIdx >= 0) {
      status = 'updated'
      const nextItems = [...g.items]
      nextItems[existingIdx] = clean
      return { ...g, items: nextItems }
    }
    status = 'added'
    return { ...g, items: [...g.items, clean] }
  })
  return { prefs: { ...prefs, groups }, status }
}

export function removeGroupItem(prefs: PanelPrefs, groupId: string, agent: string, model: string): PanelPrefs {
  return {
    ...prefs,
    groups: prefs.groups.map((g) =>
      g.id === groupId ? { ...g, items: g.items.filter((it) => !(it.agent === agent && it.model === model)) } : g
    )
  }
}

export function moveGroupItem(prefs: PanelPrefs, groupId: string, index: number, delta: -1 | 1): PanelPrefs {
  const target = index + delta
  return {
    ...prefs,
    groups: prefs.groups.map((g) => {
      if (g.id !== groupId || index < 0 || target < 0 || target >= g.items.length) return g
      const next = [...g.items]
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved)
      return { ...g, items: next }
    })
  }
}
