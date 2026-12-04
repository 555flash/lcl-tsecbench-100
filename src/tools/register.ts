/**
 * src/tools/register.ts — LCL 极简 2 工具接口（lcl_write / lcl_read），零摩擦参数容错。
 */
import path from 'node:path'
import { appendCrossPattern, LclStore, loadCrossPatterns } from '../memory/store.js'
import { clip, compileSynapticMemory, renderStateMarkdown, scrubInline } from '../memory/synapse.js'
import type { FlagStatus, LclEventKind, RefuteOutcome } from '../memory/types.js'
import { delegationDepthOf } from '../runtime/dsh-adapter.js'
import type { OverrideTracker } from '../runtime/guard.js'
import type { LclLifecycleEngine } from '../runtime/lifecycle.js'
import { buildRefuterBrief } from '../runtime/refuter.js'
import { noteKnownLclRoot } from '../runtime/hub.js'
import { type LclSessionRegistry } from '../runtime/registry.js'

const VALID_WRITE_KINDS = new Set([
  'init', 'reopen', 'override', 'finding', 'cred', 'deadend', 'refute', 'flag', 'complete',
])

function textOut(schemaNote?: string) {
  return {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'message'],
      properties: {
        ok: { type: 'boolean', description: '是否成功' },
        message: { type: 'string', description: schemaNote ?? '面向模型的结果文本' },
      },
    },
    render: (_args: unknown, value: { message?: string } | null | undefined) => [
      { type: 'text', text: String(value?.message ?? '') },
    ],
  }
}

export function registerLclTools({
  ctx,
  registry,
  lifecycle,
  overrides,
}: {
  ctx: any
  registry: LclSessionRegistry
  lifecycle: LclLifecycleEngine
  overrides: OverrideTracker
}): void {
  // Tool 1: lcl_write — single zero-friction write primitive
  ctx.tools.register({
    name: 'lcl_write',
    description:
      '写入 LCL 无损共享介质（.lcl/）：init 建立自主目标，finding/cred/deadend/refute/flag 追加无损证据，complete 达标硬刹车收口。'
      + '任何缺省字段自动推断，写死路命中防护拦截时会自动标记 ⚡ 待反证。',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['init', 'finding', 'cred', 'deadend', 'refute', 'flag', 'complete', 'reopen', 'override'],
          description: '写入类型（默认 finding）。',
        },
        text: { type: 'string', description: '原始无损陈述（命令、响应字节、凭据、失败姿势、或目标描述）。' },
        section: { type: 'string', description: '可选归属攻击面/目标区块（省略自动推断）。' },
        raw: { type: 'string', description: '可选 .lcl/raw/ 下的原始长输出相对路径。' },
        flag: { type: 'string', description: 'kind="flag" 时的旗标值（也可直接写在 text 里自动提取，幂等去重）。' },
        flag_status: { type: 'string', enum: ['recorded', 'submitted', 'rejected'], description: '可选旗标提交状态。' },
        target_id: { type: 'string', description: 'kind="refute" 时指向被反证的 deadend id（如 e004）。' },
        outcome: { type: 'string', enum: ['broken', 'confirmed'], description: 'kind="refute" 的反证结果：broken=找到活路，confirmed=双证真死路。' },
        scope: { type: 'string', description: 'kind="init" 时的授权范围描述。' },
        expected_flags: { type: 'integer', description: 'kind="init" 时的预期 Flag 数量（达标自动秒停全团）。' },
        total_minutes: { type: 'number', description: 'kind="init" 时的可选总时间预算（分钟）。' },
        autonomous: { type: 'boolean', description: 'kind="init" 时是否无人值守持续运行（默认 true）。' },
        forbidden_paths: { type: 'array', items: { type: 'string' }, description: 'kind="init" 时的可选禁区路径列表。' },
        pattern_summary: { type: 'string', description: 'kind="complete" 时可选写入跨题同族 Pattern 破口摘要。' },
        store: { type: 'string', description: '可选指定战役目录或 .lcl 路径（通常省略自动绑定）。' },
      },
      required: ['text'],
    },
    output: textOut(),
    async execute(args: any, exec: any) {
      const agent = exec?.agent
      const rawKind = String(args?.kind ?? 'finding').trim().toLowerCase()
      const kind = VALID_WRITE_KINDS.has(rawKind) ? rawKind : 'finding'
      const text = String(args?.text ?? args?.flag ?? '').trim()

      if (kind === 'override') {
        if (delegationDepthOf(agent) !== 0) {
          return { ok: false, message: '仅指挥官可申请 override 临时放行。' }
        }
        overrides.grant(agent?.session?.id, text || 'commander-override')
        return { ok: true, message: `已授予指挥官一次性 override 放行许可（5 分钟有效）：${clip(text || 'emergency', 80)}` }
      }

      const storePath = await registry.resolveStorePath(ctx, args?.store, agent, kind === 'init')
      const store = new LclStore(storePath)
      noteKnownLclRoot(store.root)

      if (kind === 'init') {
        const ownerSession = agent ? registry.rootKeyOf(ctx, agent) : null
        const meta = await store.init({
          goal: text || '自主攻防目标',
          ...(typeof args?.scope === 'string' && args.scope.trim() ? { scope: args.scope } : {}),
          ...(typeof args?.expected_flags === 'number' ? { expectedFlags: args.expected_flags } : {}),
          ...(typeof args?.total_minutes === 'number' ? { totalMinutes: args.total_minutes } : {}),
          autonomous: args?.autonomous !== false,
          ...(ownerSession ? { ownerSession } : {}),
          ...(Array.isArray(args?.forbidden_paths) ? { forbiddenPaths: args.forbidden_paths.map(String) } : {}),
        })
        if (agent) registry.bind(ctx, agent, store.root)
        lifecycle.markCampaignActive(store.root)
        return {
          ok: true,
          message: `LCL 共享介质已初始化（${store.root}）· 模式: ${meta.autonomous ? '无人值守自动续航' : '交互式'} · 目标: ${meta.goal}${meta.expectedFlags ? ` · 预期 Flag: ${meta.expectedFlags}` : ''}`,
        }
      }

      if (kind === 'reopen') {
        const meta = await store.reopen(text)
        if (agent) registry.bind(ctx, agent, store.root)
        lifecycle.markCampaignActive(store.root)
        return { ok: true, message: `已重新激活 LCL 战役（epoch=${meta.epoch}），恢复无人值守推进。` }
      }

      const worker = registry.workerOf(ctx, agent, typeof args?.worker === 'string' ? args.worker : undefined)
      const activeWorkers = lifecycle.getActiveWorkers(store.root)
      const globalPatterns = loadCrossPatterns(lifecycle.config.globalPatternsPath)

      // Auto-infer outcome for refute if omitted
      let outcome: RefuteOutcome | undefined = args?.outcome === 'broken' || args?.outcome === 'confirmed'
        ? args.outcome
        : undefined
      if (kind === 'refute' && !outcome) {
        outcome = /确认死路|不可绕过|物理不可|confirmed|impossible/i.test(text) ? 'confirmed' : 'broken'
      }

      const res = await store.appendEvent(
        {
          kind: kind as LclEventKind,
          text,
          worker,
          ...(typeof args?.section === 'string' && args.section.trim() ? { section: args.section } : {}),
          ...(typeof args?.raw === 'string' && args.raw.trim() ? { raw: args.raw } : {}),
          ...(typeof args?.target_id === 'string' && args.target_id.trim() ? { targetEventId: args.target_id } : {}),
          ...(outcome ? { outcome } : {}),
          ...(typeof args?.flag === 'string' && args.flag.trim() ? { flagValue: args.flag } : {}),
          ...(args?.flag_status ? { flagStatus: args.flag_status as FlagStatus } : {}),
        },
        { activeWorkers, globalPatterns },
      )

      if (agent) registry.bind(ctx, agent, store.root)
      lifecycle.noteEventWritten(store.root, worker)

      // Record cross-challenge pattern on completion if configured
      if ((kind === 'complete' || res.goalReached) && lifecycle.config.globalPatternsPath) {
        const allEvents = store.readEventsSync()
        const fps = [...new Set(allEvents.flatMap((e) => e.tags))].slice(0, 10)
        const summary = scrubInline(args?.pattern_summary || text || allEvents.filter((e) => e.kind === 'finding' || e.kind === 'refute').slice(-2).map((e) => e.text).join(' | '))
        if (fps.length && summary) {
          await appendCrossPattern(lifecycle.config.globalPatternsPath, {
            challenge: path.basename(path.dirname(store.root)),
            fingerprints: fps,
            summary,
          }).catch(() => {})
        }
      }

      // Trigger instant HardStop when expected flags reached or explicit complete
      let stopSummary = ''
      if (res.goalReached) {
        const stopped = await lifecycle.triggerHardStop(store.root, agent)
        stopSummary = ` | 🛑 已触发达标秒级硬刹车（中止在跑干员=${stopped.abortedWorkers}），请直接汇报最终结果。`
      }

      if (res.duplicateFlag) {
        return {
          ok: true,
          message: `Flag 已存在（幂等去重，保留 ${res.event.id}；当前共 ${res.flagCount} 面）${stopSummary}`,
        }
      }

      if (kind === 'deadend') {
        const refuteNotice = res.event.refuteEligible
          ? ` | ⚡ 命中高价值防御信号 (${res.event.refuteReason})，已进入反证队列！请指挥官扇出干净上下文 high 档反证子代理 refute-${res.event.id} 尝试推翻死路。`
          : ` | 已归档为物理死路 (${res.event.refuteReason ?? 'noise'})，全团自动跳过。`
        return {
          ok: true,
          message: `已记录死路 ${res.event.id} [${res.event.section}]${refuteNotice}`,
        }
      }

      if (kind === 'refute') {
        const verdict = outcome === 'broken'
          ? '🔥 反证破壁成功！该区块已重新激活为活路，请广播队友并直击夺旗！'
          : '⛔ 双证确认真死路，已无损折叠为 1 行防重索引。'
        return {
          ok: true,
          message: `已记录反证 ${res.event.id} (target=${res.event.targetEventId ?? '?'}, outcome=${outcome}) — ${verdict}${stopSummary}`,
        }
      }

      return {
        ok: true,
        message: `已写入 ${res.event.id} (${res.event.kind} · [${res.event.section}])${kind === 'flag' ? ` · 累计 Flag=${res.flagCount}` : ''}${stopSummary}`,
      }
    },
  })

  // Tool 2: lcl_read — lossless section re-activation, refuter brief, keyword recall, or raw/ inspection
  ctx.tools.register({
    name: 'lcl_read',
    description:
      '按需无损读取 LCL 共享介质：传入 section 原样展开并重新激活休眠区块；传入 refute_id 生成反证干员任务卡；传入 query 按关键词检索事件与同族 Pattern；传入 raw 读取 .lcl/raw/ 原始日志；全部省略则返回完整 state.md。',
    parameters: {
      type: 'object',
      properties: {
        section: { type: 'string', description: '要原样展开并突触再激活的休眠/死路区块名。' },
        refute_id: { type: 'string', description: '为指定 deadend id（如 e004）生成可直接派单的反证子代理任务简报。' },
        query: { type: 'string', description: '按关键词搜索全部无损事件与跨题同族 Pattern。' },
        raw: { type: 'string', description: '要读取的 .lcl/raw/ 相对路径。' },
        start_line: { type: 'integer', description: 'raw 起始行号（默认 1）。' },
        lines: { type: 'integer', description: 'raw 读取行数（默认 100，上限 200）。' },
        store: { type: 'string', description: '可选战役目录路径。' },
      },
    },
    output: textOut(),
    isConcurrencySafe: () => true,
    async execute(args: any, exec: any) {
      const storePath = await registry.resolveStorePath(ctx, args?.store, exec?.agent, false)
      const store = new LclStore(storePath)

      if (typeof args?.raw === 'string' && args.raw.trim()) {
        const content = await store.readRaw(args.raw, {
          startLine: typeof args.start_line === 'number' ? args.start_line : 1,
          maxLines: typeof args.lines === 'number' ? args.lines : 100,
        })
        return { ok: true, message: content }
      }

      const meta = store.readMetaSync()
      if (!meta) {
        return { ok: true, message: '当前目录尚未初始化 .lcl/。请先调用 lcl_write(kind="init", text="目标描述") 建立共享介质。' }
      }

      const events = store.readEventsSync()
      const globalPatterns = loadCrossPatterns(lifecycle.config.globalPatternsPath)
      const compiled = compileSynapticMemory({
        meta,
        events,
        activeWorkers: lifecycle.getActiveWorkers(store.root),
        expandedSections: lifecycle.getExpandedSections(store.root),
        globalPatterns,
        hotEpochWindow: lifecycle.config.hotEpochWindow,
      })

      if (typeof args?.refute_id === 'string' && args.refute_id.trim()) {
        const tid = args.refute_id.trim().toLowerCase()
        const target = [...compiled.pendingRefutes, ...compiled.confirmedDeadEnds].find(
          (d) => d.event.id.toLowerCase() === tid,
        )
        if (!target) return { ok: false, message: `未找到死路节点 ${tid}` }
        let rawSnippet: string | undefined
        if (target.event.raw) {
          rawSnippet = await store.readRaw(target.event.raw, { startLine: 1, maxLines: 40 }).catch(() => undefined)
        }
        return { ok: true, message: buildRefuterBrief(target, rawSnippet) }
      }

      if (typeof args?.section === 'string' && args.section.trim()) {
        const targetSec = args.section.trim().toLowerCase().replace(/^#/, '')
        const matched = compiled.sections.find((s) => s.section.toLowerCase() === targetSec)
        if (!matched) {
          const avail = compiled.sections.map((s) => s.section).join(', ')
          return { ok: false, message: `未找到区块 "${targetSec}"（可用区块: ${avail || '无'}）` }
        }
        lifecycle.markSectionExpanded(store.root, matched.section)
        const lines = [
          `# [已突触再激活 · 无损全文] #${matched.section} (${matched.events.length} 条原始事件)`,
          ...matched.events.map(
            (e) => `- ${e.id} (${e.kind}${e.outcome ? `:${e.outcome}` : ''} · ${e.worker} · ${e.ts}): ${e.text}${e.raw ? ` [raw:${e.raw}]` : ''}`,
          ),
        ]
        return { ok: true, message: lines.join('\n') }
      }

      if (typeof args?.query === 'string' && args.query.trim()) {
        const q = args.query.trim().toLowerCase()
        const hits = events.filter(
          (e) =>
            e.text.toLowerCase().includes(q)
            || e.section.toLowerCase().includes(q)
            || e.tags.some((t) => t.includes(q)),
        )
        const patHits = globalPatterns.filter(
          (p) => p.summary.toLowerCase().includes(q) || p.fingerprints.some((f) => f.includes(q)),
        )
        const lines: string[] = [`# LCL 无损检索: "${args.query}" (命中 ${hits.length} 事件 / ${patHits.length} 同族Pattern)`]
        for (const e of hits.slice(-20)) {
          lines.push(`- ${e.id} [${e.section}] (${e.kind}): ${e.text}${e.raw ? ` [raw:${e.raw}]` : ''}`)
        }
        for (const p of patHits.slice(0, 5)) {
          lines.push(`- [🧬 ${p.challenge}] (${p.fingerprints.join(', ')}): ${p.summary}`)
        }
        return { ok: true, message: lines.join('\n') }
      }

      return { ok: true, message: renderStateMarkdown(compiled) }
    },
  })
}
