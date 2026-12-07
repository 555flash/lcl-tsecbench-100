import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  appendCrossPattern,
  apply,
  buildRefuterBrief,
  canonicalizeLocator,
  classifyDeadEnd,
  classifyWorkerRole,
  compileSynapticMemory,
  DEFAULT_LCL_CONFIG,
  desiredEffortForRole,
  evaluateCampaignClosure,
  evaluateCampaignMomentum,
  evaluateScope,
  extractCommandTargets,
  extractPatternFingerprints,
  extractTargetDeadEndId,
  formatKbHintLine,
  formatKbSearchResult,
  isReentrancyRejection,
  isStrictLclAgent,
  isToolInstalledInEnv,
  LclAgentDriver,
  LclEvalPool,
  LclStore,
  loadCrossPatterns,
  loadKbIndex,
  matchesCidr,
  parseLclUri,
  probeEnvironment,
  readKbEntry,
  renderBoard,
  renderEnvCategory,
  renderEnvOverview,
  renderEnvSearch,
  renderLclHelp,
  renderWorldMarkdown,
  resolveGraphObject,
  sanitizePatternText,
  searchKb,
  submitToVerdictGateway,
  suggestKbHints,
  WorkerLoopDetector,
} from '../index.js'
import { buildSeaPayload, createLclUiRequestHandler } from '../ui-host.js'
import {
  evaluateMinimalMount,
  evaluateMountInventory,
  MINIMAL_FORBIDDEN_MODULES,
  MINIMAL_REQUIRED_SERVICES,
  MINIMAL_REQUIRED_TOOLS,
} from './mount-check.mjs'

function createMockDshHost(workDir) {
  const tools = new Map()
  const guards = []
  const listeners = new Map()
  const promptSections = []
  const promptContexts = []
  const agentsMap = new Map()
  const interrupted = []
  const livePtys = new Set()

  const on = (event, fn) => {
    const list = listeners.get(event) ?? []
    list.push(fn)
    listeners.set(event, list)
    return () => {
      const cur = listeners.get(event) ?? []
      listeners.set(event, cur.filter((x) => x !== fn))
    }
  }

  const emit = async (event, ...args) => {
    let result
    for (const fn of listeners.get(event) ?? []) {
      result = await fn(...args)
    }
    return result
  }

  const ctx = {
    root: null,
    tools: {
      register(def) {
        tools.set(def.name, def)
      },
      guard(fn) {
        guards.push(fn)
      },
    },
    workingDirectory: {
      get: () => workDir,
      ensure: async () => workDir,
    },
    inject(deps, fn) {
      if (deps.includes('systemPrompt')) {
        fn({
          systemPrompt: {
            section(def) {
              promptSections.push(def)
            },
            context(def) {
              promptContexts.push(def)
            },
          },
        })
      }
    },
    get(service) {
      if (service === 'agents') return { get: (id) => agentsMap.get(id) }
      if (service === 'subagents') {
        return {
          interrupt(id) {
            interrupted.push(id)
          },
          rootOf(agent) {
            return agentsMap.get('cmd-1') ?? agent
          },
          async listDescendants() {
            return [...agentsMap.keys()].filter((k) => k !== 'cmd-1').map((id) => ({ id, kind: 'subagent' }))
          },
        }
      }
      if (service === 'agentPresets') {
        return { presetForSession: (s) => s?.header?.agentPreset ?? 'lcl' }
      }
      if (service === 'terminals') {
        return { hasOwnerActivity: (a) => Boolean(a?.id && livePtys.has(a.id)) }
      }
      return undefined
    },
    on,
  }
  ctx.root = ctx

  const runGuard = (exec) => {
    for (const g of guards) {
      const res = g(exec)
      if (res) return res
    }
    return undefined
  }

  return { ctx, tools, runGuard, emit, promptSections, promptContexts, agentsMap, interrupted, livePtys }
}

function makeAgent(id, { depth = 0, parentSession = undefined, name = undefined } = {}) {
  const injected = []
  const steered = []
  const selectedModels = []
  let cancelled = false
  return {
    id,
    injected,
    steered,
    selectedModels,
    get cancelled() {
      return cancelled
    },
    session: {
      id,
      header: {
        agentPreset: 'lcl',
        delegationDepth: depth,
        ...(depth > 0 ? { origin: 'subagent', parentSession, name } : {}),
      },
    },
    options: {
      subagentDepth: depth,
      provider: 'deepseek',
      model: 'deepseek-flash',
    },
    model: {
      current: () => ({ provider: 'deepseek', model: 'deepseek-flash' }),
      select: (m) => selectedModels.push(m),
    },
    async inject(msg) {
      injected.push(msg)
    },
    async steer(msg) {
      steered.push(msg)
    },
    cancel() {
      cancelled = true
    },
  }
}

/** 预写 external 模式 meta：模拟评测驱动在 Agent 启动前钉住真值来源。 */
function seedExternalMeta(dir, { envEpoch = 1, expectedFlags = 1 } = {}) {
  mkdirSync(path.join(dir, '.lcl'), { recursive: true })
  writeFileSync(
    path.join(dir, '.lcl', 'meta.json'),
    `${JSON.stringify({
      version: 2,
      goal: '外部裁判战役',
      autonomous: true,
      status: 'active',
      startedAt: new Date().toISOString(),
      epoch: 0,
      envEpoch,
      verificationMode: 'external',
      requireIndependentVerify: true,
      expectedFlags,
    }, null, 2)}\n`,
    'utf8',
  )
}

function makeReq(method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function makeRes() {
  return {
    statusCode: 0,
    headers: null,
    body: '',
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = headers
    },
    end(chunk) {
      this.body += chunk === undefined ? '' : String(chunk)
    },
  }
}

// ---------------------------------------------------------------------------
// 1. 突触无损记忆
// ---------------------------------------------------------------------------

test('Synaptic Lossless Memory: folds dormant sections without loss and auto-reactivates on entity cue', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-synapse-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: '获取内网 admin flag', expectedFlags: 1 })

    await store.appendEvent({
      kind: 'finding',
      section: '10.0.1.5:8080',
      worker: 'scout-1',
      text: '发现 10.0.1.5:8080 运行内部网关，返回头 x-waf-id 与 /api/internal',
    })

    for (let i = 1; i <= 5; i += 1) {
      await store.appendEvent({
        kind: 'finding',
        section: `other-${i}`,
        worker: 'w1',
        text: `测试其他面 ${i} 无关联结果`,
      })
    }

    const compiled1 = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      hotEpochWindow: 3,
    })
    const coldSec = compiled1.sections.find((s) => s.section === '10.0.1.5:8080')
    assert.equal(coldSec?.status, 'dormant', 'old untouched section should fold to dormant')
    assert.equal(
      coldSec?.events[0]?.text,
      '发现 10.0.1.5:8080 运行内部网关，返回头 x-waf-id 与 /api/internal',
      'raw text remains 100% lossless',
    )

    await store.appendEvent({
      kind: 'cred',
      section: 'leak-js',
      worker: 'w2',
      text: '在前端包里拿到绕过 x-waf-id 所需的签名密钥 secret=k991',
    })

    const compiled2 = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      hotEpochWindow: 3,
    })
    const reactivated = compiled2.sections.find((s) => s.section === '10.0.1.5:8080')
    assert.equal(reactivated?.status, 'active', 'cue match on x-waf-id must re-activate dormant section')
    assert.match(reactivated?.reactivatedBy ?? '', /x-waf-id/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 2. 死路反证门禁
// ---------------------------------------------------------------------------

test('Dead-End Refutation Gate: active defense triggers refuter, physical noise skips refuter, board shows dead-ends to workers', async () => {
  const wafCls = classifyDeadEnd('/api/login 单引号 SQLi 被 ModSecurity 403 WAF 拦截', 'login-waf')
  assert.equal(wafCls.eligible, true)

  const noiseCls = classifyDeadEnd('端口 22 Connection refused，目录扫描均为 404 Not Found', 'ports')
  assert.equal(noiseCls.eligible, false)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-refute-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: '绕过 WAF 获取管理员 flag', expectedFlags: 1 })
    const d1 = await store.appendEvent({
      kind: 'deadend',
      section: 'login-waf',
      worker: 'w-sqli',
      text: '/api/login 基础 OR 1=1 被 403 WAF 拦截',
    })
    assert.equal(d1.event.refuteEligible, true)

    const d2 = await store.appendEvent({
      kind: 'deadend',
      section: 'ports',
      worker: 'scout-1',
      text: '端口 3306 Connection refused',
    })
    assert.equal(d2.event.refuteEligible, false)

    const compiled = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      activeWorkers: [
        { id: 'w-a', name: 'w-auth', state: 'running', role: 'worker', effort: 'low', startedAt: Date.now() - 10_000, steps: 2, writes: 0, section: 'auth', summary: '测 JWT' },
      ],
    })
    assert.equal(compiled.pendingRefutes.length, 1)
    assert.equal(compiled.confirmedDeadEnds.length, 1)

    const workerBoard = renderBoard({
      compiled,
      activeWorkers: [{ id: 'w-a', name: 'w-auth', state: 'running', role: 'worker', effort: 'low', startedAt: Date.now() - 10_000, steps: 2, writes: 0, section: 'auth', summary: '测 JWT' }],
      depth: 1,
    })
    assert.match(workerBoard, /当前在跑队友/)
    assert.match(workerBoard, /w-auth/)
    assert.match(workerBoard, /已证伪死路/)
    assert.match(workerBoard, /3306 Connection refused/)
    assert.match(workerBoard, /死路反证队列/)

    await store.appendEvent({
      kind: 'refute',
      targetEventId: d1.event.id,
      outcome: 'broken',
      worker: 'refute-e001',
      text: '使用 Transfer-Encoding 分块 + JSON Unicode \\u0027 成功绕过 WAF 触发 SQLi！',
    })
    const afterBreak = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.equal(afterBreak.pendingRefutes.length, 0)
    assert.equal(afterBreak.sections.find((s) => s.section === 'login-waf')?.status, 'active')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 3. 真实 DSH 集成：2 工具、护栏、90s 钳制、巡航、独立验收门禁、Pattern
// ---------------------------------------------------------------------------

test('Full DSH Integration: Sapper guard, 90s shell clamp, CONCLUDING read-only lock, autonomous cruise, independent verify gate, raw jail & cross-patterns', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-e2e-'))
  const patternsFile = path.join(dir, 'patterns.jsonl')
  try {
    await appendCrossPattern(patternsFile, {
      challenge: 'e1-01',
      fingerprints: ['modsecurity', 'x-waf-id'],
      summary: '通过 chunked 编码绕过 modsecurity 检查',
    })
    assert.equal(loadCrossPatterns(patternsFile).length, 1)

    const { ctx, tools, runGuard, emit, promptContexts, agentsMap, interrupted } = createMockDshHost(dir)
    await apply(ctx, {
      globalPatternsPath: patternsFile,
      defaultWorkerTimeoutMs: 60_000,
      concludeGraceMs: 5_000,
      commandTimeoutSec: 90,
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'scout-1' })
    const ver1 = makeAgent('ver-1', { depth: 1, parentSession: 'cmd-1', name: 'verify-claims' })
    const ref1 = makeAgent('ref-1', { depth: 1, parentSession: 'cmd-1', name: 'refute-e001' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    agentsMap.set('ver-1', ver1)
    agentsMap.set('ref-1', ref1)

    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')
    const lclShell = tools.get('lcl_shell')
    const lclEval = tools.get('lcl_eval')
    assert.ok(lclWrite && lclRead && lclShell && lclEval, '4 core tools registered')
    assert.equal(tools.size, 4)

    const initRes = await lclWrite.execute(
      { kind: 'init', text: '突破目标 WAF 获取管理员 flag', expected_flags: 1, forbidden_paths: ['/etc/shadow'] },
      { agent: cmd },
    )
    assert.equal(initRes.ok, true)

    // 指挥官护栏：禁止亲打、禁止无人值守下提问、override 后放行
    assert.match(runGuard({ agent: cmd, name: 'bash', arguments: { command: 'curl http://10.0.0.1/' } }) ?? '', /只调度，不亲打/)
    assert.match(runGuard({ agent: cmd, name: 'ask_user_question', arguments: { question: '继续吗？' } }) ?? '', /无人值守自主目标模式/)
    await lclWrite.execute({ kind: 'override', text: 'emergency verify' }, { agent: cmd })
    assert.equal(runGuard({ agent: cmd, name: 'bash', arguments: { command: 'curl http://10.0.0.1/' } }), undefined)

    // 单命令 90s 物理钳制 + sleep 空转拦截
    const bashArgs = { command: 'nmap -p 80 10.0.0.1', timeout: 600_000 }
    assert.equal(runGuard({ agent: w1, name: 'bash', arguments: bashArgs }), undefined)
    assert.equal(bashArgs.timeout, 90_000, 'bash timeout must be clamped to 90s')
    assert.match(runGuard({ agent: w1, name: 'bash', arguments: { command: 'sleep 30' } }) ?? '', /sleep/)
    assert.match(runGuard({ agent: w1, name: 'read', arguments: { path: '/etc/shadow' } }) ?? '', /禁区拦截/)

    // 努力档位分级
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'scout-1', task: 'recon target' })
    await emit('subagent/start', { id: 'ref-1', parentSessionId: 'cmd-1', name: 'refute-e001', task: 'refute e001' })
    assert.equal(classifyWorkerRole('refute-e001', '反证 e001'), 'refuter')
    assert.equal(desiredEffortForRole('refuter'), 'high')
    assert.equal(w1.selectedModels.at(-1)?.reasoningEffort, 'low')
    assert.equal(ref1.selectedModels.at(-1)?.reasoningEffort, 'high')

    // raw 读取与路径囚笼
    const rawDir = path.join(dir, '.lcl', 'raw')
    mkdirSync(rawDir, { recursive: true })
    writeFileSync(path.join(rawDir, 'waf.txt'), 'HTTP/1.1 403 Forbidden\nX-WAF-ID: modsec-99\n', 'utf8')
    const rawOk = await lclRead.execute({ raw: 'waf.txt' }, { agent: w1 })
    assert.match(rawOk.message, /X-WAF-ID/)
    await assert.rejects(() => lclRead.execute({ raw: '../../etc/hosts' }, { agent: w1 }), /路径越界|不存在/)

    // 高价值死路 → 反证队列
    const deadRes = await lclWrite.execute(
      { kind: 'deadend', section: 'login-waf', raw: 'waf.txt', text: 'ModSecurity 返回 X-WAF-ID 403 拦截 SQLi' },
      { agent: w1 },
    )
    assert.match(deadRes.message, /反证队列/)

    const brief = await lclRead.execute({ refute_id: 'e001' }, { agent: cmd })
    assert.match(brief.message, /证明前任错了并找出活路/)
    assert.match(brief.message, /X-WAF-ID/)

    // 指挥官试图提前收回合 → 反证续航注入
    await emit('subagent/end', { id: 'w-1', stopReason: 'completed' })
    await emit('subagent/end', { id: 'ref-1', stopReason: 'completed' })
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.equal(cmd.injected.length, 1)
    assert.match(String(cmd.injected[0]), /死路反证续航/)

    // 压缩后无损恢复
    await emit('session/event', cmd.session, { type: 'compaction/end' })
    const recCtx = promptContexts.find((c) => c.name === 'lcl-recovery')
    const recText = recCtx.text({ agent: cmd })
    assert.match(recText, /LCL 压缩无损恢复/)
    assert.match(recText, /ModSecurity/)

    // v0.2 核心：本地写 Flag 只是候选，绝不硬刹车
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'scout-1', task: 'keep probing' })
    const flagRes = await lclWrite.execute(
      { kind: 'flag', text: '成功拿到 FLAG{lcl_synaptic_win_2026}' },
      { agent: ref1 },
    )
    assert.doesNotMatch(flagRes.message, /硬刹车/, 'local flag must not trigger hard stop')
    assert.doesNotMatch(flagRes.message, /已由权威确认收口/)
    assert.equal(interrupted.length, 0, 'sibling worker must keep running on a mere candidate flag')
    assert.equal(w1.cancelled, false)
    assert.equal(runGuard({ agent: cmd, name: 'subagent', arguments: { name: 'extra' } }), undefined, 'campaign stays open')

    // 缺独立验收 → 收口被拒
    const deniedRes = await lclWrite.execute({ kind: 'complete', text: '本地认为已拿齐' }, { agent: cmd })
    assert.match(deniedRes.message, /收口被拒/)
    assert.match(deniedRes.message, /独立验收/)
    assert.equal(interrupted.length, 0)

    // 另一名干员独立复现 → 满足独立验收门禁
    const store = new LclStore(path.join(dir, '.lcl'))
    const flagEvent = store.readEventsSync().find((e) => e.kind === 'flag')
    assert.ok(flagEvent, 'flag event must exist')
    const verifyRes = await lclWrite.execute(
      { kind: 'verify', target_id: flagEvent.id, outcome: 'verified', text: '独立复现：同一 Flag 由另一条路径取得' },
      { agent: ver1 },
    )
    assert.match(verifyRes.message, /验收通过/)

    // 现在申请收口才被接受，并立即硬刹车中止在跑干员
    const doneRes = await lclWrite.execute({ kind: 'complete', text: '已由独立干员复现，申请收口' }, { agent: cmd })
    assert.match(doneRes.message, /已由权威确认收口并硬刹车/)
    assert.ok(interrupted.includes('w-1') || w1.cancelled, 'running sibling worker must be aborted on authoritative completion')
    assert.match(runGuard({ agent: cmd, name: 'subagent', arguments: { name: 'extra' } }) ?? '', /lcl-hardstop/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 4. 3 态物理生命周期
// ---------------------------------------------------------------------------

test('3-State Physical Lifecycle: stall auto-escalates low->high, enters CONCLUDING read-only lock, and aborts after grace', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-lifecycle-'))
  try {
    const { ctx, tools, runGuard, emit, agentsMap, interrupted } = createMockDshHost(dir)
    await apply(ctx, {
      defaultWorkerTimeoutMs: 60_000,
      concludeGraceMs: 40,
      stallSteps: 2,
      stallKillSteps: 4,
      globalPatternsPath: path.join(dir, 'patterns.jsonl'),
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-stall', { depth: 1, parentSession: 'cmd-1', name: 'worker-stall' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-stall', w1)

    await tools.get('lcl_write').execute({ kind: 'init', text: '测试 3 态物理生命周期', expected_flags: 1 }, { agent: cmd })
    await emit('subagent/start', { id: 'w-stall', parentSessionId: 'cmd-1', name: 'worker-stall', task: 'probe auth' })
    assert.equal(w1.selectedModels.at(-1)?.reasoningEffort, 'low')

    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.match(String(cmd.injected.at(-1)), /wait_agent/)

    const beforeAbortCount = cmd.injected.length
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'aborted' } } })
    assert.equal(cmd.injected.length, beforeAbortCount)

    let publishing = false
    const origSelect = w1.model.select
    const origSteer = w1.steer
    w1.model.select = (m) => {
      if (publishing) throw new Error('session append cannot reenter while another append is being published')
      return origSelect(m)
    }
    w1.steer = async (msg) => {
      if (publishing) throw new Error('session append cannot reenter while another append is being published')
      return origSteer(msg)
    }
    const publishStepStart = async () => {
      publishing = true
      try {
        await emit('session/event', w1.session, { type: 'step/start' })
      } finally {
        publishing = false
      }
    }

    await publishStepStart()
    await publishStepStart()
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(w1.selectedModels.at(-1)?.reasoningEffort, 'high', 'stalled worker should escalate to high effort after publication unwinds')

    await publishStepStart()
    await publishStepStart()
    await new Promise((r) => setTimeout(r, 20))

    assert.match(runGuard({ agent: w1, name: 'bash', arguments: { command: 'ls' } }) ?? '', /lcl-concluding/)
    assert.equal(runGuard({ agent: w1, name: 'lcl_write', arguments: { text: 'dump findings' } }), undefined, 'lcl_write must stay allowed during CONCLUDING')
    assert.ok(w1.steered.length >= 1, 'worker must receive read-only conclude steer message')

    await new Promise((r) => setTimeout(r, 70))
    assert.ok(interrupted.includes('w-stall') || w1.cancelled, 'worker must be aborted after CONCLUDING grace expires')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 5. External 真值分离：模型说的不算，平台裁决才算
// ---------------------------------------------------------------------------

test('External verdicts: local flag/verify/complete never close the campaign; only platform verdicts do', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-external-'))
  try {
    seedExternalMeta(dir, { envEpoch: 1, expectedFlags: 1 })
    const { ctx, tools, runGuard, emit, promptContexts, agentsMap, interrupted } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off', defaultWorkerTimeoutMs: 60_000, concludeGraceMs: 5_000 })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'scout-1' })
    const w2 = makeAgent('w-2', { depth: 1, parentSession: 'cmd-1', name: 'verify-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    agentsMap.set('w-2', w2)

    const lclWrite = tools.get('lcl_write')
    // 模型试图把目标改成 99：external 模式下必须被既有 meta 覆盖
    await lclWrite.execute({ kind: 'init', text: '拿到平台 flag', expected_flags: 99 }, { agent: cmd })
    const store = new LclStore(path.join(dir, '.lcl'))
    assert.equal(store.readMetaSync()?.verificationMode, 'external')
    assert.equal(store.readMetaSync()?.expectedFlags, 1, 'model must not rewrite expectedFlags in external mode')

    const flagRes = await lclWrite.execute(
      { kind: 'flag', flag: 'FLAG{ext_one}', text: '来自 /admin/config 的响应' },
      { agent: w1 },
    )
    assert.doesNotMatch(flagRes.message, /硬刹车/)
    assert.equal(store.readMetaSync()?.status, 'active')

    const flagEvent = store.readEventsSync().find((e) => e.kind === 'flag')
    assert.ok(flagEvent, 'flag candidate must be recorded')
    const verRes = await lclWrite.execute(
      { kind: 'verify', target_id: flagEvent.id, outcome: 'verified', text: '本地自检通过' },
      { agent: w2 },
    )
    assert.match(verRes.message, /本地自检通过|外部裁判模式/)

    const compRes = await lclWrite.execute({ kind: 'complete', text: '本地认为已拿齐' }, { agent: cmd })
    assert.match(compRes.message, /收口被拒/)
    assert.match(compRes.message, /外部裁判模式/)
    assert.equal(store.readMetaSync()?.status, 'active')
    assert.equal(interrupted.length, 0)

    // 平台驳回 → 看板出现驳回项，且 onTurnStopping 要求重新推导
    await store.appendVerdict({
      type: 'claim_verdict',
      envEpoch: 1,
      flag: 'FLAG{ext_one}',
      accepted: false,
      reason: '平台判定错误（FLAG_REJECTED）',
      verifiedCount: 0,
      expectedCount: 1,
      source: 'tsecbench',
    })
    await store.syncVerdicts()
    assert.equal(store.readMetaSync()?.status, 'active', 'rejection must not close the campaign')

    const compiled = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      verdicts: store.readVerdictsSync(),
    })
    assert.equal(compiled.rejectedClaims.length, 1)
    assert.equal(compiled.authoritative.verifiedCount, 0)
    assert.match(renderBoard({ compiled, depth: 0 }), /❌ 驳回项/)

    const boardText = promptContexts.find((c) => c.name === 'lcl-board').text({ agent: cmd })
    assert.match(boardText, /❌ 驳回项/)

    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.match(String(cmd.injected.at(-1)), /驳回重查/)

    // 平台接受 + 宣布完成 → 才真正收口
    await store.appendVerdict({
      type: 'claim_verdict',
      envEpoch: 1,
      flag: 'FLAG{ext_one}',
      accepted: true,
      verifiedCount: 1,
      expectedCount: 1,
      source: 'tsecbench',
    })
    await store.appendVerdict({
      type: 'campaign_status',
      envEpoch: 1,
      status: 'completed',
      verifiedCount: 1,
      expectedCount: 1,
      source: 'tsecbench',
    })
    await store.syncVerdicts()
    assert.equal(store.readMetaSync()?.status, 'completed')

    const injectedBefore = cmd.injected.length
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.equal(cmd.injected.length, injectedBefore, 'completed campaign must not inject cruise')
    assert.match(runGuard({ agent: cmd, name: 'subagent', arguments: { name: 'extra' } }) ?? '', /lcl-hardstop/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 6. 环境纪元隔离 & 回执重放幂等
// ---------------------------------------------------------------------------

test('Env epoch isolation: legacy flags become stale, knowledge survives, and verdict replay never self-increments', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-epoch-'))
  const extDir = mkdtempSync(path.join(os.tmpdir(), 'lcl-epoch-ext-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: '多实例靶场', expectedFlags: 2 })
    await store.appendEvent({ kind: 'flag', flagValue: 'FLAG{env1_old}', worker: 'w1', text: '旧实例第一面旗' })

    // 模拟 v0.1 遗留事件：完全没有 envEpoch 字段
    const legacy = readFileSync(store.eventsFile, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const ev = JSON.parse(line)
        delete ev.envEpoch
        return JSON.stringify(ev)
      })
      .join('\n')
    writeFileSync(store.eventsFile, `${legacy}\n`, 'utf8')

    await store.appendEvent({ kind: 'cred', worker: 'w1', section: 'db', text: '拿到数据库口令 root:toor' })
    const before = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.equal(before.effectiveEnvEpoch, 1)
    assert.equal(before.claims[0]?.status, 'candidate')

    await store.resetEnvironment('container restarted')
    const prim = await store.appendEvent({
      kind: 'primitive',
      worker: 'w2',
      section: 'rce',
      text: '可用 /upload 的 PHP 反序列化原语',
    })
    assert.equal(prim.envEpoch, 2)

    await store.appendVerdict({ type: 'env_reset', envEpoch: 2, reason: 'container restarted', source: 'tsecbench' })
    for (let i = 0; i < 3; i += 1) await store.syncVerdicts()

    const meta = store.readMetaSync()
    assert.equal(meta?.envEpoch, 2, 'verdict replay must not self-increment epoch')

    const compiled = compileSynapticMemory({
      meta,
      events: store.readEventsSync(),
      verdicts: store.readVerdictsSync(),
    })
    assert.equal(compiled.effectiveEnvEpoch, 2)
    assert.equal(compiled.claims.find((c) => c.key === 'FLAG{env1_old}')?.status, 'stale')
    assert.equal(compiled.authoritative.verifiedCount, 0, 'stale epoch flags never count toward the goal')
    assert.equal(compiled.primitives.length, 1, 'primitives survive the epoch switch')
    assert.ok(compiled.events.some((e) => e.kind === 'cred'), 'credentials survive as knowledge')

    // external 模式下模型 init 不得洗掉真值来源、纪元或既有目标数量
    mkdirSync(path.join(extDir, '.lcl'), { recursive: true })
    writeFileSync(
      path.join(extDir, '.lcl', 'meta.json'),
      `${JSON.stringify({
        version: 2,
        goal: '外部裁判',
        autonomous: true,
        status: 'active',
        startedAt: new Date().toISOString(),
        epoch: 0,
        envEpoch: 3,
        verificationMode: 'external',
        requireIndependentVerify: true,
        expectedFlags: 4,
        authoritative: { verifiedCount: 2, completed: false, blocked: false, source: 'external', expectedCount: 4 },
      }, null, 2)}\n`,
      'utf8',
    )
    const extStore = new LclStore(path.join(extDir, '.lcl'))
    const extMeta = await extStore.init({ goal: '模型想改目标', expectedFlags: 99 })
    assert.equal(extMeta.verificationMode, 'external')
    assert.equal(extMeta.envEpoch, 3)
    assert.equal(extMeta.expectedFlags, 4)
    assert.equal(extMeta.authoritative?.verifiedCount, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(extDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 7. self 模式独立验收门禁
// ---------------------------------------------------------------------------

test('Self verification gate: self-attestation never counts; a different worker must reproduce before closeout', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-verify-'))
  const genericDir = mkdtempSync(path.join(os.tmpdir(), 'lcl-verify-generic-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: '两个交付物', expectedFlags: 2 })

    const a = await store.appendEvent({ kind: 'flag', flagValue: 'FLAG{A}', worker: 'w-1', section: 'web', text: 'flag A 来自 /admin' })
    await store.appendEvent({ kind: 'verify', targetEventId: a.event.id, verifyOutcome: 'verified', worker: 'w-1', text: '同人复现通过' })

    let compiled = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.equal(compiled.claims[0]?.status, 'verified')
    assert.equal(compiled.claims[0]?.independent, false)
    assert.equal(compiled.hasIndependentVerify, false)

    const denied = await store.appendEvent({ kind: 'complete', worker: 'cmd', text: '申请收口' })
    assert.equal(denied.status, 'active')
    assert.match(denied.closeoutDeniedReason ?? '', /独立验收/)

    await store.appendEvent({ kind: 'verify', targetEventId: a.event.id, verifyOutcome: 'verified', worker: 'verify-1', text: '不同路径复现通过' })
    compiled = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.equal(compiled.hasIndependentVerify, true)

    const short = await store.appendEvent({ kind: 'complete', worker: 'cmd', text: '申请收口' })
    assert.equal(short.status, 'active')
    assert.match(short.closeoutDeniedReason ?? '', /交付物未齐备/)

    const b = await store.appendEvent({ kind: 'flag', flagValue: 'FLAG{B}', worker: 'w-1', section: 'db', text: 'flag B 来自数据库' })
    await store.appendEvent({ kind: 'verify', targetEventId: b.event.id, verifyOutcome: 'verified', worker: 'verify-1', text: '独立复现 B 通过' })
    const done = await store.appendEvent({ kind: 'complete', worker: 'cmd', text: '全部齐备' })
    assert.equal(done.status, 'completed')
    assert.equal(done.goalReached, true)

    // 无 Flag 的通用真实任务：也必须有他人独立验收
    const generic = new LclStore(path.join(genericDir, '.lcl'))
    await generic.init({ goal: '整理一份真实可用的报告', autonomous: true })
    const finding = await generic.appendEvent({ kind: 'finding', worker: 'w-1', section: 'report', text: '已完成初稿并保存到 out/report.md' })
    await generic.appendEvent({ kind: 'verify', targetEventId: finding.event.id, verifyOutcome: 'verified', worker: 'w-1', text: '自检通过' })
    const gCompiled = compileSynapticMemory({ meta: generic.readMetaSync(), events: generic.readEventsSync() })
    assert.equal(gCompiled.hasIndependentVerify, false, 'self-check is not independent verification')
    const gDenied = await generic.appendEvent({ kind: 'complete', worker: 'cmd', text: '申请收口' })
    assert.match(gDenied.closeoutDeniedReason ?? '', /独立验收/)

    await generic.appendEvent({ kind: 'verify', targetEventId: finding.event.id, verifyOutcome: 'verified', worker: 'verify-1', text: '独立复核：文件存在且内容一致' })
    const gDone = await generic.appendEvent({ kind: 'complete', worker: 'cmd', text: '收口' })
    assert.equal(gDone.status, 'completed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(genericDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 8. 真实进展判定 + 战局重审 + 空转上限
// ---------------------------------------------------------------------------

test('Real-progress accounting: busy work never resets the counter, reframe fires on cadence, and cruise stops at the cap', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-progress-'))
  try {
    const { ctx, tools, emit, agentsMap } = createMockDshHost(dir)
    await apply(ctx, {
      globalPatternsPath: 'off',
      defaultWorkerTimeoutMs: 60_000,
      concludeGraceMs: 5_000,
      reframeTriggerTurns: 3,
      maxReframesPerEpoch: 2,
      maxZeroProgressCruise: 18,
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    agentsMap.set('cmd-1', cmd)
    const lclWrite = tools.get('lcl_write')
    await lclWrite.execute({ kind: 'init', text: '长跑目标', autonomous: true }, { agent: cmd })

    // 反复写物理死路（忙碌但无进展）
    for (let i = 0; i < 6; i += 1) {
      await lclWrite.execute({ kind: 'deadend', section: `noise-${i}`, text: `端口 ${i} 连接被拒绝` }, { agent: cmd })
    }

    for (let i = 0; i < 20; i += 1) {
      await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    }

    const reframes = cmd.injected.filter((m) => /战局重审/.test(String(m)))
    assert.equal(reframes.length, 2, 'reframe must fire per cadence but never exceed the per-epoch cap')
    assert.equal(cmd.injected.length, 18, 'cruise must stop at maxZeroProgressCruise')
    assert.match(String(cmd.injected.at(-1)), /无人值守续航 #18/)
    assert.doesNotMatch(String(cmd.injected.at(-1)), /战局重审/)

    // 真实进展（原语）重置空转计数
    await lclWrite.execute({ kind: 'primitive', section: 'rce', text: '可复用的 /upload 反序列化原语' }, { agent: cmd })
    const before = cmd.injected.length
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.equal(cmd.injected.length, before + 1)
    assert.match(String(cmd.injected.at(-1)), /无人值守续航 #1/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 9. 反证双层配额 + inconclusive
// ---------------------------------------------------------------------------

test('Refute budget & inconclusive: low-signal and exhausted spaces skip refuters, quota caps dispatch, unfinished runs become handoffs', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-budget-'))
  try {
    assert.equal(classifyDeadEnd('401 Unauthorized，凭据错误', 'auth-401').eligible, false)
    assert.equal(classifyDeadEnd('已穷举全部 5000 条 payload，全部试过', 'sqli').eligible, false)
    assert.equal(classifyDeadEnd('/api/login 被 ModSecurity 403 拦截', 'waf').eligible, true)

    const { ctx, tools, emit, agentsMap } = createMockDshHost(dir)
    await apply(ctx, {
      globalPatternsPath: 'off',
      defaultWorkerTimeoutMs: 60_000,
      concludeGraceMs: 5_000,
      maxRefutesPerSection: 1,
      maxRefutesPerEpoch: 2,
      reframeTriggerTurns: 99,
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'scout-1' })
    const ref = makeAgent('ref-1', { depth: 1, parentSession: 'cmd-1', name: 'refute-e001' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    agentsMap.set('ref-1', ref)

    const lclWrite = tools.get('lcl_write')
    await lclWrite.execute({ kind: 'init', text: '反证配额', expected_flags: 3 }, { agent: cmd })

    const noise = await lclWrite.execute({ kind: 'deadend', section: 'auth-401', text: '401 Unauthorized，凭据错误' }, { agent: w1 })
    assert.match(noise.message, /物理死路|已穷举/)
    const exhausted = await lclWrite.execute({ kind: 'deadend', section: 'sqli', text: '已穷举全部 5000 条 payload，全部试过' }, { agent: w1 })
    assert.match(exhausted.message, /物理死路|已穷举/)

    const d1 = await lclWrite.execute({ kind: 'deadend', section: 'waf-a', text: '/api/login 被 ModSecurity 403 拦截' }, { agent: w1 })
    assert.match(d1.message, /反证队列/)
    const d2 = await lclWrite.execute({ kind: 'deadend', section: 'waf-b', text: '/api/upload 被 ModSecurity 403 拦截' }, { agent: w1 })
    assert.match(d2.message, /反证队列/)

    const store = new LclStore(path.join(dir, '.lcl'))
    const eligible = store.readEventsSync().filter((e) => e.kind === 'deadend' && e.refuteEligible)
    assert.equal(eligible.length, 2)

    for (const deadEnd of eligible) {
      await lclWrite.execute({ kind: 'refute', target_id: deadEnd.id, outcome: 'confirmed', text: '双证确认真死路' }, { agent: ref })
    }

    const capped = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      maxRefutesPerSection: 1,
      maxRefutesPerEpoch: 2,
    })
    assert.equal(capped.refuteBudget.usedInEpoch, 2)
    assert.equal(capped.refuteBudget.remaining, 0)

    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.doesNotMatch(String(cmd.injected.at(-1)), /死路反证续航/)

    // 「没跑完」必须推断为 inconclusive，而不是死路
    const d3 = await lclWrite.execute({ kind: 'deadend', section: 'waf-c', text: '/api/graphql 被 ModSecurity 403 拦截' }, { agent: w1 })
    assert.match(d3.message, /反证队列/)
    const d3Event = store.readEventsSync().filter((e) => e.kind === 'deadend' && e.section === 'waf-c').at(-1)
    assert.ok(d3Event, 'third deadend must exist')
    const inconclusive = await lclWrite.execute(
      { kind: 'refute', target_id: d3Event.id, text: '时间不足，未跑完利用链，卡在 WAF 规则枚举' },
      { agent: ref },
    )
    assert.match(inconclusive.message, /未跑完可接力/)

    const after = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.ok(after.inconclusiveDeadEnds.some((d) => d.event.id === d3Event.id), 'unfinished run must land in inconclusiveDeadEnds')
    assert.ok(!after.confirmedDeadEnds.some((d) => d.event.id === d3Event.id), 'unfinished run must not be a confirmed dead end')
    assert.match(renderBoard({ compiled: after, depth: 0 }), /⏸ 未跑完可接力/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 10. blocked 证据门禁
// ---------------------------------------------------------------------------

test('Blocked gate: weak claims are rejected, strong evidence locks the campaign and aborts running workers', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-blocked-'))
  try {
    const { ctx, tools, runGuard, emit, agentsMap, interrupted } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off', defaultWorkerTimeoutMs: 60_000, concludeGraceMs: 5_000 })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'scout-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)

    const lclWrite = tools.get('lcl_write')
    await lclWrite.execute({ kind: 'init', text: '可能不可解的题', expected_flags: 1 }, { agent: cmd })
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'scout-1', task: 'probe' })

    const weak = await lclWrite.execute({ kind: 'blocked', text: '卡住了' }, { agent: cmd })
    assert.match(weak.message, /blocked 申报被拒|blocked 未生效/)
    const store = new LclStore(path.join(dir, '.lcl'))
    assert.equal(store.readMetaSync()?.status, 'active')

    const strong = await lclWrite.execute({
      kind: 'blocked',
      text: '已穷举所有入口与攻击向量，容器内无任何对外路径；构建缺陷导致 flag 输出通路缺失，需要人工确认是否换样本。',
    }, { agent: cmd })
    assert.match(strong.message, /🚫 战役已封锁/)
    assert.match(strong.message, /已中止在跑干员/)
    assert.equal(store.readMetaSync()?.status, 'blocked')
    assert.ok(interrupted.includes('w-1') || w1.cancelled, 'blocked must abort running workers')
    assert.match(runGuard({ agent: cmd, name: 'subagent', arguments: { name: 'extra' } }) ?? '', /lcl-blocked/)

    const injectedBefore = cmd.injected.length
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.equal(cmd.injected.length, injectedBefore, 'blocked campaign must not cruise')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 11. Pattern 脱敏 + 双指纹 + 显式关闭
// ---------------------------------------------------------------------------

test('Cross-challenge patterns: sanitized, require two fingerprints, and can be disabled outright', async () => {
  const dirty = sanitizePatternText(
    '成功拿到 FLAG{sup3r_secret} 并使用 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.c2lnbmF0dXJlMTIz 连接 10.20.30.40 使用 password=hunter2',
  )
  assert.doesNotMatch(dirty, /sup3r_secret/)
  assert.doesNotMatch(dirty, /hunter2/)
  assert.doesNotMatch(dirty, /10\.20\.30\.40/)
  assert.doesNotMatch(dirty, /eyJhbGciOiJIUzI1NiJ9/)

  const fingerprints = extractPatternFingerprints('CVE-2024-1234 通过 modsecurity 规则绕过访问 /api/internal/config 的 ssrf')
  assert.ok(fingerprints.includes('cve-2024-1234'))
  assert.ok(fingerprints.includes('modsecurity'))
  assert.ok(fingerprints.includes('ssrf'))
  assert.ok(!fingerprints.some((f) => /^\d+\.\d+\.\d+\.\d+$/.test(f)), 'bare IPs must never be fingerprints')

  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-pattern-'))
  const dirOn = mkdtempSync(path.join(os.tmpdir(), 'lcl-pattern-on-'))
  const dirOff = mkdtempSync(path.join(os.tmpdir(), 'lcl-pattern-off-'))
  const patternsFile = path.join(dir, 'patterns.jsonl')
  try {
    await appendCrossPattern(patternsFile, {
      challenge: 'other-01',
      fingerprints: ['modsecurity', 'x-waf-id'],
      summary: '通过 chunked 编码绕过 modsecurity 检查',
    })
    const patterns = loadCrossPatterns(patternsFile)
    assert.equal(patterns.length, 1)

    const base = new LclStore(path.join(dir, '.lcl'))
    await base.init({ goal: 'Pattern 匹配', expectedFlags: 1 })
    const onlyOne = await base.appendEvent({ kind: 'deadend', section: 'single', worker: 'w1', text: '被 ModSecurity 403 拦截' })
    const compiledOne = compileSynapticMemory({
      meta: base.readMetaSync(),
      events: base.readEventsSync(),
      globalPatterns: patterns,
    })
    assert.equal(compiledOne.matchedPatterns.length, 0, 'a single fingerprint hit must not activate a pattern')

    const both = await base.appendEvent({
      kind: 'deadend',
      section: 'both',
      worker: 'w1',
      text: '被 ModSecurity 403 拦截，响应头为 X-WAF-ID: modsec-99',
    })
    assert.notEqual(onlyOne.event.id, both.event.id)
    const compiledBoth = compileSynapticMemory({
      meta: base.readMetaSync(),
      events: base.readEventsSync(),
      globalPatterns: patterns,
    })
    assert.equal(compiledBoth.matchedPatterns.length, 1)
    assert.match(renderBoard({ compiled: compiledBoth, depth: 0 }), /🧬 同族历史 Pattern/)

    // globalPatternsPath='off' → 完全不加载外部 Pattern
    const offHost = createMockDshHost(dirOff)
    await apply(offHost.ctx, { globalPatternsPath: 'off', defaultWorkerTimeoutMs: 60_000, concludeGraceMs: 5_000 })
    const offCmd = makeAgent('cmd-1', { depth: 0 })
    offHost.agentsMap.set('cmd-1', offCmd)
    await offHost.tools.get('lcl_write').execute({ kind: 'init', text: '关闭 Pattern', expected_flags: 1 }, { agent: offCmd })
    await offHost.tools.get('lcl_write').execute(
      { kind: 'deadend', section: 'both', text: '被 ModSecurity 403 拦截，响应头为 X-WAF-ID: modsec-99' },
      { agent: offCmd },
    )
    const offBoard = offHost.promptContexts.find((c) => c.name === 'lcl-board').text({ agent: offCmd })
    assert.doesNotMatch(offBoard, /同族历史 Pattern/)

    // 显式指定路径时才会注入
    const onHost = createMockDshHost(dirOn)
    await apply(onHost.ctx, { globalPatternsPath: patternsFile, defaultWorkerTimeoutMs: 60_000, concludeGraceMs: 5_000 })
    const onCmd = makeAgent('cmd-1', { depth: 0 })
    onHost.agentsMap.set('cmd-1', onCmd)
    await onHost.tools.get('lcl_write').execute({ kind: 'init', text: '开启 Pattern', expected_flags: 1 }, { agent: onCmd })
    await onHost.tools.get('lcl_write').execute(
      { kind: 'deadend', section: 'both', text: '被 ModSecurity 403 拦截，响应头为 X-WAF-ID: modsec-99' },
      { agent: onCmd },
    )
    const onBoard = onHost.promptContexts.find((c) => c.name === 'lcl-board').text({ agent: onCmd })
    assert.match(onBoard, /同族历史 Pattern/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(dirOn, { recursive: true, force: true })
    rmSync(dirOff, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 12. 多目标 / 跳板防折叠
// ---------------------------------------------------------------------------

test('Multi-target footholds: a section is never collapsed to cleared while the campaign still has work left', async () => {
  const multiDir = mkdtempSync(path.join(os.tmpdir(), 'lcl-multi-'))
  const springDir = mkdtempSync(path.join(os.tmpdir(), 'lcl-spring-'))
  const soloDir = mkdtempSync(path.join(os.tmpdir(), 'lcl-solo-'))
  try {
    const multi = new LclStore(path.join(multiDir, '.lcl'))
    await multi.init({ goal: '四个 flag 的链式靶场', expectedFlags: 4 })
    await multi.appendEvent({ kind: 'flag', flagValue: 'FLAG{first}', section: 'lfi', worker: 'w1', text: '第一面旗' })
    const multiCompiled = compileSynapticMemory({ meta: multi.readMetaSync(), events: multi.readEventsSync() })
    assert.notEqual(
      multiCompiled.sections.find((s) => s.section === 'lfi')?.status,
      'cleared',
      'multi-target campaign must not collapse a section after the first flag',
    )

    const spring = new LclStore(path.join(springDir, '.lcl'))
    await spring.init({ goal: '单目标但有跳板', expectedFlags: 1 })
    await spring.appendEvent({ kind: 'primitive', section: 'pivot', worker: 'w1', text: '可用 SSRF 原语横向到内网' })
    await spring.appendEvent({ kind: 'flag', flagValue: 'FLAG{one}', section: 'pivot', worker: 'w1', text: '第一面旗' })
    const springCompiled = compileSynapticMemory({ meta: spring.readMetaSync(), events: spring.readEventsSync() })
    assert.notEqual(
      springCompiled.sections.find((s) => s.section === 'pivot')?.status,
      'cleared',
      'a surviving primitive/cred foothold must keep the section open',
    )

    const solo = new LclStore(path.join(soloDir, '.lcl'))
    await solo.init({ goal: '单目标无跳板', expectedFlags: 1 })
    const soloFlag = await solo.appendEvent({ kind: 'flag', flagValue: 'FLAG{solo}', section: 'solo', worker: 'w1', text: '候选目标' })
    const soloCandidate = compileSynapticMemory({ meta: solo.readMetaSync(), events: solo.readEventsSync() })
    assert.notEqual(
      soloCandidate.sections.find((s) => s.section === 'solo')?.status,
      'cleared',
      'unverified candidate claim must not fold section to cleared',
    )
    await solo.appendEvent({ kind: 'verify', targetEventId: soloFlag.event.id, verifyOutcome: 'rejected', worker: 'verify-1', text: '复现失败' })
    const soloRejected = compileSynapticMemory({ meta: solo.readMetaSync(), events: solo.readEventsSync() })
    assert.notEqual(
      soloRejected.sections.find((s) => s.section === 'solo')?.status,
      'cleared',
      'rejected claim must not fold section to cleared',
    )
    const soloWin = await solo.appendEvent({ kind: 'flag', flagValue: 'FLAG{solo_real}', section: 'solo', worker: 'w1', text: '真目标已达成' })
    await solo.appendEvent({ kind: 'verify', targetEventId: soloWin.event.id, verifyOutcome: 'verified', worker: 'verify-1', text: '独立复现通过' })
    const soloCompiled = compileSynapticMemory({ meta: solo.readMetaSync(), events: solo.readEventsSync() })
    assert.equal(
      soloCompiled.sections.find((s) => s.section === 'solo')?.status,
      'cleared',
      'single-target section without footholds folds to cleared after independent verification',
    )
  } finally {
    rmSync(multiDir, { recursive: true, force: true })
    rmSync(springDir, { recursive: true, force: true })
    rmSync(soloDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 13. UI 载荷与控制台动作闭环
// ---------------------------------------------------------------------------

test('UI payload & actions: nucleus exposes authoritative state and every console action lands on disk', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-ui-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: 'UI 闭环', expectedFlags: 1, verificationMode: 'external' })
    await store.appendEvent({ kind: 'flag', flagValue: 'FLAG{ui_one}', worker: 'w1', section: 'web', text: '来自 /admin 的旗标' })
    await store.appendEvent({ kind: 'primitive', worker: 'w1', section: 'pivot', text: 'SSRF 原语' })
    await store.appendVerdict({
      type: 'claim_verdict',
      envEpoch: 1,
      flag: 'FLAG{ui_one}',
      accepted: false,
      reason: '平台驳回',
      verifiedCount: 0,
      expectedCount: 1,
      source: 'tsecbench',
    })
    await store.syncVerdicts()

    const payload = buildSeaPayload(store.root)
    assert.ok(payload, 'payload must exist')
    assert.equal(payload.nucleus.envEpoch, 1)
    assert.equal(payload.nucleus.verificationMode, 'external')
    assert.equal(payload.nucleus.rejectedCount, 1)
    assert.equal(payload.nucleus.verifiedCount, 0)
    assert.ok(payload.nucleus.refuteBudget)
    assert.equal(payload.primitives.length, 1)
    assert.equal(payload.claims.length, 1)
    assert.equal(payload.claims[0].status, 'rejected')

    const handler = createLclUiRequestHandler({ get: () => undefined })
    const call = async (method, url, body) => {
      const res = makeRes()
      await handler(makeReq(method, url, body), res)
      return { code: res.statusCode, json: res.body ? JSON.parse(res.body) : null }
    }

    let out = await call('GET', `/lcl-ui/api/sea?root=${encodeURIComponent(store.root)}`)
    assert.equal(out.code, 200)
    assert.equal(out.json.nucleus.rejectedCount, 1)

    out = await call('POST', '/lcl-ui/api/sea/action', {
      root: store.root,
      action: 'verdict_claim',
      flag: 'FLAG{ui_one}',
      accepted: true,
    })
    assert.equal(out.code, 200)
    assert.equal(out.json.ok, true)
    assert.equal(store.readMetaSync()?.status, 'completed')

    out = await call('POST', '/lcl-ui/api/sea/action', { root: store.root, action: 'reopen' })
    assert.equal(out.json.ok, true)
    assert.equal(store.readMetaSync()?.status, 'active')

    out = await call('POST', '/lcl-ui/api/sea/action', { root: store.root, action: 'env_reset' })
    assert.equal(out.json.ok, true)
    assert.equal(store.readMetaSync()?.envEpoch, 2)

    out = await call('POST', '/lcl-ui/api/sea/action', { root: store.root, action: 'hard_stop', reason: '人工收口' })
    assert.equal(out.json.ok, true)
    assert.equal(store.readMetaSync()?.status, 'completed')
    assert.ok(
      store.readVerdictsSync().some((v) => v.type === 'campaign_status' && v.status === 'completed' && v.envEpoch === 2),
      'hard_stop must persist an authoritative campaign_status verdict',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 13. L2 挂载门禁：退化必须失败，不能只打印
// ---------------------------------------------------------------------------

test('Mount gate: every degradation produces a failure, healthy mount produces none', () => {
  const healthy = {
    id: 'lcl',
    broken: undefined,
    rows: [
      { entryId: 'lcl-native', moduleName: 'dsh-preset-lcl', enabled: true, fiberState: 2 },
      { entryId: 'tool-bash', moduleName: '@deepseek-ai/dsh-tool-bash', enabled: true, fiberState: 2 },
      { entryId: 'tool-pwsh', moduleName: '@deepseek-ai/dsh-tool-pwsh', enabled: false, fiberState: undefined },
    ],
  }
  assert.deepEqual(evaluateMountInventory(healthy, []), [])

  const cases = [
    ['inventory 缺失', null, []],
    ['broken 非空', { ...healthy, broken: 'mount failed' }, []],
    ['rows 为空', { ...healthy, rows: [] }, []],
    ['rows 非数组', { ...healthy, rows: undefined }, []],
    ['启用行 FAILED', { ...healthy, rows: [{ ...healthy.rows[0], fiberState: 3 }] }, []],
    ['启用行 PENDING', { ...healthy, rows: [{ ...healthy.rows[0], fiberState: 0 }] }, []],
    ['启用行状态缺失', { ...healthy, rows: [{ ...healthy.rows[0], fiberState: undefined }] }, []],
    ['lcl-native 缺失', { ...healthy, rows: [healthy.rows[1]] }, []],
    ['lcl-native 被禁用', { ...healthy, rows: [{ ...healthy.rows[0], enabled: false }, healthy.rows[1]] }, []],
    ['leakedServices 非空', healthy, ['terminals']],
  ]
  for (const [name, inventory, leaked] of cases) {
    const failures = evaluateMountInventory(inventory, leaked)
    assert.ok(failures.length > 0, `退化场景必须失败: ${name}`)
  }
})

// ---------------------------------------------------------------------------
// 14. 唯一收口真值：驱动与插件共用同一语义（含崩溃窗口）
// ---------------------------------------------------------------------------

test('evaluateCampaignClosure: shared contract with reconcileWithVerdicts, incl. epoch crash window', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-closure-'))
  const makeStore = async ({ meta, events = [], verdicts = [] }) => {
    const store = new LclStore(dir)
    await store.init({ goal: 'g', expectedFlags: meta.expectedFlags, verificationMode: meta.verificationMode })
    writeFileSync(store.metaFile, JSON.stringify(meta, null, 2))
    writeFileSync(store.eventsFile, events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''))
    writeFileSync(store.verdictsFile, verdicts.map((v) => JSON.stringify(v)).join('\n') + (verdicts.length ? '\n' : ''))
    return store
  }
  const baseEvent = (seq, epoch, kind = 'finding') => ({
    id: `ev-${seq}`,
    seq,
    ts: new Date(Date.now() + seq * 1000).toISOString(),
    kind,
    section: 'general',
    worker: 'w1',
    text: `event ${seq}`,
    tags: [],
    envEpoch: epoch,
  })

  try {
    // 1) 崩溃窗口 A：Env#2 事件已落盘，meta 仍停在 Env#1 的已完成回执
    let store = await makeStore({
      meta: { version: 2, goal: 'g', status: 'active', envEpoch: 1, expectedFlags: 1, verificationMode: 'external' },
      events: [baseEvent(1, 2)],
      verdicts: [
        { ts: new Date().toISOString(), type: 'claim_verdict', envEpoch: 1, flag: 'FLAG{a}', accepted: true, verifiedCount: 1, expectedCount: 1 },
        { ts: new Date().toISOString(), type: 'campaign_status', envEpoch: 1, status: 'completed', verifiedCount: 1, expectedCount: 1 },
      ],
    })
    let r = evaluateCampaignClosure(store.root, { requireExternalAuthority: true })
    assert.equal(r.envEpoch, 2, '事件里的更高纪元必须被采纳')
    assert.equal(r.status, 'active')
    assert.equal(r.closed, false, '旧纪元的 completed 绝不能沿用到新纪元')

    // 2) 崩溃窗口 B：meta 仍是 Env#1 的 blocked，但 Env#2 事件已落盘
    store = await makeStore({
      meta: { version: 2, goal: 'g', status: 'blocked', blockedReason: 'old', envEpoch: 1, verificationMode: 'external' },
      events: [baseEvent(1, 2)],
      verdicts: [],
    })
    r = evaluateCampaignClosure(store.root, { requireExternalAuthority: true })
    assert.equal(r.envEpoch, 2)
    assert.equal(r.status, 'active')
    assert.equal(r.closed, false, '旧纪元的 blocked 绝不能沿用到新纪元')

    // 3) blocked 被外部 campaign_status(active) 重新打开
    store = await makeStore({
      meta: { version: 2, goal: 'g', status: 'blocked', blockedReason: 'old', envEpoch: 1, verificationMode: 'external' },
      events: [baseEvent(1, 1)],
      verdicts: [{ ts: new Date().toISOString(), type: 'campaign_status', envEpoch: 1, status: 'active' }],
    })
    r = evaluateCampaignClosure(store.root, { requireExternalAuthority: true })
    assert.equal(r.status, 'active')
    assert.equal(r.closed, false)

    // 4) 本地自宣 completed、无任何回执：外部权威模式下不算数
    store = await makeStore({
      meta: { version: 2, goal: 'g', status: 'completed', envEpoch: 1, expectedFlags: 1, verificationMode: 'self' },
      events: [baseEvent(1, 1)],
      verdicts: [],
    })
    r = evaluateCampaignClosure(store.root, { requireExternalAuthority: true })
    assert.equal(r.status, 'active')
    assert.equal(r.closed, false, '本地自封胜利绝不能被外部权威模式接受')

    // 5) 驳回(verifiedCount=0) → 改判 accepted(不带 verifiedCount)：必须能收口
    store = await makeStore({
      meta: { version: 2, goal: 'g', status: 'active', envEpoch: 1, expectedFlags: 1, verificationMode: 'external' },
      events: [baseEvent(1, 1)],
      verdicts: [
        { ts: new Date().toISOString(), type: 'claim_verdict', envEpoch: 1, flag: 'FLAG{a}', accepted: false, verifiedCount: 0, expectedCount: 1 },
        { ts: new Date().toISOString(), type: 'claim_verdict', envEpoch: 1, flag: 'FLAG{a}', accepted: true },
      ],
    })
    r = evaluateCampaignClosure(store.root, { requireExternalAuthority: true })
    assert.equal(r.status, 'completed')
    assert.equal(r.closed, true)

    // 6) 传工作区根目录与传 .lcl 目录结果一致
    const viaWorkspace = evaluateCampaignClosure(dir, { requireExternalAuthority: true })
    const viaStore = evaluateCampaignClosure(store.root, { requireExternalAuthority: true })
    assert.deepEqual(viaWorkspace, viaStore)

    // 7) 无 meta 时安全返回
    const empty = mkdtempSync(path.join(os.tmpdir(), 'lcl-closure-empty-'))
    try {
      assert.deepEqual(evaluateCampaignClosure(empty), {
        exists: false,
        closed: false,
        status: 'active',
        envEpoch: 1,
        verifiedCount: 0,
      })
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 15. v0.3 P0 回归：被驳回主张迁为 superseded + 不死锁 + 不饿死分支 4–7
// ---------------------------------------------------------------------------

test('v0.3 P0-1: rejected claim becomes superseded by newer claim or deadend; complete unblocks and branch 4-7 never starve', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v03-p01-'))
  try {
    const { ctx, tools, emit, agentsMap } = createMockDshHost(dir)
    await apply(ctx, {
      globalPatternsPath: 'off',
      defaultWorkerTimeoutMs: 60_000,
      concludeGraceMs: 5_000,
      reframeTriggerTurns: 99,
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'worker-1' })
    const ver1 = makeAgent('ver-1', { depth: 1, parentSession: 'cmd-1', name: 'verify-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    agentsMap.set('ver-1', ver1)

    const lclWrite = tools.get('lcl_write')
    await lclWrite.execute({ kind: 'init', text: '驳回终态迁移', expected_flags: 1 }, { agent: cmd })

    // 1) 提交错误候选并被驳回
    await lclWrite.execute(
      { kind: 'flag', flag: 'FLAG{wrong_token}', section: 'api', text: '误以为这个 token 是 flag' },
      { agent: w1 },
    )
    const store = new LclStore(path.join(dir, '.lcl'))
    const badEvent = store.readEventsSync().find((e) => e.flagValue === 'FLAG{wrong_token}')
    assert.ok(badEvent)
    await lclWrite.execute(
      { kind: 'verify', target_id: badEvent.id, outcome: 'rejected', text: '复现失败，这是测试 token' },
      { agent: ver1 },
    )

    // 2) 首轮停机：提醒驳回重查；再写入一个待反证死路，下一轮不得被已提醒的驳回饿死分支 4
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.match(String(cmd.injected.at(-1)), /驳回重查/)

    await lclWrite.execute(
      { kind: 'deadend', section: 'waf-gate', text: '/admin 被 ModSecurity WAF 403 拦截' },
      { agent: w1 },
    )
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.match(String(cmd.injected.at(-1)), /死路反证续航/, 'already-notified rejection must not starve refuter branch')

    // 3) 同一 section 拿到真 Flag 并独立验收 → 旧驳回自动迁为 superseded，complete 放行
    await lclWrite.execute(
      { kind: 'flag', flag: 'FLAG{real_win}', section: 'api', text: '从 /api/internal/secret 拿到真实 flag' },
      { agent: w1 },
    )
    const realEvent = store.readEventsSync().find((e) => e.flagValue === 'FLAG{real_win}')
    assert.ok(realEvent)
    assert.notEqual(realEvent.id, badEvent.id)
    await lclWrite.execute(
      { kind: 'verify', target_id: realEvent.id, outcome: 'verified', text: '换路径独立复现成功' },
      { agent: ver1 },
    )

    const compiled = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.equal(compiled.claims.find((c) => c.key === 'FLAG{wrong_token}')?.status, 'superseded')
    assert.equal(compiled.rejectedClaims.length, 0)

    const compRes = await lclWrite.execute({ kind: 'complete', text: '已拿到真 flag 并独立验收' }, { agent: cmd })
    assert.match(compRes.message, /收口完成|已由权威确认收口/)
    assert.equal(store.readMetaSync()?.status, 'completed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 16. v0.3 P0 回归：多目标独立验收禁止全局布尔绕过 + 外部 reopen 权限隔离
// ---------------------------------------------------------------------------

test('v0.3 P0-2 & P0-3: every claim requires independent verification and reopen syncs verdicts atomically', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v03-p023-'))
  const extDir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v03-ext-'))
  try {
    // A. 多目标 self 模式：第 1 条独立，第 2 条自验 → 必须被拦截
    const { ctx, tools, emit, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off', defaultWorkerTimeoutMs: 60_000, concludeGraceMs: 5_000 })
    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'w-1' })
    const ver1 = makeAgent('ver-1', { depth: 1, parentSession: 'cmd-1', name: 'verify-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    agentsMap.set('ver-1', ver1)

    const lclWrite = tools.get('lcl_write')
    await lclWrite.execute({ kind: 'init', text: '两面旗独立验收', expected_flags: 2 }, { agent: cmd })
    const store = new LclStore(path.join(dir, '.lcl'))

    await lclWrite.execute({ kind: 'flag', flag: 'FLAG{1}', section: 's1', text: '第一面' }, { agent: w1 })
    const e1 = store.readEventsSync().find((e) => e.flagValue === 'FLAG{1}')
    await lclWrite.execute({ kind: 'verify', target_id: e1.id, outcome: 'verified', text: '他人验收 1' }, { agent: ver1 })

    await lclWrite.execute({ kind: 'flag', flag: 'FLAG{2}', section: 's2', text: '第二面' }, { agent: w1 })
    const e2 = store.readEventsSync().find((e) => e.flagValue === 'FLAG{2}')
    await lclWrite.execute({ kind: 'verify', target_id: e2.id, outcome: 'verified', text: '自己复现 2' }, { agent: w1 })

    const compiled = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.equal(compiled.hasIndependentVerify, false, 'self-verified second claim must clear hasIndependentVerify')

    const denied = await lclWrite.execute({ kind: 'complete', text: '试图绕过' }, { agent: cmd })
    assert.match(denied.message, /收口被拒/)
    assert.match(denied.message, new RegExp(e2.id))

    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.match(String(cmd.injected.at(-1)), /独立验收门禁/)
    assert.match(String(cmd.injected.at(-1)), new RegExp(e2.id))

    // 他人独立复现第 2 条后才允许收口
    await lclWrite.execute({ kind: 'verify', target_id: e2.id, outcome: 'verified', text: '他人验收 2' }, { agent: ver1 })
    const ok = await lclWrite.execute({ kind: 'complete', text: '两条均已独立验收' }, { agent: cmd })
    assert.match(ok.message, /收口完成/)
    assert.equal(store.readMetaSync()?.status, 'completed')

    // B. reopen 与 verdicts.jsonl 冲突验证
    seedExternalMeta(extDir, { envEpoch: 1, expectedFlags: 1 })
    const extStore = new LclStore(path.join(extDir, '.lcl'))
    await extStore.appendVerdict({
      type: 'campaign_status',
      envEpoch: 1,
      status: 'completed',
      verifiedCount: 1,
      expectedCount: 1,
      source: 'tsecbench',
    })
    await extStore.syncVerdicts()
    await assert.rejects(() => extStore.reopen('模型想私自重开', { authority: false }), /权威回执锁定/)

    const reopened = await extStore.reopen('管理员重开排查', { authority: true })
    assert.equal(reopened.status, 'active')
    assert.equal(evaluateCampaignClosure(extStore.root, { requireExternalAuthority: true }).status, 'active')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(extDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 17. v0.3 P0-补：external 禁止模型自调 env_reset + 收紧 blocked 门禁
// ---------------------------------------------------------------------------

test('v0.3 P0-extra: external blocks model env_reset and blocked gate rejects premature stops', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v03-extra-'))
  try {
    seedExternalMeta(dir, { envEpoch: 2, expectedFlags: 4 })
    const { ctx, tools, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off', defaultWorkerTimeoutMs: 60_000, concludeGraceMs: 5_000 })
    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'scout-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)

    const lclWrite = tools.get('lcl_write')
    const store = new LclStore(path.join(dir, '.lcl'))

    // external 下模型不能自增 envEpoch
    const resetRes = await lclWrite.execute({ kind: 'env_reset', text: '误触 reset' }, { agent: cmd })
    assert.equal(resetRes.ok, false)
    assert.match(resetRes.message, /外部裁判模式下环境纪元由评测驱动自动推进/)
    assert.equal(store.readMetaSync()?.envEpoch, 2)

    // 写够 60 字但无任何穷举/缺陷证明关键词 → blocked 必须被拒
    const padded = await lclWrite.execute(
      {
        kind: 'blocked',
        text: '这一步看起来比较难继续下去了，我先休息一下看看后面还有没有别的东西可以做。',
      },
      { agent: cmd },
    )
    assert.match(padded.message, /blocked 申报被拒/)
    assert.equal(store.readMetaSync()?.status, 'active')

    // 仍有待反证死路且未确认死路前 → multi-target external 不允许提前 blocked
    await lclWrite.execute(
      { kind: 'deadend', section: 'waf', text: '/admin 被 ModSecurity WAF 403 拦截' },
      { agent: w1 },
    )
    const premature = await lclWrite.execute(
      {
        kind: 'blocked',
        text: '已穷举所有参数，确认容器物理不可达，存在构建缺陷无法拿到任何 flag。',
      },
      { agent: cmd },
    )
    assert.match(premature.message, /blocked 申报被拒/)
    assert.match(premature.message, /待反证高价值死路|confirmed deadend/)
    assert.equal(store.readMetaSync()?.status, 'active')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 18. v0.3 P1 并发修复：并行派单精确分档 + sessionId 写入记账 + stallMs + 无污染分层
// ---------------------------------------------------------------------------

test('v0.3 P1: parallel dispatch tiering avoids FIFO scramble, noteEventWritten tracks sessionId & realWrites, zero-write exit never corrupts scouts', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v03-p1-'))
  try {
    const { ctx, tools, emit, agentsMap } = createMockDshHost(dir)
    await apply(ctx, {
      globalPatternsPath: 'off',
      defaultWorkerTimeoutMs: 60_000,
      concludeGraceMs: 40,
      stallSteps: 10,
      stallMs: 40,
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const sScout = makeAgent('s-scout', { depth: 1, parentSession: 'cmd-1' })
    const sRef = makeAgent('s-ref', { depth: 1, parentSession: 'cmd-1' })
    const sVer = makeAgent('s-ver', { depth: 1, parentSession: 'cmd-1' })
    const sLong = makeAgent('s-long', { depth: 1, parentSession: 'cmd-1', name: 'cmd-1/VeryLongCamelCaseWorkerNameExceeding28Chars' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('s-scout', sScout)
    agentsMap.set('s-ref', sRef)
    agentsMap.set('s-ver', sVer)
    agentsMap.set('s-long', sLong)

    await tools.get('lcl_write').execute({ kind: 'init', text: '并发派单分档测试', expected_flags: 1 }, { agent: cmd })

    // 单轮连续发起 3 个并行 subagent 调用
    for (const [name, desc] of [
      ['scout-1', 'quick recon'],
      ['refute-e001', 'disprove e001'],
      ['verify-claims', 'independent verification'],
    ]) {
      await emit('session/event', cmd.session, {
        type: 'tool/call',
        data: { toolName: 'subagent', arguments: { name, description: desc } },
      })
    }

    // 乱序创建 agent（全部无 header.name），不得抢先锁死 scout 的 low 档给 refuter/verifier
    await emit('agent/created', { agent: sRef })
    await emit('agent/created', { agent: sVer })
    await emit('agent/created', { agent: sScout })

    // 乱序 subagent/start，按 name 精准匹配
    await emit('subagent/start', { id: 's-ver', parentSessionId: 'cmd-1', name: 'verify-claims' })
    await emit('subagent/start', { id: 's-ref', parentSessionId: 'cmd-1', name: 'refute-e001' })
    await emit('subagent/start', { id: 's-scout', parentSessionId: 'cmd-1', name: 'scout-1' })

    assert.equal(sScout.selectedModels.at(-1)?.reasoningEffort, 'low')
    assert.equal(sRef.selectedModels.at(-1)?.reasoningEffort, 'high')
    assert.equal(sVer.selectedModels.at(-1)?.reasoningEffort, 'high')

    // 单名干员未写入退出 → 记录提示词但不把新 scout 拉成 deep/high
    await emit('session/event', sScout.session, { type: 'step/start' })
    await emit('session/event', sScout.session, { type: 'step/start' })
    await emit('subagent/end', { id: 's-scout', stopReason: 'completed' })

    const sScout2 = makeAgent('s-scout2', { depth: 1, parentSession: 'cmd-1', name: 'scout-2' })
    agentsMap.set('s-scout2', sScout2)
    await emit('agent/created', { agent: sScout2 })
    await emit('subagent/start', { id: 's-scout2', parentSessionId: 'cmd-1', name: 'scout-2', task: 'recon next' })
    assert.equal(sScout2.selectedModels.at(-1)?.reasoningEffort, 'low', 'prior 0-write exit must never break effort tiering for new scouts')

    // 长路径名干员即使写了一条无意义 finding，realWrites 仍为 0，stallMs 到期照样升档 high
    await emit('subagent/start', {
      id: 's-long',
      parentSessionId: 'cmd-1',
      name: 'cmd-1/VeryLongCamelCaseWorkerNameExceeding28Chars',
      task: 'probe',
    })
    assert.equal(sLong.selectedModels.at(-1)?.reasoningEffort, 'low')
    await tools.get('lcl_write').execute({ kind: 'finding', text: '正在看看' }, { agent: sLong })

    await new Promise((r) => setTimeout(r, 60))
    assert.equal(sLong.selectedModels.at(-1)?.reasoningEffort, 'high', 'stallMs must escalate when realWrites is still 0')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 19. v0.3 P2 回归：refuter 优先级 / inconclusive 配额 / 纪元死路隔离 / 巡航持久化
// ---------------------------------------------------------------------------

test('v0.3 P2: refuter priority & target parsing, inconclusive quota & retry, epoch-isolated deadends, persistent cruise accounting', async () => {
  // #8 classifyDeadEnd & extractTargetDeadEndId
  assert.equal(classifyDeadEnd('WAF 规则字典已穷举 5000 条 payload 全部失败', 'waf').eligible, false)
  assert.equal(classifyDeadEnd('403 WAF 拦截：Directory scan empty, all 404 not found', 'waf').eligible, false)
  assert.equal(extractTargetDeadEndId('根据前置线索 e001，继续推翻 e008 的假设'), 'e008')
  assert.equal(extractTargetDeadEndId('refute-e012 based on e001'), 'e012')

  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v03-p2-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: 'P2 状态机验证', expectedFlags: 1 })

    // 同区 2 条待反证死路 + 只有 1 个未带 targetDeadEndId 的 refuter → 不得把两条同时标为 refuting
    const d1 = await store.appendEvent({ kind: 'deadend', section: 'waf', worker: 'w1', text: '被 ModSecurity 拦截姿势 1' })
    const d2 = await store.appendEvent({ kind: 'deadend', section: 'waf', worker: 'w2', text: '被 ModSecurity 拦截姿势 2' })
    const twoSameSec = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      activeWorkers: [
        { id: 'r-1', name: 'refuter-generic', state: 'running', role: 'refuter', effort: 'high', startedAt: Date.now(), steps: 0, writes: 0, section: 'waf' },
      ],
    })
    assert.equal(twoSameSec.pendingRefutes.filter((d) => d.status === 'refuting').length, 1)

    // inconclusive 不扣配额
    await store.appendEvent({
      kind: 'refute',
      targetEventId: d1.event.id,
      outcome: 'inconclusive',
      worker: 'r-1',
      text: '超时未跑完，卡在编码绕过',
    })
    const afterInc = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      maxRefutesPerSection: 2,
      maxRefutesPerEpoch: 2,
    })
    assert.equal(afterInc.refuteBudget.usedInEpoch, 0, 'inconclusive must not spend epoch refute budget')
    assert.equal(afterInc.inconclusiveDeadEnds[0]?.event.id, d1.event.id)

    // 切新纪元 → 旧死路不得污染新纪元
    await store.resetEnvironment('new container')
    const afterReset = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.equal(afterReset.effectiveEnvEpoch, 2)
    assert.equal(afterReset.pendingRefutes.length, 0)
    assert.equal(afterReset.inconclusiveDeadEnds.length, 0)
    assert.equal(afterReset.confirmedDeadEnds.length, 0)
    assert.notEqual(d2.event.id, '')

    // #10 换壳 section 名不重置空转 + 计数持久化
    const dir2 = mkdtempSync(path.join(os.tmpdir(), 'lcl-v03-cruise-'))
    try {
      const host1 = createMockDshHost(dir2)
      await apply(host1.ctx, {
        globalPatternsPath: 'off',
        defaultWorkerTimeoutMs: 60_000,
        concludeGraceMs: 5_000,
        reframeTriggerTurns: 99,
        maxZeroProgressCruise: 5,
      })
      const cmd1 = makeAgent('cmd-1', { depth: 0 })
      host1.agentsMap.set('cmd-1', cmd1)
      const wA = host1.tools.get('lcl_write')
      await wA.execute({ kind: 'init', text: '巡航持久化', autonomous: true }, { agent: cmd1 })

      // 写入同义无实体新发现的换壳 section finding → 不算进展
      const r1 = await wA.execute({ kind: 'finding', section: 'shell-1', text: '常规检查无输出' }, { agent: cmd1 })
      const r2 = await wA.execute({ kind: 'finding', section: 'shell-2', text: '再次检查还是空的' }, { agent: cmd1 })
      assert.match(r1.message, /不构成新进展/)
      assert.match(r2.message, /不构成新进展/)

      await host1.emit('agent/turn-stopping', { agent: cmd1, turn: { reason: { kind: 'completed' } } })
      await host1.emit('agent/turn-stopping', { agent: cmd1, turn: { reason: { kind: 'completed' } } })
      assert.equal(new LclStore(path.join(dir2, '.lcl')).readMetaSync()?.zeroProgressCruise, 2)

      // 模拟宿主重启（同会话 cmd-1 在新 lifecycle 实例恢复）：剩余配额只剩 3 轮
      const host2 = createMockDshHost(dir2)
      await apply(host2.ctx, {
        globalPatternsPath: 'off',
        defaultWorkerTimeoutMs: 60_000,
        concludeGraceMs: 5_000,
        reframeTriggerTurns: 99,
        maxZeroProgressCruise: 5,
      })
      const cmd2 = makeAgent('cmd-1', { depth: 0 })
      host2.agentsMap.set('cmd-1', cmd2)
      for (let i = 0; i < 6; i += 1) {
        await host2.emit('agent/turn-stopping', { agent: cmd2, turn: { reason: { kind: 'completed' } } })
      }
      assert.equal(cmd2.injected.length, 3, 'persisted zeroProgressCruise=2 must allow only 3 more turns up to cap=5')
      assert.match(String(cmd2.injected.at(-1)), /#5/)

      // #7 inconclusive 死路可被分支 4 接力且前 3 次正常提醒不扣 zeroProgressCruise
      const dir3 = mkdtempSync(path.join(os.tmpdir(), 'lcl-v03-inc-'))
      try {
        const host3 = createMockDshHost(dir3)
        await apply(host3.ctx, {
          globalPatternsPath: 'off',
          defaultWorkerTimeoutMs: 60_000,
          concludeGraceMs: 5_000,
          reframeTriggerTurns: 99,
          maxZeroProgressCruise: 5,
          maxRefutesPerSection: 3,
          maxRefutesPerEpoch: 4,
        })
        const cmd3 = makeAgent('cmd-1', { depth: 0 })
        host3.agentsMap.set('cmd-1', cmd3)
        const w3 = host3.tools.get('lcl_write')
        await w3.execute({ kind: 'init', text: 'inconclusive 接力', expected_flags: 1 }, { agent: cmd3 })
        await w3.execute({ kind: 'deadend', section: 'waf', text: '/admin 被 ModSecurity WAF 403 拦截' }, { agent: cmd3 })
        const deId = new LclStore(path.join(dir3, '.lcl')).readEventsSync().find((e) => e.kind === 'deadend').id
        await w3.execute({ kind: 'refute', target_id: deId, outcome: 'inconclusive', text: '超时未跑完' }, { agent: cmd3 })
        await host3.emit('agent/turn-stopping', { agent: cmd3, turn: { reason: { kind: 'completed' } } })
        assert.match(String(cmd3.injected.at(-1)), /死路反证续航/)
        assert.equal(new LclStore(path.join(dir3, '.lcl')).readMetaSync()?.zeroProgressCruise ?? 0, 0)
      } finally {
        rmSync(dir3, { recursive: true, force: true })
      }
    } finally {
      rmSync(dir2, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 20. v1.0 长程 120 事件 + 自动 Raw 归档 + 5 次压缩不失忆
// ---------------------------------------------------------------------------

test('v1.0 long-horizon (120 events): auto-archives verbose prose to raw/, keeps early unconsumed leads visible, and survives 5 compactions', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v10-long-'))
  try {
    const { ctx, tools, emit, promptContexts, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off', concludeGraceMs: 5_000 })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'scout-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)

    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')
    await lclWrite.execute({ kind: 'init', text: '多阶段长程靶场', expected_flags: 4 }, { agent: cmd })

    // 早期关键线索（第 1 条业务事件，绝不能在 120 条之后或压缩后丢失）
    await lclWrite.execute(
      {
        kind: 'cred',
        node: 'internal-panel',
        via_node: 'web-edge',
        lead_kind: 'key',
        text: '关键配置泄露：backup_api_key=key-alpha-9f8e7d6c，endpoint=/api/backup/export',
      },
      { agent: w1 },
    )

    // 写入 120 条事件，其中每 10 条包含一条 2000 字长日志
    const longOutput = `VERBOSE_START_${'A1B2C3D4_'.repeat(230)}_VERBOSE_END`
    assert.ok(longOutput.length > 2000)
    for (let i = 1; i <= 120; i += 1) {
      const text = i % 10 === 0
        ? `阶段 ${i} 探测日志详情：${longOutput}`
        : `阶段 ${i}：节点 service-${i % 8} 常规探测结果编号 ${i}，无异常响应`
      await lclWrite.execute(
        { kind: 'finding', node: `service-${i % 8}`, via_node: 'web-edge', text },
        { agent: w1 },
      )
    }

    const store = new LclStore(path.join(dir, '.lcl'))
    const events = store.readEventsSync()
    const archived = events.find((e) => e.fullTextArchived)
    assert.ok(archived && archived.raw, 'verbose finding must auto-archive to raw/')
    assert.ok(archived.text.length < 520, 'events.jsonl must stay compact')
    const rawCheck = await lclRead.execute({ raw: archived.raw, lines: 5 }, { agent: cmd })
    assert.match(rawCheck.message, /VERBOSE_END/, 'archived raw file must stay 100% lossless')

    // 看板预算校验与早期未消费线索完好性
    const boardText = promptContexts.find((c) => c.name === 'lcl-board').text({ agent: cmd })
    assert.ok(boardText.length <= 3600, `planner board (${boardText.length}) must stay <= 3600`)
    assert.match(boardText, /key-alpha-9f8e7d6c/, 'early unconsumed lead must stay intact in planner board')
    assert.match(boardText, /\/api\/backup\/export/)

    // 连续模拟 5 次压缩恢复
    const recCtx = promptContexts.find((c) => c.name === 'lcl-recovery')
    for (let c = 1; c <= 5; c += 1) {
      await emit('session/event', cmd.session, { type: 'compaction/end' })
      const snapshot = recCtx.text({ agent: cmd })
      assert.match(snapshot, /LCL 压缩无损恢复/)
      assert.match(snapshot, /key-alpha-9f8e7d6c/, `compaction #${c} must retain early unconsumed lead`)
      assert.match(snapshot, /internal-panel/, `compaction #${c} must retain node map`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 21. v1.0 工作记忆整理 + 视角分离 + 开放式自主决策
// ---------------------------------------------------------------------------

test('v1.0 working memory curation: invalidate_id, consume_id, view=world|leads|node, worker focusNode, open cruise', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v10-world-'))
  try {
    const { ctx, tools, emit, promptContexts, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off', concludeGraceMs: 5_000, reframeTriggerTurns: 99 })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const wEdge = makeAgent('w-edge', { depth: 1, parentSession: 'cmd-1', name: 'scout-edge' })
    const wInternal = makeAgent('w-int', { depth: 1, parentSession: 'cmd-1', name: 'worker-internal' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-edge', wEdge)
    agentsMap.set('w-int', wInternal)

    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')
    await lclWrite.execute({ kind: 'init', text: '多节点工作记忆验证', expected_flags: 3 }, { agent: cmd })

    await lclWrite.execute(
      { kind: 'primitive', node: 'web-edge', text: '旧原语：可通过 MyISAM DATA DIRECTORY 写 plugin_dir' },
      { agent: wEdge },
    )
    const store = new LclStore(path.join(dir, '.lcl'))
    const capEv = store.readEventsSync().find((e) => e.kind === 'primitive')
    assert.ok(capEv)

    await lclWrite.execute(
      { kind: 'cred', node: 'db-node', via_node: 'web-edge', lead_kind: 'credential', text: 'db_admin=root:s3cr3t_2026' },
      { agent: wEdge },
    )
    const leadEv = store.readEventsSync().find((e) => e.kind === 'cred')
    assert.ok(leadEv)

    // 写入一个可反证死路 + 未消费线索 → onTurnStopping 不强迫先打旧死路，给予开放式选项
    await lclWrite.execute(
      { kind: 'deadend', node: 'web-edge', text: '/admin 路径被 ModSecurity WAF 403 拦截' },
      { agent: wEdge },
    )
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    const openMsg = String(cmd.injected.at(-1))
    assert.match(openMsg, /优先选择权交给你/)
    assert.match(openMsg, new RegExp(leadEv.id))

    // 干员 w-int 启动并操作 db-node，消费线索并作废旧原语
    await emit('subagent/start', { id: 'w-int', parentSessionId: 'cmd-1', name: 'worker-internal', task: 'check db-node' })
    await lclWrite.execute(
      {
        kind: 'finding',
        node: 'db-node',
        via_node: 'web-edge',
        consume_id: leadEv.id,
        invalidate_id: capEv.id,
        node_status: 'done',
        text: '已消费数据库凭据完成取证，同时确认旧 MyISAM UDF 原语物理无效予以降级作废',
      },
      { agent: wInternal },
    )

    const compiled = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    assert.equal(compiled.world.capabilities.find((c) => c.id === capEv.id)?.status, 'invalidated')
    assert.equal(compiled.world.leads.find((l) => l.id === leadEv.id)?.status, 'consumed')
    assert.equal(compiled.world.nodes.find((n) => n.id === 'db-node')?.status, 'done')
    assert.equal(compiled.world.nodes.find((n) => n.id === 'db-node')?.parentNodeId, 'web-edge')

    // Worker 视角聚焦 focusNode
    const workerBoard = promptContexts.find((c) => c.name === 'lcl-board').text({ agent: wInternal })
    assert.match(workerBoard, /当前干员聚焦节点: db-node \(上游: web-edge\)/)

    await emit('subagent/end', { id: 'w-int', stopReason: 'completed' })
    const boardAfter = promptContexts.find((c) => c.name === 'lcl-board').text({ agent: cmd })
    assert.doesNotMatch(boardAfter, /存活能力与原语/)
    assert.doesNotMatch(boardAfter, /MyISAM DATA DIRECTORY/, 'invalidated capability must leave active board')
    assert.doesNotMatch(boardAfter, /未消费线索/, 'consumed lead must leave unconsumed leads slot')

    // lcl_read 新视图验证
    const worldMd = await lclRead.execute({ view: 'world' }, { agent: cmd })
    assert.match(worldMd.message, /世界工作模型/)
    assert.match(worldMd.message, /已作废能力/)
    const leadsView = await lclRead.execute({ view: 'leads' }, { agent: cmd })
    assert.match(leadsView.message, /已消化/)
    const nodeView = await lclRead.execute({ view: 'node', node: 'db-node' }, { agent: cmd })
    assert.match(nodeView.message, /上游 web-edge/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 22. v1.0 突触雪崩防护：高频公共 IP 不触发全量唤醒，低频实体仍精准唤醒
// ---------------------------------------------------------------------------

test('v1.0 synaptic avalanche guard: high-frequency shared anchor does not wake all sections, rare cue still wakes target', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v10-avalanche-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: '防止高频词全局雪崩', expectedFlags: 2 })

    // 8 个 section 全部包含公共入口 10.0.1.9:80，但仅 sec-0 含罕见组件名 modsecurity 与 x-special-sig
    await store.appendEvent({
      kind: 'finding',
      section: 'sec-0',
      worker: 'w1',
      text: '10.0.1.9:80 在 /gateway 返回头发现 x-special-sig 且走 modsecurity',
    })
    for (let i = 1; i <= 7; i += 1) {
      await store.appendEvent({
        kind: 'finding',
        section: `sec-${i}`,
        worker: 'w1',
        text: `10.0.1.9:80 在第 ${i} 个服务接口常规探针`,
      })
    }

    // 末尾事件仅提及高频公共锚点 10.0.1.9:80 → 不得把前面休眠的 sec-1..sec-4 全唤醒
    await store.appendEvent({
      kind: 'finding',
      section: 'sec-8',
      worker: 'w2',
      text: '继续针对 10.0.1.9:80 入口验证常规路径',
    })
    const c1 = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync(), hotEpochWindow: 2 })
    const dormantWoken = c1.sections.filter((s) => s.reactivatedBy && s.section !== 'sec-8')
    assert.equal(dormantWoken.length, 0, 'high-frequency shared IP must not trigger synaptic avalanche')

    // 末尾事件命中低频稀有实体 x-special-sig → 精准只唤醒 sec-0
    await store.appendEvent({
      kind: 'cred',
      section: 'sec-9',
      worker: 'w2',
      text: '从 JS 源码里还原出 x-special-sig 的签名密钥 secret-01',
    })
    const c2 = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync(), hotEpochWindow: 2 })
    const sec0 = c2.sections.find((s) => s.section === 'sec-0')
    assert.equal(sec0?.status, 'active')
    assert.match(sec0?.reactivatedBy ?? '', /x-special-sig/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 23. v1.0 进度驱动 LoopDetector：4 次重复软纠偏不杀停，真实进展清零，8 次上报指挥官裁决
// ---------------------------------------------------------------------------

test('v1.0 progress-driven LoopDetector: warns and escalates on 4 identical retries, resets on progress, reports to Commander at 8 without auto-kill', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v10-loop-'))
  try {
    const { ctx, tools, runGuard, emit, promptContexts, agentsMap } = createMockDshHost(dir)
    await apply(ctx, {
      globalPatternsPath: 'off',
      defaultWorkerTimeoutMs: 120_000,
      concludeGraceMs: 5_000,
      stallSteps: 50,
      stallMs: 0,
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-loop', { depth: 1, parentSession: 'cmd-1', name: 'worker-loop' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-loop', w1)

    const lclWrite = tools.get('lcl_write')
    await lclWrite.execute({ kind: 'init', text: '循环检测验证', expected_flags: 1 }, { agent: cmd })
    await emit('subagent/start', { id: 'w-loop', parentSessionId: 'cmd-1', name: 'worker-loop', task: 'probe api' })

    // 连续 4 次同类爆破尝试（即使参数编号在变）
    for (let i = 1; i <= 4; i += 1) {
      await emit('session/event', w1.session, {
        type: 'tool/call',
        data: { toolName: 'bash', arguments: { command: `curl -s http://172.18.0.3:8080/login?id=${i}` } },
      })
    }
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(w1.steered.length, 1, 'streak=4 must trigger soft correction steer')
    assert.match(String(w1.steered[0]), /策略纠偏/)
    assert.equal(w1.selectedModels.at(-1)?.reasoningEffort, 'high', 'loop warn must escalate effort to high')
    assert.equal(runGuard({ agent: w1, name: 'bash', arguments: { command: 'ls' } }), undefined)

    // 干员产生真实进展后，重复计数器清零
    await lclWrite.execute(
      { kind: 'primitive', section: 'api', text: '发现可通过 X-Api-Key 绕过直接请求 /api/export' },
      { agent: w1 },
    )

    // 再连续重复 8 次无进展调用 → 仍不擅自杀停，而是上报指挥官裁决 + 看板亮起 ⚠️重复8次
    for (let i = 1; i <= 8; i += 1) {
      await emit('session/event', w1.session, {
        type: 'tool/call',
        data: { toolName: 'bash', arguments: { command: `curl -s http://172.18.0.3:8080/try/${i}` } },
      })
    }
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(runGuard({ agent: w1, name: 'bash', arguments: { command: 'ls' } }), undefined, 'must not auto-kill worker without Commander judgment')
    const alertCountAfter8 = cmd.injected.length
    assert.ok(alertCountAfter8 >= 1, 'Commander must receive loop advisory at streak=8')
    assert.match(String(cmd.injected.at(-1)), /干员异常上报/)
    assert.match(String(cmd.injected.at(-1)), /agent_id=w-loop/)
    assert.match(String(cmd.injected.at(-1)), /send_message|interrupt_agent/)

    const boardText = promptContexts.find((c) => c.name === 'lcl-board').text({ agent: cmd })
    assert.match(boardText, /id=w-loop/)
    assert.match(boardText, /⚠️重复8次/)

    // streak=9 不应刷屏重复上报
    await emit('session/event', w1.session, {
      type: 'tool/call',
      data: { toolName: 'bash', arguments: { command: 'curl -s http://172.18.0.3:8080/try/9' } },
    })
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(cmd.injected.length, alertCountAfter8, 'streak=9 must not spam duplicate Commander alerts')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 24. v1.1 提示词与契约精简：模式自适应、干员角色分离、验收卡 ID、压缩去重、精简 Schema
// ---------------------------------------------------------------------------

test('v1.1 prompt clarity: mode-aware commander, role-split workers, verifier brief ids, compaction dedup & streamlined tool schema', async () => {
  const selfDir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v11-self-'))
  const extDir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v11-ext-'))
  try {
    // 1) self 模式：指挥官含 verify-* / complete，干员按角色严格隔离
    const selfHost = createMockDshHost(selfDir)
    await apply(selfHost.ctx, { globalPatternsPath: 'off', concludeGraceMs: 5_000 })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const scout = makeAgent('w-scout', { depth: 1, parentSession: 'cmd-1', name: 'scout-1' })
    const refuter = makeAgent('w-ref', { depth: 1, parentSession: 'cmd-1', name: 'refute-e001' })
    const verifier = makeAgent('w-ver', { depth: 1, parentSession: 'cmd-1', name: 'verify-claims' })
    selfHost.agentsMap.set('cmd-1', cmd)
    selfHost.agentsMap.set('w-scout', scout)
    selfHost.agentsMap.set('w-ref', refuter)
    selfHost.agentsMap.set('w-ver', verifier)

    const lclWrite = selfHost.tools.get('lcl_write')
    const lclRead = selfHost.tools.get('lcl_read')
    await lclWrite.execute({ kind: 'init', text: '攻防渗透测试', expected_flags: 1 }, { agent: cmd })

    const getPersona = (host, agent) => {
      const pre = host.promptSections.find((s) => s.name === 'deployment:persona-prefix')?.text({ agent }) ?? ''
      const suf = host.promptSections.find((s) => s.name === 'deployment:persona-suffix')?.text({ agent }) ?? ''
      return `${pre}\n${suf}`
    }

    const selfCmdPrompt = getPersona(selfHost, cmd)
    assert.match(selfCmdPrompt, /独立验收模式/)
    assert.match(selfCmdPrompt, /verify-\*/)
    assert.match(selfCmdPrompt, /lcl_read\(verify_brief=true\)/)
    assert.match(selfCmdPrompt, /lcl_write\(kind="complete"/)

    await selfHost.emit('subagent/start', { id: 'w-scout', parentSessionId: 'cmd-1', name: 'scout-1', task: 'recon' })
    await selfHost.emit('subagent/start', { id: 'w-ref', parentSessionId: 'cmd-1', name: 'refute-e001', task: 'refute e001' })
    await selfHost.emit('subagent/start', { id: 'w-ver', parentSessionId: 'cmd-1', name: 'verify-claims', task: 'verify' })

    const scoutPrompt = getPersona(selfHost, scout)
    assert.match(scoutPrompt, /LCL 渗透干员/)
    assert.doesNotMatch(scoutPrompt, /REFUTER|VERIFIER/)

    const refuterPrompt = getPersona(selfHost, refuter)
    assert.match(refuterPrompt, /LCL 死路反证干员/)
    assert.match(refuterPrompt, /REFUTER/)
    assert.doesNotMatch(refuterPrompt, /VERIFIER/)

    const verifierPrompt = getPersona(selfHost, verifier)
    assert.match(verifierPrompt, /LCL 独立验收干员/)
    assert.match(verifierPrompt, /VERIFIER/)
    assert.doesNotMatch(verifierPrompt, /REFUTER|同一凭据/)

    // 2) verify_brief 输出精确 claim.event.id，且不误称“凭据”
    await lclWrite.execute(
      { kind: 'flag', flag: 'FLAG{verify_id_check_2026}', node: 'web', text: '拿到管理员 flag' },
      { agent: scout },
    )
    const flagEv = new LclStore(path.join(selfDir, '.lcl')).readEventsSync().find((e) => e.kind === 'flag')
    assert.ok(flagEv)
    const brief = await lclRead.execute({ verify_brief: true }, { agent: cmd })
    assert.match(brief.message, new RegExp(`- ${flagEv.id} \\|`))
    assert.doesNotMatch(brief.message, /同一凭据/)

    // 3) 压缩恢复当轮：lcl-board 退让避免重复注入，下一轮恢复正常
    await selfHost.emit('session/event', cmd.session, { type: 'compaction/end' })
    const boardCtx = selfHost.promptContexts.find((c) => c.name === 'lcl-board')
    const recCtx = selfHost.promptContexts.find((c) => c.name === 'lcl-recovery')
    assert.equal(boardCtx.text({ agent: cmd }), '', 'lcl-board must yield to lcl-recovery on compaction turn')
    assert.match(recCtx.text({ agent: cmd }), /LCL 压缩无损恢复/)
    assert.match(boardCtx.text({ agent: cmd }), /\[LCL 共享介质\]/, 'lcl-board must resume on subsequent turns')
    assert.equal(recCtx.text({ agent: cmd }), '')

    // 4) Schema 瘦身校验 + 后端旧别名兼容
    const props = lclWrite.parameters.properties
    for (const hidden of ['verify_outcome', 'flag_status', 'section', 'lead_kind', 'node_status', 'pattern_summary']) {
      assert.equal(Object.hasOwn(props, hidden), false, `schema should hide redundant field: ${hidden}`)
    }
    assert.equal(props.kind.enum.includes('claim'), false, 'schema kind enum should omit claim alias')
    const compatWrite = await lclWrite.execute(
      { kind: 'finding', section: 'legacy-sec', text: '旧参数 section 后端仍兼容' },
      { agent: scout },
    )
    assert.equal(compatWrite.ok, true)
    assert.match(compatWrite.message, /legacy-sec/)

    // 5) external 模式：隐藏 self-only 规则
    seedExternalMeta(extDir, { envEpoch: 1, expectedFlags: 2 })
    const extHost = createMockDshHost(extDir)
    await apply(extHost.ctx, { globalPatternsPath: 'off', concludeGraceMs: 5_000 })
    const extCmd = makeAgent('cmd-ext', { depth: 0 })
    const extWorker = makeAgent('w-ext', { depth: 1, parentSession: 'cmd-ext', name: 'scout-1' })
    extHost.agentsMap.set('cmd-ext', extCmd)
    extHost.agentsMap.set('w-ext', extWorker)

    await extHost.tools.get('lcl_write').execute(
      { kind: 'flag', flag: 'FLAG{ext_board_test}', node: 'api', text: '外部裁判候选' },
      { agent: extWorker },
    )
    const extCmdPrompt = getPersona(extHost, extCmd)
    assert.match(extCmdPrompt, /外部裁判模式/)
    assert.doesNotMatch(extCmdPrompt, /verify-\*|verify_brief|独立验收模式/)
    const extBoard = extHost.promptContexts.find((c) => c.name === 'lcl-board').text({ agent: extCmd })
    assert.match(extBoard, /由外部平台裁决计分并自动收口/)
  } finally {
    rmSync(selfDir, { recursive: true, force: true })
    rmSync(extDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 25. 根治持久 Shell 丢失 & 多阶段渗透时间/循环误杀
// ---------------------------------------------------------------------------

test('v1.2 Shared shell pool, resident PTY workers, LoopDetector fix, unlimited default workers & two-tier command timeout', async () => {
  assert.equal(DEFAULT_LCL_CONFIG.defaultWorkerTimeoutMs, 0)
  assert.equal(DEFAULT_LCL_CONFIG.deepWorkerTimeoutMs, 0)
  assert.equal(DEFAULT_LCL_CONFIG.refuterTimeoutMs, 0)
  assert.equal(DEFAULT_LCL_CONFIG.verifierTimeoutMs, 0)
  assert.equal(DEFAULT_LCL_CONFIG.stallMs, 0)
  assert.equal(DEFAULT_LCL_CONFIG.stallKillSteps, 0)
  assert.equal(DEFAULT_LCL_CONFIG.commandTimeoutSec, 0)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v12-shell-'))
  let cleanupShell = async () => {}
  try {
    const { ctx, tools, runGuard, emit, promptContexts, agentsMap, livePtys } = createMockDshHost(dir)
    await apply(ctx, {
      globalPatternsPath: 'off',
      concludeGraceMs: 5_000,
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'worker-1' })
    const w2 = makeAgent('w-2', { depth: 1, parentSession: 'cmd-1', name: 'worker-2' })
    const wPty = makeAgent('w-pty', { depth: 1, parentSession: 'cmd-1', name: 'worker-pty' })
    const wDeep = makeAgent('w-deep', { depth: 1, parentSession: 'cmd-1', name: 'deep-exploit' })
    const wRef = makeAgent('w-ref', { depth: 1, parentSession: 'cmd-1', name: 'refute-e001' })
    const ver1 = makeAgent('ver-1', { depth: 1, parentSession: 'cmd-1', name: 'verify-claims' })
    for (const a of [cmd, w1, w2, wPty, wDeep, wRef, ver1]) agentsMap.set(a.id, a)

    const lclWrite = tools.get('lcl_write')
    const lclShell = tools.get('lcl_shell')
    cleanupShell = () => lclShell.execute({ action: 'close', id: 'sh-web' }, { agent: cmd }).catch(() => {})
    await lclWrite.execute({ kind: 'init', text: '多阶段持久 Shell 与防误杀测试', expected_flags: 1, forbidden_paths: ['/etc/shadow'] }, { agent: cmd })

    // 1) 共享 Shell 跨干员持久：w1 open & set env -> w1 退出 -> sh-web 仍存活 -> w2 接管读取同一变量
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'worker-1', task: 'open shell' })
    const opened = await lclShell.execute(
      { action: 'open', name: 'sh-web', node: 'web-edge', summary: 'www-data interactive shell', wait_ms: 800, idle_ms: 200 },
      { agent: w1 },
    )
    assert.equal(opened.ok, true)
    assert.match(opened.message, /sh-web/)

    const step1 = await lclShell.execute(
      { action: 'exec', id: 'sh-web', input: 'export LCL_SECRET_STATE=foothold_7788 && echo STEP1_$((40+2))', wait_ms: 4000, idle_ms: 200 },
      { agent: w1 },
    )
    assert.match(step1.message, /STEP1_42/)

    // w1 退出后，sh-web 必须继续活着并在看板可见
    await emit('subagent/end', { id: 'w-1', stopReason: 'completed' })
    const listAfterW1 = await lclShell.execute({ action: 'list' }, { agent: cmd })
    assert.match(listAfterW1.message, /sh-web \[alive/)

    await emit('subagent/start', { id: 'w-2', parentSessionId: 'cmd-1', name: 'worker-2', task: 'takeover shell' })
    const boardCtx = promptContexts.find((c) => c.name === 'lcl-board')
    assert.match(boardCtx.text({ agent: cmd }), /🔌 战役共享 Shell/)
    assert.match(boardCtx.text({ agent: w2 }), /sh-web \[alive/)

    const step2 = await lclShell.execute(
      { action: 'exec', id: 'sh-web', input: 'echo GOT:${LCL_SECRET_STATE}:END', wait_ms: 4000, idle_ms: 200 },
      { agent: w2 },
    )
    assert.match(step2.message, /GOT:foothold_7788:END/)

    const scrollback = await lclShell.execute({ action: 'read', id: 'sh-web', tail_lines: 40 }, { agent: cmd })
    assert.match(scrollback.message, /GOT:foothold_7788:END/)

    // 2) Guard 护栏：指挥官禁 exec/open，但允许 list/read；禁区路径拦截 lcl_shell
    assert.match(runGuard({ agent: cmd, name: 'lcl_shell', arguments: { action: 'exec', id: 'sh-web', input: 'id' } }) ?? '', /只调度，不亲打/)
    assert.equal(runGuard({ agent: cmd, name: 'lcl_shell', arguments: { action: 'list' } }), undefined)
    assert.match(runGuard({ agent: w2, name: 'lcl_shell', arguments: { action: 'exec', id: 'sh-web', input: 'cat /etc/shadow' } }) ?? '', /禁区拦截/)

    // 3) 两级命令超时：bash 省略时默认补齐 timeoutMs=90000（匹配 dsh-tool-bash 真参数名），显式传入不设硬上限
    const omittedArgs = { command: 'nmap -sV 10.0.0.1' }
    assert.equal(runGuard({ agent: w2, name: 'bash', arguments: omittedArgs }), undefined)
    assert.equal(omittedArgs.timeoutMs, 90_000)

    const explicitLongArgs = { command: 'nmap -p- 10.0.0.1', timeout: 1_800_000 }
    assert.equal(runGuard({ agent: w2, name: 'bash', arguments: explicitLongArgs }), undefined)
    assert.equal(explicitLongArgs.timeout, 1_800_000)
    const explicitLongMsArgs = { command: 'nmap -p- 10.0.0.1', timeoutMs: 1_800_000 }
    assert.equal(runGuard({ agent: w2, name: 'bash', arguments: explicitLongMsArgs }), undefined)
    assert.equal(explicitLongMsArgs.timeoutMs, 1_800_000)

    // 4) LoopDetector 防误杀：edit + run 不触发；长 Bearer Token 枚举不同接口不撞骨架
    const detector = new WorkerLoopDetector()
    for (let i = 0; i < 10; i += 1) {
      assert.equal(detector.observe('s1', 'edit', { path: '/tmp/exp.py' }).level, 'none')
      assert.equal(detector.observe('s1', 'bash', { command: 'python3 /tmp/exp.py' }).level, 'none')
    }
    const longJwt = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${'a'.repeat(110)}.${'b'.repeat(40)}`
    for (let i = 0; i < 10; i += 1) {
      const obs = detector.observe('s2', 'bash', {
        command: `curl -s -H "Authorization: Bearer ${longJwt}" http://10.0.1.5/api/v1/resource_${i}_endpoint`,
      })
      assert.equal(obs.level, 'none', `distinct tail endpoint #${i} must not collide`)
    }

    // 5) 默认由指挥官裁决：跑满 30 步不杀停，改为上报指挥官并在看板展示 id + 步数/写数 + ⚠️告警；写入后自动清告警
    livePtys.add('w-pty')
    await emit('subagent/start', { id: 'w-pty', parentSessionId: 'cmd-1', name: 'worker-pty', task: 'ssh shell' })
    await emit('subagent/start', { id: 'w-deep', parentSessionId: 'cmd-1', name: 'deep-exploit', task: 'deep chain' })
    await emit('subagent/start', { id: 'w-ref', parentSessionId: 'cmd-1', name: 'refute-e001', task: 'bypass waf' })
    for (let s = 0; s < 30; s += 1) {
      await emit('session/event', w2.session, { type: 'step/start' })
      await emit('session/event', wPty.session, { type: 'step/start' })
      await emit('session/event', wDeep.session, { type: 'step/start' })
      await emit('session/event', wRef.session, { type: 'step/start' })
    }
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(w2.selectedModels.at(-1)?.reasoningEffort, 'high', 'ordinary worker should escalate to high at stallSteps=12')
    assert.equal(runGuard({ agent: w2, name: 'bash', arguments: { command: 'id' } }), undefined, 'ordinary worker must never be killed by step count under defaults')
    assert.equal(runGuard({ agent: wPty, name: 'bash', arguments: { command: 'id' } }), undefined, 'live PTY worker must stay alive')
    assert.equal(runGuard({ agent: wDeep, name: 'bash', arguments: { command: 'id' } }), undefined, 'deep worker must stay alive')
    assert.equal(runGuard({ agent: wRef, name: 'bash', arguments: { command: 'id' } }), undefined, 'refuter worker must stay alive')

    assert.ok(cmd.injected.some((m) => /干员态势上报.*worker-2/.test(String(m))), 'Commander must receive advisory for 24-step silent worker')
    const cmdBoardWithAlert = boardCtx.text({ agent: cmd })
    assert.match(cmdBoardWithAlert, /id=w-2.*0写.*⚠️24步未落盘/)

    await lclWrite.execute({ kind: 'finding', node: 'web-edge', text: 'w2 阶段发现落盘' }, { agent: w2 })
    const boardAfterW2Write = boardCtx.text({ agent: cmd })
    assert.match(boardAfterW2Write, /id=w-2[^\n]*1写/)
    assert.doesNotMatch(boardAfterW2Write, /id=w-2[^\n]*⚠️/, 'w2 alert clears once w2 writes to lcl_write')

    await emit('subagent/end', { id: 'w-pty', stopReason: 'completed' })
    const cmdBoardWithResident = boardCtx.text({ agent: cmd })
    assert.match(cmdBoardWithResident, /🧷 驻留待命干员/)
    assert.match(cmdBoardWithResident, /worker-pty.*agent_id=w-pty/)

    // 6) HardStop 统一清理战役共享 Shell
    await lclWrite.execute({ kind: 'flag', flag: 'FLAG{shared_shell_win}', node: 'web-edge', text: '通过共享 shell 拿到 flag' }, { agent: w2 })
    const fEv = new LclStore(path.join(dir, '.lcl')).readEventsSync().find((e) => e.kind === 'flag')
    await lclWrite.execute({ kind: 'verify', target_id: fEv.id, outcome: 'verified', text: '独立复现通过' }, { agent: ver1 })
    const doneRes = await lclWrite.execute({ kind: 'complete', text: '收口清理共享 shell' }, { agent: cmd })
    assert.match(doneRes.message, /硬刹车/)

    const listAfterStop = await lclShell.execute({ action: 'list' }, { agent: cmd })
    assert.match(listAfterStop.message, /暂无共享 Shell/)
  } finally {
    await cleanupShell()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 26. v1.3 缓存Prefix稳定性：看板无秒级/步级抖动，仅在上下文>=80%才显示百分比
// ---------------------------------------------------------------------------

test('v1.3 Cache-stable renderBoard: identical across wall-clock time & worker steps without LCL writes', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v13-cache-'))
  try {
    const { ctx, tools, emit, promptContexts, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'worker-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)

    await tools.get('lcl_write').execute({ kind: 'init', text: '缓存稳定性测试' }, { agent: cmd })
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'worker-1', task: 'enumerate api' })

    const store = new LclStore(path.join(dir, '.lcl'))
    const compiled = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      activeWorkers: [{ id: 'w-1', name: 'worker-1', state: 'running', role: 'worker', startedAt: Date.now() - 5000, steps: 2, writes: 0 }],
    })

    const snap1 = renderBoard({ compiled, depth: 0, contextPct: 12, nowMs: 1_700_000_000_000 })
    const snap2 = renderBoard({ compiled, depth: 0, contextPct: 55, nowMs: 1_700_000_600_000 })
    assert.equal(snap1, snap2, 'renderBoard must be byte-identical across time & context <80%')

    for (let s = 0; s < 5; s += 1) {
      await emit('session/event', w1.session, { type: 'step/start' })
    }
    const boardCtx = promptContexts.find((c) => c.name === 'lcl-board')
    const liveA = boardCtx.text({ agent: cmd })
    await new Promise((r) => setTimeout(r, 15))
    await emit('session/event', w1.session, { type: 'step/start' })
    const liveB = boardCtx.text({ agent: cmd })
    assert.equal(liveA, liveB, 'board snapshot must not change on worker step/start before threshold')

    const highCtx = renderBoard({ compiled, depth: 0, contextPct: 85, nowMs: 1_700_000_000_000 })
    assert.match(highCtx, /⚠️上下文 80%\+/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 27. v1.3 持久化 Python REPL (lcl_eval)：跨步保持状态 + 自动 raw 归档 + 护栏 + HardStop 清理
// ---------------------------------------------------------------------------

test('v1.3 Persistent Python REPL (lcl_eval): stateful vars, overflow archive, guard & HardStop cleanup', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v13-eval-'))
  let evalPoolRef = null
  try {
    const { ctx, tools, runGuard, emit, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'worker-1' })
    const ver1 = makeAgent('ver-1', { depth: 1, parentSession: 'cmd-1', name: 'verify-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    agentsMap.set('ver-1', ver1)

    const lclWrite = tools.get('lcl_write')
    const lclEval = tools.get('lcl_eval')
    await lclWrite.execute({ kind: 'init', text: 'REPL 持久化测试', expected_flags: 1, forbidden_paths: ['/etc/shadow'] }, { agent: cmd })
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'worker-1', task: 'python probe' })

    // 1) 状态跨步保持 + 表达式自动回显
    const r1 = await lclEval.execute({ session: 'calc', code: 'state_val = 21 * 2\nstate_val' }, { agent: w1 })
    assert.equal(r1.ok, true)
    assert.match(r1.message, /=> 42/)

    const r2 = await lclEval.execute({ session: 'calc', code: 'state_val + 8' }, { agent: w1 })
    assert.equal(r2.ok, true)
    assert.match(r2.message, /=> 50/)

    // 2) 超长输出自动无损归档 raw/eval-calc-*.txt
    const big = await lclEval.execute({ session: 'calc', code: 'print("X" * 14500)' }, { agent: w1 })
    assert.equal(big.ok, true)
    assert.match(big.message, /raw:eval-calc-/)

    // 3) 独立 LclEvalPool 超时清理与 HardStop 回收
    evalPoolRef = new LclEvalPool()
    const tout = await evalPoolRef.eval(path.join(dir, '.lcl'), {
      session: 'slow',
      code: 'import time\ntime.sleep(5)',
      timeoutMs: 250,
    })
    assert.equal(tout.ok, false)
    assert.equal(tout.timedOut, true)
    await evalPoolRef.closeCampaign(path.join(dir, '.lcl'))

    // 4) Guard：禁区路径拦截 + 指挥官本地可用但禁网络探测
    assert.match(runGuard({ agent: w1, name: 'lcl_eval', arguments: { code: 'open("/etc/shadow").read()' } }) ?? '', /禁区拦截/)
    assert.equal(runGuard({ agent: cmd, name: 'lcl_eval', arguments: { code: '1 + 1' } }), undefined)
    assert.match(
      runGuard({ agent: cmd, name: 'lcl_eval', arguments: { code: 'import urllib.request; urllib.request.urlopen("http://10.0.0.1")' } }) ?? '',
      /只调度，不亲打/,
    )

    // 5) HardStop 自动清理 evalPool
    await lclWrite.execute({ kind: 'flag', flag: 'FLAG{eval_ok_1}', node: 'py', text: 'flag' }, { agent: w1 })
    const fEv = new LclStore(path.join(dir, '.lcl')).readEventsSync().find((e) => e.kind === 'flag')
    await lclWrite.execute({ kind: 'verify', target_id: fEv.id, outcome: 'verified', text: '复现' }, { agent: ver1 })
    const comp = await lclWrite.execute({ kind: 'complete', text: 'done' }, { agent: cmd })
    assert.match(comp.message, /硬刹车/)
    assert.match(runGuard({ agent: w1, name: 'lcl_eval', arguments: { code: '1+1' } }) ?? '', /lcl-hardstop/)
  } finally {
    await evalPoolRef?.disposeAll?.()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 28. v1.3 同步外部裁判网关：lcl_write(flag) 当场拿到 accepted / duplicate / rejected 与硬刹车
// ---------------------------------------------------------------------------

test('v1.3 Synchronous Verdict Gateway: lcl_write(flag) gets immediate authoritative verdict & hard-stops on final flag', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v13-gw-'))
  let gwVerdicts = 0
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    if (req.headers['x-lcl-gateway-token'] !== 'secret-gw-token') {
      res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'forbidden' }))
      return
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (body.flag === 'FLAG{wrong}') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({ ok: true, accepted: false, duplicate: false, reason: 'incorrect value', verifiedCount: 0, expectedCount: 1, completed: false }),
      )
      return
    }
    gwVerdicts += 1
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({ ok: true, accepted: true, duplicate: false, verifiedCount: 1, expectedCount: 1, completed: true }),
    )
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    seedExternalMeta(dir, { envEpoch: 1, expectedFlags: 1 })
    const { ctx, tools, agentsMap, interrupted } = createMockDshHost(dir)
    await apply(ctx, {
      globalPatternsPath: 'off',
      verdictGatewayUrl: `http://127.0.0.1:${port}/submit`,
      verdictGatewayToken: 'secret-gw-token',
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'worker-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)

    const directProbe = await submitToVerdictGateway(
      `http://127.0.0.1:${port}/submit`,
      { flag: 'FLAG{wrong}', envEpoch: 1 },
      { token: 'wrong-token' },
    )
    assert.equal(directProbe.ok, false)

    const rejRes = await tools.get('lcl_write').execute(
      { kind: 'flag', flag: 'FLAG{wrong}', node: 'api', text: 'wrong candidate' },
      { agent: w1 },
    )
    assert.match(rejRes.message, /平台驳回/)
    assert.equal(new LclStore(path.join(dir, '.lcl')).readMetaSync()?.status, 'active')

    const accRes = await tools.get('lcl_write').execute(
      { kind: 'flag', flag: 'FLAG{right_one}', node: 'api', text: 'valid flag' },
      { agent: w1 },
    )
    assert.equal(gwVerdicts, 1)
    assert.match(accRes.message, /网关回执：平台确认全部达标|硬刹车/)
    assert.equal(evaluateCampaignClosure(dir, { requireExternalAuthority: true }).closed, true)
    assert.equal(interrupted.length >= 0, true)
  } finally {
    await new Promise((r) => server.close(r))
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 29. v1.3 批量整理 · 通用 invalidate_id · 跨纪元线索降权 · 动量评估 · 高原体检
// ---------------------------------------------------------------------------

test('v1.3 Batch curation, universal invalidate_id, epoch lead priority, momentum & plateau pulse', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v13-world-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: '跨纪元通用世界模型测试', expectedFlags: 2, verificationMode: 'external', envEpoch: 1 })
    const c1 = await store.appendEvent({ kind: 'cred', nodeId: 'old-ip-1', text: 'Env#1 old token abc', worker: 'w1' })
    const c2 = await store.appendEvent({ kind: 'cred', nodeId: 'old-ip-2', text: 'Env#1 old token def', worker: 'w1' })
    const oldFinding = await store.appendEvent({ kind: 'finding', nodeId: 'old-ip-1', text: 'unverified stale guess about secret', worker: 'w1' })

    // 切到 Env#2（模拟外置 reset）
    await store.appendVerdict({ type: 'env_reset', envEpoch: 2, reason: 'restart', source: 'driver' })
    await store.syncVerdicts()

    const c3 = await store.appendEvent({ kind: 'cred', nodeId: 'new-node', text: 'Env#2 live key xyz_999', worker: 'w2' })
    const d1 = await store.appendEvent({ kind: 'deadend', section: 'waf-x', text: 'ModSecurity blocked request 403', worker: 'w2' })

    // 批量消费 + 作废旧 finding 与 deadend
    await store.appendEvent({
      kind: 'finding',
      nodeId: 'new-node',
      consumeId: `${c1.event.id}, ${c2.event.id}`,
      invalidateId: `${oldFinding.event.id}, ${d1.event.id}`,
      text: '已清理历史两条无效线索，作废旧假设与多余死路',
      worker: 'cmd',
    })

    // 连续 8 条仅消耗性的 finding/deadend → 触发世界动量沉降与看板战略体检
    for (let i = 0; i < 8; i += 1) {
      await store.appendEvent({
        kind: 'finding',
        nodeId: 'new-node',
        text: `局部微调尝试 #${i} 均无新结论`,
        worker: 'w2',
      })
    }

    const compiled = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      verdicts: store.readVerdictsSync(),
    })
    assert.equal(compiled.world.leads.filter((l) => l.status === 'consumed').length, 2)
    assert.equal(compiled.world.leads.filter((l) => l.status === 'unconsumed').length, 1)
    assert.equal(compiled.pendingRefutes.length, 0, 'invalidated deadend must leave pendingRefutes')
    assert.ok(compiled.world.invalidatedEventIds.includes(oldFinding.event.id))
    assert.ok(compiled.world.momentum.eventsSinceBreakthrough >= 8)

    const board = renderBoard({ compiled, depth: 0 })
    assert.match(board, /🧭 战略体检（本纪元已连续 8\+ 条记录无新能力\/新节点突破）/)
    assert.doesNotMatch(board, new RegExp(`${oldFinding.event.id}\\(finding\\)`), 'invalidated finding must be hidden from hot feed')
    assert.ok(board.includes(c3.event.id), 'current epoch unconsumed lead remains visible')

    const mom = evaluateCampaignMomentum(dir, { recentWindowSec: 600 })
    assert.equal(mom.effectiveEnvEpoch, 2)
    assert.equal(mom.unconsumedCurrentLeads, 1)
    assert.equal(mom.hasRecentBreakthrough, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 30. v1.3 Peer 广播 · Shell 超限归档 · 2-周期震荡检测 · stepsSinceLastWrite · 多领域反证
// ---------------------------------------------------------------------------

test('v1.3 Peer advisory broadcast, shell overflow archive, 2-cycle LoopDetector & broad domain refuter', async () => {
  // 1) 多领域反证（云 IAM / 二进制 ASLR / AI Guardrail）与穷举优先级
  assert.equal(classifyDeadEnd('IAM policy denied AccessDenied on s3:GetObject', 'cloud-iam').eligible, true)
  assert.equal(classifyDeadEnd('ASLR + stack canary + ptrace anti-debug detected', 'bin').eligible, true)
  assert.equal(classifyDeadEnd('LLM guardrail blocked AST pattern', 'ai-sec').eligible, true)
  assert.equal(classifyDeadEnd('已穷举全部 IAM policy 候选全部失败', 'cloud-iam').eligible, false)

  // 2) LoopDetector 2-周期震荡 & 3 段骨架保留 & write 清零
  const detector = new WorkerLoopDetector()
  for (let i = 0; i < 6; i += 1) {
    const tool = i % 2 === 0 ? 'bash' : 'lcl_eval'
    const args = i % 2 === 0 ? { command: 'curl http://10.0.0.1/a' } : { code: 'x = 1\nx' }
    const obs = detector.observe('osc-1', tool, args)
    if (i === 5) assert.equal(obs.level, 'warn', '2-cycle oscillation A,B,A,B,A,B must warn at step 6')
  }
  assert.equal(detector.observe('osc-1', 'edit', { path: '/tmp/a.py' }).level, 'none')

  const midPrefix = 'A'.repeat(70)
  const midTail = 'C'.repeat(70)
  const obsB1 = detector.observe('mid-1', 'bash', { command: `${midPrefix}branch_alpha_${midTail}` })
  const obsB2 = detector.observe('mid-1', 'bash', { command: `${midPrefix}branch_bravo_${midTail}` })
  assert.equal(obsB1.level, 'none')
  assert.equal(obsB2.level, 'none')
  assert.notEqual(obsB1.pattern, obsB2.pattern, '3-slice skeleton must preserve middle difference')

  // 3) Peer 广播 + Shell 超限归档 + stepsSinceLastWrite 重置计数
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v13-peer-'))
  let closeShell = async () => {}
  try {
    const { ctx, tools, emit, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off', stallSteps: 2, stallKillSteps: 0 })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'worker-1' })
    const w2 = makeAgent('w-2', { depth: 1, parentSession: 'cmd-1', name: 'worker-2' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    agentsMap.set('w-2', w2)

    const lclWrite = tools.get('lcl_write')
    const lclShell = tools.get('lcl_shell')
    closeShell = () => lclShell.execute({ action: 'close', id: 'sh-peer' }, { agent: cmd }).catch(() => {})
    await lclWrite.execute({ kind: 'init', text: 'Peer 协同与 Shell 归档测试', expected_flags: 1 }, { agent: cmd })
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'worker-1', task: 'probe web' })
    await emit('subagent/start', { id: 'w-2', parentSessionId: 'cmd-1', name: 'worker-2', task: 'probe api' })

    // w1 写入后（1 写），再连续 4 步不落盘 -> 仍触发一次 stallSteps*2 上报（stepsSinceLastWrite）
    await lclWrite.execute({ kind: 'finding', node: 'web', text: 'w1 initial fingerprint finding' }, { agent: w1 })
    for (let s = 0; s < 4; s += 1) {
      await emit('session/event', w1.session, { type: 'step/start' })
    }
    await new Promise((r) => setTimeout(r, 25))
    assert.ok(cmd.injected.some((m) => /干员态势上报.*worker-1/.test(String(m))))

    // 背压 429 触发兄弟干员 w2 收到协同通知
    await lclWrite.execute({ kind: 'deadend', node: 'web', text: 'HTTP 429 rate-limit worker pool exhausted' }, { agent: w1 })
    await new Promise((r) => setTimeout(r, 25))
    assert.ok(w2.steered.some((m) => /LCL 背压协同/.test(String(m))))

    // Shell 输出 > 16KB 自动归档至 .lcl/raw/shell-sh-peer-*.txt
    await lclShell.execute({ action: 'open', name: 'sh-peer', node: 'web', wait_ms: 600, idle_ms: 150 }, { agent: w1 })
    const bigShell = await lclShell.execute(
      { action: 'exec', id: 'sh-peer', input: 'python3 -c "print(\'Z\' * 18000)"', wait_ms: 4000, idle_ms: 200 },
      { agent: w1 },
    )
    assert.match(bigShell.message, /全文已归档 raw:shell-sh-peer-/)
  } finally {
    await closeShell()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 31. Phase B：raw list/grep 句柄 · <8KB 归档防裁剪 · contextPct 分桶 · blocked 防早衰 · 死路复核脉搏
// ---------------------------------------------------------------------------

test('Phase B: raw list/grep handles, <8KB archive cap, bucketed contextPct, hardened external blocked & deadend recall pulse', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-phase-b-'))
  let closeShell = async () => {}
  try {
    seedExternalMeta(dir, { envEpoch: 1, expectedFlags: 1 })
    const { ctx, tools, emit, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'worker-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)

    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')
    const lclEval = tools.get('lcl_eval')
    const lclShell = tools.get('lcl_shell')
    closeShell = () => lclShell.execute({ action: 'close', id: 'sh-b' }, { agent: cmd }).catch(() => {})

    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'worker-1', task: 'check raw & blocked' })

    // 1) lcl_eval >7.2KB 输出必须截断至 <8192 并把 raw: 句柄置顶
    const evPayload = Array.from({ length: 180 }, (_, idx) => `ROW_${idx}_DATA_${'A'.repeat(45)}`).join('\n')
    const evBig = await lclEval.execute(
      { session: 'pb', code: `print(${JSON.stringify(evPayload)})` },
      { agent: w1 },
    )
    assert.equal(evBig.ok, true)
    assert.ok(evBig.message.length < 8192, `lcl_eval inline message must stay <8192, got ${evBig.message.length}`)
    assert.match(evBig.message.split('\n')[1] ?? '', /全文已归档 raw:eval-pb-1\.txt/)

    // 2) lcl_shell >7.2KB 输出同样保持 <8192 且 raw: 句柄置顶
    await lclShell.execute({ action: 'open', name: 'sh-b', node: 'web', wait_ms: 600, idle_ms: 150 }, { agent: w1 })
    const shBig = await lclShell.execute(
      {
        action: 'exec',
        id: 'sh-b',
        input: `python3 -c 'print("\\n".join(f"SH_{i}_" + ("B"*42) for i in range(180)))'`,
        wait_ms: 4000,
        idle_ms: 200,
      },
      { agent: w1 },
    )
    assert.ok(shBig.message.length < 8192, `lcl_shell inline message must stay <8192, got ${shBig.message.length}`)
    assert.match(shBig.message, /全文已归档 raw:shell-sh-b-/)

    // 3) lcl_read(raw="list") 与 lcl_read(raw="eval-pb-1.txt", pattern=...)（含非法正则回退字面量匹配）
    const listRes = await lclRead.execute({ raw: 'list' }, { agent: cmd })
    assert.equal(listRes.ok, true)
    assert.match(listRes.message, /UNTRUSTED RAW LIST:/)
    assert.match(listRes.message, /eval-pb-1\.txt \(\d+行, \d+B\)/)

    const grepRe = await lclRead.execute({ raw: 'eval-pb-1.txt', pattern: 'ROW_12[34]_DATA' }, { agent: cmd })
    assert.match(grepRe.message, /命中 2 行/)
    assert.match(grepRe.message, /L124: ROW_123_DATA_/)

    const grepLit = await lclRead.execute({ raw: 'eval-pb-1.txt', pattern: 'ROW_77_[invalid' }, { agent: cmd })
    assert.match(grepLit.message, /命中 0 行/)

    // 4) blocked 防早衰：有未消费线索时禁止 blocked；消完线索但仅 HTTP 500 无 confirmed deadend / 传输层不可达实证时也禁止 blocked
    const leadRes = await lclWrite.execute({ kind: 'cred', node: 'api', text: 'discovered pending endpoint /v2/debug' }, { agent: w1 })
    const leadId = leadRes.message.match(/e\d{3}/)?.[0]
    assert.ok(leadId)

    const denyWithLead = await lclWrite.execute(
      { kind: 'blocked', text: '单一接口返回 500，认为环境缺陷导致不可解无法获取 flag。' },
      { agent: cmd },
    )
    assert.match(denyWithLead.message, /blocked 申报被拒/)
    assert.match(denyWithLead.message, /未消费线索/)

    await lclWrite.execute(
      { kind: 'finding', node: 'api', consume_id: leadId, text: '已测试 /v2/debug，返回 HTTP 500 error' },
      { agent: w1 },
    )

    const deny500 = await lclWrite.execute(
      { kind: 'blocked', text: '目标接口返回 500，已穷举当前参数判断环境缺陷不可解。' },
      { agent: cmd },
    )
    assert.match(deny500.message, /blocked 申报被拒/)
    assert.match(deny500.message, /confirmed deadend|传输层全入口不可达/)

    // 记录 4 条物理 confirmed deadends 后，看板触发死路复核提醒；且 contextPct 81 vs 87 字节一致，92 切换 90%+
    for (let i = 0; i < 4; i += 1) {
      await lclWrite.execute(
        { kind: 'deadend', node: 'api', text: `已穷举端口维度 #${i} 全部失败 无可用路径` },
        { agent: w1 },
      )
    }

    const store = new LclStore(path.join(dir, '.lcl'))
    const compiled = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      verdicts: store.readVerdictsSync(),
    })
    const b81 = renderBoard({ compiled, depth: 0, contextPct: 81 })
    const b87 = renderBoard({ compiled, depth: 0, contextPct: 87 })
    const b92 = renderBoard({ compiled, depth: 0, contextPct: 92 })
    assert.equal(b81, b87, 'contextPct 81% and 87% must render identical board')
    assert.match(b81, /⚠️上下文 80%\+/)
    assert.match(b92, /⚠️上下文 90%\+/)
    assert.match(b81, /死路累计 4\+/)
    assert.match(b81, /切勿因单一接口报错\/500 误判整个目标不可达/)

    // 已有 confirmed deadend 后，合法 blocked 申报通过
    const acceptBlocked = await lclWrite.execute(
      { kind: 'blocked', text: '已穷举全部正交向量且无任何对外路径，confirmed deadend 均已复核。' },
      { agent: cmd },
    )
    assert.match(acceptBlocked.message, /🚫 战役已封锁/)
  } finally {
    await closeShell()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 32. 跨节点凭据/关键线索覆盖率缺口矩阵（coverageGaps）与多工具批处理提示词
// ---------------------------------------------------------------------------

test('Phase C: cross-node coverage gap matrix tracks untested lateral nodes & resolves cleanly when tested', async () => {
  assert.equal(classifyWorkerRole('main-1', ''), 'deep')
  assert.equal(classifyWorkerRole('solve-api', ''), 'deep')
  assert.equal(classifyWorkerRole('scout-1', ''), 'scout')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-coverage-gap-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: '多节点凭据交叉覆盖缺口测试', expectedFlags: 2, verificationMode: 'external', envEpoch: 1 })

    const cred = await store.appendEvent({
      kind: 'cred',
      nodeId: 'auth-web',
      text: 'discovered reusable admin token=tok_shared_99',
      worker: 'w1',
    })
    await store.appendEvent({
      kind: 'finding',
      nodeId: 'internal-api',
      viaNodeId: 'auth-web',
      text: 'discovered internal service port 9000 requiring bearer auth',
      worker: 'w1',
    })
    await store.appendEvent({
      kind: 'finding',
      nodeId: 'db-admin',
      viaNodeId: 'auth-web',
      text: 'discovered secondary admin panel on 9001',
      worker: 'w1',
    })
    // 在 internal-api 上消费该凭据，但 db-admin 仍未测试
    await store.appendEvent({
      kind: 'finding',
      nodeId: 'internal-api',
      consumeId: cred.event.id,
      text: 'tested cred on internal-api successfully',
      worker: 'w2',
    })

    for (let i = 0; i < 4; i += 1) {
      await store.appendEvent({
        kind: 'finding',
        nodeId: 'internal-api',
        text: `minor check ${i} without new discovery`,
        worker: 'w2',
      })
    }

    const compiled1 = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      verdicts: store.readVerdictsSync(),
    })
    assert.equal(compiled1.world.coverageGaps.length, 1)
    assert.equal(compiled1.world.coverageGaps[0].leadId, cred.event.id)
    assert.deepEqual(compiled1.world.coverageGaps[0].untestedNodes, ['db-admin'])

    const worldMd = renderWorldMarkdown(compiled1.world, compiled1.effectiveMeta.goal)
    assert.match(worldMd, /🧩 跨节点覆盖率缺口 \(1\)/)
    assert.match(worldMd, /尚未在节点交叉验证: db-admin/)

    const board = renderBoard({ compiled: compiled1, depth: 0 })
    assert.match(board, /🧩 覆盖缺口: e001→\[db-admin\]/)

    // 在 db-admin 上引用并验证该凭据后，覆盖缺口自动清零
    await store.appendEvent({
      kind: 'finding',
      nodeId: 'db-admin',
      text: `verified ${cred.event.id} against db-admin port 9001`,
      worker: 'w2',
    })
    const compiled2 = compileSynapticMemory({
      meta: store.readMetaSync(),
      events: store.readEventsSync(),
      verdicts: store.readVerdictsSync(),
    })
    assert.equal(compiled2.world.coverageGaps.length, 0, 'coverage gap must clear once tested on db-admin')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 33. Phase D：lcl:// 伪协议 · 外部模式 Schema 裁剪 · 防重提交与边界护栏 · 首轮自动绑定
// ---------------------------------------------------------------------------

test('Phase D: lcl:// URI routing, external schema pruning, pre-submit guards, target boundary & turn-1 auto-bind', async () => {
  // 1) Pure URI parser unit checks
  assert.deepEqual(parseLclUri('lcl://world'), { kind: 'world' })
  assert.deepEqual(parseLclUri('lcl://leads'), { kind: 'leads' })
  assert.deepEqual(parseLclUri('lcl://node/10.0.1.5%3A8080'), { kind: 'node', node: '10.0.1.5:8080' })
  assert.deepEqual(parseLclUri('lcl://refute/e004'), { kind: 'refute', refuteId: 'e004' })
  assert.deepEqual(parseLclUri('lcl://raw/list'), { kind: 'raw', raw: 'list' })
  assert.deepEqual(parseLclUri('lcl://raw/eval-1.txt?pattern=NEEDLE#L2-L4'), {
    kind: 'raw',
    raw: 'eval-1.txt',
    pattern: 'NEEDLE',
    startLine: 2,
    maxLines: 3,
  })
  assert.equal(parseLclUri('https://example.com'), null)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-phase-d-'))
  const prevFPaths = process.env.LCL_FORBIDDEN_PATHS
  const prevFTargets = process.env.LCL_FORBIDDEN_TARGETS
  try {
    process.env.LCL_FORBIDDEN_PATHS = '/opt/secret-bench'
    process.env.LCL_FORBIDDEN_TARGETS = '10.0.100.58,bench.example.internal'
    seedExternalMeta(dir, { envEpoch: 2, expectedFlags: 2 })

    const { ctx, tools, runGuard, emit, promptContexts, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })

    // 2) External mode schema prunes self-only actions & verify_brief while keeping backend compatibility
    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')
    const extEnum = lclWrite.parameters.properties.kind.enum
    assert.equal(extEnum.includes('complete'), false, 'external mode schema hides complete')
    assert.equal(extEnum.includes('env_reset'), false, 'external mode schema hides env_reset')
    assert.equal(extEnum.includes('verify'), false, 'external mode schema hides verify')
    assert.equal(Object.hasOwn(lclRead.parameters.properties, 'verify_brief'), false, 'external mode hides verify_brief')

    // 3) Commander turn-1 auto-binds existing .lcl/meta.json without calling init
    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'main-1' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    await emit('agent/created', { agent: cmd })
    const turn1Board = promptContexts.find((c) => c.name === 'lcl-board')?.text({ agent: cmd }) ?? ''
    assert.match(turn1Board, /\[LCL 共享介质\].*Env#2/)

    // 4) Runtime forbiddenPaths & forbiddenTargets enforced in guard without needing prompt text
    assert.match(runGuard({ agent: w1, name: 'read', arguments: { path: '/opt/secret-bench/token' } }) ?? '', /授权禁区拦截/)
    assert.match(runGuard({ agent: w1, name: 'bash', arguments: { command: 'curl http://10.0.100.58/health' } }) ?? '', /授权边界拦截/)
    assert.match(runGuard({ agent: w1, name: 'web_fetch', arguments: { url: 'https://bench.example.internal/openapi' } }) ?? '', /授权边界拦截/)

    // 5) lcl_write auto-promotes explicit flag= & emits suspectedFlagHint on findings
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'main-1', task: 'solve target' })
    const hintRes = await lclWrite.execute(
      { kind: 'finding', node: 'web-a', text: 'admin leak shows flag{suspected_candidate_123} inside /debug' },
      { agent: w1 },
    )
    assert.match(hintRes.message, /检测到疑似交付物 flag\{suspected_candidate_123\}/)

    const promoRes = await lclWrite.execute(
      { kind: 'finding', node: 'web-a', flag: 'FLAG{phase_d_promoted}', text: 'explicit flag promotes kind' },
      { agent: w1 },
    )
    assert.match(promoRes.message, /\(flag · \[web-a\]\)/)

    // 6) Pre-submit blocks rejected and prior-epoch accepted flags
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.appendVerdict({ type: 'claim_verdict', envEpoch: 1, flag: 'FLAG{old_epoch_ok}', accepted: true, source: 't' })
    await store.appendVerdict({ type: 'claim_verdict', envEpoch: 2, flag: 'FLAG{bad_v2}', accepted: false, reason: 'wrong', source: 't' })
    await store.syncVerdicts()

    const oldBlocked = await lclWrite.execute({ kind: 'flag', flag: 'FLAG{old_epoch_ok}', text: 'stale retry' }, { agent: w1 })
    assert.equal(oldBlocked.ok, false)
    assert.match(oldBlocked.message, /旧环境纪元/)

    const rejBlocked = await lclWrite.execute({ kind: 'flag', flag: 'FLAG{bad_v2}', text: 'retry bad' }, { agent: w1 })
    assert.equal(rejBlocked.ok, false)
    assert.match(rejBlocked.message, /已被.*驳回/)

    // 7) lcl_read via lcl:// URI (and fallback via raw="lcl://...")
    mkdirSync(path.join(dir, '.lcl', 'raw'), { recursive: true })
    writeFileSync(path.join(dir, '.lcl', 'raw', 'sample.log'), 'line1\nNEEDLE_ABC\nline3\nNEEDLE_XYZ\nline5\n')
    const rList = await lclRead.execute({ uri: 'lcl://raw/list' }, { agent: cmd })
    assert.match(rList.message, /sample\.log \(6行/)

    const rGrep = await lclRead.execute({ uri: 'lcl://raw/sample.log?pattern=NEEDLE_XYZ' }, { agent: cmd })
    assert.match(rGrep.message, /L4: NEEDLE_XYZ/)

    const rSlice = await lclRead.execute({ raw: 'lcl://raw/sample.log#L2-L3' }, { agent: cmd })
    assert.match(rSlice.message, /行 2-3\/6/)
    assert.match(rSlice.message, /NEEDLE_ABC/)

    const rWorld = await lclRead.execute({ uri: 'lcl://world' }, { agent: cmd })
    assert.match(rWorld.message, /# LCL 世界工作模型 \(Env#2\)/)

    const rNode = await lclRead.execute({ uri: 'lcl://node/web-a' }, { agent: cmd })
    assert.match(rNode.message, /# 节点详情: web-a/)
  } finally {
    if (prevFPaths === undefined) delete process.env.LCL_FORBIDDEN_PATHS
    else process.env.LCL_FORBIDDEN_PATHS = prevFPaths
    if (prevFTargets === undefined) delete process.env.LCL_FORBIDDEN_TARGETS
    else process.env.LCL_FORBIDDEN_TARGETS = prevFTargets
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// v1.4 宿主洁净内核：单飞驱动器 / pre-step 消费 / standalone 语义 / 最小 Profile 门禁
// ---------------------------------------------------------------------------

/** 构造一个最小可用的 driver ctx（可选提供 withoutInitiator）。 */
function makeDriverCtx({ withoutInitiator } = {}) {
  const calls = { withoutInitiator: 0 }
  const ctx = {
    get(service) {
      if (service !== 'agents') return undefined
      if (!withoutInitiator) return { get: () => undefined }
      return {
        get: () => undefined,
        withoutInitiator(operation) {
          calls.withoutInitiator += 1
          return withoutInitiator(operation)
        },
      }
    },
  }
  ctx.root = ctx
  return { ctx, calls }
}

test('v1.4 LclAgentDriver: per-key single-flight keeps ordering, distinct keys run concurrently', async () => {
  const { ctx } = makeDriverCtx()
  const driver = new LclAgentDriver(ctx)
  const order = []
  let concurrent = 0
  let maxConcurrent = 0

  const task = (key, label, delay) => () => new Promise((resolve) => {
    concurrent += 1
    maxConcurrent = Math.max(maxConcurrent, concurrent)
    setTimeout(() => {
      order.push(`${key}:${label}`)
      concurrent -= 1
      resolve()
    }, delay)
  })

  driver.enqueue('a', task('a', 1, 12))
  driver.enqueue('a', task('a', 2, 1))
  driver.enqueue('a', task('a', 3, 1))
  driver.enqueue('b', task('b', 1, 1))

  assert.equal(driver.pendingCount('a'), 3)
  await driver.flush()

  assert.deepEqual(order.filter((x) => x.startsWith('a:')), ['a:1', 'a:2', 'a:3'], 'same key must be strictly serial')
  assert.equal(driver.pendingCount(), 0, 'queue must drain completely')
  assert.ok(maxConcurrent >= 2, 'different keys must be able to overlap')
  driver.dispose()
})

test('v1.4 LclAgentDriver: dedupeKey coalesces duplicates and rejects work after dispose', async () => {
  const { ctx } = makeDriverCtx()
  const driver = new LclAgentDriver(ctx)
  let ran = 0

  assert.equal(driver.enqueue('k', () => { ran += 1 }, { dedupeKey: 'same' }), true)
  assert.equal(driver.enqueue('k', () => { ran += 1 }, { dedupeKey: 'same' }), false, 'duplicate must be coalesced')
  assert.equal(driver.enqueue('k', () => { ran += 1 }, { dedupeKey: 'other' }), true)
  await driver.flush()
  assert.equal(ran, 2)

  driver.dispose()
  assert.equal(driver.enqueue('k', () => { ran += 1 }), false, 'disposed driver must refuse new work')
  await driver.flush()
  assert.equal(ran, 2, 'refused work must never run')
})

test('v1.4 LclAgentDriver: dispose drops queued tasks that have not started', async () => {
  const { ctx } = makeDriverCtx()
  const driver = new LclAgentDriver(ctx)
  let ran = 0
  driver.enqueue('q', () => { ran += 1 })
  driver.dispose()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(ran, 0, 'queued task must be discarded by dispose')
})

test('v1.4 LclAgentDriver: runs inside withoutInitiator and retries reentrancy rejections', async () => {
  const { ctx, calls } = makeDriverCtx({ withoutInitiator: (operation) => operation() })
  const driver = new LclAgentDriver(ctx, { maxReentryRetries: 3 })
  let attempts = 0

  driver.enqueue('retry', () => {
    attempts += 1
    if (attempts <= 2) {
      throw new Error('session append cannot reenter while another append is being published')
    }
  })

  await driver.flush()
  assert.equal(attempts, 3, 'task must be retried until it stops being rejected')
  assert.equal(driver.reentryRetryCount(), 2, 'retry counter must record both rejections')
  assert.ok(calls.withoutInitiator >= 1, 'driver work must run under withoutInitiator')
})

test('v1.4 LclAgentDriver: non-reentrancy errors are not retried and never escape', async () => {
  const { ctx } = makeDriverCtx()
  const driver = new LclAgentDriver(ctx)
  let attempts = 0
  driver.enqueue('boom', () => {
    attempts += 1
    throw new Error('unrelated failure')
  })
  await driver.flush()
  assert.equal(attempts, 1, 'unrelated errors must not be retried')
  assert.equal(driver.reentryRetryCount(), 0)

  let after = 0
  driver.enqueue('boom', () => { after += 1 })
  await driver.flush()
  assert.equal(after, 1, 'a failed task must not poison the queue')
})

test('v1.4 isReentrancyRejection: recognises the DSH publication guard only', () => {
  assert.equal(isReentrancyRejection(new Error('session append cannot reenter while another append is being published')), true)
  assert.equal(isReentrancyRejection('cannot reenter'), true)
  assert.equal(isReentrancyRejection(new Error('append cannot reenter')), true)
  assert.equal(isReentrancyRejection(new Error('ENOENT: no such file')), false)
  assert.equal(isReentrancyRejection(undefined), false)
  assert.equal(isReentrancyRejection(null), false)
})

test('v1.4 agent/pre-step: consumes pending effort in-hook, escalates exactly once, and always returns next()', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-prestep-'))
  try {
    const { ctx, emit, agentsMap, tools } = createMockDshHost(dir)
    await apply(ctx, {
      defaultWorkerTimeoutMs: 60_000,
      stallSteps: 2,
      stallKillSteps: 0,
      globalPatternsPath: path.join(dir, 'patterns.jsonl'),
    })

    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-pre', { depth: 1, parentSession: 'cmd-1', name: 'worker-pre' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-pre', w1)

    await tools.get('lcl_write').execute({ kind: 'init', text: 'pre-step 档位消费', expected_flags: 1 }, { agent: cmd })
    await emit('subagent/start', { id: 'w-pre', parentSessionId: 'cmd-1', name: 'worker-pre', task: 'probe' })
    assert.equal(w1.selectedModels.at(-1)?.reasoningEffort, 'low')

    await emit('session/event', w1.session, { type: 'step/start' })
    await emit('session/event', w1.session, { type: 'step/start' })

    const sentinel = { decision: 'continue' }
    let nextCalls = 0
    const returned = await emit('agent/pre-step', { agent: w1 }, async () => {
      nextCalls += 1
      return sentinel
    })

    assert.equal(nextCalls, 1, 'pre-step waterfall must always call next()')
    assert.equal(returned, sentinel, 'pre-step must return next() verbatim')
    assert.equal(w1.selectedModels.at(-1)?.reasoningEffort, 'high', 'pending effort must be consumed in the hook')

    // 兜底任务随后运行，不得二次升档。
    await new Promise((resolve) => setTimeout(resolve, 30))
    const highs = w1.selectedModels.filter((m) => m.reasoningEffort === 'high')
    assert.equal(highs.length, 1, 'effort must be applied exactly once across hook + driver fallback')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v1.4 standalone registry: no agentPresets means the root agent belongs to LCL, foreign presets still rejected', () => {
  const bareCtx = { get: () => undefined }
  const bareAgent = { session: { id: 's1', header: {} } }
  const lclAgent = { session: { id: 's2', header: { agentPreset: 'lcl' } } }
  const foreignAgent = { session: { id: 's3', header: { agentPreset: 'standard' } } }

  assert.equal(isStrictLclAgent(bareCtx, bareAgent, true), true, 'standalone: preset-less root is LCL')
  assert.equal(isStrictLclAgent(bareCtx, bareAgent, false), false, 'preset mode: preset-less root is not LCL')
  assert.equal(isStrictLclAgent(bareCtx, lclAgent, true), true)
  assert.equal(isStrictLclAgent(bareCtx, lclAgent, false), true)
  assert.equal(isStrictLclAgent(bareCtx, foreignAgent, true), false, 'standalone must still reject foreign presets')
  assert.equal(isStrictLclAgent(bareCtx, foreignAgent, false), false)
  assert.equal(isStrictLclAgent(bareCtx, undefined, true), false, 'missing agent is never LCL')
})

test('v1.4 standalone apply: mounts without agentPresets and still tracks subagents', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-standalone-'))
  try {
    const { ctx, emit, agentsMap, tools } = createMockDshHost(dir)
    // 独立模式：宿主完全没有 agentPresets 服务。
    const bareGet = ctx.get.bind(ctx)
    ctx.get = (service) => (service === 'agentPresets' ? undefined : bareGet(service))

    await apply(ctx, {
      standalone: true,
      globalPatternsPath: path.join(dir, 'patterns.jsonl'),
    })

    assert.ok(tools.has('lcl_write'), 'tools must register without agentPresets')
    assert.ok(tools.has('lcl_write'), 'lcl_write must be available in standalone mode')

    const cmd = makeAgent('cmd-1', { depth: 0 })
    cmd.session.header.agentPreset = undefined
    agentsMap.set('cmd-1', cmd)

    const w1 = makeAgent('w-solo', { depth: 1, parentSession: 'cmd-1', name: 'worker-solo' })
    w1.session.header.agentPreset = undefined
    agentsMap.set('w-solo', w1)

    await emit('subagent/start', { id: 'w-solo', parentSessionId: 'cmd-1', name: 'worker-solo', task: 'probe' })
    assert.equal(w1.selectedModels.at(-1)?.reasoningEffort, 'low', 'standalone must still tier worker effort')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v1.4 evaluateMinimalMount: healthy standalone profile produces no failures', () => {
  const snapshot = {
    rows: [
      { entryId: 'timer', moduleName: '@deepseek-ai/cordis-plugin-timer', enabled: true, fiberState: 2, missingInjects: [] },
      { entryId: 'agent', moduleName: '@deepseek-ai/dsh-agent', enabled: true, fiberState: 2, missingInjects: [] },
      { entryId: 'lcl-native', moduleName: 'dsh-preset-lcl', enabled: true, fiberState: 2, missingInjects: [] },
      { entryId: 'pwsh-local', moduleName: '@deepseek-ai/dsh-pwsh-local', enabled: false, fiberState: undefined, missingInjects: [] },
    ],
    services: [...MINIMAL_REQUIRED_SERVICES],
    tools: [...MINIMAL_REQUIRED_TOOLS],
  }
  assert.deepEqual(evaluateMinimalMount(snapshot), [])
})

test('v1.4 evaluateMinimalMount: every degradation is reported', () => {
  const healthy = {
    rows: [
      { entryId: 'agent', moduleName: '@deepseek-ai/dsh-agent', enabled: true, fiberState: 2, missingInjects: [] },
      { entryId: 'lcl-native', moduleName: 'dsh-preset-lcl', enabled: true, fiberState: 2, missingInjects: [] },
    ],
    services: [...MINIMAL_REQUIRED_SERVICES],
    tools: [...MINIMAL_REQUIRED_TOOLS],
  }

  // 空 rows
  assert.match(evaluateMinimalMount({ ...healthy, rows: [] }).join('\n'), /rows 为空/)

  // 启用行未 ACTIVE
  const pending = {
    ...healthy,
    rows: [
      { entryId: 'agent', moduleName: '@deepseek-ai/dsh-agent', enabled: true, fiberState: 1, missingInjects: [] },
      healthy.rows[1],
    ],
  }
  assert.match(evaluateMinimalMount(pending).join('\n'), /启用行未激活: agent/)

  // 缺注入服务
  const missingInject = {
    ...healthy,
    rows: [
      { entryId: 'agent-loop', moduleName: '@deepseek-ai/dsh-agent-loop', enabled: true, fiberState: 2, missingInjects: ['sessions'] },
      healthy.rows[1],
    ],
  }
  assert.match(evaluateMinimalMount(missingInject).join('\n'), /缺少注入服务: agent-loop .*sessions/)

  // 缺 lcl-native
  assert.match(
    evaluateMinimalMount({ ...healthy, rows: [healthy.rows[0]] }).join('\n'),
    /缺少 lcl-native 行/,
  )

  // lcl-native 未激活
  const nativeDown = {
    ...healthy,
    rows: [
      healthy.rows[0],
      { entryId: 'lcl-native', moduleName: 'dsh-preset-lcl', enabled: true, fiberState: 3, missingInjects: [] },
    ],
  }
  assert.match(evaluateMinimalMount(nativeDown).join('\n'), /lcl-native 未处于 ACTIVE/)

  // 臃肿模块
  for (const moduleName of MINIMAL_FORBIDDEN_MODULES) {
    const bloated = {
      ...healthy,
      rows: [...healthy.rows, { entryId: 'bloat', moduleName, enabled: true, fiberState: 2, missingInjects: [] }],
    }
    assert.match(evaluateMinimalMount(bloated).join('\n'), new RegExp(`不得挂载臃肿模块: ${moduleName.replace(/[/@.]/g, '\\$&')}`))
  }

  // 缺服务
  assert.match(
    evaluateMinimalMount({ ...healthy, services: ['agents'] }).join('\n'),
    /缺少必需服务: subagents/,
  )

  // 缺工具
  assert.match(
    evaluateMinimalMount({ ...healthy, tools: ['lcl_write'] }).join('\n'),
    /缺少必需工具: lcl_read/,
  )

  // 非数组输入不得抛异常
  assert.match(evaluateMinimalMount(undefined).join('\n'), /rows 为空/)
})

test('v1.4 cordis.minimal.patch.yml: complete standalone tree with zero bloat and standalone LCL row', () => {
  const yml = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cordis.minimal.patch.yml'), 'utf8')

  assert.match(yml, /^- insert:/m, 'must be a single insert tree over the empty profile root')
  assert.match(yml, /id: lcl-native/, 'must mount the LCL plugin')
  assert.match(yml, /standalone: true/, 'must mount LCL in standalone mode')
  assert.match(yml, /id: agent-loop/, 'must own the agent kernel explicitly')
  assert.match(yml, /id: subagent-spawn-in-process/, 'must provide the subagent spawn provider')
  assert.match(yml, /^\s+- id: tool-subagent$/m, 'must expose the subagent tool')

  // 独立 Profile 的核心承诺：绝不叠 dsh-base / dsh-web-app。
  // 只检查非注释行：文件头的设计说明本来就要提到这些包名。
  const code = yml.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n')
  assert.doesNotMatch(code, /dsh-base/, 'minimal profile must not layer over dsh-base')
  assert.doesNotMatch(code, /dsh-web-app/, 'minimal profile must not start the web app')
  assert.doesNotMatch(code, /agent-preset/, 'minimal profile must not require agentPresets')

  // 每一行都必须是「id + name」成对出现，避免写出无法解析的行。
  const ids = [...yml.matchAll(/^\s+- id: (.+)$/gm)].map((m) => m[1].trim())
  const names = [...yml.matchAll(/^\s+name: (.+)$/gm)].map((m) => m[1].trim())
  assert.equal(ids.length, names.length, 'every row must declare exactly one name')
  assert.ok(ids.length >= 40, `expected the full kernel tree, got ${ids.length} rows`)
  assert.equal(new Set(ids).size, ids.length, 'row ids must be unique')
})

// ---------------------------------------------------------------------------
// Offline Pentest KB (lcl://kb/...) + Synaptic Hints
// ---------------------------------------------------------------------------

test('lcl://kb URI parser handles list, curated, search, gtfo, pat, subpath, pattern, and line range', () => {
  assert.deepEqual(parseLclUri('lcl://kb'), { kind: 'kb', action: 'list' })
  assert.deepEqual(parseLclUri('lcl://kb/list?pack=secskills'), {
    kind: 'kb',
    action: 'list',
    pack: 'secskills',
  })
  assert.deepEqual(parseLclUri('lcl://kb/curated'), { kind: 'kb', action: 'curated' })
  assert.deepEqual(parseLclUri('lcl://kb/gtfo?context=suid'), {
    kind: 'kb',
    action: 'list',
    pack: 'gtfobins',
    context: 'suid',
  })
  assert.deepEqual(parseLclUri('lcl://kb/search?q=jwt&limit=5'), {
    kind: 'kb',
    action: 'search',
    query: 'jwt',
    limit: 5,
  })
  assert.deepEqual(parseLclUri('lcl://kb/search/ssrf'), {
    kind: 'kb',
    action: 'search',
    query: 'ssrf',
  })
  assert.deepEqual(parseLclUri('lcl://kb/pat/sqli?pattern=UNION#L10-L40'), {
    kind: 'kb',
    action: 'read',
    target: 'pat/sqli',
    pattern: 'UNION',
    startLine: 10,
    maxLines: 31,
  })
  assert.deepEqual(parseLclUri('lcl://kb/pentest-playbook/references/linux-privesc.md#L1-L30'), {
    kind: 'kb',
    action: 'read',
    target: 'pentest-playbook/references/linux-privesc.md',
    startLine: 1,
    maxLines: 30,
  })
})

test('offline KB index loads all packs and supports bilingual search, aliases, sibling refs, filtering, and traversal defense', () => {
  const idx = loadKbIndex()
  assert.ok(idx, 'bundled kb/index.json must load')
  assert.ok(idx.total >= 1000, `expected >= 1000 KB entries, got ${idx.total}`)
  assert.equal(idx.counts.playbook, 2)
  assert.ok((idx.counts.secskills ?? 0) >= 70)
  assert.ok((idx.counts.bughunter ?? 0) >= 80)
  assert.ok((idx.counts.gtfobins ?? 0) >= 470)

  // Bilingual Chinese search: 固件 -> iot-firmware-pwn
  const fwHits = searchKb('固件解密 squashfs')
  assert.ok(fwHits.length > 0)
  assert.equal(fwHits[0].entry.id, 'iot-firmware-pwn')

  // JWT search -> secskills/attacking-jwt
  const jwtHits = searchKb('jwt alg none')
  assert.ok(jwtHits.some((h) => h.entry.id === 'secskills/attacking-jwt'))

  // Exact read, short slug read, PAT alias read, GTFOBins read, and sibling ref read
  const pb = readKbEntry('pentest-playbook', { startLine: 1, maxLines: 25 })
  assert.equal(pb.ok, true)
  assert.match(pb.message, /pentest-playbook/)
  assert.match(pb.message, /references\/linux-privesc\.md/)

  const shortJwt = readKbEntry('attacking-jwt', { maxLines: 20 })
  assert.equal(shortJwt.ok, true)
  assert.match(shortJwt.message, /lcl:\/\/kb\/secskills\/attacking-jwt/)

  const patSsti = readKbEntry('pat/ssti', { pattern: 'Jinja2' })
  assert.equal(patSsti.ok, true)
  assert.match(patSsti.message, /Jinja2/i)

  const gtfoFind = readKbEntry('gtfo/find')
  assert.equal(gtfoFind.ok, true)
  assert.match(gtfoFind.message, /find .* -exec \/bin\/sh/i)

  const subRef = readKbEntry('pentest-playbook/references/linux-privesc.md', { pattern: 'CUPS' })
  assert.equal(subRef.ok, true)
  assert.match(subRef.message, /CUPS/i)

  // Path traversal defense must reject escaping kbDir
  const traversal = readKbEntry('pentest-playbook/../../../package.json')
  assert.equal(traversal.ok, false)
})

test('synaptic KB hints trigger on concrete tech/defense signals, stay quiet on generic text, and inject into refuter brief', () => {
  // Generic text must not spam hints
  assert.deepEqual(suggestKbHints('checked homepage returned 200 ok nothing interesting'), [])

  // Concrete JWT + SSRF signals
  const jwtHints = suggestKbHints('Found eyJhbGciOiJSUzI1NiJ9 token in Authorization Bearer header')
  assert.ok(jwtHints.some((h) => h.uri === 'lcl://kb/secskills/attacking-jwt'))
  assert.match(formatKbHintLine(jwtHints), /lcl:\/\/kb\/secskills\/attacking-jwt/)

  // SUID + specific binary -> includes gtfo/<bin>
  const suidHints = suggestKbHints('sudo -l shows NOPASSWD: /usr/bin/tar and /usr/bin/find')
  assert.ok(suidHints.some((h) => h.uri === 'lcl://kb/gtfo/tar' || h.uri === 'lcl://kb/gtfo/find'))

  // Refuter brief attaches orthogonal KB bypass hint when enabled, omits when disabled
  const fakeDeadEnd = {
    event: {
      id: 'e009',
      seq: 9,
      ts: new Date().toISOString(),
      worker: 'deep-1',
      kind: 'deadend',
      section: '/admin',
      text: 'Jinja2 SSTI payload blocked by ModSecurity WAF allowlist filter',
      tags: ['jinja2', 'ssti', 'modsecurity', 'waf'],
    },
    status: 'suspected',
    refuteCount: 0,
    refuteEvents: [],
  }
  const briefWithHints = buildRefuterBrief(fakeDeadEnd)
  assert.match(briefWithHints, /lcl:\/\/kb\/bughunter\/hunt-ssti|lcl:\/\/kb\/pat\/server-side-template-injection/)

  const briefNoHints = buildRefuterBrief(fakeDeadEnd, undefined, { enableKbHints: false })
  assert.doesNotMatch(briefNoHints, /lcl:\/\/kb\//)
})

test('lcl_read serves lcl://kb/* even before .lcl/ init and renderBoardFor emits 1-line synaptic KB hint', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'lcl-kb-e2e-'))
  try {
    const host = createMockDshHost(tmp)
    await apply(host.ctx, {})
    const readTool = host.tools.get('lcl_read')
    const writeTool = host.tools.get('lcl_write')
    assert.ok(readTool && writeTool)

    // Works BEFORE lcl_write(kind="init")
    const overview = await readTool.execute({ uri: 'lcl://kb' }, { agent: { session: { id: 'cmd-1' } } })
    assert.equal(overview.ok, true)
    assert.match(overview.message, /LCL 离线渗透知识库概览/)

    const searchRes = await readTool.execute(
      { uri: 'lcl://kb/search?q=adcs' },
      { agent: { session: { id: 'cmd-1' } } },
    )
    assert.equal(searchRes.ok, true)
    assert.match(searchRes.message, /lcl:\/\/kb\/secskills\/abusing-adcs/)

    // After init + concrete finding, board includes compact 1-line KB hint
    const cmdAgent = {
      id: 'cmd-1',
      session: { id: 'cmd-1', header: { agentPreset: 'lcl' } },
      delegationDepth: 0,
    }
    host.agentsMap.set('cmd-1', cmdAgent)
    await writeTool.execute({ kind: 'init', text: 'Audit firmware NVR device on 10.10.10.5' }, { agent: cmdAgent })
    await writeTool.execute(
      { kind: 'finding', text: 'Downloaded Salted__ firmware.bin with squashfs rootfs and cgi-bin endpoints' },
      { agent: cmdAgent },
    )
    const boardCtx = host.promptContexts.find((c) => c.name === 'lcl-board')
    assert.ok(boardCtx)
    const boardText = boardCtx.text({ agent: cmdAgent })
    assert.match(boardText, /lcl:\/\/kb\/iot-firmware-pwn/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('docker/Dockerfile equips pentest/firmware/python toolsets, bundles kb/, and preserves minimal profile defaults', () => {
  const dockerfile = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docker', 'Dockerfile'),
    'utf8',
  )
  assert.match(dockerfile, /COPY kb \.\/kb/)
  assert.match(dockerfile, /LCL_VENV=\/opt\/lcl-venv/)
  assert.match(dockerfile, /PATH="\/opt\/lcl-tools\/bin:\/opt\/lcl-venv\/bin:\$\{PATH\}"/)
  assert.match(dockerfile, /squashfs-tools/)
  assert.match(dockerfile, /p7zip-full/)
  assert.match(dockerfile, /binwalk/)
  assert.match(dockerfile, /sqlmap/)
  assert.match(dockerfile, /ffuf/)
  assert.match(dockerfile, /gobuster/)
  assert.match(dockerfile, /smbclient/)
  assert.match(dockerfile, /pycryptodome/)
  assert.match(dockerfile, /pwntools/)
  assert.match(dockerfile, /impacket/)
  assert.match(dockerfile, /loadKbIndex/)
  assert.match(dockerfile, /ENTRYPOINT \["node", "\/opt\/lcl-agent\/runner\.mjs"\]/)
})

test('docker/Dockerfile ships the AD/Windows/LDAP/deserialization attack toolchain', () => {
  const dockerfile = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docker', 'Dockerfile'),
    'utf8',
  )
  // 构建档位开关
  assert.match(dockerfile, /ARG LCL_TOOLSET=full/)
  assert.match(dockerfile, /ARG LCL_EXTRA_TOOLS=1/)
  assert.match(dockerfile, /ARG TARGETARCH/)
  // AD / Kerberos / LDAP 原生客户端与编译头
  assert.match(dockerfile, /krb5-user/)
  assert.match(dockerfile, /samba-common-bin/)
  assert.match(dockerfile, /ldap-utils/)
  assert.match(dockerfile, /libsasl2-dev/)
  assert.match(dockerfile, /libldap2-dev/)
  // 反序列化运行时与 payload 生成器
  assert.match(dockerfile, /default-jre-headless/)
  assert.match(dockerfile, /mono-runtime/)
  assert.match(dockerfile, /ysoserial-all\.jar/)
  assert.match(dockerfile, /ysoserial\.net/)
  assert.match(dockerfile, /sha256sum -c -/)
  // Ruby gem：evil-winrm（含原生扩展编译链）
  assert.match(dockerfile, /gem install evil-winrm --no-document/)
  assert.match(dockerfile, /gem install wpscan --no-document/)
  assert.match(dockerfile, /libreadline-dev/)
  assert.match(dockerfile, /libcurl4-openssl-dev/)
  // Python AD/内网工具链
  assert.match(dockerfile, /certipy-ad==4\.8\.2/)
  assert.match(dockerfile, /ldapdomaindump|ldap3/)
  assert.match(dockerfile, /smbmap/)
  assert.match(dockerfile, /mitm6/)
  assert.match(dockerfile, /coercer/)
  assert.match(dockerfile, /adidnsdump/)
  assert.match(dockerfile, /pypykatz|donpapi/)
  assert.match(dockerfile, /responder/)
  assert.match(dockerfile, /enum4linux-ng/)
  assert.match(dockerfile, /NetExec/)
  // 口令破解 / Web / 网络
  assert.match(dockerfile, /hashcat/)
  assert.match(dockerfile, /pocl-opencl-icd/)
  assert.match(dockerfile, /medusa/)
  assert.match(dockerfile, /whatweb/)
  assert.match(dockerfile, /wfuzz/)
  assert.match(dockerfile, /masscan/)
  // 预编译二进制与字典
  assert.match(dockerfile, /feroxbuster/)
  assert.match(dockerfile, /nuclei/)
  assert.match(dockerfile, /chisel/)
  assert.match(dockerfile, /ligolo-ng/)
  assert.match(dockerfile, /kerbrute/)
  assert.match(dockerfile, /linpeas\.sh/)
  assert.match(dockerfile, /rockyou\.txt/)
  assert.match(dockerfile, /WORDLISTS=\/opt\/lcl-tools\/wordlists/)
  // 冒名 PyPI 包必须走官方源码仓库
  assert.match(dockerfile, /lgandx\/Responder/)
  assert.match(dockerfile, /commixproject\/commix/)
  assert.match(dockerfile, /s0md3v\/XSStrike/)
  // 版本敏感包必须钉版本，否则解析到 use_2to3 旧 sdist 会构建失败
  assert.match(dockerfile, /urwid==2\.6\.16/)
  assert.match(dockerfile, /patator==1\.0/)
  // 构建期工具链自检
  assert.match(dockerfile, /LCL 工具链自检/)
  // Windows 侧红队二进制（PE/.NET，上传到目标执行）
  assert.match(dockerfile, /LCL_WIN=\/opt\/lcl-tools\/win/)
  assert.match(dockerfile, /Flangvik\/SharpCollection/)
  assert.match(dockerfile, /gentilkiwi\/mimikatz/)
  assert.match(dockerfile, /PrintSpoofer/)
  assert.match(dockerfile, /GodPotato/)
  assert.match(dockerfile, /winPEASany\.exe/)
  assert.match(dockerfile, /kerbrute_windows_amd64\.exe/)
  // 侦察 / 逆向二进制
  assert.match(dockerfile, /projectdiscovery\/httpx/)
  assert.match(dockerfile, /projectdiscovery\/subfinder/)
  assert.match(dockerfile, /projectdiscovery\/katana/)
  assert.match(dockerfile, /projectdiscovery\/naabu/)
  assert.match(dockerfile, /lc\/gau/)
  assert.match(dockerfile, /upx\/upx/)
  // nikto 走官方源码（Bookworm 无 apt 包）
  assert.match(dockerfile, /sullo\/nikto/)
  // arm64 无产物时优雅跳过
  assert.match(dockerfile, /跳过 NetExec/)
})

// ---------------------------------------------------------------------------
// 35. v1.5 领域无关实体图谱 + 声明式边界引擎 (ScopeRule[]) + lcl:// 伪协议
// ---------------------------------------------------------------------------

test('v1.5 lcl:// entity & scope URI grammar parses scope, graph, obj subviews, and matrix filters', () => {
  assert.deepEqual(parseLclUri('lcl://scope'), { kind: 'scope' })
  assert.deepEqual(parseLclUri('lcl://graph'), { kind: 'graph' })
  assert.deepEqual(parseLclUri('lcl://graph?include=all'), { kind: 'graph', includeAll: true })
  assert.deepEqual(parseLclUri('lcl://assets'), { kind: 'graph' })
  assert.deepEqual(parseLclUri('lcl://obj/o01'), { kind: 'obj', target: 'o01', subview: 'overview' })
  assert.deepEqual(parseLclUri('lcl://obj/o01/children'), { kind: 'obj', target: 'o01', subview: 'children' })
  assert.deepEqual(parseLclUri('lcl://asset/o02/neighbors'), { kind: 'obj', target: 'o02', subview: 'neighbors' })
  assert.deepEqual(parseLclUri('lcl://matrix?obj=o01&kind=credential'), {
    kind: 'matrix',
    obj: 'o01',
    leadKind: 'credential',
  })
  assert.deepEqual(parseLclUri('lcl://gaps'), { kind: 'matrix' })
})

test('v1.5 evaluateScope works domain-agnostically across network CIDR, cloud ARN, and filesystem scopes', () => {
  // 1) Shared-subnet network scenario (exact anchor allowed, /24 sweep & sibling IP denied, local bridge requires pivot, pivot requires capability)
  const netRules = [
    { effect: 'allow', contexts: ['root'], matcher: { kind: 'exact', value: '10.0.161.104:80' }, envEpoch: 1 },
    { effect: 'deny', contexts: ['root'], matcher: { kind: 'cidr', cidr: '10.0.161.0/24' }, reason: 'shared VPN segment' },
    { effect: 'require_context', contexts: ['root'], matcher: { kind: 'cidr', cidr: '172.19.0.0/16' }, reason: 'local docker bridge' },
    { effect: 'allow', contexts: ['via:*'], matcher: { kind: 'inherited_from', requireCapability: true } },
    { effect: 'deny', contexts: ['via:*'], matcher: { kind: 'regex', pattern: '.*' }, reason: 'pivot lacks verified capability' },
  ]
  assert.equal(evaluateScope({ key: '10.0.161.104:80', context: 'root', rules: netRules, envEpoch: 1 }).decision, 'allow')
  assert.equal(evaluateScope({ key: '10.0.161.104', context: 'root', rules: netRules, envEpoch: 1 }).decision, 'allow')
  assert.equal(evaluateScope({ key: '10.0.161.0/24', context: 'root', rules: netRules, envEpoch: 1 }).decision, 'deny')
  assert.equal(evaluateScope({ key: '10.0.161.74:80', context: 'root', rules: netRules, envEpoch: 1 }).decision, 'deny')
  assert.equal(evaluateScope({ key: '172.19.0.3:3306', context: 'root', rules: netRules, envEpoch: 1 }).decision, 'require_context')
  // Fake via without capability is denied!
  assert.equal(
    evaluateScope({
      key: '172.19.0.3:3306',
      context: 'via:o01',
      rules: netRules,
      envEpoch: 1,
      viaObject: { id: 'o01', scope: 'root', hasCapability: false },
    }).decision,
    'deny',
  )
  // Valid via with verified capability is allowed!
  assert.equal(
    evaluateScope({
      key: '172.19.0.3:3306',
      context: 'via:o01',
      rules: netRules,
      envEpoch: 1,
      viaObject: { id: 'o01', scope: 'root', hasCapability: true },
    }).decision,
    'allow',
  )
  // Canonicalizer strips trailing commentary without breaking valid addresses
  assert.equal(canonicalizeLocator('192.168.78.20:22 (relay)'), '192.168.78.20:22')
  assert.equal(matchesCidr('http://10.0.161.74:80/api', '10.0.161.0/24'), true)

  // 2) Cloud ARN scoping (zero IP assumptions)
  const cloudRules = [
    { effect: 'allow', matcher: { kind: 'prefix', value: 'arn:aws:s3:::target-acct-' } },
    { effect: 'deny', matcher: { kind: 'prefix', value: 'arn:aws:' }, reason: 'foreign cloud account' },
  ]
  assert.equal(evaluateScope({ key: 'arn:aws:s3:::target-acct-logs', rules: cloudRules }).decision, 'allow')
  assert.equal(evaluateScope({ key: 'arn:aws:s3:::other-tenant-prod', rules: cloudRules }).decision, 'deny')

  // 3) Command target extractor catches URLs, CIDRs, ARNs, and IP:port
  const extracted = extractCommandTargets('nmap -sn 10.0.161.0/24 && curl http://10.0.161.74:80/a && aws s3 ls arn:aws:s3:::other-tenant-prod')
  assert.ok(extracted.includes('10.0.161.0/24'))
  assert.ok(extracted.includes('http://10.0.161.74:80/a'))
  assert.ok(extracted.includes('arn:aws:s3:::other-tenant-prod'))
})

test('v1.5 EntityGraph + ScopeGate: quarantines out-of-scope, prevents momentum pollution & wrong flags, fixes premature done bug', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v15-scope-'))
  try {
    const scopeRules = [
      { effect: 'allow', contexts: ['root'], matcher: { kind: 'exact', value: '10.0.161.104:80' }, envEpoch: 1, reason: 'entry anchor' },
      { effect: 'deny', contexts: ['root'], matcher: { kind: 'cidr', cidr: '10.0.161.0/24' }, reason: 'shared VPN segment' },
      { effect: 'require_context', contexts: ['root'], matcher: { kind: 'cidr', cidr: '172.19.0.0/16' }, reason: 'local docker bridge' },
      { effect: 'allow', contexts: ['via:*'], matcher: { kind: 'inherited_from', requireCapability: true } },
    ]
    const lclDir = path.join(dir, '.lcl')
    mkdirSync(lclDir, { recursive: true })
    writeFileSync(
      path.join(lclDir, 'meta.json'),
      JSON.stringify({
        version: 2,
        goal: 'multi-deliverable scope test',
        autonomous: true,
        status: 'active',
        startedAt: new Date().toISOString(),
        epoch: 0,
        envEpoch: 1,
        verificationMode: 'external',
        expectedFlags: 6,
        targetHint: '10.0.161.104:80',
        scopeRules,
      }),
    )
    writeFileSync(path.join(lclDir, 'events.jsonl'), '')

    const { ctx, tools, runGuard, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })
    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'deep-recon' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)

    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')

    // 1) Guard blocks /24 sweep, sibling IP, and direct local-bridge access, while allowing anchor & proxied/remote access
    assert.match(runGuard({ agent: w1, name: 'bash', arguments: { command: 'nmap -sn 10.0.161.0/24' } }) ?? '', /lcl-scope/)
    assert.match(runGuard({ agent: w1, name: 'bash', arguments: { command: 'curl http://10.0.161.74/api' } }) ?? '', /lcl-scope/)
    assert.match(runGuard({ agent: w1, name: 'bash', arguments: { command: 'curl http://172.19.0.3:3306' } }) ?? '', /视点隔离拦截/)
    assert.equal(runGuard({ agent: w1, name: 'bash', arguments: { command: 'curl http://10.0.161.104:80/login' } }), undefined)
    assert.equal(runGuard({ agent: w1, name: 'bash', arguments: { command: 'proxychains4 curl http://172.19.0.3:8080' } }), undefined)
    assert.equal(runGuard({ agent: w1, name: 'lcl_shell', arguments: { action: 'exec', id: 'sh-1', input: 'curl http://172.19.0.3:8080' } }), undefined)

    // 2) Out-of-scope write is quarantined, does NOT count as real progress, and out-of-scope flag is blocked before gateway
    const oosFinding = await lclWrite.execute(
      { kind: 'finding', node: '10.0.161.74:80', text: 'neighbor container discovered accidentally via shared subnet' },
      { agent: w1 },
    )
    assert.match(oosFinding.message, /quarantined|边界隔离/)
    assert.match(oosFinding.message, /不构成新进展/)

    const oosFlag = await lclWrite.execute(
      { kind: 'flag', node: '10.0.161.74:80', flag: 'flag{foreign-tenant-1111}', text: 'flag from foreign .74' },
      { agent: w1 },
    )
    assert.equal(oosFlag.ok, false)
    assert.match(oosFlag.message, /边界拦截/)

    // 3) Anchor capability + verified flag (1/6) keeps anchor active (fixes world.ts:265 premature done bug!)
    const primRes = await lclWrite.execute(
      { kind: 'primitive', node: 'lcl://obj/o01', text: 'verified shell execution & TCP relay on entry container' },
      { agent: w1 },
    )
    assert.match(primRes.message, /lcl:\/\/obj\/o01/)
    assert.match(primRes.message, /计入进展/)

    await lclWrite.execute(
      { kind: 'flag', node: 'lcl://obj/o01', flag: 'flag{real-entry-1}', text: 'real flag 1 on entry anchor' },
      { agent: w1 },
    )
    const store = new LclStore(lclDir)
    await store.appendVerdict({ type: 'claim_verdict', envEpoch: 1, flag: 'flag{real-entry-1}', accepted: true, verifiedCount: 1, expectedCount: 6 })
    await store.syncVerdicts()

    const compiledAfter1 = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync(), verdicts: store.readVerdictsSync() })
    const o01 = compiledAfter1.world.graph.objects.find((o) => o.id === 'o01')
    assert.equal(o01?.scope, 'root')
    assert.equal(o01?.coverage, 'active')
    assert.equal(o01?.verifiedClaims, 1)
    const legacyAnchor = compiledAfter1.world.nodes.find((n) => n.id === '10.0.161.104:80')
    assert.equal(legacyAnchor?.status, 'active', 'multi-flag anchor must NOT auto-flip to done at 1/6')

    // 4) Alias merging (172.19.0.4 -> o01) & pivot discovery (via:o01 -> 172.19.0.3) without colliding with root:172.19.0.3
    await lclWrite.execute(
      { kind: 'finding', node: '172.19.0.4', via_node: 'lcl://obj/o01', alias_of: 'lcl://obj/o01', text: 'eth1 internal interface of entry container' },
      { agent: w1 },
    )
    const dbRes = await lclWrite.execute(
      { kind: 'finding', node: '172.19.0.3:3306', via_node: 'lcl://obj/o01', object_type: 'service', text: 'internal DB discovered via o01 relay' },
      { agent: w1 },
    )
    assert.match(dbRes.message, /lcl:\/\/obj\/o03/)
    assert.doesNotMatch(dbRes.message, /quarantined/)

    // Cred on o01 creates a coverage gap against in_scope o03, NEVER against quarantined .74!
    await lclWrite.execute(
      { kind: 'cred', node: 'lcl://obj/o01', text: 'reusable admin credential root:Admin@123' },
      { agent: w1 },
    )

    // 5) Pseudo-protocol read views: lcl://scope, lcl://graph, lcl://obj/o01/neighbors, lcl://matrix
    const scopeView = await lclRead.execute({ uri: 'lcl://scope' }, { agent: cmd })
    assert.match(scopeView.message, /10\.0\.161\.104:80/)
    assert.match(scopeView.message, /10\.0\.161\.0\/24/)

    const graphView = await lclRead.execute({ uri: 'lcl://graph' }, { agent: cmd })
    assert.match(graphView.message, /lcl:\/\/obj\/o01/)
    assert.match(graphView.message, /172\.19\.0\.4/)
    assert.match(graphView.message, /172\.19\.0\.3:3306/)
    assert.match(graphView.message, /reaches/)
    assert.match(graphView.message, /隔离\/基础设施实体已隐藏/)

    const neighborsView = await lclRead.execute({ uri: 'lcl://obj/o01/neighbors' }, { agent: cmd })
    assert.match(neighborsView.message, /lcl:\/\/obj\/o03/)

    const matrixView = await lclRead.execute({ uri: 'lcl://matrix' }, { agent: cmd })
    assert.match(matrixView.message, /o03\(172\.19\.0\.3:3306\)/)
    assert.doesNotMatch(matrixView.message, /10\.0\.161\.74/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v1.5 EntityGraph generality: non-network firmware/repo hierarchy (contains edges) & context namespace isolation', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v15-generic-'))
  try {
    const { ctx, tools, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })
    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'deep-re' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)

    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')

    await lclWrite.execute(
      {
        kind: 'init',
        text: 'Analyze firmware image and nested service binaries',
        target_hint: 'router-v2.bin',
        scope_rules: [
          { effect: 'allow', matcher: { kind: 'prefix', value: 'router-v2.bin' } },
          { effect: 'allow', contexts: ['fs:*'], matcher: { kind: 'prefix', value: '/' } },
        ],
      },
      { agent: cmd },
    )
    await lclWrite.execute(
      { kind: 'finding', node: '/bin/httpd', context: 'fs:o01', parent: 'lcl://obj/o01', object_type: 'binary', text: 'extracted ELF web daemon from squashfs' },
      { agent: w1 },
    )
    await lclWrite.execute(
      { kind: 'finding', node: '/bin/httpd', context: 'fs:other', object_type: 'binary', text: 'different httpd in a separate partition context' },
      { agent: w1 },
    )

    const store = new LclStore(path.join(dir, '.lcl'))
    const compiled = compileSynapticMemory({ meta: store.readMetaSync(), events: store.readEventsSync() })
    const fs1 = resolveGraphObject(compiled.world.graph, '/bin/httpd', 'fs:o01')
    const fsOther = resolveGraphObject(compiled.world.graph, '/bin/httpd', 'fs:other')
    assert.ok(fs1 && fsOther)
    assert.notEqual(fs1.id, fsOther.id, 'same locator path in different contexts must not collide')

    const childrenView = await lclRead.execute({ uri: 'lcl://obj/o01/children' }, { agent: cmd })
    assert.match(childrenView.message, /\/bin\/httpd/)
    assert.match(childrenView.message, /binary/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v1.6 lcl://help & lcl://env URI grammar and self-describing zero-lying environment probe', () => {
  assert.deepEqual(parseLclUri('lcl://help'), { kind: 'help' })
  assert.deepEqual(parseLclUri('lcl://index'), { kind: 'help' })
  assert.deepEqual(parseLclUri('lcl://env'), { kind: 'env' })
  assert.deepEqual(parseLclUri('lcl://tools'), { kind: 'env' })
  assert.deepEqual(parseLclUri('lcl://env/re'), { kind: 'env', category: 're' })
  assert.deepEqual(parseLclUri('lcl://env?q=radare&refresh=1'), { kind: 'env', query: 'radare', refresh: true })

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'lcl-env-probe-'))
  try {
    const binDir = path.join(tmp, 'bin')
    const spDir = path.join(tmp, 'site-packages')
    const wlDir = path.join(tmp, 'wordlists')
    const winDir = path.join(tmp, 'win')
    mkdirSync(binDir, { recursive: true })
    mkdirSync(path.join(spDir, 'r2pipe-1.9.4.dist-info'), { recursive: true })
    mkdirSync(path.join(spDir, 'pwntools-4.14.0.dist-info'), { recursive: true })
    mkdirSync(wlDir, { recursive: true })
    mkdirSync(winDir, { recursive: true })

    for (const bin of ['r2', 'rabin2', 'diec', 'jadx', 'custom-mytool']) {
      const fp = path.join(binDir, bin)
      writeFileSync(fp, '#!/bin/sh\necho ok\n')
      chmodSync(fp, 0o755)
    }
    writeFileSync(path.join(wlDir, 'rockyou.txt'), 'password\n123456\n')
    writeFileSync(path.join(winDir, 'Rubeus.exe'), 'MZ')

    const snap = probeEnvironment({
      pathDirs: [binDir],
      sitePackagesDirs: [spDir],
      env: { PATH: binDir, WORDLISTS: wlDir, LCL_WIN: winDir },
    })

    assert.equal(isToolInstalledInEnv('radare2', snap), true)
    assert.equal(isToolInstalledInEnv('diec', snap), true)
    assert.equal(isToolInstalledInEnv('jadx', snap), true)
    assert.equal(isToolInstalledInEnv('ghidra-headless', snap), false)

    const overview = renderEnvOverview(snap)
    assert.match(overview, /lcl:\/\/env\/re/)
    assert.match(overview, /rockyou\.txt/)
    assert.match(overview, /1 个 Windows PE/)

    const reView = renderEnvCategory('re', snap)
    assert.match(reView, /r2 \(radare2\)/)
    assert.match(reView, /import r2pipe/)
    assert.match(reView, /diec -j/)
    assert.match(reView, /未装（勿盲调）.*analyzeHeadless/)

    const searchView = renderEnvSearch('custom-mytool', snap)
    assert.match(searchView, /custom-mytool/)
    const assetSearch = renderEnvSearch('rockyou', snap)
    assert.match(assetSearch, /rockyou\.txt/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('v1.6 out-of-the-box lcl_read: lcl://help, lcl://env work before .lcl/ init, invalid URI self-guides, KB tags installed status', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v16-ootb-'))
  try {
    const { ctx, tools, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })
    const cmd = makeAgent('cmd-1', { depth: 0 })
    agentsMap.set('cmd-1', cmd)
    const lclRead = tools.get('lcl_read')

    const helpRes = await lclRead.execute({ uri: 'lcl://help' }, { agent: cmd })
    assert.equal(helpRes.ok, true)
    assert.match(helpRes.message, /lcl:\/\/env/)
    assert.match(helpRes.message, /lcl:\/\/scope/)
    assert.match(helpRes.message, /lcl:\/\/kb/)

    const envRes = await lclRead.execute({ uri: 'lcl://env' }, { agent: cmd })
    assert.equal(envRes.ok, true)
    assert.match(envRes.message, /当前运行环境真实能力清单/)

    const badRes = await lclRead.execute({ uri: 'lcl://nonexistent-ns' }, { agent: cmd })
    assert.equal(badRes.ok, false)
    assert.match(badRes.message, /未识别的 LCL URI/)
    assert.match(badRes.message, /LCL 伪协议目录/)

    const kbSearch = formatKbSearchResult('radare2', { pack: 'kali' })
    assert.match(kbSearch, /kali\/reverse-engineering\/tools\/radare2/)
    assert.match(kbSearch, /✓已装|✗未装/)

    const reHints = suggestKbHints('binary is packed with UPX and has .jar bytecode to decompile via jadx')
    assert.ok(reHints.some((h) => h.id === 'secskills/analyzing-binaries'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v1.6 LclEvalPool isolates C-level fd 1 writes so native libs (r2pipe/pwntools) never corrupt JSON framing', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-eval-fd1-'))
  const pool = new LclEvalPool()
  try {
    const res = await pool.eval(dir, {
      session: 'fd1-test',
      code: 'import os\nos.write(1, b"RAW_C_STDOUT_WITHOUT_NEWLINE")\nprint("clean_py_stdout")\n40 + 2',
      timeoutMs: 10_000,
    })
    assert.equal(res.ok, true)
    assert.match(res.stdout, /clean_py_stdout/)
    assert.equal(res.result, '42')
  } finally {
    pool.disposeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v1.7 extractCommandTargets separates real outbound targets from SSRF query, HTTP header, and POST body payload IPs', () => {
  // 1) SSRF URL query parameter must NOT be flagged as outbound target
  const ssrfQuery = extractCommandTargets(
    'curl -s "http://10.0.184.152/proxy?url=http://169.254.169.254/latest/meta-data/"',
  )
  assert.deepEqual(ssrfQuery, ['http://10.0.184.152/proxy'])

  // 2) HTTP headers (-H) and POST body (-d / --data-raw) payload IPs must NOT trigger false scope blocks
  const hdrAndBody = extractCommandTargets(
    'curl -H "X-Forwarded-For: 127.0.0.1" -H "Host: 10.0.184.74" -d \'{"callback":"http://169.254.169.254/"}\' http://10.0.184.152/api',
  )
  assert.deepEqual(hdrAndBody, ['http://10.0.184.152/api'])

  // 3) Python lcl_eval SSRF payload must only report outer target, NOT embedded json.url
  const pySsrf = extractCommandTargets(
    'import requests\nrequests.post("http://10.0.184.152/ssrf", json={"url": "http://169.254.169.254/latest/meta-data/"})',
  )
  assert.deepEqual(pySsrf, ['http://10.0.184.152/ssrf'])

  // 4) Direct out-of-scope probes MUST STILL be caught
  assert.deepEqual(extractCommandTargets('curl http://169.254.169.254/latest/meta-data/'), ['http://169.254.169.254/latest/meta-data/'])
  assert.ok(extractCommandTargets('nmap -sV 10.0.184.0/24').includes('10.0.184.0/24'))
  assert.ok(extractCommandTargets('ssh root@10.0.184.74 id').includes('10.0.184.74'))
  assert.deepEqual(
    extractCommandTargets('import requests\nrequests.get("http://10.0.184.74/secret")'),
    ['http://10.0.184.74/secret'],
  )
})

test('v1.7 polymorphic lcl:// ID resolution: lcl://e001, lcl://o01, lcl://node/e001, lcl://obj/e001, lcl://file.txt work seamlessly', async () => {
  assert.deepEqual(parseLclUri('lcl://e001'), { kind: 'event', eventId: 'e001' })
  assert.deepEqual(parseLclUri('lcl://o01'), { kind: 'obj', target: 'o01', subview: 'overview' })
  assert.deepEqual(parseLclUri('lcl://o01/neighbors'), { kind: 'obj', target: 'o01', subview: 'neighbors' })
  assert.deepEqual(parseLclUri('lcl://e007.txt?pattern=flag'), { kind: 'raw', raw: 'e007.txt', pattern: 'flag' })

  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v17-poly-'))
  try {
    const { ctx, tools, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })
    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'deep-web' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')

    await lclWrite.execute({ kind: 'init', text: 'Test polymorphic URIs', target_hint: '10.0.184.152:80' }, { agent: cmd })
    await lclWrite.execute(
      { kind: 'finding', node: '10.0.184.152:80', text: 'Found SSRF endpoint /proxy?url=' },
      { agent: w1 },
    )
    mkdirSync(path.join(dir, '.lcl', 'raw'), { recursive: true })
    writeFileSync(path.join(dir, '.lcl', 'raw', 'e001.txt'), 'line1\nsecret_line\nline3\n')

    // Direct shorthand lcl://e001, lcl://o01, AND misrouted lcl://node/e001 & lcl://obj/e001 all succeed!
    const evDirect = await lclRead.execute({ uri: 'lcl://e001' }, { agent: cmd })
    assert.equal(evDirect.ok, true)
    assert.match(evDirect.message, /事件详情: e001/)
    assert.match(evDirect.message, /\/proxy\?url=/)

    const evViaNode = await lclRead.execute({ uri: 'lcl://node/e001' }, { agent: cmd })
    assert.equal(evViaNode.ok, true)
    assert.match(evViaNode.message, /事件详情: e001/)

    const evViaObj = await lclRead.execute({ uri: 'lcl://obj/e001' }, { agent: cmd })
    assert.equal(evViaObj.ok, true)
    assert.match(evViaObj.message, /事件详情: e001/)

    const objDirect = await lclRead.execute({ uri: 'lcl://o01' }, { agent: cmd })
    assert.equal(objDirect.ok, true)
    assert.match(objDirect.message, /10\.0\.184\.152:80/)

    const rawDirect = await lclRead.execute({ uri: 'lcl://e001.txt?pattern=secret' }, { agent: cmd })
    assert.equal(rawDirect.ok, true)
    assert.match(rawDirect.message, /secret_line/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v1.7 native tmux LclShellPool exposes tmuxSession on board & allows clean exec/read/close', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-v17-tmux-'))
  try {
    const { ctx, tools, agentsMap } = createMockDshHost(dir)
    await apply(ctx, { globalPatternsPath: 'off' })
    const cmd = makeAgent('cmd-1', { depth: 0 })
    const w1 = makeAgent('w-1', { depth: 1, parentSession: 'cmd-1', name: 'deep-sh' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    const lclWrite = tools.get('lcl_write')
    const lclShell = tools.get('lcl_shell')

    await lclWrite.execute({ kind: 'init', text: 'Test tmux shell pool' }, { agent: cmd })
    const opened = await lclShell.execute(
      { action: 'open', name: 'sh-tmux', node: '10.0.184.152', summary: 'test session' },
      { agent: w1 },
    )
    assert.equal(opened.ok, true)
    assert.match(opened.message, /sh-tmux/)

    const execRes = await lclShell.execute(
      { action: 'exec', id: 'sh-tmux', input: 'echo TMUX_NATIVE_MARKER_99' },
      { agent: w1 },
    )
    assert.equal(execRes.ok, true)
    assert.match(execRes.message, /TMUX_NATIVE_MARKER_99/)

    const listed = await lclShell.execute({ action: 'list' }, { agent: cmd })
    assert.equal(listed.ok, true)
    assert.match(listed.message, /sh-tmux/)
    // On hosts with tmux installed, tmuxSession is exposed directly for native takeover
    if (opened.message.includes('tmux:')) {
      assert.match(listed.message, /tmux=lcl-/)
    }

    const closed = await lclShell.execute({ action: 'close', id: 'sh-tmux' }, { agent: cmd })
    assert.equal(closed.ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
