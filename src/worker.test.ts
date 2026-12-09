import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import {
  applyConfigAction,
  assertSafeChatId,
  buildInitialConfig,
  DEFAULT_CONFIG,
  formatFlags,
  normalizeConfig,
  resolveEffective,
  resolveEffectiveForBot,
  resolveFallback,
  resolveKeepOpen,
  resolveSetup,
  resolveWorktree
} from './config.ts'
import { extractStderrSummary, resolveAgyBin, resolveOrcaBin } from './cli-exec.ts'
import { discoverBotChats, discoverBots, parseBotChatsPayload } from './discovery.ts'
import {
  buildBotSoulBlock,
  inspectBotSoulFile,
  inspectCliStatus,
  inspectSkillTargets,
  installManagedCli,
  installSkill,
  MANAGED_VERSION,
  uninstallManagedCli,
  uninstallSkill,
  unwireBotSoulFile,
  wireBotSoulFile
} from './integration.ts'
import {
  botDefaultShadowed,
  botHasOwnSetting,
  chatDefaultShadowed,
  findQuotaPool,
  poolHeadline,
  poolRemainingPercent
} from './protocol.ts'
import { isCodexRateLimitFetching, parseAgyUsage, parseCodexRateLimits, parseManagedAccounts, parseRelayUsage } from './quota.ts'
import { renderPanelHtml } from './panel.ts'
import {
  addGroupItem,
  createModelGroup,
  DEFAULT_PREFS,
  deleteModelGroup,
  isModelPinned,
  moveGroupItem,
  moveModelGroup,
  parsePrefs,
  removeGroupItem,
  renameModelGroup,
  resetPoolPins,
  selectPoolChips,
  togglePinnedModel
} from './prefs.ts'
import * as main from './worker.ts'

const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

function withIsolatedEnv<T>(fn: (paths: { home: string; orcaHome: string; configPath: string }) => Promise<T>): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), 'orca-worker-model-test-'))
  const orcaHome = join(home, '.orca')
  const configPath = join(orcaHome, 'worker-model.json')
  mkdirSync(orcaHome, { recursive: true })

  const saved = {
    ORCA_WORKER_MODEL_HOME: process.env.ORCA_WORKER_MODEL_HOME,
    ORCA_HOME: process.env.ORCA_HOME,
    ORCA_WORKER_MODEL_CONFIG: process.env.ORCA_WORKER_MODEL_CONFIG,
    ORCA_WORKER_MODEL_OFFLINE: process.env.ORCA_WORKER_MODEL_OFFLINE
  }
  process.env.ORCA_WORKER_MODEL_HOME = home
  process.env.ORCA_HOME = orcaHome
  process.env.ORCA_WORKER_MODEL_CONFIG = configPath
  process.env.ORCA_WORKER_MODEL_OFFLINE = '1'

  return fn({ home, orcaHome, configPath }).finally(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(home, { recursive: true, force: true })
  })
}

test('precedence, shadowed bot default visibility, and setGlobalDefault(clearOverride)', () => {
  let cfg = structuredClone(DEFAULT_CONFIG)
  cfg = applyConfigAction(
    cfg,
    {
      type: 'setBotDefault',
      botKey: 'bot-2',
      spec: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'max' }
    },
    '2026-12-02'
  )

  assert.equal(resolveEffectiveForBot(cfg, 'bot-2', '2026-12-02').source, 'bot.default')
  assert.equal(resolveEffectiveForBot(cfg, 'gemini', '2026-12-02').source, 'global.default')

  // Global --today override beats bot-2 default on 2026-12-02, expires on 2026-12-03
  cfg = applyConfigAction(
    cfg,
    {
      type: 'setGlobalOverride',
      spec: { agent: 'claude', model: 'claude-opus-5-5', effort: 'medium' },
      mode: 'today',
      note: 'refactor'
    },
    '2026-12-02'
  )
  const bot2Resolved = resolveEffectiveForBot(cfg, 'bot-2', '2026-12-02')
  assert.equal(bot2Resolved.source, 'global.override')
  assert.equal(
    botHasOwnSetting({ botOverrideActive: false, botDefault: cfg.bots['bot-2'].default ?? null }),
    true
  )
  assert.equal(
    botDefaultShadowed({
      botOverrideActive: false,
      botDefault: cfg.bots['bot-2'].default ?? null,
      source: bot2Resolved.source
    }),
    true
  )
  assert.equal(resolveEffectiveForBot(cfg, 'bot-2', '2026-12-03').source, 'bot.default')

  // Date override (inclusive)
  cfg = applyConfigAction(
    cfg,
    {
      type: 'setGlobalOverride',
      spec: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
      mode: 'date',
      expires: '2026-12-05'
    },
    '2026-12-02'
  )
  assert.equal(resolveEffectiveForBot(cfg, 'gemini', '2026-12-05').source, 'global.override')
  assert.equal(resolveEffectiveForBot(cfg, 'gemini', '2026-12-06').source, 'global.default')

  // Set global default with clearOverride=true immediately clears active override
  cfg = applyConfigAction(
    cfg,
    {
      type: 'setGlobalDefault',
      spec: { agent: 'antigravity', model: 'gemini-4-hydrogen', effort: 'high' },
      clearOverride: true
    },
    '2026-12-02'
  )
  assert.equal(cfg.override, null)
  assert.equal(resolveEffectiveForBot(cfg, 'gemini', '2026-12-02').source, 'global.default')
  assert.equal(formatFlags(resolveEffectiveForBot(cfg, 'gemini', '2026-12-02').spec), '--agent antigravity --model gemini-4-hydrogen --effort high')
})

test('initial config adapts dynamically to discovered local agents', () => {
  const cfg = buildInitialConfig([
    {
      id: 'codex',
      name: 'Codex',
      isDefault: true,
      modelSource: 'orca-catalog',
      models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', isDefault: true, efforts: [{ value: 'high', label: 'High' }] }]
    },
    {
      id: 'claude',
      name: 'Claude Code',
      isDefault: false,
      modelSource: 'orca-catalog',
      models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: [{ value: 'medium', label: 'Medium' }] }]
    }
  ])
  assert.equal(cfg.default.agent, 'codex')
  assert.equal(cfg.default.model, 'gpt-6.2-sol')
  assert.equal(cfg.fallback.agent, 'claude')
  assert.ok(Object.keys(cfg.presets).length >= 2)
})

test('worker manages MCP sync, SOUL upgrade/unwire, Skill install, CLI wrapper, locale, and relay clear', async () => {
  await withIsolatedEnv(async ({ home, orcaHome }) => {
    const botsDir = join(orcaHome, 'bots', 'gemini')
    mkdirSync(botsDir, { recursive: true })
    writeFileSync(join(botsDir, 'bot.json'), JSON.stringify({ id: 'uuid-1', name: 'Delivery Bot', agent: 'antigravity' }))
    writeFileSync(
      join(botsDir, 'SOUL.md'),
      '# Delivery Bot\n\n- Keep things clean.\n- 派 worker：$(worker-model flags --bot gemini)\n'
    )

    const host = mockHost()
    const worker = await mountWorker(main, { host })

    const initial = await worker.request('state.get')
    assert.equal(initial.integration.mcpReady, true)
    assert.equal(existsSync(initial.integration.mcpPath), true)
    assert.equal(initial.bots.length, 1)
    assert.equal(initial.bots[0].soulStatus, 'legacy')

    // Upgrade legacy SOUL line to managed block without losing surrounding text
    const afterWire = await worker.request('config.apply', { type: 'wireBotSoul', botKey: 'gemini' })
    assert.equal(afterWire.bots[0].soulStatus, 'managed')
    const wiredSoul = readFileSync(join(botsDir, 'SOUL.md'), 'utf8')
    assert.ok(wiredSoul.includes('# Delivery Bot'))
    assert.ok(wiredSoul.includes('Keep things clean.'))
    assert.ok(wiredSoul.includes('<!-- orca-worker-model:start'))
    assert.ok(wiredSoul.includes('resolve_worker_model'))

    // Unwire cleanly removes managed block while preserving original SOUL content
    const afterUnwire = await worker.request('config.apply', { type: 'unwireBotSoul', botKey: 'gemini' })
    assert.equal(afterUnwire.bots[0].soulStatus, 'none')
    const unwiredSoul = readFileSync(join(botsDir, 'SOUL.md'), 'utf8')
    assert.ok(unwiredSoul.includes('Keep things clean.'))
    assert.ok(!unwiredSoul.includes('orca-worker-model:start'))

    // Batch upgrade/wire multiple bots in one action
    const bot2Dir = join(orcaHome, 'bots', 'bot-2')
    mkdirSync(bot2Dir, { recursive: true })
    writeFileSync(join(bot2Dir, 'bot.json'), JSON.stringify({ id: 'uuid-2', name: 'QA Bot', agent: 'codex' }))
    writeFileSync(
      join(bot2Dir, 'SOUL.md'),
      '# QA Bot\n\n- Verify carefully.\n- 派 worker：$(worker-model flags --bot bot-2)\n'
    )
    const afterBatchWire = await worker.request('config.apply', {
      type: 'wireAllBotSouls',
      botKeys: ['gemini', 'bot-2', 'gemini']
    })
    assert.equal(afterBatchWire.bots.length, 2)
    assert.equal(afterBatchWire.bots.every((b) => b.soulStatus === 'managed'), true)
    const bot2Soul = readFileSync(join(bot2Dir, 'SOUL.md'), 'utf8')
    assert.ok(bot2Soul.includes('Verify carefully.'))
    assert.ok(bot2Soul.includes('resolve_worker_model'))
    assert.ok(!bot2Soul.includes('- 派 worker：$(worker-model flags --bot bot-2)'))

    // Skill install, locale switch triggers outdated state, then remove
    const afterLocaleZh = await worker.request('locale.configure', { pref: 'zh' })
    assert.equal(afterLocaleZh.locale, 'zh')
    const afterSkillInstall = await worker.request('integration.skill', { target: 'agents', action: 'install' })
    const agentsSkill = afterSkillInstall.integration.skills.find((s) => s.id === 'agents')!
    assert.equal(agentsSkill.state, 'current')
    assert.equal(existsSync(join(home, '.agents', 'skills', 'worker-model', 'SKILL.md')), true)

    const afterLocaleEn = await worker.request('locale.configure', { pref: 'en' })
    assert.equal(afterLocaleEn.locale, 'en')
    assert.equal(afterLocaleEn.integration.skills.find((s) => s.id === 'agents')?.state, 'outdated')

    const afterSkillRemove = await worker.request('integration.skill', { target: 'agents', action: 'uninstall' })
    assert.equal(afterSkillRemove.integration.skills.find((s) => s.id === 'agents')?.state, 'missing')

    // Managed CLI install & uninstall
    const afterCliInstall = await worker.request('integration.cli', { action: 'install' })
    assert.equal(afterCliInstall.integration.cli.state, 'managed')
    const afterCliRemove = await worker.request('integration.cli', { action: 'uninstall' })
    assert.equal(afterCliRemove.integration.cli.state, 'missing')

    // Relay configure & clear
    const afterRelay = await worker.request('relay.configure', { url: 'https://relay.example.com/v1', key: 'sk-test-123' })
    assert.equal(afterRelay.relay.url, 'https://relay.example.com')
    assert.equal(afterRelay.relay.hasKey, true)
    const afterRelayClear = await worker.request('relay.clear')
    assert.equal(afterRelayClear.relay.url, null)
    assert.equal(afterRelayClear.relay.hasKey, false)

    assert.equal(worker.refusals.length, 0)
    await worker.deactivate()
  })
})

test('manifest mcpServers entry boots real stdio MCP JSON-RPC session and CLI flags', async () => {
  await withIsolatedEnv(async ({ orcaHome, configPath }) => {
    const host = mockHost()
    const worker = await mountWorker(main, { host })
    await worker.request('state.get')
    await worker.deactivate()

    const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as {
      contributes: { mcpServers: Array<{ command: string; args: string[] }> }
    }
    const server = manifest.contributes.mcpServers[0]
    assert.ok(server && server.command === 'node')

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'set_worker_model',
          arguments: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'max', scope: 'today', note: 'sprint' }
        }
      },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: {} } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'clear_worker_model_override', arguments: { all: true } } }
    ]

    const stdout = execFileSync(server.command, server.args, {
      input: `${requests.map((r) => JSON.stringify(r)).join('\n')}\n`,
      encoding: 'utf8',
      env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    })

    const responses = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { id: number; result?: { protocolVersion?: string; tools?: Array<{ name: string }>; content?: Array<{ text: string }> } })
    assert.equal(responses.length, 5)
    assert.equal(responses[0].result?.protocolVersion, '2025-03-26')
    assert.ok(responses[1].result?.tools?.some((t) => t.name === 'resolve_worker_model'))

    const resolvedPayload = JSON.parse(responses[3].result?.content?.[0]?.text ?? '{}') as { flags: string; note: string }
    assert.equal(resolvedPayload.flags, '--agent codex --model gpt-6.2-sol --effort max')
    assert.equal(resolvedPayload.note, 'sprint')

    // CLI mode compatibility on synced mcp.mjs
    const syncedMcp = join(orcaHome, 'worker-model', 'mcp.mjs')
    const flagsOut = execFileSync('node', [syncedMcp, 'flags'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    }).trim()
    assert.ok(flagsOut.startsWith('--agent '))
  })
})

test('quota parsing: agy usage groups and Orca codex rate limits map onto model pools', () => {
  const pools = parseAgyUsage({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.5358, reset_time: '2026-12-08T06:03:57Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.5267, reset_time: '2026-12-02T12:03:57Z' }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.7885, reset_time: '2026-12-07T08:42:39Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }
            ]
          }
        ]
      }
    }
  })
  assert.deepEqual(
    pools.map((p) => p.id),
    ['antigravity:gemini', 'antigravity:3p']
  )
  assert.deepEqual(
    pools[0].windows.map((w) => [w.kind, w.remainingPercent]),
    [
      ['5h', 52.7],
      ['weekly', 53.6]
    ]
  )
  assert.equal(pools[1].windows[0].resetsAt, null)
  assert.throws(() => parseAgyUsage({ status: 'ERROR', response: 'not signed in' }), /not signed in/)

  const codex = parseCodexRateLimits({
    rateLimits: {
      codex: {
        status: 'ok',
        planType: 'pro',
        updatedAt: 1796208766234,
        session: null,
        weekly: { usedPercent: 5, windowMinutes: 10080, resetsAt: 1796791569000 }
      }
    }
  })
  assert.equal(codex.plan, 'Pro')
  assert.deepEqual(codex.pools[0].windows, [{ kind: 'weekly', remainingPercent: 95, resetsAt: 1796791569000 }])
  assert.throws(() => parseCodexRateLimits({ rateLimits: { codex: { status: 'unavailable', error: 'signed out' } } }), /signed out/)

  const keyLimited = parseRelayUsage(
    {
      isValid: true,
      mode: 'quota_limited',
      quota: { limit: 500, remaining: 420, unit: 'USD', used: 80 },
      remaining: 420,
      rate_limits: [{ window: '5h', limit: 20, used: 15, remaining: 5, reset_at: '2026-12-02T12:00:00Z' }],
      usage: { today: { actual_cost: 3.2, cost: 4, requests: 12 } }
    },
    'relay.example.com'
  )
  assert.deepEqual(keyLimited.money, {
    unit: 'USD',
    remaining: 420,
    limit: 500,
    basis: 'quota_limited',
    todayCost: 3.2,
    todayRequests: 12
  })
  assert.deepEqual(keyLimited.windows, [{ kind: '5h', remainingPercent: 25, resetsAt: Date.parse('2026-12-02T12:00:00Z') }])
  assert.equal(poolRemainingPercent(keyLimited), 25)

  const wallet = parseRelayUsage({ isValid: true, mode: 'unrestricted', planName: 'Wallet', remaining: 88.5, unit: 'USD' }, 'h')
  assert.equal(poolRemainingPercent(wallet), null)
  assert.equal(poolHeadline(wallet), '$88.50')
  assert.throws(() => parseRelayUsage({ isValid: false, status: 'expired' }, 'h'), /expired/)

  const quota = {
    refreshing: false,
    providers: [
      { id: 'antigravity' as const, name: 'Antigravity', status: 'ok' as const, error: null, plan: null, updatedAt: 1, pools },
      { id: 'codex' as const, name: 'Codex', status: 'ok' as const, error: null, plan: 'Pro', updatedAt: 1, pools: codex.pools },
      { id: 'relay' as const, name: 'Relay', status: 'ok' as const, error: null, plan: null, updatedAt: 1, pools: [wallet] }
    ]
  }
  assert.equal(findQuotaPool(quota, { agent: 'antigravity', model: 'claude-opus-5-5' })?.id, 'antigravity:3p')
  assert.equal(poolRemainingPercent(findQuotaPool(quota, { agent: 'antigravity', model: 'gemini-4-neon' })!), 52.7)
  assert.equal(findQuotaPool(quota, { agent: 'codex', model: 'gpt-6.2-sol' })?.id, 'codex')
  assert.equal(findQuotaPool(quota, { agent: 'codex', model: 'cc2/claude-opus-5-5' }), null)
  assert.equal(findQuotaPool(quota, { agent: 'claude', model: 'cc2/claude-opus-5-5' })?.id, 'relay')
})

test('pool model pinning and custom model groups persistence & ordering', () => {
  const models = [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: [] },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: [] },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: [], isNew: true },
    { id: 'cc2/deepseek-r1', label: 'DeepSeek R1', efforts: [] }
  ]

  // Manual pin controls exposed chips while still keeping active & newly discovered models visible
  let prefs = structuredClone(DEFAULT_PREFS)
  let toggled = togglePinnedModel(prefs, 'relay', 'cc2/deepseek-r1')
  prefs = toggled.prefs
  assert.equal(toggled.pinned, true)
  assert.equal(isModelPinned(prefs, 'relay', 'cc2/deepseek-r1'), true)

  const exposed = selectPoolChips({
    poolId: 'relay',
    agentId: 'claude',
    models,
    prefs,
    activeSpecs: [{ agent: 'claude', model: 'claude-opus-5-5' }],
    referencedSpecs: [
      { agent: 'claude', model: 'claude-opus-5-5' },
      { agent: 'claude', model: 'claude-sonnet-5-5' }
    ]
  })
  assert.deepEqual(
    exposed.map((m) => m.id),
    ['cc2/deepseek-r1', 'claude-opus-5-5', 'claude-haiku-5-5']
  )

  // Reset pool pins restores automatic selection (referenced + new)
  prefs = resetPoolPins(prefs, 'relay')
  assert.equal(isModelPinned(prefs, 'relay', 'cc2/deepseek-r1'), false)
  const autoExposed = selectPoolChips({
    poolId: 'relay',
    agentId: 'claude',
    models,
    prefs,
    activeSpecs: [{ agent: 'claude', model: 'claude-opus-5-5' }],
    referencedSpecs: [
      { agent: 'claude', model: 'claude-opus-5-5' },
      { agent: 'claude', model: 'claude-sonnet-5-5' }
    ]
  })
  assert.deepEqual(
    autoExposed.map((m) => m.id),
    ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']
  )

  // Custom model groups CRUD, dedup/effort update, item & group ordering, and parsePrefs round-trip
  const g1 = createModelGroup(prefs, '重度重构', { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' })
  prefs = g1.prefs
  const g2 = createModelGroup(prefs, '日常轻量')
  prefs = g2.prefs

  const addRes = addGroupItem(prefs, g1.group.id, { agent: 'codex', model: 'gpt-6.2-sol', effort: 'max' })
  assert.equal(addRes.status, 'added')
  prefs = addRes.prefs

  const dupRes = addGroupItem(prefs, g1.group.id, { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' })
  assert.equal(dupRes.status, 'updated')
  prefs = dupRes.prefs
  assert.equal(prefs.groups[0].items.length, 2)
  assert.equal(prefs.groups[0].items[1].effort, 'high')

  prefs = moveGroupItem(prefs, g1.group.id, 1, -1)
  assert.equal(prefs.groups[0].items[0].model, 'gpt-6.2-sol')

  prefs = moveModelGroup(prefs, g2.group.id, -1)
  assert.equal(prefs.groups[0].id, g2.group.id)

  prefs = renameModelGroup(prefs, g2.group.id, '快速问答')
  assert.equal(prefs.groups[0].name, '快速问答')

  const reparsed = parsePrefs(JSON.parse(JSON.stringify(prefs)))
  assert.equal(reparsed.groups.length, 2)
  assert.equal(reparsed.groups[0].name, '快速问答')
  assert.equal(reparsed.groups[1].items[0].model, 'gpt-6.2-sol')

  prefs = removeGroupItem(prefs, g1.group.id, 'codex', 'gpt-6.2-sol')
  assert.equal(prefs.groups.find((g) => g.id === g1.group.id)?.items.length, 1)

  prefs = deleteModelGroup(prefs, g2.group.id)
  assert.equal(prefs.groups.length, 1)

  // onboardingDismissed persists across parsePrefs round-trip
  const dismissed = parsePrefs({ ...prefs, onboardingDismissed: true })
  assert.equal(dismissed.onboardingDismissed, true)
})

test('version upgrade detection, update.ack, and integration.syncAll across Skills and Bots', async () => {
  await withIsolatedEnv(async ({ home, orcaHome }) => {
    const botDir = join(orcaHome, 'bots', 'architect')
    mkdirSync(botDir, { recursive: true })
    writeFileSync(join(botDir, 'bot.json'), JSON.stringify({ id: 'uuid-arch', name: 'Architect', agent: 'claude' }))
    writeFileSync(
      join(botDir, 'SOUL.md'),
      '# Architect\n\n<!-- orca-worker-model:start v1 en -->\nold rule\n<!-- orca-worker-model:end -->\n'
    )

    const skillDir = join(home, '.agents', 'skills', 'worker-model')
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), '<!-- orca-worker-model-skill:v1:en -->\n# Old Skill\n')

    const expectedVersion = (JSON.parse(readFileSync(join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as { version: string })
      .version

    const host = mockHost({ storage: { 'plugin.lastSeenVersion': '1.0.0' } })
    const worker1 = await mountWorker(main, { host })

    // First snapshot after upgrade from 1.0.0 detects version change and outdated managed assets
    const snap = await worker1.request('state.get')
    assert.equal(snap.pluginVersion, expectedVersion)
    assert.equal(snap.updatedFromVersion, '1.0.0')
    assert.equal(snap.mcpRuntimeUpdated, true)
    assert.equal(snap.integration.skills.find((s) => s.id === 'agents')?.state, 'outdated')
    assert.equal(snap.bots[0].soulStatus, 'outdated')

    // One-click integration.syncAll upgrades outdated Skill + Bot SOUL.md and acknowledges version
    const afterSync = await worker1.request('integration.syncAll', { includeUnwiredBots: false })
    assert.equal(afterSync.updatedFromVersion, null)
    assert.equal(afterSync.integration.skills.find((s) => s.id === 'agents')?.state, 'current')
    assert.equal(afterSync.bots[0].soulStatus, 'managed')
    assert.equal(host.data().storage['plugin.lastSeenVersion'], expectedVersion)
    await worker1.deactivate()

    // Pure update.ack flow clears updatedFromVersion without mutating files
    const host2 = mockHost({ storage: { 'plugin.lastSeenVersion': '0.9.0' } })
    const worker2 = await mountWorker(main, { host: host2 })
    const snap2 = await worker2.request('state.get')
    assert.equal(snap2.updatedFromVersion, '0.9.0')
    const afterAck = await worker2.request('update.ack')
    assert.equal(afterAck.updatedFromVersion, null)
    assert.equal(host2.data().storage['plugin.lastSeenVersion'], expectedVersion)

    await worker2.deactivate()
  })
})

test('global and per-bot worktree placement policy across config, worker, MCP, and CLI', async () => {
  await withIsolatedEnv(async ({ orcaHome, configPath }) => {
    const botDir = join(orcaHome, 'bots', 'bot-1')
    mkdirSync(botDir, { recursive: true })
    writeFileSync(join(botDir, 'bot.json'), JSON.stringify({ id: 'uuid-wt', name: 'Delivery', agent: 'antigravity' }))
    writeFileSync(join(botDir, 'SOUL.md'), '# Delivery\n')

    const host = mockHost()
    const worker = await mountWorker(main, { host })

    const s0 = await worker.request('state.get')
    assert.equal(s0.globalWorktree, 'auto')
    assert.equal(s0.globalWorktreeFlag, null)
    assert.equal(s0.bots[0].worktree, 'auto')
    assert.equal(s0.bots[0].worktreeSource, 'global')

    // Global worktree set to new-child flows to bots
    const s1 = await worker.request('config.apply', { type: 'setGlobalWorktree', worktree: 'new-child' })
    assert.equal(s1.globalWorktree, 'new-child')
    assert.equal(s1.globalWorktreeFlag, '--worktree new-child')
    assert.equal(s1.bots[0].worktree, 'new-child')
    assert.equal(s1.bots[0].worktreeSource, 'global')

    // Per-bot worktree override beats global and survives resetAllOverrides
    const s2 = await worker.request('config.apply', { type: 'setBotWorktree', botKey: 'bot-1', worktree: 'new-top-level' })
    assert.equal(s2.bots[0].worktree, 'new-top-level')
    assert.equal(s2.bots[0].worktreeSource, 'bot')
    assert.equal(s2.bots[0].botWorktree, 'new-top-level')
    assert.equal(botHasOwnSetting(s2.bots[0]), true)

    const s3 = await worker.request('config.apply', { type: 'resetAllOverrides' })
    assert.equal(s3.bots[0].botWorktree, 'new-top-level')

    // Global keepOpen & setup policies plus per-bot overrides
    const s3b = await worker.request('config.apply', { type: 'setGlobalKeepOpen', keepOpen: true })
    assert.equal(s3b.globalKeepOpen, true)
    assert.equal(s3b.globalKeepOpenFlag, '--keep-open')
    assert.equal(s3b.bots[0].keepOpen, true)
    assert.equal(s3b.bots[0].keepOpenSource, 'global')

    const s3c = await worker.request('config.apply', { type: 'setGlobalSetup', setup: 'skip' })
    assert.equal(s3c.globalSetup, 'skip')
    assert.equal(s3c.globalSetupFlag, '--setup skip')

    const s3d = await worker.request('config.apply', { type: 'setBotSetup', botKey: 'bot-1', setup: 'run' })
    assert.equal(s3d.bots[0].setup, 'run')
    assert.equal(s3d.bots[0].setupSource, 'bot')

    // Managed v4 SOUL.md includes startFlags & reuseFlags rule
    const s4 = await worker.request('config.apply', { type: 'wireBotSoul', botKey: 'bot-1' })
    assert.equal(s4.bots[0].soulStatus, 'managed')
    const soulText = readFileSync(join(botDir, 'SOUL.md'), 'utf8')
    assert.ok(soulText.includes('startFlags'))
    assert.ok(soulText.includes('reuseFlags'))
    assert.ok(soulText.includes('--worktree id:'))

    // Verify synced mcp.mjs CLI & MCP resolution (new worktree vs reuse)
    const syncedMcp = join(orcaHome, 'worker-model', 'mcp.mjs')
    const wtGlobalOut = execFileSync('node', [syncedMcp, 'worktree'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    }).trim()
    assert.equal(wtGlobalOut, '--worktree new-child')

    const wtBotOut = execFileSync('node', [syncedMcp, 'worktree', '--bot', 'bot-1'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    }).trim()
    assert.equal(wtBotOut, '--worktree new-top-level')

    const flagsWithDispatch = execFileSync('node', [syncedMcp, 'flags', '--bot', 'bot-1', '--with-dispatch'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    }).trim()
    assert.ok(flagsWithDispatch.includes('--worktree new-top-level --keep-open --setup run'))

    const flagsReuse = execFileSync('node', [syncedMcp, 'flags', '--bot', 'bot-1', '--with-dispatch', '--reuse'], {
      encoding: 'utf8',
      env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    }).trim()
    assert.ok(flagsReuse.endsWith('--keep-open'))
    assert.ok(!flagsReuse.includes('--worktree'))
    assert.ok(!flagsReuse.includes('--setup'))

    const mcpReq = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'bot-1' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'set_worker_model', arguments: { bot: 'bot-1', worktree: 'inherit', keepOpen: false, setup: 'follow' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'bot-1' } } }
    ]
    const mcpOut = execFileSync('node', [syncedMcp, '--mcp'], {
      input: `${mcpReq.map((r) => JSON.stringify(r)).join('\n')}\n`,
      encoding: 'utf8',
      env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    })
    const resps = mcpOut
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { result?: { content?: Array<{ text: string }> } })
    const r1 = JSON.parse(resps[1].result?.content?.[0]?.text ?? '{}') as {
      worktree: string
      worktreeFlag: string
      keepOpenFlag: string
      setupFlag: string
      startFlags: string
      reuseFlags: string
    }
    assert.equal(r1.worktree, 'new-top-level')
    assert.equal(r1.worktreeFlag, '--worktree new-top-level')
    assert.equal(r1.keepOpenFlag, '--keep-open')
    assert.equal(r1.setupFlag, '--setup run')
    assert.ok(r1.startFlags.endsWith('--worktree new-top-level --keep-open --setup run'))
    assert.ok(r1.reuseFlags.endsWith('--keep-open') && !r1.reuseFlags.includes('--setup'))

    const r2 = JSON.parse(resps[3].result?.content?.[0]?.text ?? '{}') as {
      worktree: string
      worktreeSource: string
      keepOpen: boolean
      keepOpenSource: string
      setup: string
      setupSource: string
    }
    assert.equal(r2.worktree, 'new-child')
    assert.equal(r2.worktreeSource, 'global')
    assert.equal(r2.keepOpen, false)
    assert.equal(r2.keepOpenSource, 'bot')
    assert.equal(r2.setup, 'skip')
    assert.equal(r2.setupSource, 'global')

    // Multi-account parsing from `orca account list --json`
    const parsedAccounts = parseManagedAccounts({
      codex: {
        accounts: [{ id: 'acc-1', email: 'work@example.com', workspaceLabel: 'Personal (Pro)' }],
        activeAccountId: 'acc-1',
        systemDefault: { hasAuth: true, email: 'home@example.com', workspaceLabel: 'Personal (Pro)' }
      },
      antigravity: {
        accounts: [
          { id: 'agy-1', email: 'alice@example.com', authMethod: 'consumer' },
          { id: 'agy-2', email: 'bob@example.com', authMethod: 'consumer' }
        ],
        selectedAccountId: 'agy-2'
      },
      rateLimits: {
        codex: { status: 'ok', planType: 'pro', weekly: { usedPercent: 10 } },
        inactiveCodexAccounts: [
          { accountId: 'codex-system-default', rateLimits: { status: 'ok', planType: 'pro', weekly: { usedPercent: 25 } } }
        ]
      }
    })
    assert.equal(parsedAccounts.codex?.length, 2)
    assert.equal(parsedAccounts.codex?.[0].active, true)
    assert.equal(parsedAccounts.codex?.[0].remainingPercent, 90)
    assert.equal(parsedAccounts.codex?.[1].id, 'system')
    assert.equal(parsedAccounts.codex?.[1].isSystem, true)
    assert.equal(parsedAccounts.codex?.[1].remainingPercent, 75)
    assert.equal(parsedAccounts.antigravity?.length, 2)
    assert.equal(parsedAccounts.antigravity?.[1].active, true)
    assert.equal(isCodexRateLimitFetching({ rateLimits: { codex: { status: 'fetching' } } }), true)
    assert.equal(isCodexRateLimitFetching({ rateLimits: { codex: { status: 'ok' } } }), false)

    await worker.deactivate()
  })
})

test('resolveOrcaBin / resolveAgyBin and stderr summary handle Windows packaged Electron host safely', () => {
  const winFiles = new Set([
    'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\Orca.exe',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
    'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.cmd',
    'C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe'
  ])
  const winExists = (p: string) => winFiles.has(p)

  // Packaged Windows Electron plugin worker must resolve bundled resources\bin\orca.exe, never .\Orca.exe
  assert.equal(
    resolveOrcaBin({
      platform: 'win32',
      env: { PATH: 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca;C:\\Windows\\System32' },
      execPath: 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\Orca.exe',
      exists: winExists
    }),
    'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  )

  // When running under system node.exe, skip app root containing Orca.exe and pick resources\bin\orca.exe from PATH
  assert.equal(
    resolveOrcaBin({
      platform: 'win32',
      env: {
        PATH: 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca;C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\resources\\bin'
      },
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      exists: (p) => winFiles.has(p) || p === 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\orca.exe'
    }),
    'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  )

  // macOS packaged Electron worker resolves Contents/Resources/bin/orca
  assert.equal(
    resolveOrcaBin({
      platform: 'darwin',
      env: {},
      execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
      exists: (p) => p === '/Applications/Orca.app/Contents/Resources/bin/orca'
    }),
    '/Applications/Orca.app/Contents/Resources/bin/orca'
  )

  // Explicit ORCA_CLI_COMMAND always wins
  assert.equal(
    resolveOrcaBin({
      platform: 'win32',
      env: { ORCA_CLI_COMMAND: 'C:\\custom\\orca.exe' },
      execPath: 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\Orca.exe',
      exists: winExists
    }),
    'C:\\custom\\orca.exe'
  )

  // Windows agy lookup checks %LOCALAPPDATA%\agy\bin\agy.exe
  assert.equal(
    resolveAgyBin({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' },
      home: 'C:\\Users\\demo',
      exists: winExists
    }),
    'C:\\Users\\demo\\AppData\\Local\\agy\\bin\\agy.exe'
  )

  // Multi-line Node.js crash stderr extracts the real Error line instead of trailing "Node.js v24.x.x"
  const nodeCrash = [
    'node:internal/modules/cjs/loader:1575',
    '  throw err;',
    '  ^',
    '',
    "Error: Cannot find module 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\account'",
    '    at Module._resolveFilename (node:internal/modules/cjs/loader:1571:15)',
    '    at node:internal/main/run_main_module:33:47 {',
    "  code: 'MODULE_NOT_FOUND',",
    '  requireStack: []',
    '}',
    '',
    'Node.js v24.22.3'
  ].join('\r\n')
  assert.equal(
    extractStderrSummary(nodeCrash),
    "Error: Cannot find module 'C:\\Users\\demo\\AppData\\Local\\Programs\\orca\\account'"
  )
  assert.equal(extractStderrSummary('Connecting...\nDaemon is not running\n'), 'Daemon is not running')
})

test('empty seenModels baseline does not mark initial discovered models as new', async () => {
  await withIsolatedEnv(async ({ home }) => {
    const claudeDir = join(home, '.claude')
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(
      join(claudeDir, 'settings.json'),
      JSON.stringify({
        modelPicker: { options: [{ model: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }] }
      })
    )

    // Pre-populate storage with empty seenModels (as if an earlier discovery found 0 models)
    const host = mockHost({ storage: { seenModels: {} } })
    const worker = await mountWorker(main, { host })
    const snap = await worker.request('state.get')
    const claude = snap.agents.find((a) => a.id === 'claude')
    if (claude && claude.models.length > 0) {
      assert.equal(claude.models.every((m) => !m.isNew), true)
    }
    await worker.deactivate()
  })
})

test('installSkill and installManagedCli refuse to overwrite unmanaged/external files while allowing managed upgrades', async () => {
  await withIsolatedEnv(async ({ home }) => {
    const agentsSkillDir = join(home, '.agents', 'skills', 'worker-model')
    const claudeSkillDir = join(home, '.claude', 'skills', 'worker-model')
    const cliBinDir = join(home, '.local', 'bin')
    mkdirSync(agentsSkillDir, { recursive: true })
    mkdirSync(claudeSkillDir, { recursive: true })
    mkdirSync(cliBinDir, { recursive: true })

    const customAgentsSkill = '# Custom User Agent Skill\nDo not touch.\n'
    const customCliScript = '#!/bin/sh\necho "user custom cli"\n'
    const agentsSkillPath = join(agentsSkillDir, 'SKILL.md')
    const claudeSkillPath = join(claudeSkillDir, 'SKILL.md')
    const cliPath = join(cliBinDir, 'worker-model')

    writeFileSync(agentsSkillPath, customAgentsSkill, 'utf8')
    writeFileSync(claudeSkillPath, '<!-- orca-worker-model-skill:v1:en -->\n# Old Managed Skill\n', 'utf8')
    writeFileSync(cliPath, customCliScript, 'utf8')

    // Direct calls refuse to overwrite or uninstall unmanaged/external targets
    assert.throws(() => installSkill('agents', 'en'), /不是插件托管文件/)
    assert.throws(() => uninstallSkill('agents'), /不是插件托管文件/)
    assert.throws(() => installManagedCli(), /并非插件托管版本/)
    assert.throws(() => uninstallManagedCli(), /并非插件托管版本/)
    assert.equal(readFileSync(agentsSkillPath, 'utf8'), customAgentsSkill)
    assert.equal(readFileSync(cliPath, 'utf8'), customCliScript)

    // Worker RPC handlers reject with errors and leave user files untouched
    const host = mockHost({ storage: { 'plugin.lastSeenVersion': '1.0.0' } })
    const worker = await mountWorker(main, { host })
    try {
      await assert.rejects(() => worker.request('integration.skill', { target: 'agents', action: 'install' }))
      await assert.rejects(() => worker.request('integration.cli', { action: 'install' }))
      assert.equal(readFileSync(agentsSkillPath, 'utf8'), customAgentsSkill)
      assert.equal(readFileSync(cliPath, 'utf8'), customCliScript)

      // syncAll upgrades outdated managed Skill (claude) without touching unmanaged Skill (agents)
      const synced = await worker.request('integration.syncAll', { includeUnwiredBots: false })
      assert.equal(synced.integration.skills.find((s) => s.id === 'agents')?.state, 'unmanaged')
      assert.equal(synced.integration.skills.find((s) => s.id === 'claude')?.state, 'current')
      assert.equal(readFileSync(agentsSkillPath, 'utf8'), customAgentsSkill)
      assert.ok(readFileSync(claudeSkillPath, 'utf8').includes(`v${MANAGED_VERSION}`))

      // Managed CLI can be upgraded when marker is present, and installed cleanly when missing
      writeFileSync(cliPath, '#!/usr/bin/env sh\n# orca-worker-model:managed v1\necho old\n', 'utf8')
      assert.equal(inspectCliStatus().state, 'managed')
      const afterCliUpgrade = await worker.request('integration.cli', { action: 'install' })
      assert.equal(afterCliUpgrade.integration.cli.state, 'managed')
      assert.ok(readFileSync(cliPath, 'utf8').includes(`v${MANAGED_VERSION}`))

      const afterCliUninstall = await worker.request('integration.cli', { action: 'uninstall' })
      assert.equal(afterCliUninstall.integration.cli.state, 'missing')
      const afterCliReinstall = installManagedCli()
      assert.equal(afterCliReinstall.state, 'managed')

      // Unmanaged empty file, directory, and dangling symlink are all protected
      uninstallSkill('claude')
      assert.equal(inspectSkillTargets('en').find((s) => s.id === 'claude')?.state, 'missing')
      installSkill('claude', 'en')
      assert.equal(inspectSkillTargets('en').find((s) => s.id === 'claude')?.state, 'current')
      uninstallSkill('claude')

      mkdirSync(claudeSkillDir, { recursive: true })
      writeFileSync(claudeSkillPath, '', 'utf8')
      assert.equal(inspectSkillTargets('en').find((s) => s.id === 'claude')?.state, 'unmanaged')
      assert.throws(() => installSkill('claude', 'en'), /不是插件托管文件/)
      assert.equal(readFileSync(claudeSkillPath, 'utf8'), '')

      // Dangling symlink and directory at Skill / CLI paths are treated as unmanaged / external and never overwritten
      rmSync(claudeSkillPath, { force: true })
      symlinkSync('/nonexistent/custom-skill.md', claudeSkillPath)
      assert.equal(inspectSkillTargets('en').find((s) => s.id === 'claude')?.state, 'unmanaged')
      assert.throws(() => installSkill('claude', 'en'), /不是插件托管文件/)
      assert.equal(lstatSync(claudeSkillPath).isSymbolicLink(), true)

      rmSync(claudeSkillPath, { force: true })
      mkdirSync(claudeSkillPath, { recursive: true })
      assert.equal(inspectSkillTargets('en').find((s) => s.id === 'claude')?.state, 'unmanaged')
      assert.throws(() => installSkill('claude', 'en'), /不是插件托管文件/)
      assert.equal(lstatSync(claudeSkillPath).isDirectory(), true)

      rmSync(cliPath, { force: true })
      symlinkSync('/nonexistent/custom-cli', cliPath)
      assert.equal(inspectCliStatus().state, 'external')
      assert.throws(() => installManagedCli(), /并非插件托管版本/)
      assert.equal(lstatSync(cliPath).isSymbolicLink(), true)

      rmSync(cliPath, { force: true })
      mkdirSync(cliPath, { recursive: true })
      assert.equal(inspectCliStatus().state, 'external')
      assert.throws(() => installManagedCli(), /并非插件托管版本/)
      assert.equal(lstatSync(cliPath).isDirectory(), true)
    } finally {
      await worker.deactivate()
    }
  })
})

test('botKey validation rejects path traversal and control characters across SOUL helpers and RPC', async () => {
  await withIsolatedEnv(async ({ home, orcaHome }) => {
    const validBotDir = join(orcaHome, 'bots', 'valid-bot')
    mkdirSync(validBotDir, { recursive: true })
    writeFileSync(join(validBotDir, 'bot.json'), JSON.stringify({ id: 'uuid-valid', name: 'Valid Bot', agent: 'claude' }))
    writeFileSync(join(validBotDir, 'SOUL.md'), '# Valid Bot\n')

    const decoyOrcaSoul = join(orcaHome, 'SOUL.md')
    const decoyHomeSoul = join(home, 'SOUL.md')
    writeFileSync(decoyOrcaSoul, '# Decoy Orca SOUL\n')
    writeFileSync(decoyHomeSoul, '# Decoy Home SOUL\n')

    const invalidKeys = [
      '',
      '   ',
      ' valid-bot',
      'valid-bot ',
      '.',
      '..',
      '../SOUL.md',
      '../../SOUL.md',
      'a/b',
      'a\\b',
      'bot\0evil',
      'bot\nevil',
      '/etc/passwd',
      'C:evil'
    ]
    for (const badKey of invalidKeys) {
      assert.throws(() => inspectBotSoulFile(badKey), /Invalid bot key|无效的 Bot 标识/)
      assert.throws(() => buildBotSoulBlock(badKey, 'en'), /Invalid bot key/)
      assert.throws(() => wireBotSoulFile(badKey, 'zh'), /无效的 Bot 标识/)
      assert.throws(() => unwireBotSoulFile(badKey, 'en'), /Invalid bot key/)
    }

    const host = mockHost()
    const worker = await mountWorker(main, { host })
    try {
      for (const badKey of ['..', '../SOUL.md', 'a/b', 'a\\b', 'bot\0evil']) {
        await assert.rejects(() => worker.request('integration.soulPreview', { botKey: badKey }))
        await assert.rejects(() => worker.request('config.apply', { type: 'wireBotSoul', botKey: badKey }))
        await assert.rejects(() => worker.request('config.apply', { type: 'unwireBotSoul', botKey: badKey }))
      }

      // Batch wireAllBotSouls pre-validates all keys so an invalid entry does not partially mutate valid bots
      await assert.rejects(() =>
        worker.request('config.apply', { type: 'wireAllBotSouls', botKeys: ['valid-bot', '../SOUL.md'] })
      )
      assert.equal(readFileSync(join(validBotDir, 'SOUL.md'), 'utf8'), '# Valid Bot\n')
      assert.equal(readFileSync(decoyOrcaSoul, 'utf8'), '# Decoy Orca SOUL\n')
      assert.equal(readFileSync(decoyHomeSoul, 'utf8'), '# Decoy Home SOUL\n')
    } finally {
      await worker.deactivate()
    }
  })
})

test('v5 lossless upgrade from v3/v4 SOUL.md and Skill, Codex vs MCP SOUL guidance, plus MCP resolve_worker_model fallback behavior', async () => {
  await withIsolatedEnv(async ({ home, orcaHome, configPath }) => {
    assert.equal(MANAGED_VERSION, 5)

    const prefix = '# Header Section\n\nCustom rule A: keep exact formatting.\n\n'
    const v3Block = [
      '<!-- orca-worker-model:start v3 zh -->',
      '- 派 worker 的默认模型与工作区位置：不手写 `--agent / --model / --effort`；派发前优先调用 `worker-model` MCP 工具 `resolve_worker_model(bot: "bot-6")`（或在命令中拼接 `$(worker-model flags --bot bot-6)`），主引擎不可用时改用 `fallback: true` / `--fallback`；新建工作区时遵循返回的 `worktreeFlag`（或 `$(worker-model worktree --bot bot-6)`），复用已有工作区时保持 `--worktree id:<id>`；仅当 owner 本轮显式指定时覆盖。',
      '<!-- orca-worker-model:end -->'
    ].join('\n')
    const suffix = '\n\n## Footer Section\n\n- Custom rule B: untouched.\n'

    const botDir = join(orcaHome, 'bots', 'bot-6')
    mkdirSync(botDir, { recursive: true })
    writeFileSync(join(botDir, 'bot.json'), JSON.stringify({ id: 'uuid-bot6', name: 'Bot 6', agent: 'claude' }))
    writeFileSync(join(botDir, 'SOUL.md'), `${prefix}${v3Block}${suffix}`, 'utf8')

    // v4 Codex bot should also be detected as outdated and upgraded with CLI-first Codex guidance
    const codexBotDir = join(orcaHome, 'bots', 'codex-bot')
    mkdirSync(codexBotDir, { recursive: true })
    writeFileSync(join(codexBotDir, 'bot.json'), JSON.stringify({ id: 'uuid-codex', name: 'Codex Bot', agent: 'codex' }))
    writeFileSync(
      join(codexBotDir, 'SOUL.md'),
      '<!-- orca-worker-model:start v4 zh -->\nold v4\n<!-- orca-worker-model:end -->\n',
      'utf8'
    )

    // v3/v4 Skill files (zh and en) should be detected as outdated and upgraded to v5
    const agentsSkillDir = join(home, '.agents', 'skills', 'worker-model')
    const claudeSkillDir = join(home, '.claude', 'skills', 'worker-model')
    mkdirSync(agentsSkillDir, { recursive: true })
    mkdirSync(claudeSkillDir, { recursive: true })
    writeFileSync(join(agentsSkillDir, 'SKILL.md'), '<!-- orca-worker-model-skill:v3:zh -->\n# Old ZH Skill\n', 'utf8')
    writeFileSync(join(claudeSkillDir, 'SKILL.md'), '<!-- orca-worker-model-skill:v4:en -->\n# Old EN Skill\n', 'utf8')

    assert.equal(inspectBotSoulFile('bot-6'), 'outdated')
    assert.equal(inspectBotSoulFile('codex-bot'), 'outdated')
    assert.equal(inspectSkillTargets('zh').find((s) => s.id === 'agents')?.state, 'outdated')
    assert.equal(inspectSkillTargets('en').find((s) => s.id === 'claude')?.state, 'outdated')

    const host = mockHost()
    const worker = await mountWorker(main, { host })
    try {
      await worker.request('locale.configure', { pref: 'zh' })
      const afterSync = await worker.request('integration.syncAll', { includeUnwiredBots: false })
      assert.equal(afterSync.bots.every((b) => b.soulStatus === 'managed'), true)
      assert.equal(afterSync.integration.skills.find((s) => s.id === 'agents')?.state, 'current')

      const updatedSoul = readFileSync(join(botDir, 'SOUL.md'), 'utf8')
      const expectedV5Zh = buildBotSoulBlock('bot-6', 'zh', 'claude')
      assert.equal(updatedSoul, `${prefix}${expectedV5Zh}${suffix}`)
      assert.ok(expectedV5Zh.startsWith('<!-- orca-worker-model:start v5 zh -->'))
      assert.ok(expectedV5Zh.includes('startFlags'))
      assert.ok(expectedV5Zh.includes('reuseFlags'))
      assert.ok(expectedV5Zh.includes('--with-dispatch'))
      assert.ok(expectedV5Zh.includes('chatContextMissing'))
      assert.ok(expectedV5Zh.includes('503'))
      assert.ok(expectedV5Zh.includes('配额耗尽'))
      assert.equal(expectedV5Zh.includes('worktreeFlag'), false)
      assert.equal(expectedV5Zh.includes('worker-model worktree'), false)

      const updatedCodexSoul = readFileSync(join(codexBotDir, 'SOUL.md'), 'utf8')
      assert.ok(updatedCodexSoul.includes('<!-- orca-worker-model:start v5 zh -->'))
      assert.ok(updatedCodexSoul.includes('优先使用 CLI'))
      assert.ok(updatedCodexSoul.includes('ORCA_AGENT_SESSION_ID'))

      const v5EnBlock = buildBotSoulBlock('bot-6', 'en', 'claude')
      assert.ok(v5EnBlock.startsWith('<!-- orca-worker-model:start v5 en -->'))
      assert.ok(v5EnBlock.includes('503'))
      assert.ok(v5EnBlock.includes('quota exhaustion'))
      assert.ok(v5EnBlock.includes('chatContextMissing'))
      assert.equal(v5EnBlock.includes('worktreeFlag'), false)

      const zhSkill = readFileSync(join(agentsSkillDir, 'SKILL.md'), 'utf8')
      assert.ok(zhSkill.includes('<!-- orca-worker-model-skill:v5:zh -->'))
      assert.ok(zhSkill.includes('--with-dispatch --fallback'))
      assert.ok(zhSkill.includes('chatContextMissing'))
      assert.ok(zhSkill.includes('503'))

      installSkill('claude', 'en')
      const enSkill = readFileSync(join(claudeSkillDir, 'SKILL.md'), 'utf8')
      assert.ok(enSkill.includes('<!-- orca-worker-model-skill:v5:en -->'))
      assert.ok(enSkill.includes('--with-dispatch --fallback'))
      assert.ok(enSkill.includes('chatContextMissing'))
      assert.ok(enSkill.includes('503'))

      // Verify MCP resolve_worker_model schema and primary vs fallback responses
      const syncedMcp = join(orcaHome, 'worker-model', 'mcp.mjs')
      const mcpRequests = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'bot-6' } } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'bot-6', fallback: true } } }
      ]
      const mcpStdout = execFileSync('node', [syncedMcp, '--mcp'], {
        input: `${mcpRequests.map((r) => JSON.stringify(r)).join('\n')}\n`,
        encoding: 'utf8',
        env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
      })
      const mcpResps = mcpStdout
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as {
          result?: {
            tools?: Array<{ name: string; description: string; inputSchema: { properties?: { fallback?: { description?: string } } } }>
            content?: Array<{ text: string }>
          }
        })

      const resolveTool = mcpResps[1].result?.tools?.find((t) => t.name === 'resolve_worker_model')
      assert.ok(resolveTool?.description.includes('503'))
      assert.ok(resolveTool?.description.includes('single retry'))
      assert.ok(resolveTool?.inputSchema.properties?.fallback?.description?.includes('503'))
      assert.ok(resolveTool?.inputSchema.properties?.fallback?.description?.includes('single-task retry'))

      const primaryRes = JSON.parse(mcpResps[2].result?.content?.[0]?.text ?? '{}') as {
        usingFallback: boolean
        fallbackPolicy: string
        flags: string
        fallback: { flags: string }
      }
      assert.equal(primaryRes.usingFallback, false)
      assert.ok(primaryRes.fallbackPolicy.includes('Primary model active'))
      assert.ok(primaryRes.fallbackPolicy.includes('503'))

      const fallbackRes = JSON.parse(mcpResps[3].result?.content?.[0]?.text ?? '{}') as {
        usingFallback: boolean
        fallbackPolicy: string
        flags: string
        fallback: { flags: string }
      }
      assert.equal(fallbackRes.usingFallback, true)
      assert.equal(fallbackRes.flags, fallbackRes.fallback.flags)
      assert.ok(fallbackRes.fallbackPolicy.includes('Single-retry fallback active'))
    } finally {
      await worker.deactivate()
    }
  })
})

test('7-level chat resolution, 3-layer fallback/dispatch inheritance, pruning protection, and chatId safety', () => {
  let cfg = structuredClone(DEFAULT_CONFIG)

  // Chat-only rule protects bot from normalizeConfig pruning; title-only chat without rules is pruned
  const withOrphan = normalizeConfig({
    ...cfg,
    bots: {
      'bot-a': {
        chats: {
          'chat-orphan': { title: 'Only Title', updatedAt: '2026-12-09T00:00:00Z' },
          'chat-valid': { title: 'Valid Chat', default: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' } },
          __proto__: { default: { agent: 'evil' } }
        }
      },
      __proto__: { default: { agent: 'evil' } }
    }
  })
  assert.equal(Object.hasOwn(withOrphan.bots, '__proto__'), false)
  assert.equal(withOrphan.bots['bot-a']?.chats?.['chat-orphan'], undefined)
  assert.equal(withOrphan.bots['bot-a']?.chats?.['chat-valid']?.default?.model, 'gpt-6.2-sol')

  // Reject invalid/unsafe chatId values (empty, whitespace, prototype pollution, control chars)
  for (const badChatId of ['', '   ', ' chat-1', 'chat-1 ', 'chat 1', 'chat\n1', '__proto__', 'constructor', 'prototype']) {
    assert.throws(
      () =>
        applyConfigAction(cfg, {
          type: 'setChatDefault',
          botKey: 'bot-1',
          chatId: badChatId,
          spec: { agent: 'claude', model: 'claude-sonnet-4-5' }
        }),
      /无效的聊天 ID/
    )
  }

  // Build full 7-level stack
  cfg = applyConfigAction(
    cfg,
    { type: 'setBotDefault', botKey: 'bot-1', spec: { agent: 'claude', model: 'bot-def-model' } },
    '2026-12-09'
  )
  cfg = applyConfigAction(
    cfg,
    { type: 'setChatDefault', botKey: 'bot-1', chatId: 'chat-1', title: 'Refactor', spec: { agent: 'codex', model: 'chat-def-model' } },
    '2026-12-09'
  )
  // Level 5: chat.default beats bot.default (6) & global.default (7)
  let res = resolveEffective(cfg, { botKey: 'bot-1', chatId: 'chat-1', today: '2026-12-09' })
  assert.equal(res.source, 'chat.default')
  assert.equal(res.spec.model, 'chat-def-model')

  // Level 4: global.override shadows chat.default
  cfg = applyConfigAction(
    cfg,
    { type: 'setGlobalOverride', spec: { agent: 'antigravity', model: 'global-ov-model' }, mode: 'today' },
    '2026-12-09'
  )
  res = resolveEffective(cfg, { botKey: 'bot-1', chatId: 'chat-1', today: '2026-12-09' })
  assert.equal(res.source, 'global.override')
  assert.equal(chatDefaultShadowed({ chatDefault: cfg.bots['bot-1'].chats!['chat-1'].default ?? null, chatOverrideActive: false, source: res.source }), true)

  // Level 3: bot.override beats global.override & shadows chat.default
  cfg = applyConfigAction(
    cfg,
    { type: 'setBotOverride', botKey: 'bot-1', spec: { agent: 'claude', model: 'bot-ov-model' }, mode: 'today' },
    '2026-12-09'
  )
  res = resolveEffective(cfg, { botKey: 'bot-1', chatId: 'chat-1', today: '2026-12-09' })
  assert.equal(res.source, 'bot.override')
  assert.equal(chatDefaultShadowed({ chatDefault: cfg.bots['bot-1'].chats!['chat-1'].default ?? null, chatOverrideActive: false, source: res.source }), true)

  // Level 2: chat.override beats bot.override & global.override, and expires cleanly
  cfg = applyConfigAction(
    cfg,
    {
      type: 'setChatOverride',
      botKey: 'bot-1',
      chatId: 'chat-1',
      spec: { agent: 'antigravity', model: 'chat-ov-model', effort: 'high' },
      mode: 'date',
      expires: '2026-12-10'
    },
    '2026-12-09'
  )
  res = resolveEffective(cfg, { botKey: 'bot-1', chatId: 'chat-1', today: '2026-12-10' })
  assert.equal(res.source, 'chat.override')
  assert.equal(res.spec.model, 'chat-ov-model')

  // Level 1: explicit turn beats chat.override
  res = resolveEffective(cfg, {
    botKey: 'bot-1',
    chatId: 'chat-1',
    explicit: { agent: 'codex', model: 'explicit-model' },
    today: '2026-12-10'
  })
  assert.equal(res.source, 'explicit')
  assert.equal(res.spec.model, 'explicit-model')

  // On 2026-12-11 all today/date overrides expire -> returns to chat.default
  res = resolveEffective(cfg, { botKey: 'bot-1', chatId: 'chat-1', today: '2026-12-11' })
  assert.equal(res.source, 'chat.default')

  // 3-layer inheritance for fallback & dispatch policies
  cfg = applyConfigAction(cfg, { type: 'setBotFallback', botKey: 'bot-1', spec: { agent: 'claude', model: 'bot-fb' } })
  cfg = applyConfigAction(cfg, { type: 'setChatFallback', botKey: 'bot-1', chatId: 'chat-1', spec: { agent: 'antigravity', model: 'chat-fb' } })
  cfg = applyConfigAction(cfg, { type: 'setBotWorktree', botKey: 'bot-1', worktree: 'new-child' })
  cfg = applyConfigAction(cfg, { type: 'setChatWorktree', botKey: 'bot-1', chatId: 'chat-1', worktree: 'new-top-level' })
  cfg = applyConfigAction(cfg, { type: 'setChatKeepOpen', botKey: 'bot-1', chatId: 'chat-1', keepOpen: true })
  cfg = applyConfigAction(cfg, { type: 'setChatSetup', botKey: 'bot-1', chatId: 'chat-1', setup: 'skip' })

  assert.deepEqual(resolveFallback(cfg, 'bot-1', 'chat-1'), { spec: { agent: 'antigravity', model: 'chat-fb' }, source: 'chat' })
  assert.deepEqual(resolveFallback(cfg, 'bot-1', 'other-chat'), { spec: { agent: 'claude', model: 'bot-fb' }, source: 'bot' })
  assert.deepEqual(resolveWorktree(cfg, 'bot-1', 'chat-1'), { policy: 'new-top-level', source: 'chat' })
  assert.deepEqual(resolveWorktree(cfg, 'bot-1', 'other-chat'), { policy: 'new-child', source: 'bot' })
  assert.deepEqual(resolveKeepOpen(cfg, 'bot-1', 'chat-1'), { value: true, source: 'chat' })
  assert.deepEqual(resolveSetup(cfg, 'bot-1', 'chat-1'), { policy: 'skip', source: 'chat' })

  // resetAllOverrides clears global/bot/chat overrides while preserving chat.default and chat dispatch policies
  cfg = applyConfigAction(cfg, { type: 'resetAllOverrides' }, '2026-12-09')
  assert.equal(cfg.override, null)
  assert.equal(cfg.bots['bot-1'].override, undefined)
  assert.equal(cfg.bots['bot-1'].chats!['chat-1'].override, undefined)
  assert.equal(cfg.bots['bot-1'].chats!['chat-1'].default?.model, 'chat-def-model')
  assert.equal(cfg.bots['bot-1'].chats!['chat-1'].worktree, 'new-top-level')
})

test('MCP and CLI chat awareness, ORCA_AGENT_SESSION_ID auto-detection, and chatContextMissing guardrail', async () => {
  await withIsolatedEnv(async ({ orcaHome, configPath }) => {
    const botDir = join(orcaHome, 'bots', 'bot-1')
    mkdirSync(botDir, { recursive: true })
    writeFileSync(join(botDir, 'bot.json'), JSON.stringify({ id: 'uuid-bot1', name: 'Ops Bot', agent: 'antigravity' }))

    const host = mockHost()
    const worker = await mountWorker(main, { host })
    await worker.request('state.get')
    await worker.deactivate()

    const syncedMcp = join(orcaHome, 'worker-model', 'mcp.mjs')

    // 1. Seed a chat-specific default & dispatch policy via MCP set_worker_model with chat: "current"
    const seedWithEnv = execFileSync('node', [syncedMcp, '--mcp'], {
      input: `${[
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'set_worker_model',
            arguments: {
              bot: 'bot-1',
              chat: 'current',
              agent: 'codex',
              model: 'gpt-6.2-sol',
              effort: 'high',
              scope: 'default',
              worktree: 'new-top-level',
              keepOpen: true
            }
          }
        },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'resolve_worker_model', arguments: { bot: 'bot-1' } }
        }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n')}\n`,
      encoding: 'utf8',
      env: { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    })
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { result?: { isError?: boolean; content?: Array<{ text: string }> } })

    const setRes = JSON.parse(seedWithEnv[1].result?.content?.[0]?.text ?? '{}') as {
      ok: boolean
      chatId: string
      chatSource: string
      source: string
    }
    assert.equal(setRes.ok, true)
    assert.equal(setRes.chatId, 'chat-alpha')
    assert.equal(setRes.chatSource, 'env')
    assert.equal(setRes.source, 'chat.default')

    const resolveEnvRes = JSON.parse(seedWithEnv[2].result?.content?.[0]?.text ?? '{}') as {
      chatId: string
      chatSource: string
      chatContextMissing: boolean
      source: string
      startFlags: string
      worktreeSource: string
      keepOpenSource: string
    }
    assert.equal(resolveEnvRes.chatId, 'chat-alpha')
    assert.equal(resolveEnvRes.chatSource, 'env')
    assert.equal(resolveEnvRes.chatContextMissing, false)
    assert.equal(resolveEnvRes.source, 'chat.default')
    assert.equal(resolveEnvRes.worktreeSource, 'chat')
    assert.equal(resolveEnvRes.keepOpenSource, 'chat')
    assert.equal(resolveEnvRes.startFlags, '--agent codex --model gpt-6.2-sol --effort high --worktree new-top-level --keep-open')

    // 2. Without ORCA_AGENT_SESSION_ID (Codex/shared MCP) and without explicit chat -> MUST warn chatContextMissing: true and nullify flags
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    delete cleanEnv.ORCA_AGENT_SESSION_ID

    const noEnvMcp = execFileSync('node', [syncedMcp, '--mcp'], {
      input: `${[
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'bot-1' } } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'bot-1', chat: 'chat-alpha' } } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'set_worker_model', arguments: { bot: 'bot-1', chat: 'current', agent: 'claude' } } }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n')}\n`,
      encoding: 'utf8',
      env: cleanEnv
    })
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { result?: { isError?: boolean; content?: Array<{ text: string }> } })

    const missingResp = noEnvMcp[1].result
    const missingJson = JSON.parse(missingResp?.content?.[0]?.text ?? '{}') as {
      chatId: string | null
      chatSource: string
      chatContextMissing: boolean
      requiresChat: boolean
      flags: string | null
      startFlags: string | null
      reuseFlags: string | null
      dispatchFlags: string | null
      chatlessFlags: string
      chatlessStartFlags: string
      chatlessReuseFlags: string
      warning: string | null
      recommendedCli: string
    }
    assert.equal(missingJson.chatId, null)
    assert.equal(missingJson.chatSource, 'none')
    assert.equal(missingJson.chatContextMissing, true)
    assert.equal(missingJson.requiresChat, true)
    assert.equal(missingJson.flags, null)
    assert.equal(missingJson.startFlags, null)
    assert.equal(missingJson.reuseFlags, null)
    assert.equal(missingJson.dispatchFlags, null)
    assert.ok(missingJson.chatlessStartFlags.includes('--agent '))
    assert.ok(missingJson.chatlessReuseFlags.includes('--agent '))
    assert.ok(missingJson.recommendedCli.includes('worker-model flags --bot bot-1 --with-dispatch'))
    assert.ok(missingJson.warning?.includes('$(worker-model flags --bot bot-1 --with-dispatch)'))
    assert.ok(missingJson.warning?.includes('ORCA_AGENT_SESSION_ID'))
    assert.equal(missingJson.warning?.includes('"$ORCA_AGENT_SESSION_ID"'), false)
    assert.ok((missingResp?.content?.length ?? 0) >= 2 && missingResp?.content?.[1]?.text.includes('ORCA_AGENT_SESSION_ID'))

    // Passing explicit chat arg works even without env
    const argJson = JSON.parse(noEnvMcp[2].result?.content?.[0]?.text ?? '{}') as {
      chatId: string
      chatSource: string
      chatContextMissing: boolean
      source: string
    }
    assert.equal(argJson.chatId, 'chat-alpha')
    assert.equal(argJson.chatSource, 'arg')
    assert.equal(argJson.chatContextMissing, false)
    assert.equal(argJson.source, 'chat.default')

    // set_worker_model with chat: "current" without ORCA_AGENT_SESSION_ID must error cleanly, never fall back to bot/global
    assert.equal(noEnvMcp[3].result?.isError, true)
    assert.ok(noEnvMcp[3].result?.content?.[0]?.text.includes('ORCA_AGENT_SESSION_ID'))

    // 3. CLI flags reads ORCA_AGENT_SESSION_ID automatically and --chat overrides it
    const cliEnvFlags = execFileSync('node', [syncedMcp, 'flags', '--bot', 'bot-1', '--with-dispatch'], {
      encoding: 'utf8',
      env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    }).trim()
    assert.equal(cliEnvFlags, '--agent codex --model gpt-6.2-sol --effort high --worktree new-top-level --keep-open')

    // CLI write without --chat does NOT accidentally write to ORCA_AGENT_SESSION_ID chat
    execFileSync('node', [syncedMcp, 'use', 'claude', 'claude-sonnet-4-5', 'high', '--bot', 'bot-1', '--today'], {
      encoding: 'utf8',
      env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    })
    const afterBotUse = JSON.parse(readFileSync(configPath, 'utf8')) as {
      bots: Record<string, { override?: { model?: string }; chats?: Record<string, { override?: unknown }> }>
    }
    assert.equal(afterBotUse.bots['bot-1'].override?.model, 'claude-sonnet-4-5')
    assert.equal(afterBotUse.bots['bot-1'].chats?.['chat-alpha']?.override, undefined)

    // CLI write with --current-chat targets ORCA_AGENT_SESSION_ID chat
    execFileSync('node', [syncedMcp, 'use', 'antigravity', 'gemini-4-neon', 'high', '--bot', 'bot-1', '--current-chat', '--today'], {
      encoding: 'utf8',
      env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    })
    const cliChatOverride = execFileSync('node', [syncedMcp, 'flags', '--bot', 'bot-1'], {
      encoding: 'utf8',
      env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    }).trim()
    assert.equal(cliChatOverride, '--agent antigravity --model gemini-4-neon --effort high')

    // clear_worker_model_override with chat: "current" clears chat.override -> falls back to active bot.override (level 3)
    execFileSync('node', [syncedMcp, '--mcp'], {
      input: `${[
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'clear_worker_model_override', arguments: { bot: 'bot-1', chat: 'current' } } }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n')}\n`,
      encoding: 'utf8',
      env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    })
    const afterChatClear = execFileSync('node', [syncedMcp, 'flags', '--bot', 'bot-1'], {
      encoding: 'utf8',
      env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    }).trim()
    assert.equal(afterChatClear, '--agent claude --model claude-sonnet-4-5 --effort high')

    // Clearing bot.override then restores chat.default (level 5)
    execFileSync('node', [syncedMcp, '--mcp'], {
      input: `${[
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'clear_worker_model_override', arguments: { bot: 'bot-1' } } }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n')}\n`,
      encoding: 'utf8',
      env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    })
    const afterBotClear = execFileSync('node', [syncedMcp, 'flags', '--bot', 'bot-1'], {
      encoding: 'utf8',
      env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-alpha' }
    }).trim()
    assert.equal(afterBotClear, '--agent codex --model gpt-6.2-sol --effort high')

    // CLI rejects --current-chat without env and rejects empty/unsafe --chat
    assert.throws(() =>
      execFileSync('node', [syncedMcp, 'use', 'claude', 'claude-sonnet-4-5', '--bot', 'bot-1', '--current-chat'], {
        encoding: 'utf8',
        env: cleanEnv,
        stdio: 'pipe'
      })
    )
    assert.throws(() =>
      execFileSync('node', [syncedMcp, 'flags', '--bot', 'bot-1', '--chat', '__proto__'], {
        encoding: 'utf8',
        env: cleanEnv,
        stdio: 'pipe'
      })
    )
  })
})

test('discoverBotChats strips large payloads, uses botUuid, caches for 30s, and syncs titles without deleting closed chats', async () => {
  const trimmed = parseBotChatsPayload([
    {
      id: 'chat-open',
      title: 'Open Thread',
      home: true,
      lastActivityAt: 1700000000,
      lastAsked: 'very long prompt text',
      lastSaid: 'very long assistant reply',
      closed: false
    },
    {
      id: 'chat-closed',
      title: 'Closed Thread',
      closed: true
    }
  ])
  assert.deepEqual(trimmed, [{ id: 'chat-open', title: 'Open Thread', home: true, lastActivityAt: 1700000000 }])
  assert.equal('lastAsked' in trimmed[0], false)
  assert.equal('lastSaid' in trimmed[0], false)

  await withIsolatedEnv(async ({ home, orcaHome, configPath }) => {
    const botDir = join(orcaHome, 'bots', 'bot-dup')
    mkdirSync(botDir, { recursive: true })
    writeFileSync(join(botDir, 'bot.json'), JSON.stringify({ id: 'uuid-real-123', name: 'Duplicate Name', agent: 'claude' }))

    const logFile = join(home, 'orca-calls.log')
    const mockOrca = join(home, 'mock-orca.mjs')
    writeFileSync(
      mockOrca,
      [
        '#!/usr/bin/env node',
        "import { appendFileSync } from 'node:fs'",
        `appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(2)) + '\\n')`,
        "const args = process.argv.slice(2)",
        "if (args[0] === 'bot' && args[1] === 'list') {",
        "  process.stdout.write(JSON.stringify({ ok: true, result: { bots: [{ id: 'uuid-real-123', name: 'Duplicate Name', agent: 'claude', paused: false, chats: { count: 1 } }] } }))",
        "} else if (args[0] === 'agent' && args[1] === 'installed') {",
        "  process.stdout.write(JSON.stringify({ ok: true, result: { agents: [] } }))",
        "} else if (args[0] === 'bot' && args[1] === 'chats') {",
        "  process.stdout.write(JSON.stringify({ ok: true, result: { chats: [{ id: 'chat-1', title: 'Renamed Chat', home: true, lastActivityAt: 1234, lastAsked: 'x', lastSaid: 'y', closed: false }] } }))",
        '} else { process.stdout.write(JSON.stringify({ ok: true, result: {} })) }'
      ].join('\n'),
      'utf8'
    )
    chmodSync(mockOrca, 0o755)

    const savedCli = process.env.ORCA_CLI_COMMAND
    process.env.ORCA_CLI_COMMAND = mockOrca
    try {
      const direct = await discoverBotChats('uuid-real-123')
      assert.equal(direct.error, null)
      assert.equal(direct.chats.length, 1)

      const host = mockHost()
      const worker = await mountWorker(main, { host })
      try {
        // Seed two chat rules: chat-1 (stale title) and chat-archived (closed/not in active list)
        await worker.request('config.apply', {
          type: 'setChatDefault',
          botKey: 'bot-dup',
          chatId: 'chat-1',
          title: 'Old Title',
          spec: { agent: 'codex', model: 'gpt-6.2-sol' }
        })
        const snapSeeded = await worker.request('config.apply', {
          type: 'setChatDefault',
          botKey: 'bot-dup',
          chatId: 'chat-archived',
          title: 'Archived Chat',
          spec: { agent: 'claude', model: 'claude-sonnet-4-5' }
        })
        assert.equal(snapSeeded.chatRuleCount, 2)
        assert.equal(snapSeeded.bots[0].chatRuleCount, 2)

        // First bot.chats RPC calls `orca bot chats --bot uuid-real-123 --json` and syncs title
        const chatsRes1 = await worker.request('bot.chats', { botKey: 'bot-dup' })
        assert.equal(chatsRes1.supported, true)
        assert.equal(chatsRes1.botUuid, 'uuid-real-123')
        assert.equal(chatsRes1.chats[0].title, 'Renamed Chat')

        // Second call within TTL hits memory cache without spawning CLI again
        const callsBefore = readFileSync(logFile, 'utf8').trim().split('\n').filter((l) => l.includes('"chats"')).length
        await worker.request('bot.chats', { botKey: 'bot-dup' })
        const callsAfterCache = readFileSync(logFile, 'utf8').trim().split('\n').filter((l) => l.includes('"chats"')).length
        assert.equal(callsAfterCache, callsBefore)

        // force: true bypasses cache
        await worker.request('bot.chats', { botKey: 'bot-dup', force: true })
        const callsAfterForce = readFileSync(logFile, 'utf8').trim().split('\n').filter((l) => l.includes('"chats"')).length
        assert.equal(callsAfterForce, callsBefore + 1)

        // Verify CLI received botUuid (uuid-real-123), NOT botKey or duplicate name
        const chatCalls = readFileSync(logFile, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as string[])
          .filter((a) => a[0] === 'bot' && a[1] === 'chats')
        assert.ok(chatCalls.every((a) => a.includes('uuid-real-123') && !a.includes('bot-dup') && !a.includes('Duplicate Name')))

        // Verify chat-1 title was silently synced and chat-archived was NOT deleted
        const savedCfg = JSON.parse(readFileSync(configPath, 'utf8')) as {
          bots: Record<string, { chats?: Record<string, { title?: string }> }>
        }
        assert.equal(savedCfg.bots['bot-dup'].chats?.['chat-1']?.title, 'Renamed Chat')
        assert.equal(savedCfg.bots['bot-dup'].chats?.['chat-archived']?.title, 'Archived Chat')
      } finally {
        await worker.deactivate()
      }
    } finally {
      if (savedCli === undefined) delete process.env.ORCA_CLI_COMMAND
      else process.env.ORCA_CLI_COMMAND = savedCli
    }
  })
})

test('MCP & CLI 拒绝显式 chat 缺 Bot、空 chat 写入、$VAR 字面量及冲突/未知参数', async () => {
  assert.throws(() => assertSafeChatId('$ORCA_AGENT_SESSION_ID'), /无效的聊天 ID/)
  assert.throws(() => assertSafeChatId('${CHAT_ID}'), /无效的聊天 ID/)

  await withIsolatedEnv(async ({ home, orcaHome, configPath }) => {
    mkdirSync(join(orcaHome, 'bots', 'bot-1'), { recursive: true })
    writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        default: { agent: 'codex', model: 'gpt-6.2-sol' },
        bots: {
          'bot-1': { name: 'Bot One', default: { agent: 'claude', model: 'claude-sonnet-4-5' } },
          'bot prod': {
            name: 'Bot Prod',
            chats: { 'chat-prod': { default: { agent: 'codex', model: 'gpt-6.2-sol' } } }
          }
        }
      }),
      'utf8'
    )
    const syncedMcp = join(orcaHome, 'worker-model', 'mcp.mjs')
    mkdirSync(dirname(syncedMcp), { recursive: true })
    writeFileSync(syncedMcp, readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'mcp.mjs'), 'utf8'), 'utf8')

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env, ORCA_HOME: orcaHome, ORCA_WORKER_MODEL_CONFIG: configPath }
    delete cleanEnv.ORCA_AGENT_SESSION_ID

    const mcpResps = execFileSync('node', [syncedMcp, '--mcp'], {
      cwd: home,
      input: `${[
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { chat: 'chat-x' } } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'unknown-bot', chat: 'chat-x' } } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_worker_model_status', arguments: { chat: 'chat-x' } } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'set_worker_model', arguments: { bot: 'bot-1', chat: '', agent: 'codex' } } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'set_worker_model', arguments: { bot: 'bot-1', chat: '   ', agent: 'codex' } } },
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'clear_worker_model_override', arguments: { bot: 'bot-1', chat: '' } } },
        { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'bot-1', chat: '$ORCA_AGENT_SESSION_ID' } } },
        { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'set_worker_model', arguments: { bot: 'bot-1', model: 'gpt-6.2-sol', worktree: 'auto' } } },
        { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'clear_worker_model_override', arguments: { all: true, bot: 'bot-1' } } },
        { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'resolve_worker_model', arguments: { bot: 'bot prod' } } }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n')}\n`,
      encoding: 'utf8',
      env: cleanEnv
    })
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { id: number; result?: { isError?: boolean; content?: Array<{ text: string }> } })

    for (const id of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const resp = mcpResps.find((r) => r.id === id)
      assert.equal(resp?.result?.isError, true, `expected MCP call id=${id} to return isError: true`)
    }
    const shellQuoteResp = JSON.parse(mcpResps.find((r) => r.id === 11)?.result?.content?.[0]?.text ?? '{}') as {
      recommendedCli: string
    }
    assert.equal(shellQuoteResp.recommendedCli, "$(worker-model flags --bot 'bot prod' --with-dispatch)")

    // Ensure disk config remained completely untouched by failed write calls
    const persisted = JSON.parse(readFileSync(configPath, 'utf8')) as {
      bots: Record<string, { default?: { agent: string } }>
    }
    assert.equal(persisted.bots['bot-1'].default?.agent, 'claude')

    // CLI error cases must exit non-zero
    for (const cliArgs of [
      ['flags', '--chat', 'chat-x'],
      ['flags', '--current-chat'],
      ['flags', '--bot', 'unknown-bot', '--chat', 'chat-x'],
      ['flags', '--bot', 'bot-1', '--chat', 'c1', '--current-chat'],
      ['flags', '--bot', 'bot-1', '--unknown-flag'],
      ['show', '--bot', 'bot-1', '--chat', '$ORCA_AGENT_SESSION_ID'],
      ['reset', '--all', '--bot', 'bot-1']
    ]) {
      assert.throws(
        () =>
          execFileSync('node', [syncedMcp, ...cliArgs], {
            cwd: home,
            encoding: 'utf8',
            env: { ...cleanEnv, ORCA_AGENT_SESSION_ID: 'chat-env' },
            stdio: ['ignore', 'pipe', 'pipe']
          }),
        (err) => err instanceof Error
      )
    }
  })
})

test('TS config.ts 与 MJS mcp.mjs 的 normalizeConfig 和 resolveEffective 结果完全一致', async () => {
  await withIsolatedEnv(async ({ configPath }) => {
    const pastDate = '2020-01-01'
    const futureDate = '2099-01-01'
    const today = '2026-06-01'
    const dirtyConfig = {
      version: 99,
      updatedAt: '2026-01-01T00:00:00.000Z',
      default: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
      fallback: { agent: 'claude', model: 'claude-sonnet-4-5' },
      override: { agent: 'claude', model: 'expired-global', expires: pastDate },
      worktree: 'invalid-policy',
      keepOpen: 'yes',
      setup: 'bogus',
      presets: {
        __proto__: { label: 'Evil', agent: 'codex' },
        'bad preset': { label: 'Bad', agent: 'codex' },
        valid: { label: '  Fast  ', agent: 'antigravity', model: 'gemini-3-flash', effort: 'low' },
        emptyAgent: { label: 'NoAgent', agent: '' }
      },
      bots: {
        emptyBot: {
          name: 'Should Drop',
          override: { agent: 'codex', model: 'expired-bot', expires: pastDate },
          chats: {
            titleOnly: { title: 'Only Title', updatedAt: '2026-01-01T00:00:00.000Z' }
          }
        },
        '$UNSAFE_BOT': { default: { agent: 'codex' } },
        'bot-valid': {
          name: 'Valid Bot',
          default: { agent: 'claude', model: 'claude-sonnet-4-5' },
          worktree: 'auto',
          keepOpen: true,
          chats: {
            '$ORCA_AGENT_SESSION_ID': { default: { agent: 'codex' } },
            titleOnlyChat: { title: 'Stale', updatedAt: '2026-01-01T00:00:00.000Z' },
            'chat-expired': {
              title: 'Expired Chat',
              override: { agent: 'codex', model: 'expired-chat', expires: pastDate }
            },
            'chat-active': {
              title: 'Active Chat',
              override: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high', expires: futureDate, note: '  test  ' },
              default: { agent: 'codex', model: 'gpt-6.2-sol' },
              fallback: { agent: 'claude', model: 'claude-opus-4-6' },
              worktree: 'new-top-level',
              keepOpen: false,
              setup: 'skip'
            }
          }
        }
      }
    }

    writeFileSync(configPath, JSON.stringify(dirtyConfig), 'utf8')
    const tsNorm = normalizeConfig(dirtyConfig)

    const savedNoAuto = process.env.ORCA_WORKER_MODEL_MCP_NO_AUTOSTART
    process.env.ORCA_WORKER_MODEL_MCP_NO_AUTOSTART = '1'
    try {
      // @ts-ignore - runtime ESM module without .d.ts
      const mcpMod = (await import('./mcp.mjs')) as {
        loadConfig: () => unknown
        resolveEffective: (cfg: unknown, botId?: string | null, fallback?: boolean, today?: string, chatId?: string | null) => { spec: unknown; source: string }
      }
      const mjsNorm = mcpMod.loadConfig()
      assert.deepEqual(mjsNorm, tsNorm)

      for (const scope of [
        { botId: undefined, chatId: undefined },
        { botId: 'bot-valid', chatId: undefined },
        { botId: 'bot-valid', chatId: 'chat-expired' },
        { botId: 'bot-valid', chatId: 'chat-active' }
      ]) {
        const tsRes = resolveEffective(tsNorm, { botKey: scope.botId, chatId: scope.chatId, today })
        const mjsRes = mcpMod.resolveEffective(mjsNorm, scope.botId, false, today, scope.chatId)
        assert.deepEqual(mjsRes.spec, tsRes.spec)
        assert.equal(mjsRes.source, tsRes.source)

        const tsFb = resolveFallback(tsNorm, scope.botId, scope.chatId)
        const mjsFb = mcpMod.resolveEffective(mjsNorm, scope.botId, true, today, scope.chatId)
        assert.deepEqual(mjsFb.spec, tsFb.spec)
        assert.equal(mjsFb.source, `${tsFb.source}.fallback`)
      }
    } finally {
      if (savedNoAuto === undefined) delete process.env.ORCA_WORKER_MODEL_MCP_NO_AUTOSTART
      else process.env.ORCA_WORKER_MODEL_MCP_NO_AUTOSTART = savedNoAuto
    }
  })
})

test('含 chatFallback 快照的面板渲染不崩溃，仅在线不安全名称 Bot 自动回退 UUID', async () => {
  await withIsolatedEnv(async ({ home, orcaHome }) => {
    const mockOrca = join(home, 'mock-orca-safe-key.mjs')
    writeFileSync(
      mockOrca,
      [
        '#!/usr/bin/env node',
        "const args = process.argv.slice(2)",
        "if (args[0] === 'bot' && args[1] === 'list') {",
        "  process.stdout.write(JSON.stringify({ ok: true, result: { bots: [{ id: 'uuid-online-safe', name: 'Online / Unsafe Name', agent: 'codex', paused: false, chats: { count: 1 } }] } }))",
        "} else if (args[0] === 'agent' && args[1] === 'installed') {",
        "  process.stdout.write(JSON.stringify({ ok: true, result: { agents: [] } }))",
        '} else { process.stdout.write(JSON.stringify({ ok: true, result: {} })) }'
      ].join('\n'),
      'utf8'
    )
    chmodSync(mockOrca, 0o755)

    const savedCli = process.env.ORCA_CLI_COMMAND
    const savedOffline = process.env.ORCA_WORKER_MODEL_OFFLINE
    process.env.ORCA_CLI_COMMAND = mockOrca
    process.env.ORCA_WORKER_MODEL_OFFLINE = '0'
    try {
      const discovered = await discoverBots()
      assert.equal(discovered.bots.length, 1)
      assert.equal(discovered.bots[0].key, 'uuid-online-safe')
    } finally {
      if (savedOffline === undefined) delete process.env.ORCA_WORKER_MODEL_OFFLINE
      else process.env.ORCA_WORKER_MODEL_OFFLINE = savedOffline
      if (savedCli === undefined) delete process.env.ORCA_CLI_COMMAND
      else process.env.ORCA_CLI_COMMAND = savedCli
    }

    {
      const botDir = join(orcaHome, 'bots', 'bot-render')
      mkdirSync(botDir, { recursive: true })
      writeFileSync(join(botDir, 'bot.json'), JSON.stringify({ id: 'uuid-render-1', name: 'Render Bot', agent: 'codex' }))

      const host = mockHost()
      const worker = await mountWorker(main, { host })
      try {
        await worker.request('config.apply', {
          type: 'setChatDefault',
          botKey: 'bot-render',
          chatId: 'chat-ui-1',
          title: 'UI Test Chat',
          spec: { agent: 'codex', model: 'gpt-6.2-sol' }
        })
        const snap = await worker.request('config.apply', {
          type: 'setChatFallback',
          botKey: 'bot-render',
          chatId: 'chat-ui-1',
          spec: { agent: 'claude', model: 'claude-opus-4-6' }
        })
        assert.equal(snap.chatRuleCount, 1)

        const html = renderPanelHtml(snap, {
          editingBot: 'bot-render',
          editingChat: { botKey: 'bot-render', chatId: 'chat-ui-1' }
        })
        assert.ok(html.includes('UI Test Chat'))
        assert.ok(html.includes('FB: claude-opus-4-6'))
      } finally {
        await worker.deactivate()
      }
    }
  })
})
