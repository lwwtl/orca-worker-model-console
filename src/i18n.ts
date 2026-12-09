// 中英双语词典（零外部依赖，面板与接入引导共享）。
import type {
  BotSoulStatus,
  Locale,
  LocalePref,
  QuotaPoolId,
  QuotaWindowKind,
  ResolutionSource,
  ScopeLevel,
  SetupPolicy,
  SkillTargetId,
  WorktreePolicy
} from './protocol.ts'

export type Skin = 'sage' | 'warm' | 'mist'

export function detectBrowserLocale(): Locale {
  const lang = (typeof navigator !== 'undefined' ? navigator.language : '').toLowerCase()
  return lang.startsWith('zh') ? 'zh' : 'en'
}

export function shortMd(iso: string): string {
  return iso.length >= 10 ? iso.slice(5) : iso
}

export type Dict = ReturnType<typeof createDict>

export function createDict(locale: Locale) {
  const zh = locale === 'zh'
  return {
    locale,
    appTitle: zh ? 'Worker 模型' : 'Worker Models',
    retry: zh ? '重试' : 'Retry',
    close: zh ? '关闭' : 'Close',
    cancel: zh ? '取消' : 'Cancel',
    apply: zh ? '应用' : 'Apply',
    done: zh ? '完成' : 'Done',
    edit: zh ? '编辑' : 'Edit',
    collapse: zh ? '收起' : 'Collapse',
    clear: zh ? '清除' : 'Clear',
    preview: zh ? '预览' : 'Preview',
    loadingAria: zh ? '正在发现本机 Bots、Agents 与模型目录' : 'Discovering local Bots, Agents, and model catalogs',

    // Update & hot-reload banner
    updatedTitle: (ver: string) => (zh ? `已更新至 v${ver}` : `Updated to v${ver}`),
    updatedAutoMcp: (updated: boolean) =>
      updated
        ? zh
          ? '内置 MCP 运行时（及托管 CLI）已自动热更新同步。'
          : 'Built-in MCP runtime (and managed CLI) auto-synced.'
        : zh
          ? '内置 MCP 运行时已就绪并保持最新。'
          : 'Built-in MCP runtime is synced and up to date.',
    updatedPendingItems: (skills: number, bots: number) => {
      const parts: string[] = []
      if (skills > 0) parts.push(zh ? `${skills} 个已装 Skill` : `${skills} installed ${skills === 1 ? 'skill' : 'skills'}`)
      if (bots > 0) parts.push(zh ? `${bots} 个 Bot SOUL.md` : `${bots} Bot SOUL.md`)
      return zh
        ? `检测到 ${parts.join('、')} 可同步至新版托管规则。`
        : `${parts.join(' and ')} can be synced to the latest managed rules.`
    },
    updatedAllFresh: zh ? '所有已接入的托管组件均为最新。' : 'All wired managed components are already up to date.',
    syncAllNow: zh ? '一键同步全部' : 'Sync all now',
    gotIt: zh ? '知道了' : 'Got it',
    syncedAllNotice: zh ? '已将所有待更新的托管组件同步至最新版' : 'Synced all pending managed components to latest',

    // New-user onboarding card
    guideTitle: zh ? '快速开始' : 'Quick Start',
    guideProgress: (done: number, total: number) => `${done}/${total}`,
    guideDismiss: zh ? '跳过引导' : 'Dismiss',
    guideReopen: zh ? '重新显示首页快速开始引导' : 'Show Quick Start guide on dashboard',
    guideStepMcpTitle: zh ? '1. 内置 MCP 服务已自动注册' : '1. Built-in MCP server ready',
    guideStepMcpDesc: (ready: boolean) =>
      ready
        ? zh
          ? '已在 Orca（Settings → MCP servers → From plugins）自动声明 worker-model，Agent 可直接解析当前模型。'
          : 'Auto-declared under Orca Settings → MCP servers → From plugins as "worker-model".'
        : zh
          ? '内置 MCP 运行时脚本同步异常，请点右侧重试。'
          : 'Built-in MCP runtime sync failed — click retry.',
    guideStepSoulTitle: zh ? '2. 让在线 Bot 自动读取模型路由' : '2. Wire Bot SOUL.md routing',
    guideStepSoulDone: (n: number) =>
      zh ? `${n} 个在线 Bot 已接入最新托管规则，派发子 Worker 自动生效。` : `${n} online ${n === 1 ? 'bot is' : 'bots are'} wired with managed routing rules.`,
    guideStepSoulPending: (n: number) =>
      zh
        ? `${n} 个在线 Bot 尚未接入/升级托管规则，一键写入 SOUL.md 后切换模型立即对 Bot 生效。`
        : `${n} online ${n === 1 ? 'bot needs' : 'bots need'} managed SOUL.md rules so model switches apply automatically.`,
    guideStepSoulNoBots: zh
      ? '暂未发现本地 Bot，可直接先选全员模型；后续创建 Bot 后随时在此一键接入。'
      : 'No local bots detected yet — you can pick a global model now and wire bots later.',
    guideStepStartTitle: zh ? '3. 选择模型并可选安装 Agent Skill' : '3. Pick a model & optional Skill',
    guideStepStartDone: zh
      ? '配置文件 ~/.orca/worker-model.json 已就绪，可随时按额度池切换模型。'
      : 'Config ~/.orca/worker-model.json is ready — switch models anytime from any quota pool.',
    guideStepStartPending: (hasSkill: boolean) =>
      hasSkill
        ? zh
          ? '点下方任意额度池里的模型并点「应用」，即可保存配置并实时同步状态栏。'
          : 'Click any model chip below and press Apply to save your config and sync the status bar.'
        : zh
          ? '点下方任意额度池里的模型应用配置，或一键安装通用 Skill 让所有 Agent 学会自动查模型。'
          : 'Apply any model below to initialize config, or install the shared Agent Skill in one click.',
    guideInstallSkill: zh ? '安装 Skill' : 'Install Skill',

    // Top bar
    clearAllOverrides: zh ? '恢复全部默认' : 'Clear overrides',
    settingsTitle: zh ? '设置' : 'Settings',
    openSettings: zh ? '打开设置' : 'Settings',
    backToDashboard: zh ? '返回' : 'Back',
    tabModels: zh ? '模型' : 'Models',
    tabQuotas: zh ? '额度' : 'Quotas',
    tabIntegration: zh ? '接入' : 'Setup',
    tabAppearance: zh ? '外观' : 'App',
    refreshTooltip: zh ? '刷新额度并重新发现 Bots 与模型' : 'Refresh quotas and re-discover bots & models',
    refreshingQuota: zh ? '正在刷新额度' : 'Refreshing quotas',
    refreshedNotice: (bots: number, agents: number) =>
      zh ? `已发现 ${bots} 个 Bot、${agents} 个 Agent，额度刷新中` : `Found ${bots} bots & ${agents} agents; refreshing quotas`,
    clearedAllNotice: zh ? '已清除全部覆盖，恢复默认配置' : 'Cleared all overrides and restored defaults',
    restoredDefaultNotice: zh ? '已恢复全员默认模型' : 'Restored global default model',

    // Main hero card
    allBots: zh ? '全员' : 'All bots',
    scopeDefault: zh ? '默认' : 'Default',
    scopeToday: zh ? '今日临切' : 'Today only',
    scopeUntil: (iso: string) => (zh ? `临切至 ${shortMd(iso)}` : `Until ${shortMd(iso)}`),
    scopePinned: zh ? '持续覆盖' : 'Pinned override',
    followingCount: (n: number) => (zh ? `${n} 个在线 Bot 跟随` : `${n} online ${n === 1 ? 'bot' : 'bots'} following`),
    chatRulesSummary: (n: number) => (zh ? `${n} 个聊天独立` : `${n} chat ${n === 1 ? 'rule' : 'rules'}`),
    restoreDefault: zh ? '恢复默认' : 'Restore default',
    notePrefix: (note: string) => (zh ? `备注：${note}` : `Note: ${note}`),
    remainingShort: (headline: string) => (zh ? `剩 ${headline}` : `${headline} left`),
    activeBadge: zh ? '使用中' : 'Active',
    tileBotBadge: (n: number) => (zh ? `${n} Bot` : `${n} bot`),
    heroQuotaLabel: (isMoney: boolean) =>
      zh ? (isMoney ? '当前池余额' : '当前池余量') : isMoney ? 'Pool balance' : 'Pool left',

    // Hint bar
    poolsHeading: zh ? '额度池' : 'Quota Pools',
    hintDefault: zh ? '点池里的模型 → 选档位与生效方式' : 'Click a model → pick effort & scope',
    hintReordering: zh ? '用上移 / 下移调整卡片顺序' : 'Use up / down arrows to reorder pools',
    reorder: zh ? '调整顺序' : 'Reorder',
    moveUp: zh ? '上移' : 'Move up',
    moveDown: zh ? '下移' : 'Move down',
    updatedAt: (hm: string) => (zh ? `更新于 ${hm}` : `Updated ${hm}`),
    allPoolsHidden: zh ? '已隐藏全部额度池，可在「设置 → 额度」中重新开启。' : 'All quota pools are hidden. Re-enable them in Settings → Quotas.',
    openPoolsSettings: zh ? '前往开启' : 'Open settings',

    // Pool titles & windows
    poolTitle(id: QuotaPoolId): string {
      if (id === 'relay') return zh ? '中转站' : 'Relay'
      if (id === 'codex') return 'Codex'
      if (id === 'antigravity:3p') return 'Antigravity · Claude / GPT'
      return 'Antigravity · Gemini'
    },
    windowLabel(kind: QuotaWindowKind): string {
      if (zh) return { '5h': '5 小时', daily: '每天', weekly: '每周', monthly: '每月' }[kind]
      return { '5h': '5-hour', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[kind]
    },
    formatReset(at: number | null): string {
      if (at === null) return zh ? '未开始计时' : 'Not started'
      const d = new Date(at)
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
      const dayDiff = Math.round(
        (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
          new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
          86_400_000
      )
      if (dayDiff === 0) return zh ? `今天 ${hm} 重置` : `Resets today ${hm}`
      if (dayDiff === 1) return zh ? `明天 ${hm} 重置` : `Resets tomorrow ${hm}`
      return zh ? `${d.getMonth() + 1}/${d.getDate()} ${hm} 重置` : `Resets ${d.getMonth() + 1}/${d.getDate()} ${hm}`
    },
    moneyBasis(basis: string): string {
      if (basis === 'quota_limited') return zh ? '密钥限额' : 'Key quota'
      if (basis === 'balance') return zh ? '账户余额' : 'Balance'
      return basis
    },
    todayUsage: (cost: string, reqs: number | null) =>
      zh
        ? `今日已用 ${cost}${reqs !== null ? ` · ${reqs} 次请求` : ''}`
        : `Today ${cost}${reqs !== null ? ` · ${reqs} reqs` : ''}`,
    fetchingQuota: (name: string) => (zh ? `正在获取 ${name} 额度` : `Fetching ${name} quota`),
    relayUnconfigured: zh ? '尚未配置中转站地址与查询密钥。' : 'Relay URL and API key are not configured yet.',
    configureRelayNow: zh ? '去配置' : 'Configure',
    providerUnavailable(error: string | null): string {
      if (error === 'agy_not_installed') {
        return zh ? '本机未检测到 agy CLI，跳过 Antigravity 额度查询（不影响选模型）。' : 'agy CLI not detected; Antigravity quota skipped (model switching still works).'
      }
      if (error === 'orca_not_installed') {
        return zh ? '未检测到 Orca CLI，暂无法拉取 Codex 账号额度。' : 'Orca CLI not detected; Codex quota unavailable.'
      }
      return zh ? '当前环境不支持自动查询该池额度。' : 'Automatic quota check unavailable in this environment.'
    },
    quotaErrorPrefix: (err: string) => (zh ? `额度获取失败：${err}` : `Quota error: ${err}`),
    noPoolData: zh ? '该池暂无额度数据' : 'No quota data for this pool',
    noModelsForAgent: (agent: string) => (zh ? `未发现 ${agent} 的模型目录` : `No discovered models for ${agent}`),
    badgeNew: zh ? '新' : 'NEW',
    allModelsCount: (n: number) => (zh ? `全部 ${n}` : `All ${n}`),
    searchModelsPlaceholder: (n: number) => (zh ? `搜索 ${n} 个模型（名称或 ID）...` : `Filter ${n} models by name or ID...`),
    searchNoMatch: zh ? '没有匹配的模型' : 'No matching models',
    searchMoreHint: (shown: number, total: number) =>
      zh ? `显示前 ${shown} / ${total} 个匹配项，继续输入可精确筛选` : `Showing ${shown} of ${total} matches — keep typing to narrow`,
    pinModel: zh ? '置顶到此额度池首屏' : 'Pin to this pool card',
    unpinModel: zh ? '取消置顶' : 'Unpin from pool card',
    pinnedCountHint: (n: number) => (zh ? `已手动置顶 ${n} 个模型` : `${n} pinned ${n === 1 ? 'model' : 'models'}`),
    resetPins: zh ? '恢复自动露出' : 'Reset to auto',
    pinnedNotice: (name: string) => (zh ? `已置顶 ${name} 到池卡首屏` : `Pinned ${name} to pool card`),
    unpinnedNotice: (name: string) => (zh ? `已取消置顶 ${name}` : `Unpinned ${name}`),
    resetPinsNotice: (pool: string) => (zh ? `已恢复 ${pool} 自动露出默认模型` : `Reset ${pool} to automatic chips`),

    // Custom Model Groups
    customGroupsTitle: zh ? '自定义分组' : 'Custom Groups',
    manageGroups: zh ? '管理' : 'Manage',
    secGroups: zh ? '自定义模型分组' : 'Custom Model Groups',
    secGroupsDesc: (groups: number, items: number) =>
      groups === 0
        ? zh
          ? '未创建'
          : 'None'
        : zh
          ? `${groups} 个分组 · ${items} 个模型`
          : `${groups} ${groups === 1 ? 'group' : 'groups'} · ${items} models`,
    secGroupsHint: zh
      ? '按任务场景把跨池常用模型与档位编组（如「重构主力」「日常轻量」），在顶部一屏对比余量并快速切换。'
      : 'Group favorite models and efforts across pools by workflow (e.g. Heavy Refactor, Daily Fast) to compare quotas and switch in one view.',
    newGroupPlaceholder: zh ? '分组名，如：重构主力 / 日常轻量' : 'Group name, e.g. Heavy Refactor',
    createGroupBtn: zh ? '新建分组' : 'Create group',
    renameGroup: zh ? '重命名分组' : 'Rename group',
    deleteGroup: (name: string) => (zh ? `删除分组 ${name}` : `Delete group ${name}`),
    saveRename: zh ? '保存' : 'Save',
    groupEmptyHint: zh ? '暂无模型，可从池卡点选模型加入或在此添加。' : 'No models yet. Add from any model picker or below.',
    addModelToGroup: zh ? '添加模型' : 'Add model',
    addBtn: zh ? '添加' : 'Add',
    removeFromGroup: zh ? '从分组移除' : 'Remove from group',
    pickerGroupsLabel: zh ? '加入分组' : 'Groups',
    quickNewGroup: zh ? '+ 新建分组' : '+ New group',
    quickGroupPlaceholder: zh ? '输入新分组名称' : 'New group name',
    groupCreatedNotice: (name: string) => (zh ? `已创建分组「${name}」` : `Created group "${name}"`),
    groupRenamedNotice: (name: string) => (zh ? `分组已重命名为「${name}」` : `Renamed group to "${name}"`),
    groupDeletedNotice: (name: string) => (zh ? `已删除分组「${name}」` : `Deleted group "${name}"`),
    groupAddedItemNotice: (model: string, group: string) => (zh ? `已将 ${model} 加入「${group}」` : `Added ${model} to "${group}"`),
    groupUpdatedItemNotice: (model: string, group: string) => (zh ? `已更新「${group}」中 ${model} 的预设档位` : `Updated ${model} effort in "${group}"`),
    groupRemovedItemNotice: (model: string, group: string) => (zh ? `已从「${group}」移出 ${model}` : `Removed ${model} from "${group}"`),
    groupModelCount: (n: number) => (zh ? `${n} 个` : `${n}`),
    groupNameEmptyError: zh ? '请输入分组名称' : 'Please enter a group name',
    groupNeedModelError: zh ? '请先选择一个具体模型再加入分组' : 'Select a model before adding to a group',
    effortTooltip: (efforts: string) => (zh ? `档位 ${efforts}` : `Effort: ${efforts}`),

    // Model Picker
    effortLabel: zh ? '推理档位' : 'Reasoning effort',
    noEffortCatalog: zh ? '目录未提供档位，不传 --effort' : 'No effort options in catalog; --effort omitted',
    speedLabel: zh ? '速度档位（仅展示）' : 'Speed tiers (display only)',
    speedHint: zh
      ? 'Orca 的 worker-start 暂不支持传入速度，Worker 沿用该 Agent 自身配置。'
      : 'Orca worker-start does not take a speed flag yet; workers inherit the agent setting.',
    targetLabel: zh ? '应用对象' : 'Apply to',
    targetAll: zh ? '全部 Bot' : 'All Bots',
    targetBot: zh ? '指定 Bot' : 'Specific Bot',
    targetChat: zh ? '指定聊天' : 'Specific Chat',
    modeLabel: zh ? '生效方式' : 'Mode',
    modeToday: zh ? '仅今日' : 'Today',
    modeDate: zh ? '指定日期' : 'Until date',
    modePinned: zh ? '持续覆盖' : 'Pin override',
    modeDefault: zh ? '设为默认' : 'Set default',
    modeBotDefault: zh ? 'Bot 默认' : 'Bot default',
    modeChatDefault: zh ? '设为聊天默认' : 'Set as chat default',
    modeHintGlobal(mode: 'today' | 'date' | 'permanent' | 'default'): string {
      if (mode === 'today') return zh ? '仅今日临时覆盖全员，次日自动恢复默认。' : 'Overrides all bots today only; resets tomorrow.'
      if (mode === 'date') return zh ? '临时覆盖全员至指定日期（含当天），到期自动恢复。' : 'Overrides all bots through the chosen date (inclusive).'
      if (mode === 'permanent') return zh ? '持续覆盖全员（优先级高于 Bot 专属默认），直到手动点「恢复默认」。' : 'Pins over all bots (including bot defaults) until manually cleared.'
      return zh ? '更新全员长期默认并清除现有全局覆盖，立即生效（保留各 Bot 专属默认）。' : 'Updates global default and clears any global override (keeps bot defaults).'
    },
    modeHintBot(mode: 'today' | 'date' | 'permanent' | 'default'): string {
      if (mode === 'today') return zh ? '仅今日覆盖该 Bot，次日恢复。' : 'Overrides this bot today only.'
      if (mode === 'date') return zh ? '覆盖该 Bot 至指定日期（含当天），到期自动恢复。' : 'Overrides this bot through the chosen date.'
      if (mode === 'permanent') return zh ? '持续覆盖该 Bot（高于全局覆盖），直到手动清除。' : 'Pins this bot (above global override) until cleared.'
      return zh ? '设为该 Bot 的长期专属默认（未设全局覆盖时生效）。' : 'Baseline default for this bot when no global override is active.'
    },
    modeHintChat(mode: 'today' | 'date' | 'permanent' | 'default'): string {
      if (mode === 'today') return zh ? '仅今日覆盖该聊天（最高规则优先级），次日恢复。' : 'Overrides this chat today only (highest rule priority).'
      if (mode === 'date') return zh ? '覆盖该聊天至指定日期（含当天），到期自动恢复。' : 'Overrides this chat through the chosen date.'
      if (mode === 'permanent') return zh ? '持续覆盖该聊天（压过 Bot 与全局覆盖），直到手动清除。' : 'Pins this chat (above bot & global overrides) until cleared.'
      return zh ? '设为该聊天的专属默认（未设全局/Bot 覆盖时生效）。' : 'Baseline default for this chat when no global or bot override is active.'
    },
    dateFieldLabel: zh ? '有效至（含当天）' : 'Valid through (inclusive)',
    noteFieldLabel: zh ? '备注（可选）' : 'Note (optional)',
    notePlaceholder: zh ? '例如：复杂重构期间切高阶模型' : 'e.g. Heavy refactor sprint',
    botFieldLabel: 'Bot',
    chatFieldLabel: zh ? '聊天' : 'Chat',
    chatSearchPlaceholder: zh ? '搜索聊天标题或 ID...' : 'Search chat title or ID...',
    chatLoading: zh ? '正在加载聊天列表...' : 'Loading chats...',
    chatLoadFailed: (err: string) => (zh ? `加载聊天列表失败：${err}` : `Failed to load chats: ${err}`),
    chatUnsupported: zh ? '当前 Bot 暂不支持查询活跃聊天列表。' : 'Chat discovery is unavailable for this bot.',
    chatEmpty: zh ? '暂无活跃聊天。' : 'No active chats found.',
    chatNoMatch: zh ? '没有匹配的聊天' : 'No matching chats',
    chatListCapHint: (shown: number, total: number) =>
      zh ? `显示前 ${shown} / ${total} 个聊天，输入关键词筛选` : `Showing ${shown} of ${total} chats — type to filter`,
    chatErrorWithReason: (err: string | null) => {
      if (err === 'missing_bot_uuid') return zh ? '该 Bot 缺少 Orca UUID，无法在线发现聊天（仍可管理已配规则）。' : 'Bot UUID missing; live chat discovery unavailable (configured rules still editable).'
      if (err === 'bot_not_found') return zh ? '未在 Orca 在线列表找到该 Bot，仅展示本地已配置聊天。' : 'Bot not found in live Orca list; showing locally configured chats only.'
      return zh ? `暂无法拉取在线聊天（${err || '不支持'}），仅展示已配置聊天。` : `Live chat discovery unavailable (${err || 'unsupported'}); showing configured chats.`
    },
    chatHomeBadge: 'Home',
    chatConfiguredBadge: zh ? '已配规则' : 'Configured',
    chatClosedBadge: zh ? '已关闭/历史聊天' : 'Closed / Historical',
    refreshChats: zh ? '刷新聊天列表' : 'Refresh chats',
    poolRemainingHint: (headline: string) => (zh ? `该池剩余 ${headline}` : `${headline} left in this pool`),
    appliedNotice(target: string, mode: 'today' | 'date' | 'permanent' | 'default', label: string, date?: string): string {
      if (mode === 'default') return zh ? `${target}默认模型已更新为 ${label}` : `${target} default updated to ${label}`
      if (mode === 'today') return zh ? `${target}已今日临切为 ${label}` : `${target} switched to ${label} for today`
      if (mode === 'date') return zh ? `${target}已临切为 ${label}（至 ${date}）` : `${target} switched to ${label} until ${date}`
      return zh ? `${target}已持续覆盖为 ${label}` : `${target} pinned to ${label}`
    },

    // Bots section
    botsTitle: zh ? 'Bot 配置' : 'Bots',
    onlineCount: (n: number) => (zh ? `${n} 在线` : `${n} online`),
    showAllBots: (n: number) => (zh ? `全部在线 (${n})` : `All online (${n})`),
    showCustomOnly: zh ? '仅独立设置' : 'Custom only',
    showOffline: (n: number) => (zh ? `含离线 ${n}` : `Offline ${n}`),
    allFollowingGlobal: zh ? '所有在线 Bot 当前均跟随全员模型' : 'All online bots currently follow the global model',
    noBotsFound: zh ? '暂未发现本地 Orca Bot' : 'No local Orca bots found',
    statusPaused: zh ? '已暂停' : 'Paused',
    statusOffline: zh ? '离线' : 'Offline',
    sourceLabel(source: ResolutionSource, expires: string | null | undefined, today: string): string {
      const until = expires === today ? (zh ? '今日' : 'today') : expires ? (zh ? `至 ${shortMd(expires)}` : `until ${shortMd(expires)}`) : zh ? '持续' : 'pinned'
      switch (source) {
        case 'explicit':
          return zh ? '本轮显式指定' : 'Explicit turn'
        case 'chat.override':
          return zh ? `聊天覆盖 · ${until}` : `Chat override · ${until}`
        case 'bot.override':
          return zh ? `独立覆盖 · ${until}` : `Bot override · ${until}`
        case 'global.override':
          return zh ? `跟随全局覆盖 · ${until}` : `Global override · ${until}`
        case 'chat.default':
          return zh ? '聊天专属默认' : 'Chat default'
        case 'bot.default':
          return zh ? '专属默认' : 'Bot default'
        case 'global.default':
          return zh ? '跟随全员默认' : 'Global default'
      }
    },
    shadowedDefaultHint: (spec: string) =>
      zh ? `专属默认 ${spec}（当前被全局覆盖暂时压住）` : `Bot default ${spec} (paused by global override)`,
    chatShadowedDefaultHint: (spec: string) =>
      zh ? `聊天默认 ${spec}（当前被更高优先级覆盖压住）` : `Chat default ${spec} (paused by higher override)`,
    botChatRulesBadge: (n: number) => (zh ? `+${n} 聊天独立` : `+${n} chat ${n === 1 ? 'rule' : 'rules'}`),
    chatSectionTitle: zh ? '按聊天指定' : 'Per-Chat Rules',
    addChatRuleBtn: zh ? '+ 选择聊天添加规则' : '+ Add chat rule',
    chatNoRulesYet: zh ? '暂无按聊天独立配置，可点击上方按钮为指定聊天添加规则。' : 'No per-chat rules yet. Pick a chat above to add one.',
    chatInheritLabel: zh ? '跟随上层' : 'Inherit',
    chatFallbackLabel: zh ? '聊天备用模型 (--fallback)' : 'Chat fallback (--fallback)',
    chatFallbackFollow: zh ? '跟随 Bot / 全局' : 'Follow bot / global',
    chatDispatchTitle: zh ? '聊天派发策略' : 'Chat dispatch policies',
    chatClearOverrideBtn: zh ? '清覆盖' : 'Clear override',
    chatClearAllBtn: zh ? '清除规则' : 'Clear',
    scopeSourceTag: (lvl: ScopeLevel) =>
      lvl === 'chat' ? (zh ? '聊天独立' : 'Chat') : lvl === 'bot' ? (zh ? 'Bot 独立' : 'Bot') : zh ? '跟随全局' : 'Global',
    chatUpdatedNotice: (name: string) => (zh ? `已更新聊天「${name}」的模型配置` : `Updated model for chat "${name}"`),
    chatClearedOverrideNotice: (name: string) => (zh ? `已清除聊天「${name}」的独立覆盖` : `Cleared override for chat "${name}"`),
    chatClearedAllNotice: (name: string) => (zh ? `已清除聊天「${name}」的全部独立规则` : `Cleared all rules for chat "${name}"`),
    chatSavedFallbackNotice: (name: string) => (zh ? `已保存聊天「${name}」的备用模型` : `Saved fallback model for chat "${name}"`),
    chatClearedFallbackNotice: (name: string) => (zh ? `聊天「${name}」的备用模型已恢复跟随上层` : `Chat "${name}" fallback now follows bot/global`),
    chatSavedWorktreeNotice: (name: string, policy: WorktreePolicy | null) =>
      !policy
        ? zh
          ? `聊天「${name}」工作区挂载已恢复跟随上层`
          : `Chat "${name}" worktree now follows bot/global`
        : zh
          ? `聊天「${name}」工作区挂载已更新`
          : `Updated worktree placement for chat "${name}"`,
    chatSavedKeepOpenNotice: (name: string, val: boolean | null) =>
      val === null
        ? zh
          ? `聊天「${name}」完工保留已恢复跟随上层`
          : `Chat "${name}" keep-open now follows bot/global`
        : zh
          ? `聊天「${name}」完工保留已设为：${val ? '保留' : '自动回收'}`
          : `Chat "${name}" keep-open set to: ${val ? 'Keep open' : 'Auto-close'}`,
    chatSavedSetupNotice: (name: string, policy: SetupPolicy | null) =>
      !policy
        ? zh
          ? `聊天「${name}」Setup Hook 已恢复跟随上层`
          : `Chat "${name}" setup hook now follows bot/global`
        : zh
          ? `聊天「${name}」Setup Hook 已设为：${policy}`
          : `Chat "${name}" setup hook set to: ${policy}`,
    botUpdatedNotice: (name: string) => (zh ? `已更新 ${name} 的模型配置` : `Updated model for ${name}`),
    botClearedOverrideNotice: (name: string) => (zh ? `已清除 ${name} 的独立覆盖` : `Cleared override for ${name}`),
    botClearedDefaultNotice: (name: string) => (zh ? `${name} 已恢复跟随全员` : `${name} now follows global model`),
    botClearedWorktreeNotice: (name: string) => (zh ? `${name} 工作区挂载已恢复跟随全局` : `${name} worktree placement now follows global`),
    botClearedDispatchNotice: (name: string) => (zh ? `${name} 派发策略已恢复跟随全局` : `${name} dispatch policies now follow global`),
    configureModel: zh ? '配置' : 'Config',
    soulTagManaged: zh ? 'SOUL 已接入' : 'SOUL synced',
    soulTagManagedTip: zh ? '已接入最新 SOUL.md 托管规则，点击前往接入中心管理' : 'Using latest managed SOUL.md rule; click to open Integration',
    soulTagUpgrade: zh ? 'SOUL 可升级' : 'SOUL update',
    soulTagUpgradeTip: zh ? '当前为旧版接入规则，点击前往「设置 → 接入」一键升级为新版 MCP 托管规则' : 'Legacy rule detected; click to upgrade in Settings → Setup',
    unwiredBanner: (n: number) =>
      zh ? `${n} 个在线 Bot 尚未接入模型路由` : `${n} online ${n === 1 ? 'bot is' : 'bots are'} not wired yet`,
    openIntegrationSettings: zh ? '接入中心' : 'Integration',
    wireAction: (name: string) => (zh ? `接入 ${name}` : `Wire ${name}`),

    // Settings: Integration
    secIntegration: zh ? 'Bot / MCP / Skill 接入' : 'Bot, MCP & Skill Integration',
    integrationSummary: (mcpReady: boolean, skillsOk: number, skillsTotal: number, botsWired: number, botsTotal: number) =>
      zh
        ? `MCP ${mcpReady ? '就绪' : '异常'} · Skill ${skillsOk}/${skillsTotal} · Bot ${botsWired}/${botsTotal}`
        : `MCP ${mcpReady ? 'ready' : 'error'} · Skills ${skillsOk}/${skillsTotal} · Bots ${botsWired}/${botsTotal}`,
    mcpBlockTitle: zh ? '内置 MCP Server（推荐 · 零外部依赖）' : 'Built-in MCP Server (Recommended)',
    mcpReadyBadge: zh ? '已同步就绪' : 'Synced & Ready',
    mcpErrorBadge: zh ? '同步异常' : 'Sync error',
    mcpHint: zh
      ? '插件自动向 Orca 声明名为 worker-model 的本地 MCP Server（Settings → MCP servers → From plugins），每次插件更新自动同步脚本，跨平台可用，支持 resolve_worker_model / set_worker_model 等 4 个工具。'
      : 'Declared automatically under Settings → MCP servers → From plugins as "worker-model". Runtime script auto-syncs on plugin updates across macOS/Windows/Linux with 4 tools including resolve_worker_model and set_worker_model.',
    skillBlockTitle: zh ? 'Agent Skill 托管安装' : 'Managed Agent Skill',
    skillHint: zh
      ? 'Orca 暂未开放 manifest 自动挂载 Skill，可一键将内置标准 SKILL.md 同步到本地目录，热更新后可随时一键升级。'
      : 'Until Orca opens manifest skill contributions, install or sync the bundled SKILL.md to your local skill folders in one click.',
    skillTargetName(id: SkillTargetId): string {
      if (id === 'agents') return zh ? '通用目录 (~/.agents/skills)' : 'Shared (~/.agents/skills)'
      return zh ? 'Claude Code (~/.claude/skills)' : 'Claude Code (~/.claude/skills)'
    },
    skillStateLabel(state: 'missing' | 'outdated' | 'unmanaged' | 'current'): string {
      if (state === 'current') return zh ? '已同步最新' : 'Up to date'
      if (state === 'outdated') return zh ? '有新版可同步' : 'Update available'
      if (state === 'unmanaged') return zh ? '非托管文件（已保护）' : 'Unmanaged file (protected)'
      return zh ? '未安装' : 'Not installed'
    },
    installBtn: zh ? '安装' : 'Install',
    syncBtn: zh ? '同步新版' : 'Sync',
    removeBtn: zh ? '移除' : 'Remove',
    skillInstalledNotice: (target: string) => (zh ? `已同步 Skill 到 ${target}` : `Synced Skill to ${target}`),
    skillRemovedNotice: (target: string) => (zh ? `已移除 ${target} 中的托管 Skill` : `Removed managed Skill from ${target}`),

    cliBlockTitle: zh ? '命令行 CLI（兼容模式）' : 'CLI Compatibility (Optional)',
    cliStateLabel(state: 'missing' | 'external' | 'managed'): string {
      if (state === 'managed') return zh ? '已托管（跟随热更新）' : 'Managed (auto-updates)'
      if (state === 'external') return zh ? '外部脚本（已保护）' : 'External script (protected)'
      return zh ? '未安装' : 'Not installed'
    },
    cliHint: zh
      ? '如需继续在 Shell 或旧规则里使用 $(worker-model flags --bot ...)，可安装内嵌 Node 包装器，与 MCP 共享同一份脚本。'
      : 'Optional shell wrapper at ~/.local/bin/worker-model sharing the same runtime script for $(worker-model flags ...) workflows.',
    cliInstallBtn: zh ? '安装 CLI' : 'Install CLI',
    cliInstalledNotice: zh ? '已安装插件托管版 worker-model CLI' : 'Installed managed worker-model CLI',
    cliRemovedNotice: zh ? '已卸载插件托管版 CLI' : 'Uninstalled managed CLI',

    soulBlockTitle: zh ? 'Bot SOUL.md 托管接入' : 'Bot SOUL.md Managed Rules',
    soulHint: zh
      ? '以带版本标记的注释区块写入 SOUL.md，支持随时预览、无损升级与干净移除，不影响原有内容。'
      : 'Writes a versioned marker block into SOUL.md so you can preview, upgrade, or cleanly remove it without touching other rules.',
    soulStateLabel(status: BotSoulStatus): string {
      if (status === 'managed') return zh ? '已托管最新' : 'Managed'
      if (status === 'outdated') return zh ? '有新版规则' : 'Outdated'
      if (status === 'legacy') return zh ? '旧版单行（可升级）' : 'Legacy line'
      return zh ? '未接入' : 'Not wired'
    },
    soulWireAction(status: BotSoulStatus): string {
      if (status === 'none') return zh ? '接入' : 'Wire'
      if (status === 'managed') return zh ? '重新同步' : 'Re-sync'
      return zh ? '升级托管' : 'Upgrade'
    },
    soulWireAllAction(mode: 'wire' | 'upgrade' | 'sync', count: number): string {
      if (mode === 'wire') return zh ? `一键接入全部 (${count})` : `Wire all (${count})`
      if (mode === 'upgrade') return zh ? `一键升级全部 (${count})` : `Upgrade all (${count})`
      return zh ? `一键同步全部 (${count})` : `Sync all (${count})`
    },
    soulAllManagedBadge: (count: number) => (zh ? `已全部托管 (${count})` : `All synced (${count})`),
    soulWiredNotice: (name: string) => (zh ? `已为 ${name} 同步 SOUL.md 托管规则` : `Synced managed SOUL.md rule for ${name}`),
    soulWiredAllNotice: (count: number) =>
      zh ? `已为 ${count} 个 Bot 一键升级/同步 SOUL.md 托管规则` : `Synced managed SOUL.md rules for ${count} bots`,
    soulUnwiredNotice: (name: string) => (zh ? `已从 ${name} 的 SOUL.md 移除托管规则` : `Removed managed rule from ${name} SOUL.md`),
    noLocalSoulBots: zh ? '未检测到含本地 SOUL.md 的 Bot 目录' : 'No local bots with SOUL.md found',

    // Worktree placement (--worktree)
    worktreeLabel: zh ? '新建工作区挂载位置 (--worktree)' : 'New worktree placement (--worktree)',
    worktreeShortLabel: zh ? '新建工作区' : 'New worktree',
    worktreeBotLabel: zh ? '新建工作区挂载' : 'New worktree placement',
    worktreeInherit: zh ? '跟随全局' : 'Global',
    worktreeBotCustomCount: (n: number) => (zh ? `${n} Bot 独立` : `${n} bot custom`),
    worktreeOption(policy: WorktreePolicy, compact = false): string {
      if (policy === 'new-child') return zh ? (compact ? 'Bot 下' : '挂在 Bot 下') : compact ? 'Under Bot' : 'Under Bot'
      if (policy === 'new-top-level') return zh ? (compact ? '项目根' : '挂在项目根下') : compact ? 'Repo root' : 'Repo root'
      return zh ? (compact ? '自选' : '由 Bot 自选') : compact ? 'Auto' : 'Bot decides'
    },
    worktreeHeroTip(policy: WorktreePolicy): string {
      const flag = policy === 'auto' ? 'auto' : `--worktree ${policy}`
      return zh
        ? `派发子 Worker 新建工作区时的挂载位置（当前：${flag}）；复用已有工作区时仍自动跟随原位置`
        : `Where newly created sub-worker worktrees attach (${flag}); reusing an existing workspace keeps its location`
    },
    worktreeHint(policy: WorktreePolicy): string {
      if (policy === 'new-child') {
        return zh
          ? '新建工作区统一传 --worktree new-child，挂在发起方 Bot 下折叠归类、不刷屏项目列表；复用已有工作区时自动跟随原位置。'
          : 'Passes --worktree new-child for new workspaces so tasks nest under the triggering Bot; reusing an existing workspace keeps its location.'
      }
      if (policy === 'new-top-level') {
        return zh
          ? '新建工作区统一传 --worktree new-top-level，平级挂在仓库根下便于人工直接接管；复用已有工作区时自动跟随原位置。'
          : 'Passes --worktree new-top-level so new workspaces appear at the repository root; reusing an existing workspace keeps its location.'
      }
      return zh
        ? '不强制指定 --worktree，由 Bot 按任务需要自行选择挂在 Bot 下或项目根下。'
        : 'Does not force --worktree; each Bot chooses placement per task.'
    },
    worktreeBotStatus(effective: WorktreePolicy, source: 'bot' | 'global'): string {
      const label =
        effective === 'new-child'
          ? zh
            ? '挂在 Bot 下 (--worktree new-child)'
            : 'Under Bot (--worktree new-child)'
          : effective === 'new-top-level'
            ? zh
              ? '挂在项目根下 (--worktree new-top-level)'
              : 'Repo root (--worktree new-top-level)'
            : zh
              ? '由 Bot 自选'
              : 'Bot decides'
      return source === 'bot'
        ? zh
          ? `当前生效：${label}（该 Bot 独立设定）`
          : `Active: ${label} (bot override)`
        : zh
          ? `当前生效：${label}（跟随全局）`
          : `Active: ${label} (follows global)`
    },
    savedGlobalWorktreeNotice(policy: WorktreePolicy): string {
      const label =
        policy === 'new-child'
          ? zh
            ? '挂在 Bot 下'
            : 'Under Bot'
          : policy === 'new-top-level'
            ? zh
              ? '挂在项目根下'
              : 'Repo root'
            : zh
              ? '由 Bot 自选'
              : 'Bot decides'
      return zh ? `全局新建工作区策略已设为：${label}` : `Global worktree placement set to: ${label}`
    },
    savedBotWorktreeNotice(name: string, policy: WorktreePolicy | null): string {
      if (!policy) return zh ? `${name} 工作区挂载已恢复跟随全局` : `${name} worktree placement now follows global`
      const label =
        policy === 'new-child'
          ? zh
            ? '挂在 Bot 下'
            : 'Under Bot'
          : policy === 'new-top-level'
            ? zh
              ? '挂在项目根下'
              : 'Repo root'
            : zh
              ? '由 Bot 自选'
              : 'Bot decides'
      return zh ? `${name} 新建工作区策略已设为：${label}` : `${name} worktree placement set to: ${label}`
    },
    worktreeEnvLabel: zh ? '派发策略' : 'Dispatch flags',
    dispatchDefaultShort: zh ? '默认（不附加参数）' : 'Default (no extra flags)',

    // Keep-open (--keep-open)
    keepOpenLabel: zh ? '完工后保留现场 (--keep-open)' : 'Keep open after finish (--keep-open)',
    keepOpenShort: zh ? '完工保留' : 'Keep open',
    keepOpenAuto: zh ? '自动回收' : 'Auto-close',
    keepOpenAutoCompact: zh ? '回收' : 'Auto',
    keepOpenOn: zh ? '完工保留' : 'Keep open',
    keepOpenOnCompact: zh ? '保留' : 'Keep',
    keepOpenHint(on: boolean): string {
      return on
        ? zh
          ? '派发子 Worker 默认附加 --keep-open，完工后保持工作区与终端打开，便于查看 diff 与复查。'
          : 'Passes --keep-open so finished workers stay open for inspection instead of auto-closing.'
        : zh
          ? '不附加 --keep-open，由 Orca 默认在完工后自动回收子 Worker 终端。'
          : 'Omits --keep-open so Orca auto-releases settled worker terminals.'
    },
    keepOpenHeroTip(on: boolean): string {
      return zh
        ? `子 Worker 完工后是否保留工作区/终端打开（当前：${on ? '--keep-open' : '自动回收'}）`
        : `Keep worker workspace/terminal open after finish (currently: ${on ? '--keep-open' : 'auto-close'})`
    },
    keepOpenBotStatus(val: boolean, source: 'bot' | 'global'): string {
      const label = val ? (zh ? '完工保留 (--keep-open)' : 'Keep open (--keep-open)') : zh ? '自动回收' : 'Auto-close'
      return source === 'bot'
        ? zh
          ? `当前生效：${label}（该 Bot 独立设定）`
          : `Active: ${label} (bot override)`
        : zh
          ? `当前生效：${label}（跟随全局）`
          : `Active: ${label} (follows global)`
    },
    savedGlobalKeepOpenNotice: (on: boolean) =>
      zh ? `全局完工保留策略已改为：${on ? '完工保留 (--keep-open)' : '自动回收'}` : `Global keep-open set to: ${on ? 'Keep open' : 'Auto-close'}`,
    savedBotKeepOpenNotice: (name: string, val: boolean | null) =>
      val === null
        ? zh
          ? `${name} 完工保留策略已恢复跟随全局`
          : `${name} keep-open now follows global`
        : zh
          ? `${name} 完工保留策略已设为：${val ? '完工保留' : '自动回收'}`
          : `${name} keep-open set to: ${val ? 'Keep open' : 'Auto-close'}`,

    // Setup hook (--setup)
    setupLabel: zh ? '新建工作区 Setup Hook (--setup)' : 'New worktree setup hook (--setup)',
    setupShort: 'Hook',
    setupBotLabel: zh ? '新建工作区 Hook' : 'Setup hook',
    setupOption(policy: SetupPolicy, compact = false): string {
      if (policy === 'run') return zh ? (compact ? '执行' : '始终执行') : 'Run'
      if (policy === 'skip') return zh ? '跳过' : 'Skip'
      return zh ? (compact ? '默认' : '跟随仓库') : compact ? 'Default' : 'Repo default'
    },
    setupHint(policy: SetupPolicy): string {
      if (policy === 'run') {
        return zh
          ? '新建工作区传 --setup run，强制执行仓库定义的 setup hooks（如自动安装依赖）；复用已有工作区不重跑。'
          : 'Passes --setup run for new worktrees to always run repo setup hooks (ignored when reusing a worktree).'
      }
      if (policy === 'skip') {
        return zh
          ? '新建工作区传 --setup skip，跳过耗时的仓库初始化 hooks（适合文档或纯审查任务）。'
          : 'Passes --setup skip for new worktrees to skip repo setup hooks (fast for review/doc tasks).'
      }
      return zh ? '不强制指定 --setup，沿用各仓库自身配置。' : 'Follows each repository’s own setup hook policy.'
    },
    setupHeroTip(policy: SetupPolicy): string {
      const flag = policy === 'inherit' ? 'inherit' : `--setup ${policy}`
      return zh
        ? `新建工作区时的仓库 Setup Hook 策略（当前：${flag}）；复用已有工作区时自动跳过`
        : `Repository setup hook policy for new worktrees (${flag}); never reruns on reused worktrees`
    },
    setupBotStatus(policy: SetupPolicy, source: 'bot' | 'global'): string {
      const label =
        policy === 'run'
          ? zh
            ? '始终执行 (--setup run)'
            : 'Always run (--setup run)'
          : policy === 'skip'
            ? zh
              ? '跳过 (--setup skip)'
              : 'Skip (--setup skip)'
            : zh
              ? '跟随仓库默认'
              : 'Repo default'
      return source === 'bot'
        ? zh
          ? `当前生效：${label}（该 Bot 独立设定）`
          : `Active: ${label} (bot override)`
        : zh
          ? `当前生效：${label}（跟随全局）`
          : `Active: ${label} (follows global)`
    },
    savedGlobalSetupNotice(policy: SetupPolicy): string {
      const label = policy === 'run' ? (zh ? '始终执行' : 'Always run') : policy === 'skip' ? (zh ? '跳过' : 'Skip') : zh ? '跟随仓库' : 'Repo default'
      return zh ? `全局 Setup Hook 策略已设为：${label}` : `Global setup hook set to: ${label}`
    },
    savedBotSetupNotice(name: string, policy: SetupPolicy | null): string {
      if (!policy) return zh ? `${name} Setup Hook 策略已恢复跟随全局` : `${name} setup hook now follows global`
      const label = policy === 'run' ? (zh ? '始终执行' : 'Always run') : policy === 'skip' ? (zh ? '跳过' : 'Skip') : zh ? '跟随仓库' : 'Repo default'
      return zh ? `${name} Setup Hook 策略已设为：${label}` : `${name} setup hook set to: ${label}`
    },

    // Multi-account switcher
    accountLabel: zh ? '账号' : 'Account',
    accountSystemBadge: zh ? '系统' : 'Sys',
    accountSwitchTip: (detail: string, pct: number | null, active: boolean) =>
      active
        ? zh
          ? `当前使用账号：${detail}${pct !== null ? ` · 剩 ${Math.round(pct)}%` : ''}`
          : `Active account: ${detail}${pct !== null ? ` · ${Math.round(pct)}% left` : ''}`
        : zh
          ? `点击切换到账号：${detail}${pct !== null ? ` · 剩 ${Math.round(pct)}%` : ''}`
          : `Click to switch to: ${detail}${pct !== null ? ` · ${Math.round(pct)}% left` : ''}`,
    accountSwitchedNotice: (provider: string, label: string) =>
      zh ? `已切换 ${provider} 账号为 ${label}` : `Switched ${provider} account to ${label}`,

    // Settings: Defaults & Fallback
    secDefaults: zh ? '全局默认与回退' : 'Global Default & Fallback',
    globalDefaultShort: zh ? '全员长期默认' : 'Global default',
    globalFallbackShort: zh ? '回退模型 (--fallback)' : 'Fallback model',
    changeBtn: zh ? '修改' : 'Change',
    globalDefaultOverrideWarn: zh
      ? '当前正处于全局覆盖状态，修改默认后如需立即生效，请点「保存并恢复默认」。'
      : 'A global override is active. Use "Save & activate" to apply immediately.',
    saveDefault: zh ? '仅保存默认' : 'Save default',
    saveAndClearOverride: zh ? '保存并恢复默认' : 'Save & activate',
    globalFallbackHint: zh
      ? '仅当当前任务因主引擎配额耗尽或持续不可用而失败时单次降级重试（新任务始终从主模型起跑）。'
      : 'Single-task retry only when the current task fails from quota exhaustion or sustained unavailability (new tasks always start on primary).',
    saveFallback: zh ? '保存回退' : 'Save fallback',
    savedDefaultNotice: zh ? '已更新全员长期默认模型' : 'Saved global default model',
    savedDefaultActivatedNotice: zh ? '已更新全员默认并清除全局覆盖' : 'Updated global default and cleared override',
    savedFallbackNotice: zh ? '已保存回退模型' : 'Saved fallback model',

    // Settings: Presets
    secPresets: zh ? '快捷预设' : 'Presets',
    secPresetsDesc: (n: number) => (zh ? `MCP / CLI 别名 · ${n} 个` : `MCP / CLI aliases · ${n}`),
    presetNameLabel: zh ? '新预设名称' : 'New preset name',
    presetNamePlaceholder: zh ? '例如：fast-codex' : 'e.g. fast-codex',
    addPreset: zh ? '新增预设' : 'Add preset',
    savePresetBtn: zh ? '保存预设' : 'Save preset',
    deletePreset: (name: string) => (zh ? `删除预设 ${name}` : `Delete preset ${name}`),
    deletedPresetNotice: (name: string) => (zh ? `已删除预设 ${name}` : `Deleted preset ${name}`),
    addedPresetNotice: (name: string) => (zh ? `已新增预设 ${name}` : `Added preset ${name}`),
    noPresets: zh ? '暂无预设，可在下方添加常用模型别名。' : 'No presets yet. Add aliases below for MCP or CLI quick-switch.',

    // Settings: Appearance & Language
    secAppearance: zh ? '外观与语言' : 'Appearance & Language',
    languageLabel: zh ? '界面语言' : 'Language',
    localePrefLabel(pref: LocalePref): string {
      if (pref === 'zh') return '简体中文'
      if (pref === 'en') return 'English'
      return zh ? '跟随系统' : 'Auto'
    },
    skinLabel: zh ? '配色皮肤' : 'Color skin',
    skins: {
      sage: {
        label: zh ? '灰绿 · 细条' : 'Sage · Bar',
        hint: zh ? '鼠尾草绿 / 沙色 / 陶土红，灰底细条' : 'Muted sage / sand / terracotta bars'
      },
      warm: {
        label: zh ? '暖灰 · 分段' : 'Warm · Segmented',
        hint: zh ? '暖灰底配大地色，10 格分段读数' : 'Warm earth tones with 10-step meter'
      },
      mist: {
        label: zh ? '雾灰 · 纯数字' : 'Mist · Minimal',
        hint: zh ? '不画条，大号数字加状态点' : 'Clean numerals with status dot'
      }
    } as Record<Skin, { label: string; hint: string }>,
    skinThemeNote: (hint: string) => (zh ? `${hint}；明暗跟随 Orca 主题。` : `${hint}. Light/dark follows Orca theme.`),

    // Settings: Visible pools
    secPools: zh ? '显示的额度池' : 'Visible Quota Pools',
    secPoolsDesc: (shown: number, total: number) => (zh ? `${shown} / ${total} 个显示中` : `${shown} / ${total} visible`),
    secPoolsHint: zh
      ? '关闭后该池卡片与顶部磁贴隐藏；状态栏仍会展示当前生效模型所属池的额度。'
      : 'Hides both the card and summary tile; the status bar still shows quota for the active model.',

    // Settings: Quota interval
    secQuota: zh ? '自动刷新频率' : 'Auto-Refresh',
    intervalLabel(minutes: number): string {
      if (minutes === 0) return zh ? '仅手动刷新' : 'Manual only'
      return zh ? `每 ${minutes} 分钟自动刷新` : `Every ${minutes} min`
    },
    intervalShort(minutes: number): string {
      if (minutes === 0) return zh ? '手动' : 'Off'
      if (minutes === 60) return '1h'
      return `${minutes}m`
    },
    quotaIntervalHint: zh
      ? 'Worker 后台按此频率拉取额度（面板关闭时同样生效）；右上角按钮可随时手动刷新。'
      : 'Background worker polls quotas at this interval even when the panel is closed.',
    quotaIntervalNotice: (label: string) => (zh ? `额度刷新频率已改为：${label}` : `Quota refresh set to: ${label}`),

    // Settings: Relay
    secRelay: zh ? '中转站' : 'API Relay',
    secRelayConfigured: (url: string) => (zh ? `${url} · 已配置` : `${url} · Ready`),
    secRelayUnconfigured: zh ? '未配置' : 'Not configured',
    relayUrlLabel: zh ? '地址' : 'Base URL',
    relayKeyLabel: zh ? '查询密钥' : 'API Key',
    relayKeyPlaceholder: (hasKey: boolean) => (hasKey ? (zh ? '已保存，留空则不修改' : 'Saved — leave blank to keep') : 'sk-…'),
    relayHint: zh
      ? '密钥保存在 Orca 加密存储中，仅用于调用 GET <url>/v1/usage（兼容 sub2api 等接口）查询余额与限额。'
      : 'Stored in Orca encrypted secrets and used only for GET <url>/v1/usage (sub2api-compatible).',
    relaySave: zh ? '保存并查询' : 'Save & check',
    relayClear: zh ? '清除配置' : 'Clear',
    relaySavedNotice: zh ? '已保存中转站配置，正在查询额度' : 'Saved relay config; checking quota',
    relayClearedNotice: zh ? '已清除中转站配置' : 'Cleared relay config',

    // Settings: Environment
    secEnv: zh ? '环境与模型目录' : 'Environment & Catalog',
    secEnvDesc: (agents: number, models: number) => (zh ? `${agents} 个 Agent · ${models} 个模型` : `${agents} agents · ${models} models`),
    pluginVersionLabel: zh ? '插件版本' : 'Plugin version',
    configFileLabel: zh ? '配置文件' : 'Config file',
    activeFlagsLabel: zh ? '当前参数' : 'Active flags',
    configNotWrittenYet: zh ? '（首次保存后生成）' : ' (created on first save)',
    agentModelsCount: (n: number) => (n > 0 ? (zh ? `${n} 个模型` : `${n} models`) : zh ? '无目录，可手动输入' : 'Manual input'),
    warningText(code: string): string {
      if (code === 'orca_bot_cli_fallback') {
        return zh ? '未能连接 Orca CLI 获取在线 Bot 列表，已回退至本地 ~/.orca/bots 目录扫描。' : 'Could not reach Orca CLI for live bots; fell back to scanning ~/.orca/bots.'
      }
      if (code === 'orca_agent_cli_fallback') {
        return zh ? '未能通过 Orca CLI 获取已安装 Agent 列表，已从本地模型缓存推断。' : 'Could not query installed agents via Orca CLI; inferred from local model cache.'
      }
      return code
    },

    // Spec picker fields
    agentField: 'Agent',
    modelField: zh ? '模型' : 'Model',
    modelIdField: zh ? '模型 ID' : 'Model ID',
    modelIdPlaceholder: zh ? '留空使用 Agent 自带默认' : 'Leave empty for agent default',
    effortField: zh ? '档位' : 'Effort',
    noEffortOpt: zh ? '默认（不传 --effort）' : 'Default (omit --effort)',
    switchManualModel: zh ? '手动输入模型 ID' : 'Enter custom model ID',
    switchCatalogModel: zh ? '从目录选择' : 'Pick from catalog',

    prefsSaveError: (msg: string) => (zh ? `面板偏好保存失败：${msg}` : `Failed to save preferences: ${msg}`),
    invalidDateError: zh ? '请选择有效的截止日期（YYYY-MM-DD）' : 'Please select a valid date (YYYY-MM-DD)'
  }
}
