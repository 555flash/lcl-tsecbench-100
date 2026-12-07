/**
 * src/runtime/guard.ts — 极薄确定性物理护栏（零业务策略）：
 *   1. 达标硬刹车锁定（HardStop）；
 *   2. CONCLUDING 只读收口锁（禁执行，只放行 lcl_write / read）；
 *   3. 无人值守目标模式屏蔽 ask_user_question（无需人工干预一直跑）；
 *   4. 单条 Shell 命令 90s 超时物理钳制 + 禁止 sleep 空转；
 *   5. Sapper 式指挥官铁律（depth=0 禁亲打主动探测，支持显式 override）；
 *   6. forbiddenPaths 禁区路径硬线。
 */
import path from 'node:path'
import { commandUsesExplicitProxy, evaluateScope, extractCommandTargets } from '../memory/scope.js'
import { LclStore } from '../memory/store.js'
import { reconcileWithVerdicts } from '../memory/synapse.js'
import type { LclConfig } from '../memory/types.js'
import { delegationDepthOf } from './dsh-adapter.js'
import type { LclLifecycleEngine } from './lifecycle.js'
import { isLclAgent, type LclSessionRegistry } from './registry.js'

const SHELL_TOOLS = new Set(['bash', 'pwsh', 'powershell', 'cmd'])
const ACTIVE_SHARED_SHELL_ACTIONS = new Set(['open', 'exec', 'signal'])
const EXEC_TOOLS = new Set([
  'bash', 'pwsh', 'powershell', 'cmd',
  'terminal_send', 'terminal_open',
  'web_fetch', 'web_search',
  'write', 'edit', 'lcl_eval',
])
const DISPATCH_TOOLS = new Set(['subagent', 'subagent_fork', 'workflow'])
const FILE_READ_TOOLS = new Set(['read', 'grep', 'glob', 'read_image'])
const ASK_USER_TOOLS = new Set(['ask_user_question', 'ask_user'])

const ACTIVE_OFFENSIVE_BINS = new Set([
  'nmap', 'masscan', 'nuclei', 'sqlmap', 'ffuf', 'httpx', 'subfinder',
  'gobuster', 'feroxbuster', 'dirsearch', 'hydra', 'nikto', 'wpscan',
  'ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'netcat', 'socat',
  'curl', 'wget', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm',
  'evil-winrm', 'nxc', 'netexec', 'crackmapexec', 'chisel', 'ligolo',
  'msfconsole', 'msfvenom', 'john', 'hashcat',
])

const PURE_SLEEP_RE = /^\s*(?:sleep\s+\d+(?:\.\d+)?[smhd]?|start-sleep(?:\s+-\w+)?\s+\d+(?:\.\d+)?|timeout(?:\s+\/t)?\s+\d+(?:\s+\/nobreak)?)\s*(?:[;&|]{1,2}\s*echo\b.*)?$/i
const SCRIPT_NETWORK_RE = /\b(?:node|nodejs|python|python2|python3|perl|ruby|php)(?:\.exe)?\b[\s\S]*\b(?:fetch\s*\(|urllib|requests\.|httpx\.|http\.client|socket\.|aiohttp|Net::HTTP|curl_exec|fsockopen|(?:https?|net)\s*\.\s*(?:get|request|connect)\s*\()/i
const DEV_TCP_RE = /\/dev\/(?:tcp|udp)\//i

export class OverrideTracker {
  private readonly permits = new Map<string, { reason: string; expiresAt: number }>()

  grant(sessionId: string | undefined, reason: string, ttlMs = 5 * 60_000): void {
    this.permits.set(String(sessionId ?? 'global'), { reason, expiresAt: Date.now() + ttlMs })
  }

  consume(sessionId: string | undefined): { reason: string } | null {
    const key = String(sessionId ?? 'global')
    const hit = this.permits.get(key)
    if (!hit) return null
    this.permits.delete(key)
    return hit.expiresAt >= Date.now() ? { reason: hit.reason } : null
  }
}

export function looksLikeActiveProbe(cmd: string): boolean {
  const text = String(cmd ?? '').trim()
  if (!text) return false
  if (SCRIPT_NETWORK_RE.test(text) || DEV_TCP_RE.test(text)) return true
  const segments = text.split(/[;\n|&]+/)
  for (const seg of segments) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean)
    let i = 0
    while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]!) || ['env', 'sudo', 'command', 'nohup'].includes(path.basename(tokens[i]!).toLowerCase()))) {
      i += 1
    }
    const head = path.basename(tokens[i] ?? '').toLowerCase().replace(/\.exe$/, '')
    if (!head) continue
    if (head.startsWith('impacket-') || ACTIVE_OFFENSIVE_BINS.has(head)) return true
    if (head === 'openssl' && tokens.includes('s_client')) return true
    if (head === 'git' && ['clone', 'fetch', 'pull'].includes(tokens[i + 1] ?? '')) return true
  }
  return false
}

const EVAL_NETWORK_OR_EXEC_RE = /\b(?:urllib|requests\.|httpx\.|http\.client|socket\.|aiohttp|subprocess\.|os\.system|os\.popen|pty\.spawn)\b/i

function commandText(name: string, args: Record<string, unknown>): string {
  if (SHELL_TOOLS.has(name)) return String(args.command ?? args.cmd ?? '')
  if (name === 'terminal_send') return String(args.text ?? '')
  if (name === 'terminal_open') return String(args.command ?? '')
  if (name === 'lcl_shell') return `${String(args.command ?? '')} ${String(args.input ?? '')}`.trim()
  if (name === 'lcl_eval') return String(args.code ?? '')
  return ''
}

function isActiveSharedShellCall(name: string, args: Record<string, unknown>): boolean {
  return name === 'lcl_shell' && ACTIVE_SHARED_SHELL_ACTIONS.has(String(args.action ?? '').trim().toLowerCase())
}

function clampShellTimeout(name: string, args: Record<string, unknown>, defaultSec: number, maxSec: number): void {
  if (!SHELL_TOOLS.has(name) || !args || typeof args !== 'object' || Object.isFrozen(args)) return
  const hasMax = maxSec > 0
  const effectiveDefaultSec = hasMax ? Math.min(defaultSec, maxSec) : defaultSec
  const defaultMs = effectiveDefaultSec > 0 ? effectiveDefaultSec * 1000 : 0
  const maxMs = hasMax ? maxSec * 1000 : 0
  try {
    if (typeof args.timeout === 'number') {
      // DSH bash uses milliseconds if >= 1000, seconds if smaller
      const isMs = args.timeout >= 1000
      if (args.timeout <= 0) {
        if (defaultMs > 0) args.timeout = defaultMs
      } else if (hasMax) {
        const limit = isMs ? maxMs : maxSec
        if (args.timeout > limit) args.timeout = limit
      }
    } else if (typeof args.timeoutMs === 'number') {
      if (args.timeoutMs <= 0) {
        if (defaultMs > 0) args.timeoutMs = defaultMs
      } else if (hasMax && args.timeoutMs > maxMs) {
        args.timeoutMs = maxMs
      }
    } else if (args.timeout === undefined && args.timeoutMs === undefined && defaultMs > 0) {
      // DSH tool-bash 实际读取 args.timeoutMs（忽略 args.timeout），必须补齐 timeoutMs。
      if (name === 'bash') args.timeoutMs = defaultMs
      else args.timeout = defaultMs
    }
  } catch {
    // ignore read-only arguments object
  }
}

export function createLclGuard({
  ctx,
  registry,
  lifecycle,
  overrides,
  config,
}: {
  ctx: any
  registry: LclSessionRegistry
  lifecycle: LclLifecycleEngine
  overrides: OverrideTracker
  config: LclConfig
}) {
  return (exec: any): string | undefined => {
    if (!isLclAgent(ctx, exec?.agent)) return undefined
    const name = String(exec?.name ?? '')
    const args = (exec?.arguments ?? {}) as Record<string, unknown>
    const depth = delegationDepthOf(exec?.agent)
    const sid = exec?.agent?.session?.id
    const storeRoot = registry.lookup(ctx, exec?.agent) ?? registry.resolveStorePathSync(ctx, exec?.agent)
    const meta = storeRoot ? new LclStore(storeRoot).readMetaSync() : null

    // 1. HardStop lockout after campaign completion / blocked
    if (storeRoot && lifecycle.isCampaignClosed(storeRoot)) {
      const store = new LclStore(storeRoot)
      const rawMeta = store.readMetaSync()
      // 以对账后的状态区分 blocked 与 completed（verdicts 刚写入时 meta 可能还没同步）。
      const effectiveStatus = rawMeta
        ? reconcileWithVerdicts(rawMeta, store.readEventsSync(), store.readVerdictsSync()).effectiveMeta.status
        : 'completed'
      if (effectiveStatus === 'blocked') {
        if (
          DISPATCH_TOOLS.has(name)
          || name === 'team_task_create'
          || isActiveSharedShellCall(name, args)
          || (depth > 0 && EXEC_TOOLS.has(name))
        ) {
          return `[lcl-blocked] 战役已被封锁：${rawMeta?.blockedReason ?? '目标在当前环境不可达'}。禁止继续派单/执行；请向人类报告卡点与已排除路径。`
        }
        return undefined
      }
      if (DISPATCH_TOOLS.has(name) || name === 'team_task_create') {
        return '[lcl-hardstop] 战役目标已达成并硬刹车收口，禁止继续派单；请直接汇报最终结果（如需新阶段请调 lcl_write kind="reopen"）。'
      }
      if (isActiveSharedShellCall(name, args) || (depth > 0 && EXEC_TOOLS.has(name))) {
        return '[lcl-hardstop] 战役目标已达成并硬刹车收口，请立即停止执行。'
      }
    }

    // 2. Worker CONCLUDING read-only lock (zero wasted work on loop/manual/opt-in timebox!)
    if (depth > 0 && sid && lifecycle.isWorkerConcluding(sid)) {
      if (EXEC_TOOLS.has(name) || DISPATCH_TOOLS.has(name) || isActiveSharedShellCall(name, args)) {
        return '[lcl-concluding] 当前干员已切换为只读收口态！请立刻调用 lcl_write 把你已测路径、精确响应证据、死路（deadend）或下一步线索落盘后结束本轮。'
      }
    }

    // 3. Unattended Autonomous Goal Mode: never pause to ask human!
    if (depth === 0 && ASK_USER_TOOLS.has(name) && meta && meta.status === 'active' && meta.autonomous) {
      return '[lcl-autonomous] 当前处于无人值守自主目标模式，目标未达成前禁止向人工提问或暂停等待！请直接自主决策并派单推进。'
    }

    // 4. Forbidden paths & targets hard boundary (merged from meta + runtime config)
    const shellCmd = commandText(name, args)
    const forbiddenPaths = [
      ...(Array.isArray(meta?.forbiddenPaths) ? meta.forbiddenPaths : []),
      ...(Array.isArray(config.forbiddenPaths) ? config.forbiddenPaths : []),
    ]
    if (forbiddenPaths.length) {
      const fileArg =
        FILE_READ_TOOLS.has(name) || name === 'write' || name === 'edit'
          ? String(args.path ?? args.Path ?? args.file_path ?? args.directory ?? '')
          : ''
      const checkText = shellCmd || fileArg
      for (const fp of forbiddenPaths) {
        const clean = String(fp ?? '').trim()
        if (clean && checkText.includes(clean)) {
          return `[lcl-guard] 授权禁区拦截：禁止访问 ${clean}`
        }
      }
    }
    const forbiddenTargets = [
      ...(Array.isArray(meta?.forbiddenTargets) ? meta.forbiddenTargets : []),
      ...(Array.isArray(config.forbiddenTargets) ? config.forbiddenTargets : []),
    ]
    if (forbiddenTargets.length) {
      const targetBlob = (shellCmd || (name === 'web_fetch' ? String(args.url ?? '') : '')).toLowerCase()
      if (targetBlob) {
        for (const ft of forbiddenTargets) {
          const clean = String(ft ?? '').trim().toLowerCase()
          if (clean && targetBlob.includes(clean)) {
            return `[lcl-guard] 授权边界拦截：禁止访问非目标地址 ${ft}`
          }
        }
      }
    }

    // 4b. Declarative ScopeRule[] gate (single source of truth shared with lcl_write & world.ts)
    const scopeRules = [
      ...(Array.isArray(meta?.scopeRules) ? meta.scopeRules : []),
      ...(Array.isArray(config.scopeRules) ? config.scopeRules : []),
    ]
    if (scopeRules.length > 0) {
      const isWebFetch = name === 'web_fetch'
      const isSharedExec = name === 'lcl_shell' && String(args.action ?? '').trim().toLowerCase() === 'exec'
      const isSharedOpen = name === 'lcl_shell' && String(args.action ?? '').trim().toLowerCase() === 'open'
      const targetBlob = isWebFetch ? String(args.url ?? '') : shellCmd
      const isNetworkOrExec =
        isWebFetch
        || isSharedOpen
        || isSharedExec
        || (name === 'lcl_eval' && EVAL_NETWORK_OR_EXEC_RE.test(targetBlob))
        || (Boolean(shellCmd) && looksLikeActiveProbe(shellCmd))
      if (targetBlob && isNetworkOrExec) {
        const execContext = isSharedExec
          ? 'via:shell'
          : commandUsesExplicitProxy(targetBlob)
            ? 'via:proxy'
            : 'root'
        const effectiveEpoch = meta?.envEpoch ?? 1
        for (const tok of extractCommandTargets(targetBlob)) {
          const dec = evaluateScope({
            key: tok,
            context: execContext,
            rules: scopeRules,
            envEpoch: effectiveEpoch,
          })
          if (dec.decision === 'deny') {
            return `[lcl-scope] 边界规则拦截：禁止在视点 ${execContext} 访问 "${tok}"${dec.reason ? `（${dec.reason}）` : ''}。请调 lcl_read(uri="lcl://scope") 核查合法边界。`
          }
          if (dec.decision === 'require_context') {
            return `[lcl-scope] 视点隔离拦截："${tok}" 命中 require_context 规则${dec.reason ? `（${dec.reason}）` : '（需经由派生跳板/代理通道访问，禁止宿主机直连）'}。请调 lcl_read(uri="lcl://graph") 查看可用通道。`
          }
        }
      }
    }

    // 5. Block idle sleep loops + two-tier shell timeout (default 90s when omitted, explicit up to commandTimeoutSec)
    if (shellCmd && PURE_SLEEP_RE.test(shellCmd)) {
      return '[lcl-guard] 禁止使用 sleep 空转占轮；等待子代理请使用 wait_agent。'
    }
    clampShellTimeout(name, args, config.defaultCommandTimeoutSec ?? 90, config.commandTimeoutSec)

    // 6. Sapper-style Commander discipline: orchestrate only, never probe directly
    //    depth=0 允许纯本地 lcl_eval 解析/计算，仅当 code 含网络/外部执行才拦截。
    const isEvalProbe = name === 'lcl_eval' && EVAL_NETWORK_OR_EXEC_RE.test(String(args.code ?? ''))
    if (
      depth === 0
      && (isActiveSharedShellCall(name, args) || isEvalProbe || (name !== 'lcl_eval' && shellCmd && looksLikeActiveProbe(shellCmd)))
    ) {
      const permit = overrides.consume(sid)
      if (!permit) {
        return isActiveSharedShellCall(name, args)
          ? '[lcl-guard] 指挥官铁律：只调度，不亲打！请派干员通过 lcl_shell 操作共享 Shell（指挥官可直接调用 list/read/close 查看或清理）；确需亲测时先调 lcl_write(kind="override", text="原因") 临时放行一次。'
          : '[lcl-guard] 指挥官铁律：只调度，不亲打！请用 subagent / subagent_fork 派干员执行探测或利用；确需主线程亲测时先调 lcl_write(kind="override", text="原因") 临时放行一次。'
      }
    }

    // 7. Block ordinary workers from spawning nested ralph loops
    if (depth > 0 && name === 'ralph') {
      return '[lcl-guard] 仅指挥官允许调用 ralph；执行干员请直接聚焦完成分派任务。'
    }

    return undefined
  }
}
