import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { applyConfigAction, buildInitialConfig, DEFAULT_CONFIG, formatFlags, resolveEffectiveForBot } from './config.ts'
import { extractStderrSummary, resolveAgyBin, resolveOrcaBin } from './cli-exec.ts'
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
  findQuotaPool,
  poolHeadline,
  poolRemainingPercent
} from './protocol.ts'
import { isCodexRateLimitFetching, parseAgyUsage, parseCodexRateLimits, parseManagedAccounts, parseRelayUsage } from './quota.ts'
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

test('v4 lossless upgrade from v3 SOUL.md and Skill, plus MCP resolve_worker_model fallback behavior', async () => {
  await withIsolatedEnv(async ({ home, orcaHome, configPath }) => {
    assert.equal(MANAGED_VERSION, 4)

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

    // v3 Skill files (zh and en) should be detected as outdated and upgraded to v4
    const agentsSkillDir = join(home, '.agents', 'skills', 'worker-model')
    const claudeSkillDir = join(home, '.claude', 'skills', 'worker-model')
    mkdirSync(agentsSkillDir, { recursive: true })
    mkdirSync(claudeSkillDir, { recursive: true })
    writeFileSync(join(agentsSkillDir, 'SKILL.md'), '<!-- orca-worker-model-skill:v3:zh -->\n# Old ZH Skill\n', 'utf8')
    writeFileSync(join(claudeSkillDir, 'SKILL.md'), '<!-- orca-worker-model-skill:v3:en -->\n# Old EN Skill\n', 'utf8')

    assert.equal(inspectBotSoulFile('bot-6'), 'outdated')
    assert.equal(inspectSkillTargets('zh').find((s) => s.id === 'agents')?.state, 'outdated')
    assert.equal(inspectSkillTargets('en').find((s) => s.id === 'claude')?.state, 'outdated')

    const host = mockHost()
    const worker = await mountWorker(main, { host })
    try {
      await worker.request('locale.configure', { pref: 'zh' })
      const afterSync = await worker.request('integration.syncAll', { includeUnwiredBots: false })
      assert.equal(afterSync.bots[0].soulStatus, 'managed')
      assert.equal(afterSync.integration.skills.find((s) => s.id === 'agents')?.state, 'current')

      const updatedSoul = readFileSync(join(botDir, 'SOUL.md'), 'utf8')
      const expectedV4Zh = buildBotSoulBlock('bot-6', 'zh')
      assert.equal(updatedSoul, `${prefix}${expectedV4Zh}${suffix}`)
      assert.ok(expectedV4Zh.startsWith('<!-- orca-worker-model:start v4 zh -->'))
      assert.ok(expectedV4Zh.includes('startFlags'))
      assert.ok(expectedV4Zh.includes('reuseFlags'))
      assert.ok(expectedV4Zh.includes('--with-dispatch'))
      assert.ok(expectedV4Zh.includes('503'))
      assert.ok(expectedV4Zh.includes('配额耗尽'))
      assert.equal(expectedV4Zh.includes('worktreeFlag'), false)
      assert.equal(expectedV4Zh.includes('worker-model worktree'), false)

      const v4EnBlock = buildBotSoulBlock('bot-6', 'en')
      assert.ok(v4EnBlock.startsWith('<!-- orca-worker-model:start v4 en -->'))
      assert.ok(v4EnBlock.includes('503'))
      assert.ok(v4EnBlock.includes('quota exhaustion'))
      assert.equal(v4EnBlock.includes('worktreeFlag'), false)

      const zhSkill = readFileSync(join(agentsSkillDir, 'SKILL.md'), 'utf8')
      assert.ok(zhSkill.includes('<!-- orca-worker-model-skill:v4:zh -->'))
      assert.ok(zhSkill.includes('--with-dispatch --fallback'))
      assert.ok(zhSkill.includes('503'))

      installSkill('claude', 'en')
      const enSkill = readFileSync(join(claudeSkillDir, 'SKILL.md'), 'utf8')
      assert.ok(enSkill.includes('<!-- orca-worker-model-skill:v4:en -->'))
      assert.ok(enSkill.includes('--with-dispatch --fallback'))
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
