import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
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
  LclStore,
  loadCrossPatterns,
  renderBoard,
} from '../index.js'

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

test('Synaptic Lossless Memory: folds dormant sections without loss and auto-reactivates on entity cue', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-synapse-'))
  try {
    const store = new LclStore(path.join(dir, '.lcl'))
    await store.init({ goal: '获取内网 admin flag', expectedFlags: 1 })

    // Early finding on section 10.0.1.5:8080 with specific header tag x-waf-id
    await store.appendEvent({
      kind: 'finding',
      section: '10.0.1.5:8080',
      worker: 'scout-1',
      text: '发现 10.0.1.5:8080 运行内部网关，返回头 x-waf-id 与 /api/internal',
    })

    // Push enough events on other sections so 10.0.1.5:8080 cools down into dormant
    for (let i = 1; i <= 5; i += 1) {
      await store.appendEvent({
        kind: 'finding',
        section: `other-${i}`,
        worker: 'w1',
        text: `测试其他面 ${i} 无关联结果`,
      })
    }

    const meta1 = store.readMetaSync()
    const events1 = store.readEventsSync()
    const compiled1 = compileSynapticMemory({ meta: meta1, events: events1, hotEpochWindow: 3 })
    const coldSec = compiled1.sections.find((s) => s.section === '10.0.1.5:8080')
    assert.equal(coldSec?.status, 'dormant', 'old untouched section should fold to dormant')
    assert.equal(coldSec?.events[0]?.text, '发现 10.0.1.5:8080 运行内部网关，返回头 x-waf-id 与 /api/internal', 'raw text remains 100% lossless')

    // Now a fresh cred event mentions x-waf-id -> triggers automatic synaptic re-activation!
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

    // Worker board (depth=1) MUST see both active teammates AND confirmed dead-ends!
    const workerBoard = renderBoard({ compiled, activeWorkers: [{ id: 'w-a', name: 'w-auth', state: 'running', role: 'worker', effort: 'low', startedAt: Date.now() - 10_000, steps: 2, writes: 0, section: 'auth', summary: '测 JWT' }], depth: 1 })
    assert.match(workerBoard, /当前在跑队友/)
    assert.match(workerBoard, /w-auth/)
    assert.match(workerBoard, /已证伪死路/)
    assert.match(workerBoard, /3306 Connection refused/)
    assert.match(workerBoard, /死路反证队列/)

    // Refuter breaks the dead-end -> pendingRefutes clears and section stays active!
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

test('Full DSH Integration: Sapper guard, 90s shell clamp, CONCLUDING read-only lock, autonomous cruise, instant Flag HardStop, raw jail & cross-patterns', async () => {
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
    const ref1 = makeAgent('ref-1', { depth: 1, parentSession: 'cmd-1', name: 'refute-e001' })
    agentsMap.set('cmd-1', cmd)
    agentsMap.set('w-1', w1)
    agentsMap.set('ref-1', ref1)

    // 1. Init autonomous goal
    const lclWrite = tools.get('lcl_write')
    const lclRead = tools.get('lcl_read')
    assert.ok(lclWrite && lclRead, 'only 2 core tools registered')
    assert.equal(tools.size, 2)

    const initRes = await lclWrite.execute(
      { kind: 'init', text: '突破目标 WAF 获取管理员 flag', expected_flags: 1, forbidden_paths: ['/etc/shadow'] },
      { agent: cmd },
    )
    assert.equal(initRes.ok, true)

    // 2. Commander guard: blocks direct curl, blocks ask_user_question in autonomous mode, allows after override
    assert.match(runGuard({ agent: cmd, name: 'bash', arguments: { command: 'curl http://10.0.0.1/' } }) ?? '', /只调度，不亲打/)
    assert.match(runGuard({ agent: cmd, name: 'ask_user_question', arguments: { question: '继续吗？' } }) ?? '', /无人值守自主目标模式/)
    await lclWrite.execute({ kind: 'override', text: 'emergency verify' }, { agent: cmd })
    assert.equal(runGuard({ agent: cmd, name: 'bash', arguments: { command: 'curl http://10.0.0.1/' } }), undefined)

    // 3. Single command 90s physical clamp & sleep block on worker
    const bashArgs = { command: 'nmap -p 80 10.0.0.1', timeout: 600_000 }
    assert.equal(runGuard({ agent: w1, name: 'bash', arguments: bashArgs }), undefined)
    assert.equal(bashArgs.timeout, 90_000, 'bash timeout must be clamped to 90s')
    assert.match(runGuard({ agent: w1, name: 'bash', arguments: { command: 'sleep 30' } }) ?? '', /sleep/)
    assert.match(runGuard({ agent: w1, name: 'read', arguments: { path: '/etc/shadow' } }) ?? '', /禁区拦截/)

    // 4. Effort tiering on subagent/start (scout -> low, refute-* -> high)
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'scout-1', task: 'recon target' })
    await emit('subagent/start', { id: 'ref-1', parentSessionId: 'cmd-1', name: 'refute-e001', task: 'refute e001' })
    assert.equal(classifyWorkerRole('refute-e001', '反证 e001'), 'refuter')
    assert.equal(desiredEffortForRole('refuter'), 'high')
    assert.equal(w1.selectedModels.at(-1)?.reasoningEffort, 'low')
    assert.equal(ref1.selectedModels.at(-1)?.reasoningEffort, 'high')

    // 5. Raw file read & traversal jail
    const rawDir = path.join(dir, '.lcl', 'raw')
    mkdirSync(rawDir, { recursive: true })
    writeFileSync(path.join(rawDir, 'waf.txt'), 'HTTP/1.1 403 Forbidden\nX-WAF-ID: modsec-99\n', 'utf8')
    const rawOk = await lclRead.execute({ raw: 'waf.txt' }, { agent: w1 })
    assert.match(rawOk.message, /X-WAF-ID/)
    await assert.rejects(() => lclRead.execute({ raw: '../../etc/hosts' }, { agent: w1 }), /路径越界|不存在/)

    // 6. Worker writes high-value deadend -> cross-pattern matches & onTurnStopping forces refuter!
    const deadRes = await lclWrite.execute(
      { kind: 'deadend', section: 'login-waf', raw: 'waf.txt', text: 'ModSecurity 返回 X-WAF-ID 403 拦截 SQLi' },
      { agent: w1 },
    )
    assert.match(deadRes.message, /反证队列/)

    // Check refuter brief generation
    const brief = await lclRead.execute({ refute_id: 'e001' }, { agent: cmd })
    assert.match(brief.message, /证明前任错了并找出活路/)
    assert.match(brief.message, /X-WAF-ID/)

    // End both active workers, then simulate Commander trying to stop early -> autonomous cruise injects refuter nudge!
    await emit('subagent/end', { id: 'w-1', stopReason: 'completed' })
    await emit('subagent/end', { id: 'ref-1', stopReason: 'completed' })
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.equal(cmd.injected.length, 1)
    assert.match(String(cmd.injected[0]), /死路反证续航/)

    // 7. Compaction recovery injects lossless archive automatically
    await emit('session/event', cmd.session, { type: 'compaction/end' })
    const recCtx = promptContexts.find((c) => c.name === 'lcl-recovery')
    const recText = recCtx.text({ agent: cmd })
    assert.match(recText, /LCL 压缩无损恢复/)
    assert.match(recText, /ModSecurity/)

    // 8. Re-spawn a worker, then capture expected flag -> triggers INSTANT HardStop!
    await emit('subagent/start', { id: 'w-1', parentSessionId: 'cmd-1', name: 'scout-1', task: 'keep probing' })
    const flagRes = await lclWrite.execute(
      { kind: 'flag', text: '成功拿到 FLAG{lcl_synaptic_win_2026}' },
      { agent: ref1 },
    )
    assert.match(flagRes.message, /达标秒级硬刹车/)
    assert.ok(interrupted.includes('w-1') || w1.cancelled, 'running sibling worker must be aborted immediately on flag completion')
    assert.match(runGuard({ agent: cmd, name: 'subagent', arguments: { name: 'extra' } }) ?? '', /lcl-hardstop/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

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

    // Commander trying to stop while worker is running gets reminded to wait_agent
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'completed' } } })
    assert.match(String(cmd.injected.at(-1)), /wait_agent/)

    // Explicit user abort MUST be respected (no cruise injection)
    const beforeAbortCount = cmd.injected.length
    await emit('agent/turn-stopping', { agent: cmd, turn: { reason: { kind: 'aborted' } } })
    assert.equal(cmd.injected.length, beforeAbortCount)

    // 2 steps with 0 writes -> auto-escalate effort from low to high (MUST NOT re-enter synchronously during session/event!)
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

    // 4 steps (2 * stallSteps) with 0 writes -> transitions into CONCLUDING read-only lock asynchronously (zero re-entrancy)!
    await publishStepStart()
    await publishStepStart()
    await new Promise((r) => setTimeout(r, 20))

    assert.match(runGuard({ agent: w1, name: 'bash', arguments: { command: 'ls' } }) ?? '', /lcl-concluding/)
    assert.equal(runGuard({ agent: w1, name: 'lcl_write', arguments: { text: 'dump findings' } }), undefined, 'lcl_write must stay allowed during CONCLUDING')
    assert.ok(w1.steered.length >= 1, 'worker must receive read-only conclude steer message')

    // After graceMs (40ms), worker is force-aborted cleanly into STOPPED
    await new Promise((r) => setTimeout(r, 70))
    assert.ok(interrupted.includes('w-stall') || w1.cancelled, 'worker must be aborted after CONCLUDING grace expires')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
