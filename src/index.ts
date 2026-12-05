/**
 * dsh-preset-lcl — LCL (Link Connect Liquid / Lossless Context Layer) 极简自主攻防编排插件入口。
 */
import path from 'node:path'
import { DEFAULT_LCL_CONFIG, type LclConfig } from './memory/types.js'
import { renderLclPersonaPrefix, renderLclPersonaSuffix } from './prompts.js'
import { createLclGuard, OverrideTracker } from './runtime/guard.js'
import { noteKnownLclRoot, registerLclRuntime } from './runtime/hub.js'
import { LclLifecycleEngine } from './runtime/lifecycle.js'
import { isLclAgent, isStrictLclAgent, LclSessionRegistry } from './runtime/registry.js'
import { registerLclTools } from './tools/register.js'
import { apply as applyUiHost } from './ui/host.js'

export * from './memory/types.js'
export {
  LclStore,
  loadCrossPatterns,
  appendCrossPattern,
  extractFlagValue,
  evaluateCampaignClosure,
  type CampaignClosureResult,
} from './memory/store.js'
export {
  compileSynapticMemory,
  renderBoard,
  renderStateMarkdown,
  extractTags,
  inferSection,
  reconcileWithVerdicts,
  sanitizePatternText,
  extractPatternFingerprints,
} from './memory/synapse.js'
export {
  classifyDeadEnd,
  buildRefuterBrief,
  buildVerifierBrief,
  isRefuterWorkerName,
  isVerifierWorkerName,
} from './runtime/refuter.js'
export { createLclGuard, OverrideTracker, looksLikeActiveProbe } from './runtime/guard.js'
export { LclLifecycleEngine, CompactionRecoveryTracker } from './runtime/lifecycle.js'
export { LclSessionRegistry, isLclAgent, isStrictLclAgent, canonicalRoot, LCL_PRESET_ID } from './runtime/registry.js'
export { classifyWorkerRole, desiredEffortForRole, pickEffort, clearEffortCache } from './runtime/effort.js'
export { renderLclPersonaPrefix, renderLclPersonaSuffix } from './prompts.js'

export const name = 'lcl-native'
export const inject = ['tools', 'workingDirectory']

function resolveConfig(pluginConfig: Record<string, any> = {}): LclConfig {
  const rawPatterns = typeof pluginConfig.globalPatternsPath === 'string' && pluginConfig.globalPatternsPath.trim()
    ? pluginConfig.globalPatternsPath.trim()
    : process.env.LCL_GLOBAL_PATTERNS?.trim()
  // 显式关闭：'off' / 'none' / '' 均表示禁用跨题 Pattern 注入。
  const disabled = rawPatterns === 'off' || rawPatterns === 'none' || rawPatterns === ''
  const globalPatternsPath = disabled
    ? undefined
    : rawPatterns || path.join(process.cwd(), '.lcl-global', 'patterns.jsonl')
  const base: LclConfig = {
    ...DEFAULT_LCL_CONFIG,
    ...(pluginConfig.config && typeof pluginConfig.config === 'object' ? pluginConfig.config : pluginConfig),
  }
  if (globalPatternsPath) base.globalPatternsPath = globalPatternsPath
  else delete base.globalPatternsPath
  return base
}

export async function apply(ctx: any, pluginConfig: Record<string, any> = {}) {
  if (pluginConfig.mode === 'ui-host') {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (webCtx: any) => applyUiHost(webCtx))
    } else {
      applyUiHost(ctx)
    }
    return
  }

  const config = resolveConfig(pluginConfig)
  const registry = new LclSessionRegistry()
  const overrides = new OverrideTracker()
  const lifecycle = new LclLifecycleEngine({ ctx, registry, config })
  const unregisterHub = registerLclRuntime({
    id: `lcl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    registry,
    lifecycle,
  })

  if (typeof ctx.tools?.guard === 'function') {
    ctx.tools.guard(createLclGuard({ ctx, registry, lifecycle, overrides, config }))
  }

  registerLclTools({ ctx, registry, lifecycle, overrides })

  if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], (promptCtx: any) => {
      promptCtx.systemPrompt.section({
        name: 'deployment:persona-prefix',
        order: promptCtx.systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_PREFIX') ?? 0,
        text: (assembly: any) => renderLclPersonaPrefix(assembly),
      })
      promptCtx.systemPrompt.section({
        name: 'deployment:persona-suffix',
        order: promptCtx.systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_SUFFIX') ?? 10200,
        text: (assembly: any) => renderLclPersonaSuffix(assembly),
      })
      promptCtx.systemPrompt.context({
        name: 'lcl-board',
        order: 130,
        interpolate: false,
        text: (assembly: any) => (isLclAgent(ctx, assembly?.agent) ? lifecycle.renderBoardFor(assembly?.agent) : ''),
      })
      promptCtx.systemPrompt.context({
        name: 'lcl-recovery',
        order: 131,
        interpolate: false,
        text: (assembly: any) => (isLclAgent(ctx, assembly?.agent) ? lifecycle.renderRecoveryFor(assembly?.agent) : ''),
      })
    })
  }

  const bus = ctx.root ?? ctx
  const registerListeners = () => {
    const offs: Array<() => void> = []
    if (typeof bus?.on === 'function') {
      offs.push(bus.on('agent/created', async (info: any) => {
        try {
          if (info?.agent) await lifecycle.onAgentCreated(info)
        } catch {
          // Never crash host process on optional lifecycle hooks
        }
      }))
      offs.push(bus.on('subagent/start', (info: any) => {
        try {
          if (!info?.id) return
          const parentId = info.parentSessionId
          const parentKnown = Boolean(
            parentId && (registry.lookup(ctx, { session: { id: parentId } }) || registry.parentBySession.has(parentId)),
          )
          let parentIsLcl = false
          if (!parentKnown && parentId) {
            try {
              const p = (ctx.get?.('agents') ?? ctx.root?.get?.('agents'))?.get?.(parentId)
              parentIsLcl = Boolean(p && isStrictLclAgent(ctx, p))
            } catch {
              // ignore
            }
          }
          if (parentKnown || parentIsLcl) {
            registry.onSubagentStart(info)
            lifecycle.onSubagentStart(info)
          }
        } catch {
          // ignore
        }
      }))
      offs.push(bus.on('subagent/end', (info: any) => {
        try {
          if (info?.id) {
            lifecycle.onSubagentEnd(info)
            registry.forget(info.id)
          }
        } catch {
          // ignore
        }
      }))
      offs.push(bus.on('session/event', (session: any, event: any) => {
        try {
          lifecycle.onSessionEvent(session, event)
        } catch {
          // ignore
        }
      }))
      offs.push(bus.on('agent/turn-stopping', async (payload: any) => {
        try {
          await lifecycle.onTurnStopping({ agent: payload?.agent, turn: payload?.turn })
        } catch {
          // ignore
        }
      }))
    }
    return () => {
      for (const off of offs) {
        if (typeof off === 'function') off()
      }
      lifecycle.dispose()
      unregisterHub()
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(registerListeners, 'lcl-native.lifecycle')
  } else {
    registerListeners()
  }
}
