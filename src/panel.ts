// Worker 模型 HTML 面板：按额度池与自定义分组组织模型切换，支持池内模型置顶、MCP/Skill/SOUL 接入中心与完整中英双语。
// 渲染方式：状态变化后整体生成 HTML，再与现有 DOM 逐节点比对更新，保留输入焦点、折叠状态与 CSS 过渡。
import { createDict, detectBrowserLocale, type Dict, type Skin } from './i18n.ts'
import {
  addGroupItem,
  createModelGroup,
  DEFAULT_PREFS,
  deleteModelGroup,
  getManualPins,
  groupHasModel,
  isModelPinned,
  isPoolId,
  moveGroupItem,
  moveModelGroup,
  parsePrefs,
  removeGroupItem,
  renameModelGroup,
  resetPoolPins,
  selectPoolChips,
  togglePinnedModel,
  type CustomModelGroup,
  type PanelPrefs
} from './prefs.ts'
import {
  botDefaultShadowed,
  botHasOwnSetting,
  DEFAULT_POOL_ORDER,
  findQuotaPool,
  formatMoney,
  poolHeadline,
  poolRemainingPercent,
  QUOTA_INTERVAL_OPTIONS,
  QUOTA_POOLS,
  quotaPoolIdForSpec,
  shortModelLabel,
  type AccountProviderId,
  type ConfigAction,
  type ConfiguredChatView,
  type DashboardSnapshot,
  type DiscoveredAgent,
  type DiscoveredBotView,
  type DiscoveredChat,
  type DiscoveredModel,
  type Locale,
  type LocalePref,
  type ModelSpec,
  type QuotaPool,
  type QuotaPoolId,
  type QuotaProviderState,
  type QuotaWindow,
  type SetupPolicy,
  type SkillTargetId,
  type WorktreePolicy
} from './protocol.ts'

type DraftSpec = { agent: string; model: string; effort: string; customModel: boolean }
type DraftKey = 'default' | 'fallback' | 'preset' | 'bot' | 'group' | 'chat' | 'chatFallback'
type PickerTarget = 'global' | 'bot' | 'chat'
type SwitchMode = 'today' | 'date' | 'permanent' | 'default'
type PickerAnchor = { kind: 'pool'; poolId: QuotaPoolId } | { kind: 'group'; groupId: string }
type PageId = 'dashboard' | 'settings'
type SettingsTab = 'models' | 'quotas' | 'integration' | 'appearance'
type BotChatCache = {
  loading: boolean
  error: string | null
  supported: boolean
  chats: DiscoveredChat[]
  cachedAt: number | null
}
type Picker = {
  anchor: PickerAnchor
  pool: QuotaPoolId | null
  agent: string
  model: string
  effort: string
  target: PickerTarget
  mode: SwitchMode
  botKey: string
  chatId: string
  chatQuery: string
  expires: string
  note: string
}
type Level = 'ok' | 'warn' | 'bad' | null

const PREFS_KEY = 'panel.prefs'
const NONE = '__none__'
const CHAT_LIST_LIMIT = 25
const BOT_CHATS_TTL_MS = 30_000
const EMPTY_DRAFT: DraftSpec = { agent: '', model: '', effort: '', customModel: false }
const SKIN_SWATCH: Record<Skin, string[]> = {
  sage: ['#e8ece7', '#9fb3a1', '#cdb98f', '#c79d94'],
  warm: ['#ece8e1', '#a9b29b', '#d0b891', '#c8998f'],
  mist: ['#e9eaed', '#a2aeb0', '#c9b99f', '#c4a2a0']
}

const ui = {
  snap: null as DashboardSnapshot | null,
  page: 'dashboard' as PageId,
  settingsTab: 'models' as SettingsTab,
  busy: false,
  refreshing: false,
  error: null as string | null,
  notice: null as string | null,
  noticeTimer: null as ReturnType<typeof setTimeout> | null,
  prefs: structuredClone(DEFAULT_PREFS) as PanelPrefs,
  reordering: false,
  picker: null as Picker | null,
  quickGroupOpen: false,
  quickGroupName: '',
  morePool: null as QuotaPoolId | null,
  moreQuery: '',
  editingBot: null as string | null,
  botMode: 'today' as SwitchMode,
  botExpires: '',
  botNote: '',
  botChats: {} as Record<string, BotChatCache>,
  botChatsSeq: {} as Record<string, number>,
  addingChatForBot: null as string | null,
  botChatQuery: '',
  editingChat: null as { botKey: string; chatId: string } | null,
  chatMode: 'today' as SwitchMode,
  chatExpires: '',
  chatNote: '',
  editingChatFallback: false,
  editingRule: null as null | 'default' | 'fallback',
  addingPreset: false,
  drafts: {
    default: EMPTY_DRAFT,
    fallback: EMPTY_DRAFT,
    preset: EMPTY_DRAFT,
    bot: EMPTY_DRAFT,
    group: EMPTY_DRAFT,
    chat: EMPTY_DRAFT,
    chatFallback: EMPTY_DRAFT
  } as Record<DraftKey, DraftSpec>,
  seeded: false,
  presetName: '',
  newGroupName: '',
  renamingGroupId: null as string | null,
  renameGroupDraft: '',
  addingGroupId: null as string | null,
  relayUrl: '',
  relayKey: '',
  soulPreview: null as { botKey: string; block: string } | null
}

function currentLocale(): Locale {
  return ui.snap?.locale ?? detectBrowserLocale()
}

function dict(): Dict {
  return createDict(currentLocale())
}

function setNotice(message: string | null): void {
  if (ui.noticeTimer) {
    clearTimeout(ui.noticeTimer)
    ui.noticeTimer = null
  }
  ui.notice = message
  if (message) {
    ui.noticeTimer = setTimeout(() => {
      ui.notice = null
      ui.noticeTimer = null
      render()
    }, 4500)
  }
}

// ───────────────────────── 模型与草稿 ─────────────────────────

function findAgent(agents: readonly DiscoveredAgent[], agentId: string): DiscoveredAgent | undefined {
  return agents.find((a) => a.id === agentId)
}

function findModel(agent: DiscoveredAgent | undefined, modelId: string): DiscoveredModel | undefined {
  return agent?.models.find((m) => m.id === modelId)
}

function preferredEffort(model: DiscoveredModel | undefined): string {
  if (!model) return ''
  return (
    model.efforts.find((e) => e.value === 'high')?.value ??
    model.efforts.find((e) => e.value === 'medium')?.value ??
    model.efforts[0]?.value ??
    ''
  )
}

function draftFromSpec(spec: ModelSpec, agents: readonly DiscoveredAgent[]): DraftSpec {
  const agent = findAgent(agents, spec.agent)
  const model = spec.model ?? ''
  const customModel = Boolean(model) && Boolean(agent && agent.models.length > 0 && !findModel(agent, model))
  return { agent: spec.agent, model, effort: spec.effort ?? '', customModel }
}

function onAgentChange(nextAgentId: string, agents: readonly DiscoveredAgent[]): DraftSpec {
  const agent = findAgent(agents, nextAgentId)
  const first = agent?.models.find((m) => m.isDefault) ?? agent?.models[0]
  if (!first) return { agent: nextAgentId, model: '', effort: '', customModel: true }
  return { agent: nextAgentId, model: first.id, effort: preferredEffort(first), customModel: false }
}

function onModelChange(draft: DraftSpec, nextModelId: string, agents: readonly DiscoveredAgent[]): DraftSpec {
  const model = findModel(findAgent(agents, draft.agent), nextModelId)
  if (!model) return { ...draft, model: nextModelId }
  const effort = model.efforts.some((e) => e.value === draft.effort) ? draft.effort : preferredEffort(model)
  return { ...draft, model: nextModelId, effort, customModel: false }
}

function draftToSpec(draft: DraftSpec): ModelSpec {
  const spec: ModelSpec = { agent: draft.agent.trim() }
  if (draft.model.trim()) {
    spec.model = draft.model.trim()
    if (draft.effort.trim()) spec.effort = draft.effort.trim()
  }
  return spec
}

function specEquals(a: ModelSpec, b: ModelSpec): boolean {
  return a.agent === b.agent && (a.model || '') === (b.model || '') && (a.effort || '') === (b.effort || '')
}

function modelTitle(spec: ModelSpec, agents: readonly DiscoveredAgent[]): string {
  const model = spec.model ? findModel(findAgent(agents, spec.agent), spec.model) : undefined
  return model?.label ?? spec.model ?? spec.agent
}

function specSummary(spec: ModelSpec, agents: readonly DiscoveredAgent[]): string {
  return `${modelTitle(spec, agents)}${spec.effort ? ` · ${spec.effort}` : ''}`
}

function seedDrafts(snap: DashboardSnapshot): void {
  ui.drafts.default = draftFromSpec(snap.config.default, snap.agents)
  ui.drafts.fallback = draftFromSpec(snap.config.fallback, snap.agents)
  ui.drafts.preset = draftFromSpec(snap.config.default, snap.agents)
  ui.drafts.group = draftFromSpec(snap.globalEffective, snap.agents)
  ui.relayUrl = snap.relay.url ?? ''
  ui.seeded = true
}

// ───────────────────────── 与 Worker 通信 ─────────────────────────

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function acceptSnapshot(snap: DashboardSnapshot): void {
  ui.snap = snap
  if (typeof document !== 'undefined') {
    document.documentElement.lang = snap.locale === 'zh' ? 'zh-CN' : 'en'
  }
  if (!ui.seeded) seedDrafts(snap)
}

async function call(run: () => Promise<DashboardSnapshot>, notice: string | null, flag: 'busy' | 'refreshing' = 'busy'): Promise<boolean> {
  ui[flag] = true
  ui.error = null
  if (notice) setNotice(null)
  render()
  try {
    acceptSnapshot(await run())
    if (notice) setNotice(notice)
    return true
  } catch (err) {
    ui.error = errorMessage(err)
    return false
  } finally {
    ui[flag] = false
    render()
  }
}

async function loadState(refresh: boolean): Promise<void> {
  const openChatBots = new Set<string>()
  if (refresh) {
    if (ui.picker?.target === 'chat' && ui.picker.botKey) openChatBots.add(ui.picker.botKey)
    if (ui.addingChatForBot) openChatBots.add(ui.addingChatForBot)
    if (ui.editingBot && ui.botChats[ui.editingBot]) openChatBots.add(ui.editingBot)
    for (const [k, entry] of Object.entries(ui.botChats)) {
      ui.botChats[k] = { ...entry, cachedAt: null }
      ui.botChatsSeq[k] = (ui.botChatsSeq[k] ?? 0) + 1
    }
  }
  const ok = await call(() => orca.plugin.request(refresh ? 'state.refresh' : 'state.get'), null, refresh ? 'refreshing' : 'busy')
  if (!ok || !ui.snap) return
  if (!refresh && ui.snap.localePref === 'auto') {
    const browserLocale = detectBrowserLocale()
    if (browserLocale !== ui.snap.locale) {
      void orca.plugin.request('locale.configure', { pref: 'auto', detected: browserLocale }).then((next) => {
        acceptSnapshot(next)
        render()
      })
    }
  }
  if (refresh) {
    for (const botKey of openChatBots) {
      loadBotChats(botKey, true)
    }
    setNotice(dict().refreshedNotice(ui.snap.bots.length, ui.snap.agents.length))
    render()
  }
}

function loadBotChats(botKey: string, force = false): void {
  if (!botKey) return
  const existing = ui.botChats[botKey]
  if (!force && existing) {
    if (existing.loading) return
    if (existing.cachedAt && Date.now() - existing.cachedAt < BOT_CHATS_TTL_MS && !existing.error) return
  }
  const seq = (ui.botChatsSeq[botKey] ?? 0) + 1
  ui.botChatsSeq[botKey] = seq
  ui.botChats[botKey] = {
    loading: true,
    error: null,
    supported: existing?.supported ?? true,
    chats: existing?.chats ?? [],
    cachedAt: existing?.cachedAt ?? null
  }
  render()
  void orca.plugin
    .request('bot.chats', { botKey, force })
    .then((res) => {
      if (ui.botChatsSeq[botKey] !== seq) return
      ui.botChats[botKey] = {
        loading: false,
        error: res.error,
        supported: res.supported,
        chats: res.chats,
        cachedAt: res.cachedAt
      }
      if (ui.picker?.target === 'chat' && ui.picker.botKey === botKey && !ui.picker.chatId && res.chats.length > 0) {
        const homeChat = res.chats.find((c) => c.home) ?? res.chats[0]
        ui.picker = { ...ui.picker, chatId: homeChat.id }
      }
      render()
    })
    .catch((err: unknown) => {
      if (ui.botChatsSeq[botKey] !== seq) return
      ui.botChats[botKey] = {
        loading: false,
        error: errorMessage(err),
        supported: true,
        chats: existing?.chats ?? [],
        cachedAt: null
      }
      render()
    })
}

async function runAction(action: ConfigAction, successMessage: string): Promise<boolean> {
  // 剔除任何值为 undefined 的键，避免触发 Orca 宿主严格 JsonValue Schema 校验报 `input: Invalid input`
  const payload = JSON.parse(JSON.stringify(action)) as ConfigAction
  const ok = await call(() => orca.plugin.request('config.apply', payload), successMessage)
  if (ok && ui.snap) {
    seedDrafts(ui.snap)
    render()
  }
  return ok
}

function saveRelay(): void {
  const key = ui.relayKey.trim()
  void call(() => orca.plugin.request('relay.configure', { url: ui.relayUrl, ...(key ? { key } : {}) }), dict().relaySavedNotice).then(
    (ok) => {
      if (!ok) return
      ui.relayKey = ''
      render()
    }
  )
}

function clearRelay(): void {
  void call(() => orca.plugin.request('relay.clear'), dict().relayClearedNotice).then((ok) => {
    if (!ok) return
    ui.relayUrl = ''
    ui.relayKey = ''
    render()
  })
}

function saveQuotaInterval(minutes: number): void {
  const d = dict()
  void call(() => orca.plugin.request('quota.configure', { intervalMinutes: minutes }), d.quotaIntervalNotice(d.intervalLabel(minutes)))
}

function saveLocalePref(pref: LocalePref): void {
  void call(() => orca.plugin.request('locale.configure', { pref, detected: detectBrowserLocale() }), null)
}

// ───────────────────────── 面板偏好持久化 ─────────────────────────

function savePrefs(next: PanelPrefs): void {
  ui.prefs = next
  applySkin()
  render()
  orca.storage.set(PREFS_KEY, ui.prefs).catch((err: unknown) => {
    ui.error = dict().prefsSaveError(errorMessage(err))
    render()
  })
}

function updatePrefs(patch: Partial<PanelPrefs>): void {
  savePrefs({ ...ui.prefs, ...patch })
}

function applySkin(): void {
  document.documentElement.dataset.skin = ui.prefs.skin
}

function orderedPools(): QuotaPoolId[] {
  const stored = ui.prefs.poolOrder
  return [...stored, ...DEFAULT_POOL_ORDER.filter((id) => !stored.includes(id))]
}

function visiblePoolIds(): QuotaPoolId[] {
  return orderedPools().filter((id) => !ui.prefs.hiddenPools.includes(id))
}

function movePool(id: QuotaPoolId, delta: number): void {
  const visible = visiblePoolIds()
  const neighbor = visible[visible.indexOf(id) + delta]
  if (!neighbor) return
  const next = orderedPools()
  const a = next.indexOf(id)
  const b = next.indexOf(neighbor)
  next[a] = neighbor
  next[b] = id
  updatePrefs({ poolOrder: next })
}

function setPoolVisible(id: QuotaPoolId, visible: boolean): void {
  const hidden = ui.prefs.hiddenPools.filter((h) => h !== id)
  updatePrefs({ hiddenPools: visible ? hidden : [...hidden, id] })
}

// ───────────────────────── 展示辅助 ─────────────────────────

function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

function attrs(map: Record<string, string | number | boolean | null | undefined>): string {
  return Object.entries(map)
    .filter(([, v]) => v !== false && v !== null && v !== undefined)
    .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`))
    .join('')
}

function level(percent: number | null): Level {
  if (percent === null) return null
  if (percent < 10) return 'bad'
  if (percent < 25) return 'warn'
  return 'ok'
}

function lvlClass(l: Level): string {
  return l ? `lvl-${l}` : ''
}

function formatHm(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function onlineBots(snap: DashboardSnapshot): DiscoveredBotView[] {
  return snap.bots.filter((b) => b.online)
}

function visibleBots(snap: DashboardSnapshot): DiscoveredBotView[] {
  return ui.prefs.showOffline ? snap.bots : snap.bots.filter((b) => b.online)
}

function activeSpecs(snap: DashboardSnapshot): ModelSpec[] {
  return [
    snap.globalEffective,
    ...snap.bots.filter(botHasOwnSetting).flatMap((b) => [b.effective, ...b.chats.map((c) => c.effective)])
  ]
}

function referencedSpecs(snap: DashboardSnapshot): ModelSpec[] {
  return [
    snap.globalEffective,
    snap.config.default,
    ...Object.values(snap.config.presets),
    ...snap.bots.filter(botHasOwnSetting).flatMap((b) => [b.effective, ...b.chats.map((c) => c.effective)])
  ]
}

function poolModels(snap: DashboardSnapshot, poolId: QuotaPoolId): DiscoveredModel[] {
  const agentId = QUOTA_POOLS[poolId].agent
  const agent = findAgent(snap.agents, agentId)
  const models = (agent?.models ?? []).filter((m) => quotaPoolIdForSpec({ agent: agentId, model: m.id }) === poolId)
  const seen = new Set(models.map((m) => m.id))
  for (const spec of referencedSpecs(snap)) {
    if (spec.agent !== agentId || !spec.model || quotaPoolIdForSpec(spec) !== poolId) continue
    if (!seen.has(spec.model)) {
      seen.add(spec.model)
      models.push({ id: spec.model, label: spec.model, efforts: [] })
    }
  }
  for (const pinnedId of getManualPins(ui.prefs, poolId)) {
    if (!seen.has(pinnedId)) {
      seen.add(pinnedId)
      models.push({ id: pinnedId, label: pinnedId, efforts: [] })
    }
  }
  return models
}

function findPool(snap: DashboardSnapshot, poolId: QuotaPoolId): { provider: QuotaProviderState | undefined; pool: QuotaPool | null } {
  const provider = snap.quota.providers.find((p) => p.id === QUOTA_POOLS[poolId].provider)
  return { provider, pool: provider?.pools.find((p) => p.id === poolId) ?? null }
}

function agentBadgeName(spec: ModelSpec, snap: DashboardSnapshot, d: Dict): string {
  const poolId = quotaPoolIdForSpec(spec)
  if (poolId === 'relay') return d.locale === 'zh' ? 'Claude · 中转站' : 'Claude · Relay'
  if (poolId === 'antigravity:3p') return 'Antigravity · 3P'
  if (poolId === 'antigravity:gemini') return 'Antigravity'
  const found = findAgent(snap.agents, spec.agent)
  return found?.name ?? spec.agent
}

function sameAnchor(a: PickerAnchor, b: PickerAnchor): boolean {
  return a.kind === 'pool' && b.kind === 'pool'
    ? a.poolId === b.poolId
    : a.kind === 'group' && b.kind === 'group' && a.groupId === b.groupId
}

function openPicker(
  snap: DashboardSnapshot,
  anchor: PickerAnchor,
  agentId: string,
  modelId: string,
  presetEffort?: string
): void {
  const model = findModel(findAgent(snap.agents, agentId), modelId)
  const current = snap.globalEffective
  const effort =
    presetEffort ??
    (current.agent === agentId && current.model === modelId && current.effort ? current.effort : preferredEffort(model))
  const same = ui.picker !== null && sameAnchor(ui.picker.anchor, anchor) && ui.picker.agent === agentId && ui.picker.model === modelId
  ui.picker = same
    ? null
    : {
        anchor,
        pool: quotaPoolIdForSpec({ agent: agentId, model: modelId }),
        agent: agentId,
        model: modelId,
        effort,
        target: 'global',
        mode: 'today',
        botKey: onlineBots(snap)[0]?.key ?? snap.bots[0]?.key ?? '',
        chatId: '',
        chatQuery: '',
        expires: snap.today,
        note: ''
      }
  ui.quickGroupOpen = false
  ui.quickGroupName = ''
  ui.morePool = null
  ui.moreQuery = ''
}

function resolveChatDisplayTitle(snap: DashboardSnapshot, botKey: string, chatId: string): string {
  const live = ui.botChats[botKey]?.chats.find((c) => c.id === chatId)?.title
  if (live) return live
  const saved = snap.bots.find((b) => b.key === botKey)?.chats.find((c) => c.chatId === chatId)?.title
  return saved || chatId
}

function applyPicker(snap: DashboardSnapshot, picker: Picker): void {
  const d = dict()
  if (picker.mode === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(picker.expires.trim())) {
    ui.error = d.invalidDateError
    render()
    return
  }
  const spec: ModelSpec = { agent: picker.agent, model: picker.model, ...(picker.effort ? { effort: picker.effort } : {}) }
  const label = specSummary(spec, snap.agents)
  const note = picker.note.trim() || undefined
  const expires = picker.mode === 'date' ? picker.expires.trim() : undefined

  let action: ConfigAction
  let targetLabel: string
  if (picker.target === 'chat') {
    const bot = snap.bots.find((b) => b.key === picker.botKey)
    const chatTitle = resolveChatDisplayTitle(snap, picker.botKey, picker.chatId)
    targetLabel = `${bot?.name ?? picker.botKey} / ${chatTitle}`
    action =
      picker.mode === 'default'
        ? { type: 'setChatDefault', botKey: picker.botKey, chatId: picker.chatId, title: chatTitle, spec }
        : {
            type: 'setChatOverride',
            botKey: picker.botKey,
            chatId: picker.chatId,
            title: chatTitle,
            spec,
            mode: picker.mode,
            ...(expires ? { expires } : {}),
            ...(note ? { note } : {})
          }
  } else if (picker.target === 'bot') {
    const name = snap.bots.find((b) => b.key === picker.botKey)?.name ?? picker.botKey
    targetLabel = name
    action =
      picker.mode === 'default'
        ? { type: 'setBotDefault', botKey: picker.botKey, spec }
        : {
            type: 'setBotOverride',
            botKey: picker.botKey,
            spec,
            mode: picker.mode,
            ...(expires ? { expires } : {}),
            ...(note ? { note } : {})
          }
  } else {
    targetLabel = d.allBots
    action =
      picker.mode === 'default'
        ? { type: 'setGlobalDefault', spec, clearOverride: true }
        : {
            type: 'setGlobalOverride',
            spec,
            mode: picker.mode,
            ...(expires ? { expires } : {}),
            ...(note ? { note } : {})
          }
  }

  void runAction(action, d.appliedNotice(targetLabel, picker.mode, label, expires)).then((ok) => {
    if (!ok) return
    ui.picker = null
    render()
  })
}

// ───────────────────────── 图标 ─────────────────────────

const ICON = {
  refresh:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  settings:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 3 14.9 8.9 21.4 9.8 16.7 14.4 17.8 20.9 12 17.8 6.2 20.9 7.3 14.4 2.6 9.8 9.1 8.9 12 3"/></svg>',
  starFilled:
    '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 3 14.9 8.9 21.4 9.8 16.7 14.4 17.8 20.9 12 17.8 6.2 20.9 7.3 14.4 2.6 9.8 9.1 8.9 12 3"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  branch:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 10.5c0 4-3 5-12 5"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>'
}

// ───────────────────────── 小部件 ─────────────────────────

function button(label: string, act: string, opts: { cls?: string; data?: Record<string, string>; disabled?: boolean; title?: string; icon?: string } = {}): string {
  const data = Object.entries(opts.data ?? {})
    .map(([k, v]) => ` data-${k}="${esc(v)}"`)
    .join('')
  return `<button type="button" class="btn ${opts.cls ?? ''}" data-act="${act}"${data}${attrs({ disabled: opts.disabled, title: opts.title })}>${opts.icon ?? ''}${esc(label)}</button>`
}

function selectField(label: string, on: string, value: string, options: { value: string; label: string }[], extra: Record<string, string> = {}, disabled = false): string {
  const data = Object.entries(extra)
    .map(([k, v]) => ` data-${k}="${esc(v)}"`)
    .join('')
  const opts = options.map((o) => `<option${attrs({ value: o.value, selected: o.value === value })}>${esc(o.label)}</option>`).join('')
  return `<label class="field"><span>${esc(label)}</span><select class="select" data-on="${on}"${data}${attrs({ disabled, 'aria-label': label })}>${opts}</select></label>`
}

function inputField(
  label: string,
  on: string,
  value: string,
  opts: { placeholder?: string; type?: string; extra?: Record<string, string>; disabled?: boolean; maxlength?: number; min?: string } = {}
): string {
  const data = Object.entries(opts.extra ?? {})
    .map(([k, v]) => ` data-${k}="${esc(v)}"`)
    .join('')
  return `<label class="field"><span>${esc(label)}</span><input class="input" data-on="${on}"${data}${attrs({
    type: opts.type ?? 'text',
    value,
    placeholder: opts.placeholder,
    disabled: opts.disabled,
    maxlength: opts.maxlength,
    min: opts.min,
    autocomplete: 'off',
    spellcheck: 'false'
  })} /></label>`
}

function switchField(label: string, on: string, checked: boolean, extra: Record<string, string> = {}): string {
  const data = Object.entries(extra)
    .map(([k, v]) => ` data-${k}="${esc(v)}"`)
    .join('')
  return `<label class="switch"><span>${esc(label)}</span><input type="checkbox" role="switch" data-on="${on}"${data}${attrs({ checked, 'aria-label': label })} /></label>`
}

function hasIntegrationAttention(snap: DashboardSnapshot): boolean {
  if (!snap.integration.mcpReady) return true
  if (snap.integration.skills.some((s) => s.state === 'outdated')) return true
  return snap.bots.some((b) => b.online && b.hasSoulFile && (b.soulStatus === 'none' || b.soulStatus === 'outdated'))
}

function openSettings(tab?: SettingsTab, focusId?: string): void {
  ui.page = 'settings'
  if (tab) ui.settingsTab = tab
  ui.picker = null
  ui.reordering = false
  window.scrollTo({ top: 0 })
  if (focusId) {
    requestAnimationFrame(() => {
      const target = document.getElementById(focusId)
      if (!target) return
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      target.classList.remove('flash')
      void target.offsetWidth
      target.classList.add('flash')
    })
  }
}

// ───────────────────────── 额度读数 ─────────────────────────

function meter(percent: number): string {
  const skin = ui.prefs.skin
  const l = lvlClass(level(percent))
  const p = Math.max(0, Math.min(100, percent))
  if (skin === 'mist') return ''
  if (skin === 'warm') {
    const filled = Math.ceil(p / 10)
    return `<div class="segs ${l}">${Array.from({ length: 10 }, (_, i) => `<i class="${i < filled ? 'on' : ''}" style="--d:${i}"></i>`).join('')}</div>`
  }
  return `<div class="bar ${l}"><i style="width:${p}%"></i></div>`
}

function windowView(w: QuotaWindow, d: Dict): string {
  const pct = Math.round(w.remainingPercent)
  const l = lvlClass(level(pct))
  if (ui.prefs.skin === 'mist') {
    return `<div class="win"><div class="r"><span>${esc(d.windowLabel(w.kind))}</span></div><div class="nm ${l}"><span class="dot"></span><span class="lvl-txt">${pct}%</span></div><small>${esc(d.formatReset(w.resetsAt))}</small></div>`
  }
  return `<div class="win"><div class="r"><span>${esc(d.windowLabel(w.kind))}</span><b class="lvl-txt ${l}">${pct}%</b></div>${meter(pct)}<small>${esc(d.formatReset(w.resetsAt))}</small></div>`
}

function moneyView(pool: QuotaPool, d: Dict): string {
  const money = pool.money
  if (!money) return ''
  const basisLabel = d.moneyBasis(money.basis)
  const today = money.todayCost !== null ? d.todayUsage(formatMoney(money.todayCost, money.unit), money.todayRequests) : null
  const pct = money.limit ? Math.round((money.remaining / money.limit) * 100) : null
  const l = lvlClass(level(pct))
  if (money.limit !== null) {
    const head = `<div class="r row between xs"><span class="mut">${esc(`${basisLabel} ${formatMoney(money.limit, money.unit)}`)}</span><b class="lvl-txt ${l}">${esc(d.remainingShort(formatMoney(money.remaining, money.unit)))}</b></div>`
    return `<div class="money win">${head}${pct !== null ? meter(pct) : ''}${today ? `<small>${esc(today)}</small>` : ''}</div>`
  }
  const amount = `<span class="${ui.prefs.skin === 'mist' ? 'nm sm' : 'big'}">${esc(formatMoney(money.remaining, money.unit))}</span>`
  return `<div class="money win"><div class="money-inline"><div class="row" style="align-items:baseline">${amount}<small>${esc(basisLabel)}</small></div>${today ? `<small>${esc(today)}</small>` : ''}</div></div>`
}

function poolBody(poolId: QuotaPoolId, provider: QuotaProviderState | undefined, pool: QuotaPool | null, d: Dict): string {
  if (!provider || provider.status === 'pending') {
    return `<div class="stack tight" aria-label="${esc(d.fetchingQuota(d.poolTitle(poolId)))}"><div class="sk line" style="width:70%"></div><div class="sk line" style="width:45%"></div></div>`
  }
  if (provider.status === 'unconfigured') {
    return `<div class="row wrap"><small class="xs">${esc(d.relayUnconfigured)}</small>${button(d.configureRelayNow, 'open-relay-sec', { cls: 'link' })}</div>`
  }
  if (provider.status === 'unavailable') {
    return `<small class="xs">${esc(d.providerUnavailable(provider.error))}</small>`
  }
  if (provider.status === 'error') {
    return `<div class="xs" style="color:var(--bad-fg)">${esc(d.quotaErrorPrefix(provider.error ?? ''))}</div>`
  }
  if (!pool) return `<small class="xs">${esc(d.noPoolData)}</small>`
  const wins = pool.windows.length > 0 ? `<div class="wins ${pool.windows.length > 1 ? 'two' : ''}">${pool.windows.map((w) => windowView(w, d)).join('')}</div>` : ''
  return wins + moneyView(pool, d)
}

// ───────────────────────── 热更新横幅与新用户引导 ─────────────────────────

function updateBanner(snap: DashboardSnapshot, d: Dict): string {
  if (!snap.updatedFromVersion) return ''
  const outdatedSkills = snap.integration.skills.filter((s) => s.state === 'outdated').length
  const outdatedBots = snap.bots.filter(
    (b) => b.online && b.hasSoulFile && (b.soulStatus === 'outdated' || b.soulStatus === 'legacy')
  ).length
  const hasPending = outdatedSkills > 0 || outdatedBots > 0
  const detail = `${d.updatedAutoMcp(snap.mcpRuntimeUpdated)} ${
    hasPending ? d.updatedPendingItems(outdatedSkills, outdatedBots) : d.updatedAllFresh
  }`
  const actions = hasPending
    ? `<div class="row wrap end">
        ${button(d.openIntegrationSettings, 'open-soul-sec')}
        ${button(d.gotIt, 'ack-update', { disabled: ui.busy })}
        ${button(d.syncAllNow, 'sync-all-integration', { cls: 'primary', icon: ICON.check, disabled: ui.busy })}
      </div>`
    : `<div class="row end">${button(d.gotIt, 'ack-update', { cls: 'outline', disabled: ui.busy })}</div>`

  return `<section class="upd-banner" data-key="update-banner" role="status">
    <div class="row between wrap">
      <div class="row wrap">
        <span class="upd-title">${esc(d.updatedTitle(snap.pluginVersion))}</span>
        <span class="tag acc-pill">${esc(`v${snap.updatedFromVersion} → v${snap.pluginVersion}`)}</span>
      </div>
      <button type="button" class="ib sm" data-act="ack-update" title="${esc(d.close)}" aria-label="${esc(d.close)}"${attrs({ disabled: ui.busy })}>${ICON.close}</button>
    </div>
    <span class="faint">${esc(detail)}</span>
    ${actions}
  </section>`
}

function onboardingCard(snap: DashboardSnapshot, d: Dict): string {
  if (ui.prefs.onboardingDismissed || ui.reordering) return ''
  const localBots = snap.bots.filter((b) => b.online && b.hasSoulFile)
  const pendingBots = localBots.filter((b) => b.soulStatus !== 'managed')
  const mcpDone = snap.integration.mcpReady
  const soulDone = localBots.length === 0 || pendingBots.length === 0
  const configDone = snap.configExists
  const hasAnySkill = snap.integration.skills.some((s) => s.state === 'current' || s.state === 'outdated')
  const installableSkill = !hasAnySkill ? snap.integration.skills.find((s) => s.state === 'missing') : undefined

  // 所有核心接入已完成时自动隐藏，不打扰日常使用
  if (mcpDone && soulDone && configDone) return ''

  const doneCount = Number(mcpDone) + Number(soulDone) + Number(configDone)
  const batchMode: 'wire' | 'upgrade' | 'sync' = pendingBots.every((b) => b.soulStatus === 'none')
    ? 'wire'
    : pendingBots.every((b) => b.soulStatus === 'legacy' || b.soulStatus === 'outdated')
      ? 'upgrade'
      : 'sync'

  const stepDot = (done: boolean, num: number) =>
    `<span class="step-dot ${done ? 'done' : ''}" aria-hidden="true">${done ? ICON.check : num}</span>`

  const step1Action = mcpDone ? '' : button(d.retry, 'refresh', { cls: 'outline', disabled: ui.busy || ui.refreshing })
  const step2Desc =
    localBots.length === 0
      ? d.guideStepSoulNoBots
      : pendingBots.length === 0
        ? d.guideStepSoulDone(localBots.length)
        : d.guideStepSoulPending(pendingBots.length)
  const step2Action =
    pendingBots.length > 0
      ? button(d.soulWireAllAction(batchMode, pendingBots.length), 'bot-wire-all', {
          cls: 'primary',
          icon: ICON.check,
          disabled: ui.busy
        })
      : ''
  const step3Action = installableSkill
    ? button(d.guideInstallSkill, 'skill-install', { cls: 'outline', data: { target: installableSkill.id }, disabled: ui.busy })
    : ''

  return `<section class="guide-card enter" data-key="onboarding" style="--i:1">
    <div class="row between">
      <div class="row">
        <span class="set-card-title">${esc(d.guideTitle)}</span>
        <span class="tag acc-pill">${esc(d.guideProgress(doneCount, 3))}</span>
      </div>
      ${button(d.guideDismiss, 'dismiss-onboarding')}
    </div>
    <div class="guide-step ${mcpDone ? 'done' : ''}">
      ${stepDot(mcpDone, 1)}
      <div class="grow stack tight">
        <span class="guide-step-title">${esc(d.guideStepMcpTitle)}</span>
        <span class="faint">${esc(d.guideStepMcpDesc(mcpDone))}</span>
      </div>
      ${step1Action}
    </div>
    <div class="guide-step ${soulDone ? 'done' : ''}">
      ${stepDot(soulDone, 2)}
      <div class="grow stack tight">
        <span class="guide-step-title">${esc(d.guideStepSoulTitle)}</span>
        <span class="faint">${esc(step2Desc)}</span>
      </div>
      ${step2Action}
    </div>
    <div class="guide-step ${configDone ? 'done' : ''}">
      ${stepDot(configDone, 3)}
      <div class="grow stack tight">
        <span class="guide-step-title">${esc(d.guideStepStartTitle)}</span>
        <span class="faint">${esc(configDone ? d.guideStepStartDone : d.guideStepStartPending(hasAnySkill || !installableSkill))}</span>
      </div>
      ${step3Action}
    </div>
  </section>`
}

// ───────────────────────── 主卡与总览 ─────────────────────────

function mainCard(snap: DashboardSnapshot, d: Dict): string {
  const eff = snap.globalEffective
  const scope = snap.globalOverrideActive
    ? eff.expires === snap.today
      ? d.scopeToday
      : eff.expires
        ? d.scopeUntil(eff.expires)
        : d.scopePinned
    : d.scopeDefault
  const following = snap.bots.filter((b) => b.online && !b.botOverrideActive && (snap.globalOverrideActive || !b.botDefault)).length
  const pool = findQuotaPool(snap.quota, eff)
  const headline = pool ? poolHeadline(pool) : null
  const pct = pool ? poolRemainingPercent(pool) : null
  const isMoneyOnly = Boolean(pool?.money && pct === null)
  const l = level(pct)
  const sourceName = agentBadgeName(eff, snap, d)
  const quotaBlock = headline
    ? `<div class="hero-quota"><b class="lvl-txt ${lvlClass(l === 'ok' ? 'ok' : l)}">${esc(headline)}</b><span>${esc(d.heroQuotaLabel(isMoneyOnly))}</span></div>`
    : ''

  const botCustomDispatchCount = snap.bots.filter(
    (b) => b.online && (b.botWorktree !== null || b.botKeepOpen !== null || b.botSetup !== null)
  ).length
  const chatCustomDispatchCount = snap.bots.reduce(
    (sum, b) =>
      sum + b.chats.filter((c) => c.chatWorktree !== null || c.chatKeepOpen !== null || c.chatSetup !== null).length,
    0
  )
  const dispatchFoot = `<div class="main-foot">
    <div class="main-foot-row" title="${esc(d.worktreeHeroTip(snap.globalWorktree))}">
      <div class="row">
        <span class="main-foot-lbl">${ICON.branch}${esc(d.worktreeShortLabel)}</span>
        ${botCustomDispatchCount > 0 ? `<button type="button" class="tag line" data-act="jump-bots">${esc(d.worktreeBotCustomCount(botCustomDispatchCount))}</button>` : ''}
        ${chatCustomDispatchCount > 0 ? `<button type="button" class="tag acc-pill" data-act="jump-bots">${esc(d.chatRulesSummary(chatCustomDispatchCount))}</button>` : ''}
      </div>
      <div class="seg-ctl compact" role="radiogroup" aria-label="${esc(d.worktreeLabel)}">${(['auto', 'new-child', 'new-top-level'] as const)
        .map(
          (p) =>
            `<button type="button" role="radio" class="${snap.globalWorktree === p ? 'on' : ''}" data-act="global-worktree" data-value="${p}" aria-checked="${snap.globalWorktree === p}"${attrs({ disabled: ui.busy })}>${esc(d.worktreeOption(p, true))}</button>`
        )
        .join('')}</div>
    </div>
    <div class="main-foot-row">
      <button type="button" role="switch" class="pill-toggle ${snap.globalKeepOpen ? 'on' : ''}" data-act="global-keep-open" data-value="${snap.globalKeepOpen ? 'off' : 'on'}" aria-checked="${snap.globalKeepOpen}" title="${esc(d.keepOpenHeroTip(snap.globalKeepOpen))}"${attrs({ disabled: ui.busy })}><i></i>${esc(d.keepOpenShort)}</button>
      <div class="row" title="${esc(d.setupHeroTip(snap.globalSetup))}">
        <span class="main-foot-lbl">${esc(d.setupShort)}</span>
        <div class="seg-ctl compact" role="radiogroup" aria-label="${esc(d.setupLabel)}">${(['inherit', 'run', 'skip'] as const)
          .map(
            (p) =>
              `<button type="button" role="radio" class="${snap.globalSetup === p ? 'on' : ''}" data-act="global-setup" data-value="${p}" aria-checked="${snap.globalSetup === p}"${attrs({ disabled: ui.busy })}>${esc(d.setupOption(p, true))}</button>`
          )
          .join('')}</div>
      </div>
    </div>
  </div>`

  return `<section class="main enter ${snap.globalOverrideActive ? 'override' : ''}" data-key="main" style="--i:0">
    <div class="main-top">
      <div class="grow">
        <small>${esc(`${d.allBots} · ${scope} · ${d.followingCount(following)}${snap.chatRuleCount > 0 ? ` · ${d.chatRulesSummary(snap.chatRuleCount)}` : ''}`)}</small>
        <div class="row wrap"><span class="title">${esc(modelTitle(eff, snap.agents))}</span>${eff.effort ? `<span class="tag ${snap.globalOverrideActive ? 'hot' : ''}">${esc(eff.effort)}</span>` : ''}</div>
        <div class="row wrap meta-row">
          <span class="tag line">${esc(sourceName)}</span>
        </div>
        ${snap.globalOverrideActive && eff.note ? `<div class="note">${esc(d.notePrefix(eff.note))}</div>` : ''}
      </div>
      ${
        quotaBlock || snap.globalOverrideActive
          ? `<div class="hero-side">${quotaBlock}${snap.globalOverrideActive ? button(d.restoreDefault, 'clear-global', { cls: 'outline', disabled: ui.busy }) : ''}</div>`
          : ''
      }
    </div>
    ${dispatchFoot}
  </section>`
}

function overview(snap: DashboardSnapshot, order: QuotaPoolId[], d: Dict): string {
  if (order.length === 0) return ''
  const activePoolId = quotaPoolIdForSpec(snap.globalEffective)
  const tiles = order
    .map((poolId) => {
      const { pool } = findPool(snap, poolId)
      const headline = pool ? poolHeadline(pool) : null
      const l = level(pool ? poolRemainingPercent(pool) : null)
      const warnCls = l === 'warn' || l === 'bad' ? lvlClass(l) : ''
      const isGlobal = activePoolId === poolId
      const botsCount = visibleBots(snap).filter((b) => b.source !== 'global.default' && b.source !== 'global.override' && quotaPoolIdForSpec(b.effective) === poolId).length
      const stateCls = isGlobal ? 'active' : botsCount > 0 ? 'bot-active' : 'idle'
      const badge = isGlobal
        ? `<span class="tile-badge"><i></i>${esc(d.activeBadge)}</span>`
        : botsCount > 0
          ? `<span class="tile-badge"><i></i>${esc(d.tileBotBadge(botsCount))}</span>`
          : ''
      return `<button type="button" class="tile ${stateCls} ${warnCls}" data-key="tile-${poolId}" data-act="jump-pool" data-pool="${poolId}"><div class="tile-head"><small class="trunc">${esc(d.poolTitle(poolId))}</small>${badge}</div><b class="lvl-txt ${warnCls}">${esc(headline ?? '—')}</b></button>`
    })
    .join('')
  return `<section class="overview enter" data-key="overview" style="--i:1">${tiles}</section>`
}

// ───────────────────────── 模型选择浮层（池卡与自定义分组共用） ─────────────────────────

type ChatChoiceItem = {
  id: string
  title: string
  home: boolean
  configured: boolean
  closed: boolean
  lastActivityAt: number | null
}

function buildChatChoiceList(
  bot: DiscoveredBotView | undefined,
  cache: BotChatCache | undefined,
  query: string
): { items: ChatChoiceItem[]; totalActive: number; totalMatched: number } {
  const active = cache?.chats ?? []
  const configuredMap = new Map((bot?.chats ?? []).map((c) => [c.chatId, c]))
  const activeIds = new Set(active.map((c) => c.id))
  const cacheSettled = Boolean(cache && !cache.loading && !cache.error && cache.supported)

  const merged: ChatChoiceItem[] = active.map((c) => ({
    id: c.id,
    title: c.title || c.id,
    home: c.home,
    configured: configuredMap.has(c.id),
    closed: false,
    lastActivityAt: c.lastActivityAt
  }))
  for (const cfgChat of bot?.chats ?? []) {
    if (activeIds.has(cfgChat.chatId)) continue
    merged.push({
      id: cfgChat.chatId,
      title: cfgChat.title || cfgChat.chatId,
      home: false,
      configured: true,
      closed: cacheSettled,
      lastActivityAt: null
    })
  }

  const q = query.trim().toLowerCase()
  if (q) {
    const matched = merged.filter((c) => c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q))
    return { items: matched.slice(0, CHAT_LIST_LIMIT), totalActive: active.length, totalMatched: matched.length }
  }

  const prioritized = [...merged].sort((a, b) => {
    if (a.home !== b.home) return Number(b.home) - Number(a.home)
    if (a.closed !== b.closed) return Number(a.closed) - Number(b.closed)
    if (a.configured !== b.configured) return Number(b.configured) - Number(a.configured)
    const ta = a.lastActivityAt ?? 0
    const tb = b.lastActivityAt ?? 0
    if (ta !== tb) return tb - ta
    return a.title.localeCompare(b.title)
  })
  return {
    items: prioritized.slice(0, CHAT_LIST_LIMIT),
    totalActive: active.length,
    totalMatched: merged.length
  }
}

function renderChatSelector(opts: {
  bot: DiscoveredBotView | undefined
  botKey: string
  selectedChatId: string
  query: string
  queryInputOn: string
  pickAct: string
  refreshAct: string
  d: Dict
}): string {
  const { bot, botKey, selectedChatId, query, queryInputOn, pickAct, refreshAct, d } = opts
  const cache = ui.botChats[botKey]
  const searchBar = `<div class="row">
    <input class="input grow" type="search" data-on="${queryInputOn}" value="${esc(query)}" placeholder="${esc(d.chatSearchPlaceholder)}" autocomplete="off" spellcheck="false" />
    <button type="button" class="ib sm ${cache?.loading ? 'spinning' : ''}" data-act="${refreshAct}" data-bot="${esc(botKey)}" title="${esc(d.refreshChats)}" aria-label="${esc(d.refreshChats)}"${attrs({ disabled: cache?.loading })}>${ICON.refresh}</button>
  </div>`

  if (!cache || (cache.loading && !cache.chats.length && !(bot?.chats.length))) {
    return `<div class="stack tight">${searchBar}<small class="xs">${esc(d.chatLoading)}</small></div>`
  }

  let statusNotice = ''
  if (cache && !cache.loading && (!cache.supported || cache.error)) {
    const errDetail = !cache.supported ? d.chatErrorWithReason(cache.error) : d.chatLoadFailed(cache.error ?? '')
    statusNotice = `<div class="row between wrap"><small class="xs" style="color:${cache.supported ? 'var(--bad-fg)' : 'var(--warn-fg)'}">${esc(errDetail)}</small>${cache.supported ? button(d.retry, refreshAct, { cls: 'outline', data: { bot: botKey } }) : ''}</div>`
  }

  const { items, totalMatched } = buildChatChoiceList(bot, cache, query)
  const listHtml =
    items.length === 0
      ? `<small class="xs">${esc(query.trim() ? d.chatNoMatch : d.chatEmpty)}</small>`
      : `<div class="chat-list">${items
          .map((c) => {
            const cur = selectedChatId === c.id
            return `<button type="button" class="chat-opt ${cur ? 'cur' : ''}" data-act="${pickAct}" data-bot="${esc(botKey)}" data-chat="${esc(c.id)}" title="${esc(`${c.title}\n${c.id}`)}">
              <div class="row grow" style="min-width:0">
                <span class="chat-opt-title">${esc(c.title)}</span>
                ${c.home ? `<span class="tag acc-pill">${esc(d.chatHomeBadge)}</span>` : ''}
                ${c.configured ? `<span class="tag line">${esc(d.chatConfiguredBadge)}</span>` : ''}
                ${c.closed ? `<span class="tag hot">${esc(d.chatClosedBadge)}</span>` : ''}
              </div>
              <span class="chat-opt-id">${esc(c.id.slice(0, 8))}</span>
            </button>`
          })
          .join('')}</div>`

  const hintHtml =
    totalMatched > items.length
      ? `<span class="faint">${esc(query.trim() ? d.searchMoreHint(items.length, totalMatched) : d.chatListCapHint(items.length, totalMatched))}</span>`
      : ''

  return `<div class="stack tight">${searchBar}${statusNotice}${listHtml}${hintHtml}</div>`
}

function pickerView(snap: DashboardSnapshot, picker: Picker, d: Dict): string {
  const model = findModel(findAgent(snap.agents, picker.agent), picker.model)
  const efforts = model?.efforts ?? []
  const bots = onlineBots(snap)
  const pickerBotList = bots.length > 0 ? bots : snap.bots
  const pool = picker.pool ? findPool(snap, picker.pool).pool : null
  const headline = pool ? poolHeadline(pool) : null
  const pinned = picker.pool ? isModelPinned(ui.prefs, picker.pool, picker.model) : false

  const effortRow =
    efforts.length > 0
      ? `<div class="chips">${efforts
          .map(
            (e) =>
              `<button type="button" class="chip ${picker.effort === e.value ? 'on' : ''}" data-act="picker-effort" data-value="${esc(e.value)}"${attrs({ title: e.description })}>${esc(e.value)}</button>`
          )
          .join('')}</div>`
      : `<small class="xs">${esc(d.noEffortCatalog)}</small>`

  const speeds = model?.speeds?.length
    ? `<div class="stack tight"><span class="lbl">${esc(d.speedLabel)}</span><div class="chips">${model.speeds
        .map((s) => `<span class="speed">${esc(s.description ? `${s.label} · ${s.description}` : s.label)}</span>`)
        .join('')}</div><span class="faint">${esc(d.speedHint)}</span></div>`
    : ''

  const targetCtl = `<div class="seg-ctl" role="radiogroup" aria-label="${esc(d.targetLabel)}">${(
    [
      { value: 'global', label: d.targetAll, disabled: false },
      { value: 'bot', label: d.targetBot, disabled: pickerBotList.length === 0 },
      { value: 'chat', label: d.targetChat, disabled: pickerBotList.length === 0 }
    ] as const
  )
    .map(
      (t) =>
        `<button type="button" role="radio" class="${picker.target === t.value ? 'on' : ''}" data-act="picker-target" data-value="${t.value}"${attrs({ disabled: t.disabled, 'aria-checked': picker.target === t.value ? 'true' : 'false' })}>${esc(t.label)}</button>`
    )
    .join('')}</div>`

  const botRow =
    picker.target === 'bot' || picker.target === 'chat'
      ? selectField(
          d.botFieldLabel,
          'picker-bot',
          picker.botKey,
          pickerBotList.map((b) => ({ value: b.key, label: b.name }))
        )
      : ''

  const chatRow =
    picker.target === 'chat' && picker.botKey
      ? `<div class="stack tight"><span class="lbl">${esc(d.chatFieldLabel)}</span>${renderChatSelector({
          bot: snap.bots.find((b) => b.key === picker.botKey),
          botKey: picker.botKey,
          selectedChatId: picker.chatId,
          query: picker.chatQuery,
          queryInputOn: 'picker-chat-query',
          pickAct: 'picker-chat-pick',
          refreshAct: 'picker-chat-refresh',
          d
        })}</div>`
      : ''

  const modeOptions: Array<{ value: SwitchMode; label: string }> = [
    { value: 'today', label: d.modeToday },
    { value: 'date', label: d.modeDate },
    { value: 'permanent', label: d.modePinned },
    {
      value: 'default',
      label: picker.target === 'chat' ? d.modeChatDefault : picker.target === 'bot' ? d.modeBotDefault : d.modeDefault
    }
  ]
  const modeCtl = `<div class="seg-ctl" role="radiogroup" aria-label="${esc(d.modeLabel)}">${modeOptions
    .map(
      (m) =>
        `<button type="button" role="radio" class="${picker.mode === m.value ? 'on' : ''}" data-act="picker-mode" data-value="${m.value}" aria-checked="${picker.mode === m.value}">${esc(m.label)}</button>`
    )
    .join('')}</div>`
  const modeHint =
    picker.target === 'chat'
      ? d.modeHintChat(picker.mode)
      : picker.target === 'bot'
        ? d.modeHintBot(picker.mode)
        : d.modeHintGlobal(picker.mode)

  const extraFields =
    picker.mode === 'date'
      ? `<div class="grid2">${inputField(d.dateFieldLabel, 'picker-expires', picker.expires || snap.today, { type: 'date', min: snap.today })}${inputField(d.noteFieldLabel, 'picker-note', picker.note, { placeholder: d.notePlaceholder, maxlength: 120 })}</div>`
      : picker.mode === 'today' || picker.mode === 'permanent'
        ? inputField(d.noteFieldLabel, 'picker-note', picker.note, { placeholder: d.notePlaceholder, maxlength: 120 })
        : ''

  const groupChips = ui.prefs.groups
    .map((g) => {
      const inGroup = groupHasModel(g, picker.agent, picker.model)
      return `<button type="button" class="grp-chip ${inGroup ? 'on' : ''}" data-act="picker-toggle-group" data-group="${esc(g.id)}">${inGroup ? '✓ ' : '+ '}${esc(g.name)}</button>`
    })
    .join('')
  const quickGroupForm = ui.quickGroupOpen
    ? `<div class="row" style="width:100%;margin-top:2px"><input class="input grow" data-on="quick-group-name" value="${esc(ui.quickGroupName)}" placeholder="${esc(d.quickGroupPlaceholder)}" maxlength="24" autocomplete="off" spellcheck="false" />${button(d.createGroupBtn, 'picker-create-group', { cls: 'outline', disabled: !ui.quickGroupName.trim() })}</div>`
    : ''
  const groupBar = `<div class="grp-bar"><span class="lbl">${esc(d.pickerGroupsLabel)}</span>${groupChips}<button type="button" class="grp-chip ghost" data-act="picker-quick-group">${esc(ui.quickGroupOpen ? d.collapse : d.quickNewGroup)}</button>${quickGroupForm}</div>`

  const pinBtn = picker.pool
    ? `<button type="button" class="ib sm ${pinned ? 'star-on' : ''}" data-act="toggle-pin" data-pool="${picker.pool}" data-model="${esc(picker.model)}" title="${esc(pinned ? d.unpinModel : d.pinModel)}" aria-label="${esc(pinned ? d.unpinModel : d.pinModel)}">${pinned ? ICON.starFilled : ICON.star}</button>`
    : ''

  const applyDisabled =
    ui.busy ||
    (picker.target === 'bot' && !picker.botKey) ||
    (picker.target === 'chat' && (!picker.botKey || !picker.chatId))

  return `<div class="picker" data-key="picker-${esc(picker.agent)}-${esc(picker.model)}">
    <div class="row between" style="align-items:flex-start">
      <div class="grow"><div style="font-weight:600">${esc(model?.label ?? picker.model)}</div><div class="mono">${esc(`${picker.agent} · ${picker.model}`)}</div></div>
      <div class="row">
        ${pinBtn}
        <button type="button" class="ib sm" data-act="picker-close" title="${esc(d.collapse)}" aria-label="${esc(d.collapse)}">${ICON.close}</button>
      </div>
    </div>
    <div class="stack tight"><span class="lbl">${esc(d.effortLabel)}</span>${effortRow}</div>
    ${speeds}
    <div class="stack tight"><span class="lbl">${esc(d.targetLabel)}</span>${targetCtl}</div>
    ${botRow}
    ${chatRow}
    <div class="stack tight"><span class="lbl">${esc(d.modeLabel)}</span>${modeCtl}<span class="faint">${esc(modeHint)}</span></div>
    ${extraFields}
    ${groupBar}
    <div class="row between">
      <small class="xs">${esc(headline ? d.poolRemainingHint(headline) : '')}</small>
      <div class="row">${button(d.cancel, 'picker-close')}${button(d.apply, 'picker-apply', { cls: 'primary', icon: ICON.check, disabled: applyDisabled })}</div>
    </div>
  </div>`
}

// ───────────────────────── 自定义模型分组主展示区 ─────────────────────────

function groupCard(snap: DashboardSnapshot, group: CustomModelGroup, index: number, d: Dict): string {
  const hasActive = group.items.some((it) => snap.globalEffective.agent === it.agent && snap.globalEffective.model === it.model)
  const pickerHere = ui.picker?.anchor.kind === 'group' && ui.picker.anchor.groupId === group.id
  const chips =
    group.items.length === 0
      ? `<div class="row between"><small class="xs">${esc(d.groupEmptyHint)}</small>${button(d.addModelToGroup, 'open-group-add', { cls: 'link', data: { group: group.id } })}</div>`
      : `<div class="chips">${group.items
          .map((it) => {
            const current = snap.globalEffective.agent === it.agent && snap.globalEffective.model === it.model
            const open = pickerHere && ui.picker?.agent === it.agent && ui.picker?.model === it.model
            const label = modelTitle(it, snap.agents)
            const effDisplay = current && snap.globalEffective.effort ? snap.globalEffective.effort : it.effort
            const pool = findQuotaPool(snap.quota, it)
            const headline = pool ? poolHeadline(pool) : null
            const l = level(pool ? poolRemainingPercent(pool) : null)
            const title = `${it.agent} · ${it.model}${it.effort ? ` (${it.effort})` : ''}${headline ? ` · ${d.remainingShort(headline)}` : ''}`
            return `<button type="button" class="chip ${current ? 'on' : ''} ${open ? 'open' : ''}" data-act="open-group-picker" data-group="${esc(group.id)}" data-agent="${esc(it.agent)}" data-model="${esc(it.model)}" data-effort="${esc(it.effort ?? '')}" title="${esc(title)}">${esc(label)}${effDisplay ? ` · ${esc(effDisplay)}` : ''}${headline ? `<span class="q-pill ${lvlClass(l === 'ok' ? null : l)}">${esc(headline)}</span>` : ''}</button>`
          })
          .join('')}</div>`

  return `<article class="gc enter ${hasActive ? 'cur' : ''}" data-key="group-${esc(group.id)}" style="--i:${index + 2}">
    <div class="gh">
      <div class="row wrap grow"><span class="name">${esc(group.name)}</span><span class="tag line">${esc(d.groupModelCount(group.items.length))}</span></div>
    </div>
    ${chips}
    ${pickerHere && ui.picker ? pickerView(snap, ui.picker, d) : ''}
  </article>`
}

function groupsSection(snap: DashboardSnapshot, d: Dict): string {
  if (ui.prefs.groups.length === 0 || ui.reordering) return ''
  return `<section class="stack enter" data-key="custom-groups" style="--i:2">
    <div class="row between"><span class="section-title">${esc(d.customGroupsTitle)}</span>${button(d.manageGroups, 'open-groups-sec')}</div>
    ${ui.prefs.groups.map((g, i) => groupCard(snap, g, i, d)).join('')}
  </section>`
}

// ───────────────────────── 池卡 ─────────────────────────

function poolCard(snap: DashboardSnapshot, poolId: QuotaPoolId, index: number, total: number, d: Dict): string {
  const meta = QUOTA_POOLS[poolId]
  const { provider, pool } = findPool(snap, poolId)
  const models = poolModels(snap, poolId)
  const manualPins = getManualPins(ui.prefs, poolId)
  const pinnedSet = new Set(manualPins)
  const exposed = selectPoolChips({
    poolId,
    agentId: meta.agent,
    models,
    prefs: ui.prefs,
    activeSpecs: activeSpecs(snap),
    referencedSpecs: referencedSpecs(snap)
  })
  const globalHere = quotaPoolIdForSpec(snap.globalEffective) === poolId
  const botsHere = visibleBots(snap).filter((b) => b.source !== 'global.default' && b.source !== 'global.override' && quotaPoolIdForSpec(b.effective) === poolId)
  const pct = pool ? poolRemainingPercent(pool) : null
  const headline = pool ? poolHeadline(pool) : null
  const host = poolId === 'relay' ? (pool?.title ?? snap.relay.url?.replace(/^https?:\/\//, '') ?? null) : null
  const subtitle = [meta.subtitle, host].filter(Boolean).join(' · ')
  const l = level(pct)
  const low = l === 'warn' || l === 'bad'
  const botActive = !globalHere && botsHere.length > 0
  const stateCls = globalHere ? 'cur' : botActive ? 'bot-cur' : 'idle'
  const cls = [stateCls, low ? lvlClass(l) : ''].filter(Boolean).join(' ')
  const pickerHere = ui.picker?.anchor.kind === 'pool' && ui.picker.anchor.poolId === poolId

  const statusBadges = [
    globalHere ? `<span class="tag active-pill"><i class="sdot"></i>${esc(d.activeBadge)}</span>` : '',
    ...botsHere.map((b) => `<span class="tag bot-pill"><i class="sdot"></i>${esc(b.name)}</span>`)
  ]
    .filter(Boolean)
    .join('')

  const headlineCls = low ? lvlClass(l) : globalHere ? 'acc-pill' : 'line'

  const head = `<div class="h">
    <div class="row wrap grow"><span class="name">${esc(d.poolTitle(poolId))}</span>${statusBadges}${provider?.plan ? `<span class="tag line">${esc(provider.plan)}</span>` : ''}${subtitle ? `<small class="trunc">${esc(subtitle)}</small>` : ''}</div>
    ${
      ui.reordering
        ? `<div class="row"><button type="button" class="ib sm" data-act="move" data-pool="${poolId}" data-delta="-1" aria-label="${esc(d.moveUp)}"${attrs({ disabled: index === 0 })}>${ICON.up}</button><button type="button" class="ib sm" data-act="move" data-pool="${poolId}" data-delta="1" aria-label="${esc(d.moveDown)}"${attrs({ disabled: index === total - 1 })}>${ICON.down}</button></div>`
        : headline
          ? `<span class="tag ${headlineCls}">${esc(d.remainingShort(headline))}</span>`
          : ''
    }
  </div>`
  if (ui.reordering) return `<article class="pc enter ${cls}" data-key="pool-${poolId}" style="--i:${index}">${head}</article>`

  const chips =
    models.length > 0
      ? `<div class="chips">${exposed
          .map((m) => {
            const current = globalHere && snap.globalEffective.model === m.id
            const open = pickerHere && ui.picker?.model === m.id
            const isPinned = pinnedSet.has(m.id)
            const title = `${m.id}${m.efforts.length ? ` · ${d.effortTooltip(m.efforts.map((e) => e.value).join('/'))}` : ''}`
            return `<button type="button" class="chip ${current ? 'on' : ''} ${open ? 'open' : ''}" data-act="open-picker" data-pool="${poolId}" data-model="${esc(m.id)}" title="${esc(title)}">${isPinned ? '<span class="pin-mark" aria-hidden="true">★</span>' : ''}${esc(m.label)}${current && snap.globalEffective.effort ? ` · ${esc(snap.globalEffective.effort)}` : ''}${m.isNew ? `<span class="new">${esc(d.badgeNew)}</span>` : ''}</button>`
          })
          .join('')}${
          models.length > 0
            ? `<button type="button" class="chip ghost" data-act="toggle-more" data-pool="${poolId}">${esc(ui.morePool === poolId ? d.collapse : d.allModelsCount(models.length))}</button>`
            : ''
        }</div>`
      : `<small class="xs">${esc(d.noModelsForAgent(meta.agent))}</small>`

  let more = ''
  if (ui.morePool === poolId) {
    const q = ui.moreQuery.trim().toLowerCase()
    const sorted = [...models].sort((a, b) => {
      const pa = pinnedSet.has(a.id) ? manualPins.indexOf(a.id) : 1e6
      const pb = pinnedSet.has(b.id) ? manualPins.indexOf(b.id) : 1e6
      if (pa !== pb) return pa - pb
      return 0
    })
    const matched = q ? sorted.filter((m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)) : sorted
    const limit = 28
    const slice = matched.slice(0, limit)
    const pinBar =
      manualPins.length > 0
        ? `<div class="row between"><span class="faint">${esc(d.pinnedCountHint(manualPins.length))}</span>${button(d.resetPins, 'reset-pins', { cls: 'link', data: { pool: poolId } })}</div>`
        : ''
    const items =
      slice.length > 0
        ? `<div class="more-list">${slice
            .map((m) => {
              const current = globalHere && snap.globalEffective.model === m.id
              const isPinned = pinnedSet.has(m.id)
              return `<div class="model-row ${current ? 'cur' : ''}">
                <button type="button" class="model-row-pick" data-act="open-picker" data-pool="${poolId}" data-model="${esc(m.id)}" title="${esc(m.id)}">
                  <span class="trunc">${esc(m.label)}</span>
                  ${m.label !== m.id ? `<span class="id">${esc(m.id)}</span>` : ''}
                  ${m.isNew ? `<span class="new" style="color:var(--warn-fg);font-size:10px">${esc(d.badgeNew)}</span>` : ''}
                </button>
                <button type="button" class="ib sm ${isPinned ? 'star-on' : ''}" data-act="toggle-pin" data-pool="${poolId}" data-model="${esc(m.id)}" title="${esc(isPinned ? d.unpinModel : d.pinModel)}" aria-label="${esc(isPinned ? d.unpinModel : d.pinModel)}">${isPinned ? ICON.starFilled : ICON.star}</button>
              </div>`
            })
            .join('')}</div>`
        : `<small class="xs">${esc(d.searchNoMatch)}</small>`
    more = `<div class="sub" data-key="more-${poolId}">
      <input class="input" type="search" data-on="more-query" value="${esc(ui.moreQuery)}" placeholder="${esc(d.searchModelsPlaceholder(models.length))}" autocomplete="off" spellcheck="false" />
      ${pinBar}
      ${items}
      ${matched.length > limit ? `<span class="faint">${esc(d.searchMoreHint(limit, matched.length))}</span>` : ''}
    </div>`
  }

  const accountProvider: AccountProviderId =
    poolId === 'codex' ? 'codex' : poolId === 'relay' ? 'claude' : 'antigravity'
  const poolAccounts = snap.accounts?.[accountProvider] ?? []
  const accountBar =
    poolAccounts.length >= 2
      ? `<div class="acct-bar" role="group" aria-label="${esc(d.accountLabel)}">
          <span class="acct-lbl">${ICON.user}${esc(d.accountLabel)}</span>
          ${poolAccounts
            .map((a) => {
              const al = level(a.remainingPercent)
              const pctHtml =
                a.remainingPercent !== null
                  ? `<span class="apct ${al === 'warn' || al === 'bad' ? lvlClass(al) : ''}">${Math.round(a.remainingPercent)}%</span>`
                  : ''
              return `<button type="button" class="acct-chip ${a.active ? 'on' : ''}" data-act="account-select" data-agent="${accountProvider}" data-account="${esc(a.id)}" data-label="${esc(a.label)}" title="${esc(d.accountSwitchTip(a.detail, a.remainingPercent, a.active))}"${attrs({ disabled: ui.busy || a.active })}>${a.active ? '<i class="adot"></i>' : ''}<span class="trunc">${esc(a.label)}</span>${a.isSystem ? `<span class="apct">${esc(d.accountSystemBadge)}</span>` : ''}${pctHtml}</button>`
            })
            .join('')}
        </div>`
      : ''

  return `<article class="pc enter ${cls}" data-key="pool-${poolId}" id="pool-card-${poolId}" style="--i:${index + 2}">
    ${head}
    ${accountBar}
    ${poolBody(poolId, provider, pool, d)}
    ${chips}
    ${more}
    ${pickerHere && ui.picker ? pickerView(snap, ui.picker, d) : ''}
  </article>`
}

// ───────────────────────── Bots 区块 ─────────────────────────

function specPicker(key: DraftKey, agents: readonly DiscoveredAgent[], disabled: boolean, d: Dict): string {
  const draft = ui.drafts[key]
  const agent = findAgent(agents, draft.agent)
  const knownModels = agent?.models ?? []
  const selectedModel = findModel(agent, draft.model)
  const agentOptions = agents.map((a) => ({ value: a.id, label: a.name }))
  if (draft.agent && !agentOptions.some((o) => o.value === draft.agent)) agentOptions.unshift({ value: draft.agent, label: draft.agent })
  const modelOptions = knownModels.map((m) => ({ value: m.id, label: m.label === m.id ? m.id : `${m.label} · ${m.id}` }))
  if (draft.model && !draft.customModel && !modelOptions.some((o) => o.value === draft.model)) modelOptions.unshift({ value: draft.model, label: draft.model })
  const effortOptions = [{ value: NONE, label: d.noEffortOpt }, ...(selectedModel?.efforts ?? []).map((e) => ({ value: e.value, label: e.value }))]
  if (draft.effort && !effortOptions.some((o) => o.value === draft.effort)) effortOptions.push({ value: draft.effort, label: draft.effort })
  const useCatalog = knownModels.length > 0 && !draft.customModel
  const target = { draft: key }

  const agentSel = selectField(d.agentField, 'draft-agent', draft.agent || (agentOptions[0]?.value ?? ''), agentOptions, target, disabled)
  const modelSel = useCatalog
    ? selectField(d.modelField, 'draft-model', draft.model || (modelOptions[0]?.value ?? ''), modelOptions, target, disabled)
    : inputField(d.modelIdField, 'draft-model-id', draft.model, { placeholder: d.modelIdPlaceholder, extra: target, disabled })
  const effortSel = draft.model.trim() ? selectField(d.effortField, 'draft-effort', draft.effort || NONE, effortOptions, target, disabled) : ''
  const toggle =
    knownModels.length > 0
      ? `<div class="row end">${button(useCatalog ? d.switchManualModel : d.switchCatalogModel, 'draft-custom', { data: target, disabled })}</div>`
      : ''
  return `<div class="stack">${agentSel}${effortSel ? `<div class="grid2">${modelSel}${effortSel}</div>` : modelSel}${toggle}</div>`
}

function renderChatRuleCard(
  bot: DiscoveredBotView,
  chat: ConfiguredChatView | { chatId: string; isNew: true },
  snap: DashboardSnapshot,
  d: Dict
): string {
  const existing = 'isNew' in chat ? null : chat
  const chatId = chat.chatId
  const cache = ui.botChats[bot.key]
  const liveEntry = cache?.chats.find((c) => c.id === chatId)
  const cacheSettled = Boolean(cache && !cache.loading && !cache.error && cache.supported)
  const isHome = liveEntry?.home === true
  const isClosed = Boolean(existing) && cacheSettled && !liveEntry
  const title = liveEntry?.title || existing?.title || chatId
  const editingHere = ui.editingChat?.botKey === bot.key && ui.editingChat?.chatId === chatId

  const tags: string[] = []
  if (isHome) tags.push(`<span class="tag acc-pill">${esc(d.chatHomeBadge)}</span>`)
  if (isClosed) tags.push(`<span class="tag hot">${esc(d.chatClosedBadge)}</span>`)
  if (existing) {
    if (existing.chatWorktree) tags.push(`<span class="tag line">${ICON.branch}${esc(d.worktreeOption(existing.chatWorktree, true))}</span>`)
    if (existing.chatKeepOpen !== null) tags.push(`<span class="tag line">${esc(existing.chatKeepOpen ? d.keepOpenOn : d.keepOpenAuto)}</span>`)
    if (existing.chatSetup) tags.push(`<span class="tag line">${esc(`${d.setupShort}: ${d.setupOption(existing.chatSetup, true)}`)}</span>`)
    if (existing.chatFallback) tags.push(`<span class="tag line">FB: ${esc(shortModelLabel(existing.chatFallback))}</span>`)
  }

  let summaryLine = ''
  let shadowedLine = ''
  if (existing) {
    summaryLine = `${specSummary(existing.effective, snap.agents)} · ${d.sourceLabel(existing.source, existing.effective.expires, snap.today)}`
    if (existing.defaultShadowed && existing.chatDefault) {
      shadowedLine = `<div class="shadowed">${esc(d.chatShadowedDefaultHint(specSummary(existing.chatDefault, snap.agents)))}</div>`
    }
  } else {
    summaryLine = `${specSummary(bot.effective, snap.agents)} · ${d.sourceLabel(bot.source, bot.effective.expires, snap.today)}`
  }

  let editBox = ''
  if (editingHere) {
    const wtChoice = existing?.chatWorktree ? existing.chatWorktree : 'inherit'
    const koChoice = existing && existing.chatKeepOpen !== null ? (existing.chatKeepOpen ? 'on' : 'off') : 'inherit'
    const setupChoice = existing?.chatSetup ? existing.chatSetup : 'follow'
    const effWt = existing ? existing.worktree : bot.worktree
    const effWtSrc = existing ? existing.worktreeSource : bot.worktreeSource
    const effKo = existing ? existing.keepOpen : bot.keepOpen
    const effKoSrc = existing ? existing.keepOpenSource : bot.keepOpenSource
    const effSt = existing ? existing.setup : bot.setup
    const effStSrc = existing ? existing.setupSource : bot.setupSource
    const effFb = existing ? existing.fallback : bot.fallback
    const effFbSrc = existing ? existing.fallbackSource : bot.fallbackSource
    const hasChatFb = Boolean(existing && existing.chatFallback !== null)

    const fbBlock = ui.editingChatFallback
      ? `<div class="stack tight" style="border-top:1px dashed color-mix(in srgb, var(--bd) 70%, transparent);padding-top:6px">
          <span class="xs" style="color:var(--mut)">${esc(d.chatFallbackLabel)}</span>
          ${specPicker('chatFallback', snap.agents, ui.busy, d)}
          <div class="row end">
            ${button(d.cancel, 'chat-fallback-cancel')}
            ${button(d.saveFallback, 'chat-fallback-save', {
              cls: 'primary',
              icon: ICON.check,
              data: { bot: bot.key, chat: chatId },
              disabled: ui.busy || !ui.drafts.chatFallback.agent.trim()
            })}
          </div>
        </div>`
      : `<div class="row between wrap" style="border-top:1px dashed color-mix(in srgb, var(--bd) 70%, transparent);padding-top:6px">
          <div class="grow" style="min-width:0">
            <div class="xs" style="color:var(--mut)">${esc(d.chatFallbackLabel)}</div>
            <div class="faint">${esc(specSummary(effFb, snap.agents))} · ${esc(d.scopeSourceTag(effFbSrc))}</div>
          </div>
          <div class="row">
            ${button(d.changeBtn, 'chat-fallback-edit', { cls: 'outline', data: { bot: bot.key, chat: chatId }, disabled: ui.busy })}
            ${hasChatFb ? button(d.clear, 'chat-fallback-clear', { cls: 'danger', data: { bot: bot.key, chat: chatId }, disabled: ui.busy }) : ''}
          </div>
        </div>`

    const dispatchBlock = `<div class="stack tight" style="border-top:1px dashed color-mix(in srgb, var(--bd) 70%, transparent);padding-top:6px">
      <span class="xs" style="color:var(--mut)">${esc(d.chatDispatchTitle)}</span>
      <div class="seg-ctl xs" role="radiogroup" aria-label="${esc(d.worktreeBotLabel)}">${(
        [
          ['inherit', d.chatInheritLabel],
          ['auto', d.worktreeOption('auto', true)],
          ['new-child', d.worktreeOption('new-child', true)],
          ['new-top-level', d.worktreeOption('new-top-level', true)]
        ] as const
      )
        .map(
          ([v, label]) =>
            `<button type="button" role="radio" class="${wtChoice === v ? 'on' : ''}" data-act="chat-worktree" data-bot="${esc(bot.key)}" data-chat="${esc(chatId)}" data-value="${v}" aria-checked="${wtChoice === v}"${attrs({ disabled: ui.busy })}>${esc(label)}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(`${d.worktreeShortLabel}: ${d.worktreeOption(effWt, true)} (${d.scopeSourceTag(effWtSrc)})`)}</span>
      <div class="seg-ctl xs" role="radiogroup" aria-label="${esc(d.keepOpenShort)}">${(
        [
          ['inherit', d.chatInheritLabel],
          ['off', d.keepOpenAutoCompact],
          ['on', d.keepOpenOnCompact]
        ] as const
      )
        .map(
          ([v, label]) =>
            `<button type="button" role="radio" class="${koChoice === v ? 'on' : ''}" data-act="chat-keep-open" data-bot="${esc(bot.key)}" data-chat="${esc(chatId)}" data-value="${v}" aria-checked="${koChoice === v}"${attrs({ disabled: ui.busy })}>${esc(label)}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(`${d.keepOpenShort}: ${effKo ? d.keepOpenOn : d.keepOpenAuto} (${d.scopeSourceTag(effKoSrc)})`)}</span>
      <div class="seg-ctl xs" role="radiogroup" aria-label="${esc(d.setupBotLabel)}">${(
        [
          ['follow', d.chatInheritLabel],
          ['inherit', d.setupOption('inherit', true)],
          ['run', d.setupOption('run', true)],
          ['skip', d.setupOption('skip', true)]
        ] as const
      )
        .map(
          ([v, label]) =>
            `<button type="button" role="radio" class="${setupChoice === v ? 'on' : ''}" data-act="chat-setup" data-bot="${esc(bot.key)}" data-chat="${esc(chatId)}" data-value="${v}" aria-checked="${setupChoice === v}"${attrs({ disabled: ui.busy })}>${esc(label)}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(`${d.setupShort}: ${d.setupOption(effSt, true)} (${d.scopeSourceTag(effStSrc)})`)}</span>
    </div>`

    editBox = `<div class="chat-edit-box">
      <div class="seg-ctl xs" role="radiogroup" aria-label="${esc(d.modeLabel)}">${(
        [
          ['today', d.modeToday],
          ['date', d.modeDate],
          ['permanent', d.modePinned],
          ['default', d.modeChatDefault]
        ] as const
      )
        .map(
          ([v, label]) =>
            `<button type="button" role="radio" class="${ui.chatMode === v ? 'on' : ''}" data-act="chat-mode" data-value="${v}" aria-checked="${ui.chatMode === v}">${esc(label)}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(d.modeHintChat(ui.chatMode))}</span>
      ${specPicker('chat', snap.agents, ui.busy, d)}
      ${
        ui.chatMode === 'date'
          ? `<div class="grid2">${inputField(d.dateFieldLabel, 'chat-expires', ui.chatExpires || snap.today, { type: 'date', min: snap.today })}${inputField(d.noteFieldLabel, 'chat-note', ui.chatNote, { placeholder: d.notePlaceholder, maxlength: 120 })}</div>`
          : ui.chatMode === 'today' || ui.chatMode === 'permanent'
            ? inputField(d.noteFieldLabel, 'chat-note', ui.chatNote, { placeholder: d.notePlaceholder, maxlength: 120 })
            : ''
      }
      <div class="row end">${button(d.cancel, 'chat-cancel')}${button(d.apply, 'chat-apply', { cls: 'primary', icon: ICON.check, data: { bot: bot.key, chat: chatId }, disabled: ui.busy || !ui.drafts.chat.agent.trim() })}</div>
      ${fbBlock}
      ${dispatchBlock}
    </div>`
  }

  return `<div class="chat-card" data-key="chat-${esc(bot.key)}-${esc(chatId)}">
    <div class="row between" style="align-items:flex-start">
      <div class="grow" style="min-width:0">
        <div class="row wrap" style="min-width:0">
          <span class="chat-title trunc" title="${esc(`${title}\n${chatId}`)}">${esc(title)}</span>
          ${tags.join('')}
        </div>
        <div class="faint trunc">${esc(summaryLine)}</div>
        ${shadowedLine}
      </div>
      <div class="row" style="flex:none">
        ${button(editingHere ? d.collapse : d.edit, 'chat-edit', { data: { bot: bot.key, chat: chatId }, disabled: ui.busy })}
        ${existing?.chatOverrideActive ? button(d.chatClearOverrideBtn, 'chat-clear-override', { cls: 'warn', data: { bot: bot.key, chat: chatId }, disabled: ui.busy }) : ''}
        ${existing ? button(d.chatClearAllBtn, 'chat-clear', { cls: 'danger', data: { bot: bot.key, chat: chatId }, disabled: ui.busy }) : ''}
      </div>
    </div>
    ${editBox}
  </div>`
}

function renderBotRow(bot: DiscoveredBotView, snap: DashboardSnapshot, d: Dict): string {
  const custom = botHasOwnSetting(bot)
  const hasBotLevelCustom =
    bot.botOverrideActive ||
    bot.botDefault !== null ||
    bot.botFallback !== null ||
    bot.botWorktree !== null ||
    bot.botKeepOpen !== null ||
    bot.botSetup !== null
  const hasModelCustom = bot.botOverrideActive || bot.botDefault !== null
  const shadowed = botDefaultShadowed(bot)
  const specLine = `${specSummary(bot.effective, snap.agents)} · ${d.sourceLabel(bot.source, bot.effective.expires, snap.today)}`
  const shadowedLine =
    shadowed && bot.botDefault ? `<div class="shadowed">${esc(d.shadowedDefaultHint(specSummary(bot.botDefault, snap.agents)))}</div>` : ''
  const soulTag =
    bot.soulStatus === 'managed'
      ? `<button type="button" class="tag lvl-ok" data-act="open-soul-sec" title="${esc(d.soulTagManagedTip)}">${esc(d.soulTagManaged)}</button>`
      : bot.soulStatus === 'legacy' || bot.soulStatus === 'outdated'
        ? `<button type="button" class="tag hot" data-act="open-soul-sec" title="${esc(d.soulTagUpgradeTip)}">${esc(d.soulTagUpgrade)}</button>`
        : ''
  const botWtTag = bot.botWorktree
    ? `<span class="tag line" title="${esc(d.worktreeBotStatus(bot.worktree, bot.worktreeSource))}">${ICON.branch}${esc(d.worktreeOption(bot.botWorktree, true))}</span>`
    : ''
  const botKoTag =
    bot.botKeepOpen !== null
      ? `<span class="tag line" title="${esc(d.keepOpenBotStatus(bot.keepOpen, bot.keepOpenSource))}">${esc(bot.botKeepOpen ? d.keepOpenOn : d.keepOpenAuto)}</span>`
      : ''
  const botSetupTag = bot.botSetup
    ? `<span class="tag line" title="${esc(d.setupBotStatus(bot.setup, bot.setupSource))}">${esc(`${d.setupShort}: ${d.setupOption(bot.botSetup, true)}`)}</span>`
    : ''
  const botChatTag =
    bot.chatRuleCount > 0 ? `<span class="tag acc-pill">${esc(d.botChatRulesBadge(bot.chatRuleCount))}</span>` : ''

  const wtChoice = bot.botWorktree ?? 'inherit'
  const koChoice = bot.botKeepOpen === null ? 'inherit' : bot.botKeepOpen ? 'on' : 'off'
  const setupChoice = bot.botSetup ?? 'follow'
  const botDispatchCtl = `<div class="stack" style="border-top:1px dashed color-mix(in srgb, var(--bd) 75%, transparent);padding-top:8px">
    <div class="stack tight">
      <span class="xs" style="color:var(--mut)">${esc(d.worktreeBotLabel)}</span>
      <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.worktreeBotLabel)}">${(
        [
          ['inherit', d.worktreeInherit],
          ['auto', d.worktreeOption('auto', true)],
          ['new-child', d.worktreeOption('new-child', true)],
          ['new-top-level', d.worktreeOption('new-top-level', true)]
        ] as const
      )
        .map(
          ([v, label]) =>
            `<button type="button" role="radio" class="${wtChoice === v ? 'on' : ''}" data-act="bot-worktree" data-bot="${esc(bot.key)}" data-value="${v}" aria-checked="${wtChoice === v}"${attrs({ disabled: ui.busy })}>${esc(label)}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(d.worktreeBotStatus(bot.worktree, bot.worktreeSource))}</span>
    </div>
    <div class="stack tight">
      <span class="xs" style="color:var(--mut)">${esc(d.keepOpenShort)}</span>
      <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.keepOpenShort)}">${(
        [
          ['inherit', d.worktreeInherit],
          ['off', d.keepOpenAutoCompact],
          ['on', d.keepOpenOnCompact]
        ] as const
      )
        .map(
          ([v, label]) =>
            `<button type="button" role="radio" class="${koChoice === v ? 'on' : ''}" data-act="bot-keep-open" data-bot="${esc(bot.key)}" data-value="${v}" aria-checked="${koChoice === v}"${attrs({ disabled: ui.busy })}>${esc(label)}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(d.keepOpenBotStatus(bot.keepOpen, bot.keepOpenSource))}</span>
    </div>
    <div class="stack tight">
      <span class="xs" style="color:var(--mut)">${esc(d.setupBotLabel)}</span>
      <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.setupBotLabel)}">${(
        [
          ['follow', d.worktreeInherit],
          ['inherit', d.setupOption('inherit', true)],
          ['run', d.setupOption('run', true)],
          ['skip', d.setupOption('skip', true)]
        ] as const
      )
        .map(
          ([v, label]) =>
            `<button type="button" role="radio" class="${setupChoice === v ? 'on' : ''}" data-act="bot-setup" data-bot="${esc(bot.key)}" data-value="${v}" aria-checked="${setupChoice === v}"${attrs({ disabled: ui.busy })}>${esc(label)}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(d.setupBotStatus(bot.setup, bot.setupSource))}</span>
    </div>
  </div>`

  const addingChatOpen = ui.addingChatForBot === bot.key
  const chatCache = ui.botChats[bot.key]
  const pendingDraftChatId =
    ui.editingChat?.botKey === bot.key && !bot.chats.some((c) => c.chatId === ui.editingChat?.chatId)
      ? ui.editingChat.chatId
      : null
  const chatCards = [
    ...bot.chats.map((c) => renderChatRuleCard(bot, c, snap, d)),
    ...(pendingDraftChatId ? [renderChatRuleCard(bot, { chatId: pendingDraftChatId, isNew: true }, snap, d)] : [])
  ].join('')

  const chatSubsec = `<div class="chat-subsec">
    <div class="row between wrap">
      <div class="row">
        <span class="xs" style="font-weight:600;color:var(--fg)">${esc(d.chatSectionTitle)}</span>
        <span class="tag line">${bot.chatRuleCount}</span>
      </div>
      <div class="row">
        <button type="button" class="ib sm ${chatCache?.loading ? 'spinning' : ''}" data-act="bot-chats-refresh" data-bot="${esc(bot.key)}" title="${esc(d.refreshChats)}" aria-label="${esc(d.refreshChats)}"${attrs({ disabled: chatCache?.loading })}>${ICON.refresh}</button>
        ${button(addingChatOpen ? d.collapse : d.addChatRuleBtn, 'bot-chat-add-toggle', { cls: 'outline', data: { bot: bot.key } })}
      </div>
    </div>
    ${
      addingChatOpen
        ? renderChatSelector({
            bot,
            botKey: bot.key,
            selectedChatId: ui.editingChat?.botKey === bot.key ? ui.editingChat.chatId : '',
            query: ui.botChatQuery,
            queryInputOn: 'bot-chat-query',
            pickAct: 'bot-chat-add-pick',
            refreshAct: 'bot-chats-refresh',
            d
          })
        : ''
    }
    ${chatCards || `<small class="xs">${esc(d.chatNoRulesYet)}</small>`}
  </div>`

  const editor =
    ui.editingBot === bot.key
      ? `<div class="sub">
          <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.modeLabel)}">${(
            [
              ['today', d.modeToday],
              ['date', d.modeDate],
              ['permanent', d.modePinned],
              ['default', d.modeBotDefault]
            ] as const
          )
            .map(
              ([v, label]) =>
                `<button type="button" role="radio" class="${ui.botMode === v ? 'on' : ''}" data-act="bot-mode" data-value="${v}" aria-checked="${ui.botMode === v}">${esc(label)}</button>`
            )
            .join('')}</div>
          <span class="faint">${esc(d.modeHintBot(ui.botMode))}</span>
          ${specPicker('bot', snap.agents, ui.busy, d)}
          ${
            ui.botMode === 'date'
              ? `<div class="grid2">${inputField(d.dateFieldLabel, 'bot-expires', ui.botExpires || snap.today, { type: 'date', min: snap.today })}${inputField(d.noteFieldLabel, 'bot-note', ui.botNote, { placeholder: d.notePlaceholder, maxlength: 120 })}</div>`
              : ui.botMode === 'today' || ui.botMode === 'permanent'
                ? inputField(d.noteFieldLabel, 'bot-note', ui.botNote, { placeholder: d.notePlaceholder, maxlength: 120 })
                : ''
          }
          <div class="row end">${button(d.cancel, 'bot-cancel')}${button(d.apply, 'bot-apply', { cls: 'primary', icon: ICON.check, data: { bot: bot.key }, disabled: ui.busy || !ui.drafts.bot.agent.trim() })}</div>
          ${botDispatchCtl}
          ${chatSubsec}
        </div>`
      : ''

  return `<div class="bot ${custom ? '' : 'muted-row'}" data-key="bot-${esc(bot.key)}">
    <div class="row between">
      <div class="grow">
        <div class="row wrap">
          <span class="name">${esc(bot.name)}</span>
          ${bot.paused ? `<span class="tag line">${esc(d.statusPaused)}</span>` : !bot.online ? `<span class="tag line">${esc(d.statusOffline)}</span>` : ''}
          ${soulTag}
          ${botChatTag}
          ${botWtTag}
          ${botKoTag}
          ${botSetupTag}
        </div>
        <div class="spec ${hasModelCustom && !shadowed ? '' : 'neutral'}">${esc(specLine)}</div>
        ${shadowedLine}
      </div>
      <div class="row">
        ${button(ui.editingBot === bot.key ? d.collapse : custom ? d.edit : d.configureModel, 'bot-edit', { data: { bot: bot.key }, disabled: ui.busy })}
        ${hasBotLevelCustom ? button(d.clear, 'bot-clear', { cls: 'danger', data: { bot: bot.key }, disabled: ui.busy }) : ''}
      </div>
    </div>
    ${editor}
  </div>`
}

function botsSection(snap: DashboardSnapshot, d: Dict): string {
  const online = onlineBots(snap)
  const offlineCustom = snap.bots.filter((b) => !b.online && botHasOwnSetting(b)).length
  const visible = visibleBots(snap)
  const customBots = visible.filter(botHasOwnSetting)
  const shownBots = ui.prefs.showAllBots ? visible : customBots
  const unwired = online.filter((b) => b.hasSoulFile && b.soulStatus === 'none')

  const list =
    snap.bots.length === 0
      ? `<small class="xs">${esc(d.noBotsFound)}</small>`
      : shownBots.length === 0
        ? `<small class="xs">${esc(d.allFollowingGlobal)}</small>`
        : shownBots.map((bot) => renderBotRow(bot, snap, d)).join('')

  const wire =
    unwired.length > 0
      ? `<div class="alert warn" style="flex-direction:column;align-items:stretch;padding:8px 10px"><div class="row between"><b style="font-size:12px">${esc(d.unwiredBanner(unwired.length))}</b>${button(d.openIntegrationSettings, 'open-soul-sec', { cls: 'link' })}</div><div class="row wrap">${unwired
          .map((b) => button(d.wireAction(b.name), 'bot-wire', { cls: 'outline', data: { bot: b.key }, disabled: ui.busy }))
          .join('')}</div></div>`
      : ''

  return `<section class="stack enter" data-key="bots" id="bots-section" style="--i:6">
    <div class="row between wrap">
      <div class="row">
        <span class="section-title">${esc(d.botsTitle)}</span>
        <span class="tag line">${esc(d.onlineCount(online.length))}</span>
      </div>
      <div class="row">
        ${online.length > 0 ? button(ui.prefs.showAllBots ? d.showCustomOnly : d.showAllBots(online.length), 'toggle-all-bots') : ''}
        ${offlineCustom > 0 ? switchField(d.showOffline(offlineCustom), 'show-offline', ui.prefs.showOffline) : ''}
      </div>
    </div>
    ${list}
    ${wire}
  </section>`
}

// ───────────────────────── 设置页（4 组 Tab 视图） ─────────────────────────

function settingsModelsTab(snap: DashboardSnapshot, d: Dict): string {
  const busy = ui.busy
  const dr = ui.drafts
  const presets = Object.entries(snap.config.presets)
  const defaultChanged = !specEquals(draftToSpec(dr.default), snap.config.default)
  const fallbackChanged = !specEquals(draftToSpec(dr.fallback), snap.config.fallback)
  const totalItems = ui.prefs.groups.reduce((acc, g) => acc + g.items.length, 0)

  // 1. 全局默认与回退（紧凑两行只读，点「修改」展开编辑器）
  const defaultEditor =
    ui.editingRule === 'default'
      ? `<div class="sub">
          ${snap.globalOverrideActive ? `<span class="faint" style="color:var(--warn-fg)">${esc(d.globalDefaultOverrideWarn)}</span>` : ''}
          ${specPicker('default', snap.agents, busy, d)}
          <div class="row end wrap">
            ${button(d.cancel, 'rule-cancel')}
            ${
              snap.globalOverrideActive
                ? button(d.saveAndClearOverride, 'save-default-activate', {
                    cls: 'primary',
                    disabled: busy || !dr.default.agent.trim()
                  })
                : ''
            }
            ${button(d.saveDefault, 'save-default', {
              cls: snap.globalOverrideActive ? 'outline' : 'primary',
              disabled: busy || !dr.default.agent.trim() || !defaultChanged
            })}
          </div>
        </div>`
      : ''

  const fallbackEditor =
    ui.editingRule === 'fallback'
      ? `<div class="sub">
          <span class="faint">${esc(d.globalFallbackHint)}</span>
          ${specPicker('fallback', snap.agents, busy, d)}
          <div class="row end">
            ${button(d.cancel, 'rule-cancel')}
            ${button(d.saveFallback, 'save-fallback', {
              cls: 'primary',
              disabled: busy || !dr.fallback.agent.trim() || !fallbackChanged
            })}
          </div>
        </div>`
      : ''

  const rulesCard = `<div class="set-card" data-key="set-rules">
    <div class="set-card-head"><span class="set-card-title">${esc(d.secDefaults)}</span></div>
    <div class="rule-row">
      <div class="row between">
        <div class="grow">
          <small class="xs">${esc(d.globalDefaultShort)}</small>
          <div class="rule-val">${esc(specSummary(snap.config.default, snap.agents))} <span class="faint">· ${esc(snap.config.default.agent)}</span></div>
        </div>
        ${button(ui.editingRule === 'default' ? d.collapse : d.changeBtn, 'rule-edit', { cls: 'outline', data: { rule: 'default' }, disabled: busy })}
      </div>
      ${defaultEditor}
    </div>
    <div class="rule-row">
      <div class="row between">
        <div class="grow">
          <small class="xs">${esc(d.globalFallbackShort)}</small>
          <div class="rule-val">${esc(specSummary(snap.config.fallback, snap.agents))} <span class="faint">· ${esc(snap.config.fallback.agent)}</span></div>
        </div>
        ${button(ui.editingRule === 'fallback' ? d.collapse : d.changeBtn, 'rule-edit', { cls: 'outline', data: { rule: 'fallback' }, disabled: busy })}
      </div>
      ${fallbackEditor}
    </div>
    <div class="rule-row" id="set-worktree-row">
      <div class="row between wrap">
        <small class="xs">${esc(d.worktreeLabel)}</small>
        <span class="tag ${snap.globalWorktree === 'auto' ? 'line' : 'acc-pill'}">${esc(snap.globalWorktreeFlag ?? d.worktreeOption('auto'))}</span>
      </div>
      <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.worktreeLabel)}">${(['auto', 'new-child', 'new-top-level'] as const)
        .map(
          (p) =>
            `<button type="button" role="radio" class="${snap.globalWorktree === p ? 'on' : ''}" data-act="global-worktree" data-value="${p}" aria-checked="${snap.globalWorktree === p}"${attrs({ disabled: busy })}>${esc(d.worktreeOption(p))}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(d.worktreeHint(snap.globalWorktree))}</span>
    </div>
    <div class="rule-row">
      <div class="row between wrap">
        <small class="xs">${esc(d.keepOpenLabel)}</small>
        <span class="tag ${snap.globalKeepOpen ? 'acc-pill' : 'line'}">${esc(snap.globalKeepOpenFlag ?? d.keepOpenAuto)}</span>
      </div>
      <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.keepOpenLabel)}">
        <button type="button" role="radio" class="${!snap.globalKeepOpen ? 'on' : ''}" data-act="global-keep-open" data-value="off" aria-checked="${!snap.globalKeepOpen}"${attrs({ disabled: busy })}>${esc(d.keepOpenAuto)}</button>
        <button type="button" role="radio" class="${snap.globalKeepOpen ? 'on' : ''}" data-act="global-keep-open" data-value="on" aria-checked="${snap.globalKeepOpen}"${attrs({ disabled: busy })}>${esc(d.keepOpenOn)}</button>
      </div>
      <span class="faint">${esc(d.keepOpenHint(snap.globalKeepOpen))}</span>
    </div>
    <div class="rule-row">
      <div class="row between wrap">
        <small class="xs">${esc(d.setupLabel)}</small>
        <span class="tag ${snap.globalSetup === 'inherit' ? 'line' : 'acc-pill'}">${esc(snap.globalSetupFlag ?? d.setupOption('inherit'))}</span>
      </div>
      <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.setupLabel)}">${(['inherit', 'run', 'skip'] as const)
        .map(
          (p) =>
            `<button type="button" role="radio" class="${snap.globalSetup === p ? 'on' : ''}" data-act="global-setup" data-value="${p}" aria-checked="${snap.globalSetup === p}"${attrs({ disabled: busy })}>${esc(d.setupOption(p))}</button>`
        )
        .join('')}</div>
      <span class="faint">${esc(d.setupHint(snap.globalSetup))}</span>
    </div>
  </div>`

  // 2. 自定义模型分组
  const createRow = `<div class="row">
    <input class="input grow" data-on="new-group-name" value="${esc(ui.newGroupName)}" placeholder="${esc(d.newGroupPlaceholder)}" maxlength="24" autocomplete="off" spellcheck="false" />
    ${button(d.createGroupBtn, 'group-create', { cls: 'outline', icon: ICON.plus, disabled: !ui.newGroupName.trim() })}
  </div>`

  const groupCards = ui.prefs.groups
    .map((g, gi) => {
      const renaming = ui.renamingGroupId === g.id
      const adding = ui.addingGroupId === g.id
      const head = renaming
        ? `<div class="row">
            <input class="input grow" data-on="rename-group-draft" value="${esc(ui.renameGroupDraft)}" maxlength="24" autocomplete="off" spellcheck="false" />
            ${button(d.saveRename, 'group-rename-save', { cls: 'primary', data: { group: g.id }, disabled: !ui.renameGroupDraft.trim() })}
            ${button(d.cancel, 'group-rename-cancel')}
          </div>`
        : `<div class="row between wrap">
            <div class="row wrap grow"><span class="xs" style="font-weight:600">${esc(g.name)}</span><span class="tag line">${esc(d.groupModelCount(g.items.length))}</span></div>
            <div class="row">
              <button type="button" class="ib sm" data-act="group-move" data-group="${esc(g.id)}" data-delta="-1" aria-label="${esc(d.moveUp)}"${attrs({ disabled: gi === 0 })}>${ICON.up}</button>
              <button type="button" class="ib sm" data-act="group-move" data-group="${esc(g.id)}" data-delta="1" aria-label="${esc(d.moveDown)}"${attrs({ disabled: gi === ui.prefs.groups.length - 1 })}>${ICON.down}</button>
              <button type="button" class="ib sm" data-act="group-rename-open" data-group="${esc(g.id)}" title="${esc(d.renameGroup)}" aria-label="${esc(d.renameGroup)}">${ICON.edit}</button>
              <button type="button" class="ib sm" data-act="group-delete" data-group="${esc(g.id)}" title="${esc(d.deleteGroup(g.name))}" aria-label="${esc(d.deleteGroup(g.name))}">${ICON.trash}</button>
            </div>
          </div>`

      const itemsList =
        g.items.length === 0
          ? `<small class="xs">${esc(d.groupEmptyHint)}</small>`
          : g.items
              .map(
                (it, idx) => `<div class="int-row">
                  <div class="grow">
                    <div class="xs" style="font-weight:550">${esc(modelTitle(it, snap.agents))}</div>
                    <span class="faint">${esc(`${it.agent} · ${it.model}${it.effort ? ` · ${it.effort}` : ''}`)}</span>
                  </div>
                  <div class="row">
                    <button type="button" class="ib sm" data-act="group-item-move" data-group="${esc(g.id)}" data-index="${idx}" data-delta="-1" aria-label="${esc(d.moveUp)}"${attrs({ disabled: idx === 0 })}>${ICON.up}</button>
                    <button type="button" class="ib sm" data-act="group-item-move" data-group="${esc(g.id)}" data-index="${idx}" data-delta="1" aria-label="${esc(d.moveDown)}"${attrs({ disabled: idx === g.items.length - 1 })}>${ICON.down}</button>
                    <button type="button" class="ib sm" data-act="group-item-remove" data-group="${esc(g.id)}" data-agent="${esc(it.agent)}" data-model="${esc(it.model)}" title="${esc(d.removeFromGroup)}" aria-label="${esc(d.removeFromGroup)}">${ICON.trash}</button>
                  </div>
                </div>`
              )
              .join('')

      const addBox = adding
        ? `<div class="sub">
            ${specPicker('group', snap.agents, ui.busy, d)}
            <div class="row end">${button(d.cancel, 'group-add-cancel')}${button(d.addBtn, 'group-add-save', {
              cls: 'primary',
              icon: ICON.plus,
              data: { group: g.id },
              disabled: !ui.drafts.group.agent.trim() || !ui.drafts.group.model.trim()
            })}</div>
          </div>`
        : `<div class="row end">${button(d.addModelToGroup, 'group-add-open', { cls: 'outline', icon: ICON.plus, data: { group: g.id } })}</div>`

      return `<div class="sub" data-key="grp-cfg-${esc(g.id)}">${head}${itemsList}${addBox}</div>`
    })
    .join('')

  const groupsCard = `<div class="set-card" data-key="set-groups">
    <div class="set-card-head">
      <span class="set-card-title">${esc(d.secGroups)}</span>
      <small>${esc(d.secGroupsDesc(ui.prefs.groups.length, totalItems))}</small>
    </div>
    <span class="faint">${esc(d.secGroupsHint)}</span>
    ${createRow}
    ${groupCards}
  </div>`

  // 3. 快捷预设（默认收起新增表单）
  const presetList =
    presets.length === 0
      ? `<small class="xs">${esc(d.noPresets)}</small>`
      : presets
          .map(
            ([name, spec]) =>
              `<div class="int-row" data-key="preset-${esc(name)}"><div class="grow"><div class="xs" style="font-weight:550">${esc(name)}</div><span class="faint">${esc(`${modelTitle(spec, snap.agents)} · ${spec.agent}${spec.effort ? ` · ${spec.effort}` : ''}`)}</span></div><button type="button" class="ib sm" data-act="preset-delete" data-name="${esc(name)}" title="${esc(d.deletePreset(name))}" aria-label="${esc(d.deletePreset(name))}"${attrs({ disabled: busy })}>${ICON.trash}</button></div>`
          )
          .join('')

  const presetForm = ui.addingPreset
    ? `<div class="sub">
        ${inputField(d.presetNameLabel, 'preset-name', ui.presetName, { placeholder: d.presetNamePlaceholder, maxlength: 32 })}
        ${specPicker('preset', snap.agents, busy, d)}
        <div class="row end">
          ${button(d.cancel, 'preset-toggle-add')}
          ${button(d.savePresetBtn, 'preset-add', {
            cls: 'primary',
            icon: ICON.check,
            disabled: busy || !ui.presetName.trim() || !dr.preset.agent.trim()
          })}
        </div>
      </div>`
    : ''

  const presetsCard = `<div class="set-card" data-key="set-presets">
    <div class="set-card-head">
      <div class="row"><span class="set-card-title">${esc(d.secPresets)}</span><span class="tag line">${presets.length}</span></div>
      ${button(ui.addingPreset ? d.collapse : d.addPreset, 'preset-toggle-add', { cls: 'outline', icon: ui.addingPreset ? undefined : ICON.plus, disabled: busy })}
    </div>
    ${presetForm}
    ${presetList}
  </div>`

  return `<div class="stack enter" data-key="tab-models">${rulesCard}${groupsCard}${presetsCard}</div>`
}

function settingsQuotasTab(snap: DashboardSnapshot, d: Dict): string {
  const busy = ui.busy
  const relayConfigured = Boolean(snap.relay.url && snap.relay.hasKey)

  // 1. 刷新频率（5 格分段按钮一键切换）
  const freqCard = `<div class="set-card" data-key="set-freq">
    <div class="set-card-head">
      <span class="set-card-title">${esc(d.secQuota)}</span>
      <small>${esc(d.intervalLabel(snap.quotaIntervalMinutes))}</small>
    </div>
    <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.secQuota)}">${QUOTA_INTERVAL_OPTIONS.map(
      (m) =>
        `<button type="button" role="radio" class="${snap.quotaIntervalMinutes === m ? 'on' : ''}" data-act="quota-interval-pick" data-minutes="${m}" aria-checked="${snap.quotaIntervalMinutes === m}"${attrs({ disabled: busy })}>${esc(d.intervalShort(m))}</button>`
    ).join('')}</div>
    <span class="faint">${esc(d.quotaIntervalHint)}</span>
  </div>`

  // 2. 显示的额度池
  const poolsCard = `<div class="set-card" data-key="set-pools">
    <div class="set-card-head">
      <span class="set-card-title">${esc(d.secPools)}</span>
      <small>${esc(d.secPoolsDesc(visiblePoolIds().length, DEFAULT_POOL_ORDER.length))}</small>
    </div>
    <div class="stack">${orderedPools()
      .map((id) => switchField(d.poolTitle(id), 'pool-visible', !ui.prefs.hiddenPools.includes(id), { pool: id }))
      .join('')}</div>
    <span class="faint">${esc(d.secPoolsHint)}</span>
  </div>`

  // 3. 中转站
  const relayCard = `<div class="set-card" data-key="set-relay">
    <div class="set-card-head">
      <span class="set-card-title">${esc(d.secRelay)}</span>
      <span class="tag ${relayConfigured ? 'lvl-ok' : 'line'}">${esc(relayConfigured ? d.mcpReadyBadge : d.secRelayUnconfigured)}</span>
    </div>
    ${inputField(d.relayUrlLabel, 'relay-url', ui.relayUrl, { placeholder: 'https://relay.example.com' })}
    ${inputField(d.relayKeyLabel, 'relay-key', ui.relayKey, {
      type: 'password',
      placeholder: d.relayKeyPlaceholder(snap.relay.hasKey)
    })}
    <span class="faint">${esc(d.relayHint)}</span>
    <div class="row between">
      <div>${relayConfigured ? button(d.relayClear, 'relay-clear', { cls: 'danger', disabled: busy }) : ''}</div>
      ${button(d.relaySave, 'relay-save', {
        cls: 'primary',
        disabled: busy || !ui.relayUrl.trim() || (!snap.relay.hasKey && !ui.relayKey.trim())
      })}
    </div>
  </div>`

  return `<div class="stack enter" data-key="tab-quotas">${freqCard}${poolsCard}${relayCard}</div>`
}

function settingsIntegrationTab(snap: DashboardSnapshot, d: Dict): string {
  const intg = snap.integration
  const localBots = snap.bots.filter((b) => b.online && b.hasSoulFile)

  const mcpCard = `<div class="set-card" data-key="set-mcp">
    <div class="set-card-head">
      <span class="set-card-title">${esc(d.mcpBlockTitle)}</span>
      <span class="tag ${intg.mcpReady ? 'lvl-ok' : 'lvl-bad'}">${esc(intg.mcpReady ? d.mcpReadyBadge : d.mcpErrorBadge)}</span>
    </div>
    <span class="faint">${esc(d.mcpHint)}</span>
    <code class="faint" style="font-family:var(--mono);overflow-wrap:anywhere">${esc(intg.mcpPath)}</code>
  </div>`

  const skillCard = `<div class="set-card" data-key="set-skills">
    <span class="set-card-title">${esc(d.skillBlockTitle)}</span>
    <span class="faint">${esc(d.skillHint)}</span>
    ${intg.skills
      .map((s) => {
        const badgeCls = s.state === 'current' ? 'lvl-ok' : s.state === 'outdated' ? 'hot' : 'line'
        const installText = s.state === 'outdated' ? d.syncBtn : d.installBtn
        return `<div class="int-row">
          <div class="grow">
            <div class="xs" style="font-weight:550">${esc(d.skillTargetName(s.id))}</div>
            <span class="tag ${badgeCls}">${esc(d.skillStateLabel(s.state))}</span>
          </div>
          <div class="row">
            ${s.state === 'missing' || s.state === 'outdated' ? button(installText, 'skill-install', { cls: 'outline', data: { target: s.id }, disabled: ui.busy }) : ''}
            ${s.state === 'current' || s.state === 'outdated' ? button(d.removeBtn, 'skill-remove', { cls: 'danger', data: { target: s.id }, disabled: ui.busy }) : ''}
          </div>
        </div>`
      })
      .join('')}
  </div>`

  const cliCard = `<div class="set-card" data-key="set-cli">
    <div class="set-card-head">
      <span class="set-card-title">${esc(d.cliBlockTitle)}</span>
      <span class="tag ${intg.cli.state === 'managed' ? 'lvl-ok' : intg.cli.state === 'external' ? 'hot' : 'line'}">${esc(d.cliStateLabel(intg.cli.state))}</span>
    </div>
    <span class="faint">${esc(d.cliHint)}</span>
    <div class="row end">
      ${intg.cli.state === 'missing' ? button(d.cliInstallBtn, 'cli-install', { cls: 'outline', disabled: ui.busy }) : ''}
      ${intg.cli.state === 'managed' ? button(d.removeBtn, 'cli-remove', { cls: 'danger', disabled: ui.busy }) : ''}
    </div>
  </div>`

  const pendingBots = localBots.filter((b) => b.soulStatus !== 'managed')
  const batchMode: 'wire' | 'upgrade' | 'sync' = pendingBots.every((b) => b.soulStatus === 'none')
    ? 'wire'
    : pendingBots.every((b) => b.soulStatus === 'legacy' || b.soulStatus === 'outdated')
      ? 'upgrade'
      : 'sync'
  const soulHeadAction =
    pendingBots.length > 0
      ? button(d.soulWireAllAction(batchMode, pendingBots.length), 'bot-wire-all', {
          cls: 'primary',
          icon: ICON.check,
          disabled: ui.busy
        })
      : localBots.length > 0
        ? `<span class="tag lvl-ok">${esc(d.soulAllManagedBadge(localBots.length))}</span>`
        : ''

  const soulCard = `<div class="set-card" data-key="set-soul" id="set-soul-card">
    <div class="set-card-head">
      <span class="set-card-title">${esc(d.soulBlockTitle)}</span>
      ${soulHeadAction}
    </div>
    <span class="faint">${esc(d.soulHint)}</span>
    ${
      localBots.length === 0
        ? `<small class="xs">${esc(d.noLocalSoulBots)}</small>`
        : localBots
            .map((b) => {
              const badgeCls = b.soulStatus === 'managed' ? 'lvl-ok' : b.soulStatus === 'none' ? 'line' : 'hot'
              const previewOpen = ui.soulPreview?.botKey === b.key
              return `<div class="stack tight" style="border-top:1px solid color-mix(in srgb, var(--bd) 55%, transparent);padding-top:6px">
                <div class="row between wrap">
                  <div class="row wrap grow">
                    <span class="xs" style="font-weight:550">${esc(b.name)}</span>
                    <span class="tag ${badgeCls}">${esc(d.soulStateLabel(b.soulStatus))}</span>
                  </div>
                  <div class="row">
                    ${button(previewOpen ? d.collapse : d.preview, 'soul-preview', { data: { bot: b.key }, disabled: ui.busy })}
                    ${button(d.soulWireAction(b.soulStatus), 'bot-wire', { cls: 'outline', data: { bot: b.key }, disabled: ui.busy })}
                    ${b.soulStatus !== 'none' ? button(d.removeBtn, 'bot-unwire', { cls: 'danger', data: { bot: b.key }, disabled: ui.busy }) : ''}
                  </div>
                </div>
                ${previewOpen && ui.soulPreview ? `<pre class="code-preview">${esc(ui.soulPreview.block)}</pre>` : ''}
              </div>`
            })
            .join('')
    }
  </div>`

  const onboardingNeeded = !snap.integration.mcpReady || pendingBots.length > 0 || !snap.configExists
  const reopenGuide =
    ui.prefs.onboardingDismissed && onboardingNeeded
      ? `<div class="row end">${button(d.guideReopen, 'reopen-onboarding', { cls: 'link' })}</div>`
      : ''

  return `<div class="stack enter" data-key="tab-integration">${mcpCard}${soulCard}${skillCard}${cliCard}${reopenGuide}</div>`
}

function settingsAppearanceTab(snap: DashboardSnapshot, d: Dict): string {
  const totalModels = snap.agents.reduce((acc, a) => acc + a.models.length, 0)

  const appearanceCard = `<div class="set-card" data-key="set-appearance">
    <span class="set-card-title">${esc(d.secAppearance)}</span>
    <div class="stack tight">
      <span class="section-title">${esc(d.languageLabel)}</span>
      <div class="seg-ctl" role="radiogroup" aria-label="${esc(d.languageLabel)}">${(['auto', 'zh', 'en'] as const)
        .map(
          (p) =>
            `<button type="button" role="radio" class="${snap.localePref === p ? 'on' : ''}" data-act="locale" data-value="${p}" aria-checked="${snap.localePref === p}">${esc(d.localePrefLabel(p))}</button>`
        )
        .join('')}</div>
    </div>
    <div class="stack tight">
      <span class="section-title">${esc(d.skinLabel)}</span>
      <div class="skins" role="radiogroup" aria-label="${esc(d.skinLabel)}">${(['sage', 'warm', 'mist'] as Skin[])
        .map(
          (s) =>
            `<button type="button" role="radio" class="skin ${ui.prefs.skin === s ? 'on' : ''}" data-skin="${s}" data-act="skin" data-value="${s}" aria-checked="${ui.prefs.skin === s}" title="${esc(d.skins[s].hint)}"><span class="sw">${SKIN_SWATCH[s].map((c) => `<i style="background:${c}"></i>`).join('')}</span><b>${esc(d.skins[s].label)}</b></button>`
        )
        .join('')}</div>
      <span class="faint">${esc(d.skinThemeNote(d.skins[ui.prefs.skin].hint))}</span>
    </div>
  </div>`

  const envCard = `<div class="set-card" data-key="set-env">
    <div class="set-card-head">
      <span class="set-card-title">${esc(d.secEnv)}</span>
      <small>${esc(d.secEnvDesc(snap.agents.length, totalModels))}</small>
    </div>
    <dl class="kv">
      <dt>${esc(d.pluginVersionLabel)}</dt>
      <dd><code>v${esc(snap.pluginVersion)}</code></dd>
      <dt>${esc(d.configFileLabel)}</dt>
      <dd><code>${esc(snap.configPath)}</code>${snap.configExists ? '' : `<span class="faint">${esc(d.configNotWrittenYet)}</span>`}</dd>
      <dt>${esc(d.activeFlagsLabel)}</dt>
      <dd><code>${esc(snap.globalFlags)}</code></dd>
      <dt>${esc(d.worktreeEnvLabel)}</dt>
      <dd><code>${esc([snap.globalWorktreeFlag, snap.globalKeepOpenFlag, snap.globalSetupFlag].filter(Boolean).join(' ') || d.dispatchDefaultShort)}</code></dd>
      ${snap.agents.map((a) => `<dt>${esc(a.name)}</dt><dd>${esc(d.agentModelsCount(a.models.length))}</dd>`).join('')}
    </dl>
    ${snap.discoveryWarnings.map((w) => `<div class="xs" style="color:var(--warn-fg)">${esc(d.warningText(w))}</div>`).join('')}
  </div>`

  return `<div class="stack enter" data-key="tab-appearance">${appearanceCard}${envCard}</div>`
}

function settingsPage(snap: DashboardSnapshot, alerts: string, d: Dict): string {
  const attention = hasIntegrationAttention(snap)
  const tabs: Array<{ id: SettingsTab; label: string; dot?: boolean }> = [
    { id: 'models', label: d.tabModels },
    { id: 'quotas', label: d.tabQuotas },
    { id: 'integration', label: d.tabIntegration, dot: attention },
    { id: 'appearance', label: d.tabAppearance }
  ]
  const top = `<header class="row between top" data-key="settings-top">
    <div class="row">
      <button type="button" class="back-btn" data-act="close-settings" aria-label="${esc(d.backToDashboard)}">${ICON.back}${esc(d.backToDashboard)}</button>
      <h1>${esc(d.settingsTitle)}</h1>
    </div>
    <button type="button" class="ib ${ui.refreshing || snap.quota.refreshing ? 'spinning' : ''}" data-act="refresh" title="${esc(d.refreshTooltip)}" aria-label="${esc(d.refreshTooltip)}"${attrs({ disabled: ui.busy || ui.refreshing })}>${ICON.refresh}</button>
  </header>`

  const nav = `<div class="seg-ctl settings-tabs" role="tablist" data-key="settings-tabs">${tabs
    .map(
      (t) =>
        `<button type="button" role="tab" class="${ui.settingsTab === t.id ? 'on' : ''}" data-act="settings-tab" data-tab="${t.id}" aria-selected="${ui.settingsTab === t.id}">${esc(t.label)}${t.dot ? '<i class="tab-dot" aria-hidden="true"></i>' : ''}</button>`
    )
    .join('')}</div>`

  const body =
    ui.settingsTab === 'models'
      ? settingsModelsTab(snap, d)
      : ui.settingsTab === 'quotas'
        ? settingsQuotasTab(snap, d)
        : ui.settingsTab === 'integration'
          ? settingsIntegrationTab(snap, d)
          : settingsAppearanceTab(snap, d)

  return `${top}${alerts}${updateBanner(snap, d)}${nav}${body}`
}

// ───────────────────────── 整体视图 ─────────────────────────

function view(): string {
  const snap = ui.snap
  const d = dict()
  const alerts = `${ui.error ? `<div class="alert" data-key="error" role="alert"><span>${esc(ui.error)}</span><button type="button" class="ib sm" data-act="dismiss-error" aria-label="${esc(d.close)}">${ICON.close}</button></div>` : ''}${
    ui.notice ? `<div class="toast" data-key="notice" role="status"><span>${esc(ui.notice)}</span><button type="button" class="ib sm" data-act="dismiss-notice" aria-label="${esc(d.close)}">${ICON.close}</button></div>` : ''
  }`

  if (!snap) {
    return `<header class="row between top" data-key="top"><h1>${esc(d.appTitle)}</h1>${ui.error ? button(d.retry, 'refresh', { cls: 'outline', icon: ICON.refresh }) : ''}</header>
      ${alerts}
      ${ui.error ? '' : `<div class="stack" data-key="loading" aria-label="${esc(d.loadingAria)}"><div class="sk" style="height:64px"></div><div class="overview"><div class="sk" style="height:44px"></div><div class="sk" style="height:44px"></div></div><div class="sk" style="height:120px"></div><div class="sk" style="height:96px"></div></div>`}`
  }

  if (ui.page === 'settings') {
    return settingsPage(snap, alerts, d)
  }

  const anyBotOverride = snap.bots.some((b) => b.botOverrideActive)
  const anyChatOverride = snap.activeChatOverrideCount > 0
  const spinning = ui.refreshing || snap.quota.refreshing
  const order = visiblePoolIds()
  const attention = hasIntegrationAttention(snap)
  const top = `<header class="row between top" data-key="top">
    <h1>${esc(d.appTitle)}</h1>
    <div class="row">
      ${snap.quota.refreshing ? `<span class="pulse-dot" title="${esc(d.refreshingQuota)}" aria-label="${esc(d.refreshingQuota)}"></span>` : ''}
      ${snap.globalOverrideActive || anyBotOverride || anyChatOverride ? button(d.clearAllOverrides, 'reset-all', { cls: 'warn', disabled: ui.busy }) : ''}
      <button type="button" class="ib ${spinning ? 'spinning' : ''}" data-act="refresh" title="${esc(d.refreshTooltip)}" aria-label="${esc(d.refreshTooltip)}"${attrs({ disabled: ui.busy || ui.refreshing })}>${ICON.refresh}</button>
      <button type="button" class="ib" data-act="open-settings" title="${esc(d.openSettings)}" aria-label="${esc(d.openSettings)}">${ICON.settings}${attention ? '<i class="bdot" aria-hidden="true"></i>' : ''}</button>
    </div>
  </header>`
  const updatedText = snap.quotaUpdatedAt ? `<span class="faint">${esc(d.updatedAt(formatHm(snap.quotaUpdatedAt)))}</span>` : ''
  const hint = `<div class="row between" data-key="hint">${
    ui.reordering
      ? `<small class="xs">${esc(d.hintReordering)}</small>`
      : `<span class="section-title" title="${esc(d.hintDefault)}">${esc(d.poolsHeading)}</span>`
  }<div class="row">${ui.reordering ? '' : updatedText}${button(ui.reordering ? d.done : d.reorder, 'toggle-reorder')}</div></div>`
  const pools = order.map((id, i) => poolCard(snap, id, i, order.length, d)).join('')
  const empty =
    order.length === 0
      ? `<div class="row wrap" data-key="no-pools"><small class="xs">${esc(d.allPoolsHidden)}</small>${button(d.openPoolsSettings, 'open-pools-sec', { cls: 'link' })}</div>`
      : ''

  return `${top}${alerts}${updateBanner(snap, d)}${mainCard(snap, d)}${onboardingCard(snap, d)}${ui.reordering ? '' : overview(snap, order, d)}${groupsSection(snap, d)}${hint}${pools}${empty}${botsSection(snap, d)}`
}

// ───────────────────────── 增量更新 DOM ─────────────────────────

function sameNode(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) return false
  if (a instanceof Element && b instanceof Element) return a.getAttribute('data-key') === b.getAttribute('data-key')
  return true
}

function patchNode(a: Node, b: Node): Node {
  if (!sameNode(a, b)) {
    a.parentNode?.replaceChild(b, a)
    return b
  }
  if (!(a instanceof Element) || !(b instanceof Element)) {
    if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue
    return a
  }
  for (const { name } of Array.from(a.attributes)) if (!b.hasAttribute(name)) a.removeAttribute(name)
  for (const { name, value } of Array.from(b.attributes)) if (a.getAttribute(name) !== value) a.setAttribute(name, value)
  patchChildren(a, b)
  if (a instanceof HTMLInputElement) {
    if (a.type === 'checkbox') a.checked = b.hasAttribute('checked')
    else if (document.activeElement !== a) a.value = b.getAttribute('value') ?? ''
  } else if (a instanceof HTMLSelectElement) {
    const selected = (b as HTMLSelectElement).querySelector('option[selected]')
    a.value = selected ? (selected.getAttribute('value') ?? '') : (a.options[0]?.value ?? '')
  } else if (a instanceof HTMLDetailsElement) {
    a.open = b.hasAttribute('open')
  }
  return a
}

function patchChildren(a: Node, b: Node): void {
  const next = Array.from(b.childNodes)
  let cur = a.firstChild
  for (const nb of next) {
    if (cur) cur = patchNode(cur, nb).nextSibling
    else a.appendChild(nb)
  }
  while (cur) {
    const after = cur.nextSibling
    cur.remove()
    cur = after
  }
}

let app: HTMLElement | null = null
let template: HTMLTemplateElement | null = null

function render(): void {
  if (!app || !template) return
  template.innerHTML = view()
  patchChildren(app, template.content)
}

/** 供单测在无 DOM 环境下验证完整面板 HTML 渲染路径（不绕过任何子组件）。 */
export function renderPanelHtml(
  snap: DashboardSnapshot,
  opts: { editingBot?: string | null; editingChat?: { botKey: string; chatId: string } | null } = {}
): string {
  const savedSnap = ui.snap
  const savedEditingBot = ui.editingBot
  const savedEditingChat = ui.editingChat
  const savedShowAll = ui.prefs.showAllBots
  try {
    ui.snap = snap
    ui.editingBot = opts.editingBot ?? null
    ui.editingChat = opts.editingChat ?? null
    ui.prefs = { ...ui.prefs, showAllBots: true }
    return view()
  } finally {
    ui.snap = savedSnap
    ui.editingBot = savedEditingBot
    ui.editingChat = savedEditingChat
    ui.prefs = { ...ui.prefs, showAllBots: savedShowAll }
  }
}

// ───────────────────────── 事件 ─────────────────────────

function poolOf(el: HTMLElement): QuotaPoolId {
  const id = el.dataset.pool
  if (!isPoolId(id)) throw new Error(`Unknown pool: ${id}`)
  return id
}

function draftOf(el: HTMLElement): DraftKey {
  const key = el.dataset.draft
  if (
    key !== 'default' &&
    key !== 'fallback' &&
    key !== 'preset' &&
    key !== 'bot' &&
    key !== 'group' &&
    key !== 'chat' &&
    key !== 'chatFallback'
  ) {
    throw new Error(`Unknown draft: ${key}`)
  }
  return key
}

const clicks: Record<string, (el: HTMLElement, snap: DashboardSnapshot | null) => void> = {
  refresh: () => void loadState(true),
  'dismiss-notice': () => setNotice(null),
  'dismiss-error': () => (ui.error = null),
  'ack-update': () => void call(() => orca.plugin.request('update.ack'), null),
  'sync-all-integration': () =>
    void call(() => orca.plugin.request('integration.syncAll', { includeUnwiredBots: false }), dict().syncedAllNotice),
  'dismiss-onboarding': () => updatePrefs({ onboardingDismissed: true }),
  'reopen-onboarding': () => {
    updatePrefs({ onboardingDismissed: false })
    ui.page = 'dashboard'
    window.scrollTo({ top: 0 })
  },
  'jump-pool': (el) => {
    const id = poolOf(el)
    const card = document.getElementById(`pool-card-${id}`)
    if (!card) return
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    card.classList.remove('flash')
    void card.offsetWidth
    card.classList.add('flash')
  },
  'jump-bots': () => {
    const sec = document.getElementById('bots-section')
    if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  },
  'open-settings': () => openSettings(),
  'close-settings': () => {
    ui.page = 'dashboard'
    ui.editingRule = null
    ui.addingPreset = false
    window.scrollTo({ top: 0 })
  },
  'settings-tab': (el) => {
    const tab = el.dataset.tab
    if (tab === 'models' || tab === 'quotas' || tab === 'integration' || tab === 'appearance') {
      ui.settingsTab = tab
    }
  },
  'open-relay-sec': () => openSettings('quotas'),
  'open-pools-sec': () => openSettings('quotas'),
  'open-integration-sec': () => openSettings('integration'),
  'open-soul-sec': () => openSettings('integration', 'set-soul-card'),
  'open-groups-sec': () => openSettings('models'),
  'open-group-add': (el, snap) => {
    const groupId = el.dataset.group ?? ''
    if (!groupId || !snap) return
    openSettings('models')
    ui.addingGroupId = groupId
    ui.drafts.group = draftFromSpec(snap.globalEffective, snap.agents)
  },
  'rule-edit': (el, snap) => {
    const rule = el.dataset.rule === 'fallback' ? 'fallback' : 'default'
    if (ui.editingRule === rule) {
      ui.editingRule = null
      return
    }
    if (snap) {
      ui.drafts[rule] = draftFromSpec(rule === 'default' ? snap.config.default : snap.config.fallback, snap.agents)
    }
    ui.editingRule = rule
  },
  'rule-cancel': () => (ui.editingRule = null),
  'preset-toggle-add': () => (ui.addingPreset = !ui.addingPreset),
  'quota-interval-pick': (el) => saveQuotaInterval(Number(el.dataset.minutes)),
  'toggle-reorder': () => {
    ui.reordering = !ui.reordering
    ui.picker = null
  },
  'toggle-all-bots': () => updatePrefs({ showAllBots: !ui.prefs.showAllBots }),
  move: (el) => movePool(poolOf(el), Number(el.dataset.delta)),
  'open-picker': (el, snap) => {
    if (!snap) return
    const poolId = poolOf(el)
    openPicker(snap, { kind: 'pool', poolId }, QUOTA_POOLS[poolId].agent, el.dataset.model ?? '')
  },
  'open-group-picker': (el, snap) => {
    if (!snap) return
    const groupId = el.dataset.group ?? ''
    const agentId = el.dataset.agent ?? ''
    const modelId = el.dataset.model ?? ''
    const effort = el.dataset.effort || undefined
    if (!groupId || !agentId || !modelId) return
    openPicker(snap, { kind: 'group', groupId }, agentId, modelId, effort)
  },
  'toggle-pin': (el, snap) => {
    if (!snap) return
    const poolId = poolOf(el)
    const modelId = el.dataset.model ?? ''
    if (!modelId) return
    const { prefs, pinned } = togglePinnedModel(ui.prefs, poolId, modelId)
    const name = modelTitle({ agent: QUOTA_POOLS[poolId].agent, model: modelId }, snap.agents)
    const d = dict()
    setNotice(pinned ? d.pinnedNotice(name) : d.unpinnedNotice(name))
    savePrefs(prefs)
  },
  'reset-pins': (el) => {
    const poolId = poolOf(el)
    const d = dict()
    setNotice(d.resetPinsNotice(d.poolTitle(poolId)))
    savePrefs(resetPoolPins(ui.prefs, poolId))
  },
  'toggle-more': (el) => {
    const id = poolOf(el)
    ui.morePool = ui.morePool === id ? null : id
    ui.moreQuery = ''
  },
  'picker-close': () => {
    ui.picker = null
    ui.quickGroupOpen = false
    ui.quickGroupName = ''
  },
  'picker-effort': (el) => ui.picker && (ui.picker = { ...ui.picker, effort: el.dataset.value ?? '' }),
  'picker-target': (el) => {
    if (!ui.picker) return
    const nextTarget = el.dataset.value as PickerTarget
    ui.picker = { ...ui.picker, target: nextTarget }
    if (nextTarget === 'chat' && ui.picker.botKey) {
      loadBotChats(ui.picker.botKey, false)
    }
  },
  'picker-chat-pick': (el) => {
    if (!ui.picker) return
    const chatId = el.dataset.chat ?? ''
    if (chatId) ui.picker = { ...ui.picker, chatId }
  },
  'picker-chat-refresh': (el) => {
    const botKey = el.dataset.bot ?? ui.picker?.botKey ?? ''
    if (botKey) loadBotChats(botKey, true)
  },
  'picker-mode': (el) => ui.picker && (ui.picker = { ...ui.picker, mode: el.dataset.value as SwitchMode }),
  'picker-apply': (_el, snap) => snap && ui.picker && applyPicker(snap, ui.picker),
  'picker-quick-group': () => {
    ui.quickGroupOpen = !ui.quickGroupOpen
    ui.quickGroupName = ''
  },
  'picker-create-group': (_el, snap) => {
    if (!snap || !ui.picker) return
    const d = dict()
    if (!ui.quickGroupName.trim()) {
      ui.error = d.groupNameEmptyError
      return
    }
    const { prefs, group } = createModelGroup(ui.prefs, ui.quickGroupName, {
      agent: ui.picker.agent,
      model: ui.picker.model,
      ...(ui.picker.effort ? { effort: ui.picker.effort } : {})
    })
    ui.quickGroupOpen = false
    ui.quickGroupName = ''
    setNotice(d.groupCreatedNotice(group.name))
    savePrefs(prefs)
  },
  'picker-toggle-group': (el, snap) => {
    if (!snap || !ui.picker) return
    const groupId = el.dataset.group ?? ''
    const group = ui.prefs.groups.find((g) => g.id === groupId)
    if (!group) return
    const d = dict()
    const name = modelTitle({ agent: ui.picker.agent, model: ui.picker.model }, snap.agents)
    if (groupHasModel(group, ui.picker.agent, ui.picker.model)) {
      const next = removeGroupItem(ui.prefs, groupId, ui.picker.agent, ui.picker.model)
      setNotice(d.groupRemovedItemNotice(name, group.name))
      savePrefs(next)
    } else {
      const { prefs, status } = addGroupItem(ui.prefs, groupId, {
        agent: ui.picker.agent,
        model: ui.picker.model,
        ...(ui.picker.effort ? { effort: ui.picker.effort } : {})
      })
      setNotice(status === 'updated' ? d.groupUpdatedItemNotice(name, group.name) : d.groupAddedItemNotice(name, group.name))
      savePrefs(prefs)
    }
  },
  'group-create': () => {
    const d = dict()
    if (!ui.newGroupName.trim()) {
      ui.error = d.groupNameEmptyError
      return
    }
    const { prefs, group } = createModelGroup(ui.prefs, ui.newGroupName)
    ui.newGroupName = ''
    setNotice(d.groupCreatedNotice(group.name))
    savePrefs(prefs)
  },
  'group-rename-open': (el) => {
    const group = ui.prefs.groups.find((g) => g.id === el.dataset.group)
    if (!group) return
    ui.renamingGroupId = group.id
    ui.renameGroupDraft = group.name
  },
  'group-rename-cancel': () => {
    ui.renamingGroupId = null
    ui.renameGroupDraft = ''
  },
  'group-rename-save': (el) => {
    const groupId = el.dataset.group ?? ''
    const d = dict()
    if (!ui.renameGroupDraft.trim()) {
      ui.error = d.groupNameEmptyError
      return
    }
    const next = renameModelGroup(ui.prefs, groupId, ui.renameGroupDraft)
    const renamed = next.groups.find((g) => g.id === groupId)?.name ?? ui.renameGroupDraft.trim()
    ui.renamingGroupId = null
    ui.renameGroupDraft = ''
    setNotice(d.groupRenamedNotice(renamed))
    savePrefs(next)
  },
  'group-delete': (el) => {
    const group = ui.prefs.groups.find((g) => g.id === el.dataset.group)
    if (!group) return
    if (ui.picker?.anchor.kind === 'group' && ui.picker.anchor.groupId === group.id) ui.picker = null
    if (ui.addingGroupId === group.id) ui.addingGroupId = null
    if (ui.renamingGroupId === group.id) ui.renamingGroupId = null
    setNotice(dict().groupDeletedNotice(group.name))
    savePrefs(deleteModelGroup(ui.prefs, group.id))
  },
  'group-move': (el) => {
    const groupId = el.dataset.group ?? ''
    const delta = Number(el.dataset.delta) === -1 ? -1 : 1
    savePrefs(moveModelGroup(ui.prefs, groupId, delta))
  },
  'group-add-open': (el, snap) => {
    if (!snap) return
    ui.addingGroupId = el.dataset.group ?? null
    ui.drafts.group = draftFromSpec(snap.globalEffective, snap.agents)
  },
  'group-add-cancel': () => (ui.addingGroupId = null),
  'group-add-save': (el, snap) => {
    if (!snap) return
    const groupId = el.dataset.group ?? ''
    const group = ui.prefs.groups.find((g) => g.id === groupId)
    if (!group) return
    const d = dict()
    const spec = draftToSpec(ui.drafts.group)
    if (!spec.model) {
      ui.error = d.groupNeedModelError
      return
    }
    const { prefs, status } = addGroupItem(ui.prefs, groupId, {
      agent: spec.agent,
      model: spec.model,
      ...(spec.effort ? { effort: spec.effort } : {})
    })
    const name = modelTitle(spec, snap.agents)
    ui.addingGroupId = null
    setNotice(status === 'updated' ? d.groupUpdatedItemNotice(name, group.name) : d.groupAddedItemNotice(name, group.name))
    savePrefs(prefs)
  },
  'group-item-remove': (el, snap) => {
    if (!snap) return
    const groupId = el.dataset.group ?? ''
    const agent = el.dataset.agent ?? ''
    const model = el.dataset.model ?? ''
    const group = ui.prefs.groups.find((g) => g.id === groupId)
    if (!group || !agent || !model) return
    const name = modelTitle({ agent, model }, snap.agents)
    setNotice(dict().groupRemovedItemNotice(name, group.name))
    savePrefs(removeGroupItem(ui.prefs, groupId, agent, model))
  },
  'group-item-move': (el) => {
    const groupId = el.dataset.group ?? ''
    const index = Number(el.dataset.index)
    const delta = Number(el.dataset.delta) === -1 ? -1 : 1
    if (!groupId || Number.isNaN(index)) return
    savePrefs(moveGroupItem(ui.prefs, groupId, index, delta))
  },
  'reset-all': () => void runAction({ type: 'resetAllOverrides' }, dict().clearedAllNotice),
  'clear-global': () => void runAction({ type: 'clearGlobalOverride' }, dict().restoredDefaultNotice),
  'bot-edit': (el, snap) => {
    const bot = snap?.bots.find((b) => b.key === el.dataset.bot)
    if (!snap || !bot) return
    if (ui.editingBot === bot.key) {
      ui.editingBot = null
      ui.addingChatForBot = null
      ui.editingChat = null
      ui.editingChatFallback = false
      return
    }
    ui.editingBot = bot.key
    ui.addingChatForBot = null
    ui.botChatQuery = ''
    ui.editingChat = null
    ui.editingChatFallback = false
    if (bot.botOverrideActive && bot.botOverride) {
      ui.botMode = bot.botOverride.expires === snap.today ? 'today' : bot.botOverride.expires ? 'date' : 'permanent'
      ui.botExpires = bot.botOverride.expires ?? snap.today
      ui.botNote = bot.botOverride.note ?? ''
      ui.drafts.bot = draftFromSpec(bot.botOverride, snap.agents)
    } else if (bot.botDefault) {
      ui.botMode = 'default'
      ui.botExpires = snap.today
      ui.botNote = ''
      ui.drafts.bot = draftFromSpec(bot.botDefault, snap.agents)
    } else {
      ui.botMode = 'today'
      ui.botExpires = snap.today
      ui.botNote = ''
      ui.drafts.bot = draftFromSpec(bot.effective, snap.agents)
    }
    if (bot.chatRuleCount > 0) loadBotChats(bot.key, false)
  },
  'bot-chats-refresh': (el) => {
    const botKey = el.dataset.bot ?? ''
    if (botKey) loadBotChats(botKey, true)
  },
  'bot-chat-add-toggle': (el) => {
    const botKey = el.dataset.bot ?? ''
    if (!botKey) return
    if (ui.addingChatForBot === botKey) {
      ui.addingChatForBot = null
      ui.botChatQuery = ''
      return
    }
    ui.addingChatForBot = botKey
    ui.botChatQuery = ''
    loadBotChats(botKey, false)
  },
  'bot-chat-add-pick': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    const bot = snap?.bots.find((b) => b.key === botKey)
    if (!snap || !bot || !chatId) return
    ui.addingChatForBot = null
    ui.botChatQuery = ''
    const existing = bot.chats.find((c) => c.chatId === chatId)
    ui.editingChat = { botKey, chatId }
    ui.editingChatFallback = false
    if (existing?.chatOverrideActive && existing.chatOverride) {
      ui.chatMode = existing.chatOverride.expires === snap.today ? 'today' : existing.chatOverride.expires ? 'date' : 'permanent'
      ui.chatExpires = existing.chatOverride.expires ?? snap.today
      ui.chatNote = existing.chatOverride.note ?? ''
      ui.drafts.chat = draftFromSpec(existing.chatOverride, snap.agents)
    } else if (existing?.chatDefault) {
      ui.chatMode = 'default'
      ui.chatExpires = snap.today
      ui.chatNote = ''
      ui.drafts.chat = draftFromSpec(existing.chatDefault, snap.agents)
    } else {
      ui.chatMode = 'today'
      ui.chatExpires = snap.today
      ui.chatNote = ''
      ui.drafts.chat = draftFromSpec(existing?.effective ?? bot.effective, snap.agents)
    }
  },
  'chat-edit': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    const bot = snap?.bots.find((b) => b.key === botKey)
    if (!snap || !bot || !chatId) return
    if (ui.editingChat?.botKey === botKey && ui.editingChat?.chatId === chatId) {
      ui.editingChat = null
      ui.editingChatFallback = false
      return
    }
    const existing = bot.chats.find((c) => c.chatId === chatId)
    ui.editingChat = { botKey, chatId }
    ui.editingChatFallback = false
    if (existing?.chatOverrideActive && existing.chatOverride) {
      ui.chatMode = existing.chatOverride.expires === snap.today ? 'today' : existing.chatOverride.expires ? 'date' : 'permanent'
      ui.chatExpires = existing.chatOverride.expires ?? snap.today
      ui.chatNote = existing.chatOverride.note ?? ''
      ui.drafts.chat = draftFromSpec(existing.chatOverride, snap.agents)
    } else if (existing?.chatDefault) {
      ui.chatMode = 'default'
      ui.chatExpires = snap.today
      ui.chatNote = ''
      ui.drafts.chat = draftFromSpec(existing.chatDefault, snap.agents)
    } else {
      ui.chatMode = 'today'
      ui.chatExpires = snap.today
      ui.chatNote = ''
      ui.drafts.chat = draftFromSpec(existing?.effective ?? bot.effective, snap.agents)
    }
  },
  'chat-cancel': () => {
    ui.editingChat = null
    ui.editingChatFallback = false
  },
  'chat-mode': (el) => (ui.chatMode = el.dataset.value as SwitchMode),
  'chat-apply': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    const bot = snap?.bots.find((b) => b.key === botKey)
    if (!snap || !bot || !chatId) return
    const d = dict()
    if (ui.chatMode === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(ui.chatExpires.trim())) {
      ui.error = d.invalidDateError
      render()
      return
    }
    const spec = draftToSpec(ui.drafts.chat)
    const mode = ui.chatMode
    const expires = mode === 'date' ? ui.chatExpires.trim() : undefined
    const note = ui.chatNote.trim() || undefined
    const title = resolveChatDisplayTitle(snap, botKey, chatId)
    const action: ConfigAction =
      mode === 'default'
        ? { type: 'setChatDefault', botKey, chatId, title, spec }
        : {
            type: 'setChatOverride',
            botKey,
            chatId,
            title,
            spec,
            mode,
            ...(expires ? { expires } : {}),
            ...(note ? { note } : {})
          }
    void runAction(action, d.chatUpdatedNotice(title)).then((ok) => {
      if (!ok) return
      ui.editingChat = null
      ui.editingChatFallback = false
      render()
    })
  },
  'chat-clear-override': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    if (!snap || !botKey || !chatId) return
    const title = resolveChatDisplayTitle(snap, botKey, chatId)
    void runAction({ type: 'clearChatOverride', botKey, chatId }, dict().chatClearedOverrideNotice(title))
  },
  'chat-clear': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    if (!snap || !botKey || !chatId) return
    const title = resolveChatDisplayTitle(snap, botKey, chatId)
    void runAction({ type: 'clearChatConfig', botKey, chatId }, dict().chatClearedAllNotice(title)).then((ok) => {
      if (!ok) return
      if (ui.editingChat?.botKey === botKey && ui.editingChat?.chatId === chatId) {
        ui.editingChat = null
        ui.editingChatFallback = false
      }
      render()
    })
  },
  'chat-fallback-edit': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    const bot = snap?.bots.find((b) => b.key === botKey)
    if (!snap || !bot || !chatId) return
    const existing = bot.chats.find((c) => c.chatId === chatId)
    ui.drafts.chatFallback = draftFromSpec(existing?.chatFallback ?? existing?.fallback ?? bot.fallback, snap.agents)
    ui.editingChatFallback = true
  },
  'chat-fallback-cancel': () => {
    ui.editingChatFallback = false
  },
  'chat-fallback-save': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    if (!snap || !botKey || !chatId) return
    const title = resolveChatDisplayTitle(snap, botKey, chatId)
    void runAction(
      { type: 'setChatFallback', botKey, chatId, title, spec: draftToSpec(ui.drafts.chatFallback) },
      dict().chatSavedFallbackNotice(title)
    ).then((ok) => {
      if (!ok) return
      ui.editingChatFallback = false
      render()
    })
  },
  'chat-fallback-clear': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    if (!snap || !botKey || !chatId) return
    const title = resolveChatDisplayTitle(snap, botKey, chatId)
    void runAction({ type: 'setChatFallback', botKey, chatId, spec: null }, dict().chatClearedFallbackNotice(title))
  },
  'chat-worktree': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    if (!snap || !botKey || !chatId) return
    const val = el.dataset.value
    const next: WorktreePolicy | null =
      val === 'inherit' ? null : val === 'auto' || val === 'new-child' || val === 'new-top-level' ? val : null
    if (val !== 'inherit' && next === null) return
    const title = resolveChatDisplayTitle(snap, botKey, chatId)
    void runAction(
      { type: 'setChatWorktree', botKey, chatId, ...(next ? { title } : {}), worktree: next },
      dict().chatSavedWorktreeNotice(title, next)
    )
  },
  'chat-keep-open': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    if (!snap || !botKey || !chatId) return
    const val = el.dataset.value
    const next: boolean | null = val === 'inherit' ? null : val === 'on' ? true : val === 'off' ? false : null
    if (val !== 'inherit' && next === null) return
    const title = resolveChatDisplayTitle(snap, botKey, chatId)
    void runAction(
      { type: 'setChatKeepOpen', botKey, chatId, ...(next !== null ? { title } : {}), keepOpen: next },
      dict().chatSavedKeepOpenNotice(title, next)
    )
  },
  'chat-setup': (el, snap) => {
    const botKey = el.dataset.bot ?? ''
    const chatId = el.dataset.chat ?? ''
    if (!snap || !botKey || !chatId) return
    const val = el.dataset.value
    const next: SetupPolicy | null =
      val === 'follow' ? null : val === 'inherit' || val === 'run' || val === 'skip' ? val : null
    if (val !== 'follow' && next === null) return
    const title = resolveChatDisplayTitle(snap, botKey, chatId)
    void runAction(
      { type: 'setChatSetup', botKey, chatId, ...(next ? { title } : {}), setup: next },
      dict().chatSavedSetupNotice(title, next)
    )
  },
  'bot-cancel': () => (ui.editingBot = null),
  'bot-mode': (el) => (ui.botMode = el.dataset.value as SwitchMode),
  'bot-apply': (el, snap) => {
    const bot = snap?.bots.find((b) => b.key === el.dataset.bot)
    if (!bot) return
    const d = dict()
    if (ui.botMode === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(ui.botExpires.trim())) {
      ui.error = d.invalidDateError
      render()
      return
    }
    const spec = draftToSpec(ui.drafts.bot)
    const mode = ui.botMode
    const expires = mode === 'date' ? ui.botExpires.trim() : undefined
    const note = ui.botNote.trim() || undefined
    const action: ConfigAction =
      mode === 'default'
        ? { type: 'setBotDefault', botKey: bot.key, spec }
        : {
            type: 'setBotOverride',
            botKey: bot.key,
            spec,
            mode,
            ...(expires ? { expires } : {}),
            ...(note ? { note } : {})
          }
    void runAction(action, d.botUpdatedNotice(bot.name)).then((ok) => {
      if (!ok) return
      ui.editingBot = null
      render()
    })
  },
  'global-worktree': (el) => {
    const val = el.dataset.value
    if (val !== 'auto' && val !== 'new-child' && val !== 'new-top-level') return
    void runAction({ type: 'setGlobalWorktree', worktree: val }, dict().savedGlobalWorktreeNotice(val))
  },
  'global-keep-open': (el) => {
    const on = el.dataset.value === 'on'
    void runAction({ type: 'setGlobalKeepOpen', keepOpen: on }, dict().savedGlobalKeepOpenNotice(on))
  },
  'global-setup': (el) => {
    const val = el.dataset.value
    if (val !== 'inherit' && val !== 'run' && val !== 'skip') return
    void runAction({ type: 'setGlobalSetup', setup: val }, dict().savedGlobalSetupNotice(val))
  },
  'account-select': (el) => {
    const agent = el.dataset.agent as AccountProviderId
    const account = el.dataset.account ?? ''
    const label = el.dataset.label || account
    if ((agent !== 'codex' && agent !== 'claude' && agent !== 'antigravity') || !account) return
    const providerName = agent === 'codex' ? 'Codex' : agent === 'claude' ? 'Claude' : 'Antigravity'
    void call(() => orca.plugin.request('account.select', { agent, account }), dict().accountSwitchedNotice(providerName, label))
  },
  'bot-worktree': (el, snap) => {
    const bot = snap?.bots.find((b) => b.key === el.dataset.bot)
    if (!bot) return
    const val = el.dataset.value
    const next: WorktreePolicy | null =
      val === 'inherit' ? null : val === 'auto' || val === 'new-child' || val === 'new-top-level' ? val : null
    if (val !== 'inherit' && next === null) return
    void runAction({ type: 'setBotWorktree', botKey: bot.key, worktree: next }, dict().savedBotWorktreeNotice(bot.name, next))
  },
  'bot-keep-open': (el, snap) => {
    const bot = snap?.bots.find((b) => b.key === el.dataset.bot)
    if (!bot) return
    const val = el.dataset.value
    const next: boolean | null = val === 'inherit' ? null : val === 'on' ? true : val === 'off' ? false : null
    if (val !== 'inherit' && next === null) return
    void runAction({ type: 'setBotKeepOpen', botKey: bot.key, keepOpen: next }, dict().savedBotKeepOpenNotice(bot.name, next))
  },
  'bot-setup': (el, snap) => {
    const bot = snap?.bots.find((b) => b.key === el.dataset.bot)
    if (!bot) return
    const val = el.dataset.value
    const next: SetupPolicy | null =
      val === 'follow' ? null : val === 'inherit' || val === 'run' || val === 'skip' ? val : null
    if (val !== 'follow' && next === null) return
    void runAction({ type: 'setBotSetup', botKey: bot.key, setup: next }, dict().savedBotSetupNotice(bot.name, next))
  },
  'bot-clear': (el, snap) => {
    const bot = snap?.bots.find((b) => b.key === el.dataset.bot)
    if (!bot) return
    const d = dict()
    if (bot.botOverrideActive) {
      void runAction({ type: 'clearBotOverride', botKey: bot.key }, d.botClearedOverrideNotice(bot.name))
    } else if (bot.botDefault) {
      void runAction({ type: 'setBotDefault', botKey: bot.key, spec: null }, d.botClearedDefaultNotice(bot.name))
    } else if (bot.botWorktree) {
      void runAction({ type: 'setBotWorktree', botKey: bot.key, worktree: null }, d.botClearedWorktreeNotice(bot.name))
    } else if (bot.botKeepOpen !== null) {
      void runAction({ type: 'setBotKeepOpen', botKey: bot.key, keepOpen: null }, d.savedBotKeepOpenNotice(bot.name, null))
    } else if (bot.botSetup) {
      void runAction({ type: 'setBotSetup', botKey: bot.key, setup: null }, d.savedBotSetupNotice(bot.name, null))
    }
  },
  'bot-wire': (el, snap) => {
    const bot = snap?.bots.find((b) => b.key === el.dataset.bot)
    if (bot) void runAction({ type: 'wireBotSoul', botKey: bot.key }, dict().soulWiredNotice(bot.name))
  },
  'bot-wire-all': (_el, snap) => {
    if (!snap) return
    const botKeys = snap.bots.filter((b) => b.online && b.hasSoulFile && b.soulStatus !== 'managed').map((b) => b.key)
    if (botKeys.length === 0) return
    void runAction({ type: 'wireAllBotSouls', botKeys }, dict().soulWiredAllNotice(botKeys.length))
  },
  'bot-unwire': (el, snap) => {
    const bot = snap?.bots.find((b) => b.key === el.dataset.bot)
    if (bot) void runAction({ type: 'unwireBotSoul', botKey: bot.key }, dict().soulUnwiredNotice(bot.name))
  },
  'soul-preview': (el) => {
    const botKey = el.dataset.bot ?? ''
    if (!botKey) return
    if (ui.soulPreview?.botKey === botKey) {
      ui.soulPreview = null
      return
    }
    void orca.plugin
      .request('integration.soulPreview', { botKey })
      .then((res) => {
        ui.soulPreview = { botKey, block: res.block }
        render()
      })
      .catch((err: unknown) => {
        ui.error = errorMessage(err)
        render()
      })
  },
  'cli-install': () => void call(() => orca.plugin.request('integration.cli', { action: 'install' }), dict().cliInstalledNotice),
  'cli-remove': () => void call(() => orca.plugin.request('integration.cli', { action: 'uninstall' }), dict().cliRemovedNotice),
  'skill-install': (el) => {
    const target = el.dataset.target as SkillTargetId
    const d = dict()
    void call(() => orca.plugin.request('integration.skill', { target, action: 'install' }), d.skillInstalledNotice(d.skillTargetName(target)))
  },
  'skill-remove': (el) => {
    const target = el.dataset.target as SkillTargetId
    const d = dict()
    void call(() => orca.plugin.request('integration.skill', { target, action: 'uninstall' }), d.skillRemovedNotice(d.skillTargetName(target)))
  },
  'draft-custom': (el, snap) => {
    if (!snap) return
    const key = draftOf(el)
    const draft = ui.drafts[key]
    const useCatalog = (findAgent(snap.agents, draft.agent)?.models.length ?? 0) > 0 && !draft.customModel
    ui.drafts[key] = useCatalog ? { ...draft, customModel: true } : onAgentChange(draft.agent, snap.agents)
  },
  'save-default': () =>
    void runAction({ type: 'setGlobalDefault', spec: draftToSpec(ui.drafts.default) }, dict().savedDefaultNotice).then((ok) => {
      if (!ok) return
      ui.editingRule = null
      render()
    }),
  'save-default-activate': () =>
    void runAction({ type: 'setGlobalDefault', spec: draftToSpec(ui.drafts.default), clearOverride: true }, dict().savedDefaultActivatedNotice).then(
      (ok) => {
        if (!ok) return
        ui.editingRule = null
        render()
      }
    ),
  'save-fallback': () =>
    void runAction({ type: 'setGlobalFallback', spec: draftToSpec(ui.drafts.fallback) }, dict().savedFallbackNotice).then((ok) => {
      if (!ok) return
      ui.editingRule = null
      render()
    }),
  'preset-delete': (el) => {
    const name = el.dataset.name ?? ''
    void runAction({ type: 'deletePreset', name }, dict().deletedPresetNotice(name))
  },
  'preset-add': () => {
    const name = ui.presetName.trim()
    void runAction({ type: 'savePreset', name, spec: draftToSpec(ui.drafts.preset) }, dict().addedPresetNotice(name)).then((ok) => {
      if (!ok) return
      ui.presetName = ''
      ui.addingPreset = false
      render()
    })
  },
  skin: (el) => updatePrefs({ skin: el.dataset.value as Skin }),
  locale: (el) => saveLocalePref(el.dataset.value as LocalePref),
  'relay-save': () => saveRelay(),
  'relay-clear': () => clearRelay()
}

const changes: Record<string, (el: HTMLInputElement | HTMLSelectElement, snap: DashboardSnapshot | null) => void> = {
  'picker-bot': (el) => {
    if (!ui.picker) return
    ui.picker = { ...ui.picker, botKey: el.value, chatId: '', chatQuery: '' }
    if (ui.picker.target === 'chat' && el.value) loadBotChats(el.value, false)
  },
  'picker-chat-query': (el) => ui.picker && (ui.picker = { ...ui.picker, chatQuery: el.value }),
  'picker-expires': (el) => ui.picker && (ui.picker = { ...ui.picker, expires: el.value }),
  'picker-note': (el) => ui.picker && (ui.picker = { ...ui.picker, note: el.value }),
  'quick-group-name': (el) => (ui.quickGroupName = el.value),
  'new-group-name': (el) => (ui.newGroupName = el.value),
  'rename-group-draft': (el) => (ui.renameGroupDraft = el.value),
  'bot-expires': (el) => (ui.botExpires = el.value),
  'bot-note': (el) => (ui.botNote = el.value),
  'bot-chat-query': (el) => (ui.botChatQuery = el.value),
  'chat-expires': (el) => (ui.chatExpires = el.value),
  'chat-note': (el) => (ui.chatNote = el.value),
  'more-query': (el) => (ui.moreQuery = el.value),
  'show-offline': (el) => updatePrefs({ showOffline: (el as HTMLInputElement).checked }),
  'pool-visible': (el) => setPoolVisible(poolOf(el), (el as HTMLInputElement).checked),
  'draft-agent': (el, snap) => snap && (ui.drafts[draftOf(el)] = onAgentChange(el.value, snap.agents)),
  'draft-model': (el, snap) => snap && (ui.drafts[draftOf(el)] = onModelChange(ui.drafts[draftOf(el)], el.value, snap.agents)),
  'draft-model-id': (el) => (ui.drafts[draftOf(el)] = { ...ui.drafts[draftOf(el)], model: el.value }),
  'draft-effort': (el) => (ui.drafts[draftOf(el)] = { ...ui.drafts[draftOf(el)], effort: el.value === NONE ? '' : el.value }),
  'preset-name': (el) => (ui.presetName = el.value),
  'relay-url': (el) => (ui.relayUrl = el.value),
  'relay-key': (el) => (ui.relayKey = el.value)
}

async function initPanel(): Promise<void> {
  const root = document.getElementById('app')
  if (!root) return
  app = root
  template = document.createElement('template')

  root.addEventListener('click', (event) => {
    const el = (event.target as Element).closest<HTMLElement>('[data-act]')
    if (!el || (el as HTMLButtonElement).disabled) return
    const handler = clicks[el.dataset.act ?? '']
    if (!handler) throw new Error(`Unregistered action: ${el.dataset.act}`)
    handler(el, ui.snap)
    render()
  })

  function onField(event: Event): void {
    const el = event.target as HTMLInputElement | HTMLSelectElement
    const on = el.dataset?.on
    if (!on) return
    const isText = el instanceof HTMLInputElement && el.type !== 'checkbox' && el.type !== 'date'
    if ((event.type === 'input') !== isText) return
    const handler = changes[on]
    if (!handler) throw new Error(`Unregistered input: ${on}`)
    handler(el, ui.snap)
    render()
  }
  root.addEventListener('input', onField)
  root.addEventListener('change', onField)
  root.addEventListener('keydown', (event) => {
    const el = event.target instanceof HTMLElement ? event.target : null
    if (event.key === 'Escape' && ui.page === 'settings' && !(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) {
      event.preventDefault()
      clicks['close-settings'](root, ui.snap)
      render()
      return
    }
    if (event.key !== 'Enter' || !el) return
    const on = el.dataset.on
    if (on === 'new-group-name' && ui.newGroupName.trim()) {
      event.preventDefault()
      clicks['group-create'](el, ui.snap)
      render()
    } else if (on === 'quick-group-name' && ui.quickGroupName.trim()) {
      event.preventDefault()
      clicks['picker-create-group'](el, ui.snap)
      render()
    } else if (on === 'rename-group-draft' && ui.renamingGroupId && ui.renameGroupDraft.trim()) {
      event.preventDefault()
      const proxy = document.createElement('button')
      proxy.dataset.group = ui.renamingGroupId
      clicks['group-rename-save'](proxy, ui.snap)
      render()
    }
  })

  // ───────────────────────── 启动 ─────────────────────────

  ui.prefs = parsePrefs(await orca.storage.get(PREFS_KEY))
  applySkin()
  render()
  orca.plugin.on('state.changed', (next) => {
    acceptSnapshot(next)
    render()
  })
  await loadState(false)
}

if (typeof document !== 'undefined' && typeof orca !== 'undefined') {
  void initPanel()
}
