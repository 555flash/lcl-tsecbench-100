import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  appendCrossPattern,
  apply,
  classifyDeadEnd,
  classifyWorkerRole,
  compileSynapticMemory,
  desiredEffortForRole,
  evaluateCampaignClosure,
  extractPatternFingerprints,
  LclStore,
  loadCrossPatterns,
  renderBoard,
  sanitizePatternText,
} from '../index.js'
import { buildSeaPayload, createLclUiRequestHandler } from '../ui-host.js'
import { evaluateMountInventory } from './mount-check.mjs'

function createMockDshHost(workDir) {
  const tools = new Map()
  const guards = []
  const listeners = new Map()
  const promptContexts = []
  const agentsMap = new Map()
  const interrupted = []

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
    for (const fn of listeners.get(event) ?? []) {
      await fn(...args)
    }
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
            section() {},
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

  return { ctx, tools, runGuard, emit, promptContexts, agentsMap, interrupted }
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
    assert.ok(lclWrite && lclRead, 'only 2 core tools registered')
    assert.equal(tools.size, 2)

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
    await solo.appendEvent({ kind: 'flag', flagValue: 'FLAG{solo}', section: 'solo', worker: 'w1', text: '唯一目标已达成' })
    const soloCompiled = compileSynapticMemory({ meta: solo.readMetaSync(), events: solo.readEventsSync() })
    assert.equal(
      soloCompiled.sections.find((s) => s.section === 'solo')?.status,
      'cleared',
      'single-target section without footholds should still fold to cleared',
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
