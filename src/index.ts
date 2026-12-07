/**
 * dsh-preset-lcl — LCL (Link Connect Liquid / Lossless Context Layer) 极简自主攻防编排插件入口。
 */
import path from 'node:path'
import { normalizeScopeRules } from './memory/scope.js'
import { LclStore } from './memory/store.js'
import { DEFAULT_LCL_CONFIG, type LclConfig } from './memory/types.js'
import { type LclPromptContext, renderLclPersonaPrefix, renderLclPersonaSuffix } from './prompts.js'
import { delegationDepthOf, getAgentById } from './runtime/dsh-adapter.js'
import { classifyWorkerRole } from './runtime/effort.js'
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
  evaluateCampaignMomentum,
  type CampaignClosureResult,
  type CampaignMomentumResult,
} from './memory/store.js'
export {
  submitToVerdictGateway,
  type VerdictGatewayRequest,
  type VerdictGatewayResponse,
} from './memory/verdict-gateway.js'
export {
  compileSynapticMemory,
  renderBoard,
  renderRecoverySnapshot,
  renderStateMarkdown,
  extractTags,
  inferSection,
  reconcileWithVerdicts,
  sanitizePatternText,
  extractPatternFingerprints,
} from './memory/synapse.js'
export {
  projectWorkingState,
  resolveGraphObject,
  renderWorldMarkdown,
  renderScopeMarkdown,
  renderGraphMarkdown,
  renderObjectMarkdown,
  renderMatrixMarkdown,
} from './memory/world.js'
export {
  probeEnvironment,
  resetEnvironmentProbeCache,
  isToolInstalledInEnv,
  renderEnvOverview,
  renderEnvCategory,
  renderEnvSearch,
  renderLclHelp,
  type EnvCategory,
  type EnvProbeSnapshot,
  type EnvProbeOptions,
} from './memory/env.js'
export {
  canonicalizeLocator,
  extractHostCandidate,
  ipv4ToInt,
  parseIpv4Cidr,
  matchesCidr,
  evaluateScope,
  extractCommandTargets,
  commandUsesExplicitProxy,
  detectLocalBridgeCidrs,
  normalizeScopeRules,
  type ScopeDecision,
  type EvaluateScopeInput,
} from './memory/scope.js'
export { parseLclUri, type ParsedLclUri } from './memory/uri.js'
export {
  loadKbIndex,
  searchKb,
  formatKbSearchResult,
  formatKbList,
  readKbEntry,
  suggestKbHints,
  formatKbHintLine,
  resolveKbDir,
  clearKbCache,
  type KbPack,
  type KbIndex,
  type KbIndexEntry,
  type KbSearchHit,
  type KbHint,
  type KbReadOptions,
} from './memory/kb.js'
export {
  classifyDeadEnd,
  buildRefuterBrief,
  buildVerifierBrief,
  isRefuterWorkerName,
  isVerifierWorkerName,
  extractTargetDeadEndId,
} from './runtime/refuter.js'
export { createLclGuard, OverrideTracker, looksLikeActiveProbe } from './runtime/guard.js'
export { LclLifecycleEngine, CompactionRecoveryTracker } from './runtime/lifecycle.js'
export {
  LclAgentDriver,
  isReentrancyRejection,
  type LclDriverTask,
  type LclDriverOptions,
} from './runtime/driver.js'
export {
  getAgentById,
  getAgentsRegistry,
  getSubagentsRegistry,
  withoutInitiatorCompat,
  type LclHostAdapter,
} from './runtime/dsh-adapter.js'
export { WorkerLoopDetector, normalizeToolAction } from './runtime/loop-detector.js'
export { LclSessionRegistry, isLclAgent, isStrictLclAgent, canonicalRoot, LCL_PRESET_ID } from './runtime/registry.js'
export { classifyWorkerRole, desiredEffortForRole, pickEffort, clearEffortCache } from './runtime/effort.js'
export { LclShellPool, type SharedShellSignal } from './runtime/shell-pool.js'
export { LclEvalPool, type EvalExecutionResult } from './runtime/eval-pool.js'
export { renderLclPersonaPrefix, renderLclPersonaSuffix, type LclPromptContext } from './prompts.js'

export const name = 'lcl-native'
export const inject = ['tools', 'workingDirectory']

function parseEnvList(envVal: string | undefined, configList?: unknown): string[] | undefined {
  const out = new Set<string>()
  if (Array.isArray(configList)) {
    for (const item of configList) {
      const s = String(item ?? '').trim()
      if (s) out.add(s)
    }
  }
  if (typeof envVal === 'string' && envVal.trim()) {
    for (const part of envVal.split(/[\s,;]+/)) {
      const s = part.trim()
      if (s) out.add(s)
    }
  }
  return out.size > 0 ? [...out] : undefined
}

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
  const gwUrl =
    (typeof pluginConfig.verdictGatewayUrl === 'string' && pluginConfig.verdictGatewayUrl.trim())
    || process.env.LCL_VERDICT_GATEWAY_URL?.trim()
  const gwToken =
    (typeof pluginConfig.verdictGatewayToken === 'string' && pluginConfig.verdictGatewayToken.trim())
    || process.env.LCL_VERDICT_GATEWAY_TOKEN?.trim()
  const forbiddenPaths = parseEnvList(process.env.LCL_FORBIDDEN_PATHS, base.forbiddenPaths)
  const forbiddenTargets = parseEnvList(process.env.LCL_FORBIDDEN_TARGETS, base.forbiddenTargets)
  let scopeRules = normalizeScopeRules(base.scopeRules)
  if (typeof process.env.LCL_SCOPE_RULES === 'string' && process.env.LCL_SCOPE_RULES.trim()) {
    try {
      const envRules = normalizeScopeRules(JSON.parse(process.env.LCL_SCOPE_RULES))
      if (envRules) scopeRules = [...(scopeRules ?? []), ...envRules]
    } catch {
      // ignore malformed env JSON
    }
  }
  const kbDir =
    (typeof pluginConfig.kbDir === 'string' && pluginConfig.kbDir.trim())
    || process.env.LCL_KB_DIR?.trim()
  const rawKbHints = process.env.LCL_KB_HINTS?.trim().toLowerCase()
  if (kbDir) base.kbDir = kbDir
  if (typeof pluginConfig.enableKbHints === 'boolean') {
    base.enableKbHints = pluginConfig.enableKbHints
  } else if (rawKbHints === 'off' || rawKbHints === 'false' || rawKbHints === '0' || rawKbHints === 'none') {
    base.enableKbHints = false
  }
  if (gwUrl) base.verdictGatewayUrl = gwUrl
  if (gwToken) base.verdictGatewayToken = gwToken
  if (forbiddenPaths) base.forbiddenPaths = forbiddenPaths
  if (forbiddenTargets) base.forbiddenTargets = forbiddenTargets
  if (scopeRules) base.scopeRules = scopeRules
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
  const standalone = Boolean(config.standalone)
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
    const resolvePromptContext = (agent: any): LclPromptContext => {
      const depth = delegationDepthOf(agent)
      const storeRoot = registry.resolveStorePathSync(ctx, agent)
      const meta = storeRoot ? new LclStore(storeRoot).readMetaSync() : null
      const verificationMode = meta?.verificationMode ?? 'self'
      if (depth === 0) return { verificationMode }
      const sid = agent?.session?.id
      const workerRole =
        lifecycle.getWorkerRole(sid)
        ?? classifyWorkerRole(registry.workerOf(ctx, agent), '', false)
      return { verificationMode, workerRole }
    }

    ctx.inject(['systemPrompt'], (promptCtx: any) => {
      promptCtx.systemPrompt.section({
        name: 'deployment:persona-prefix',
        order: promptCtx.systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_PREFIX') ?? 0,
        text: (assembly: any) => renderLclPersonaPrefix(assembly, resolvePromptContext(assembly?.agent)),
      })
      promptCtx.systemPrompt.section({
        name: 'deployment:persona-suffix',
        order: promptCtx.systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_SUFFIX') ?? 10200,
        text: (assembly: any) => renderLclPersonaSuffix(assembly, resolvePromptContext(assembly?.agent)),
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
              const p = getAgentById(ctx, parentId)
              parentIsLcl = Boolean(p && isStrictLclAgent(ctx, p, standalone))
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
      // agent/pre-step 是 waterfall：无论 LCL 处理是否失败，都必须调用并返回 next()。
      offs.push(bus.on('agent/pre-step', async (payload: any, next: () => Promise<any>) => {
        try {
          if (payload?.agent) await lifecycle.onPreStep(payload)
        } catch {
          // Never break host pre-step waterfall
        }
        return next()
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
