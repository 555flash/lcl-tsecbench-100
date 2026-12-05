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
import { LclStore } from '../memory/store.js'
import { reconcileWithVerdicts } from '../memory/synapse.js'
import type { LclConfig } from '../memory/types.js'
import { delegationDepthOf } from './dsh-adapter.js'
import type { LclLifecycleEngine } from './lifecycle.js'
import { isLclAgent, type LclSessionRegistry } from './registry.js'

const SHELL_TOOLS = new Set(['bash', 'pwsh', 'powershell', 'cmd'])
const EXEC_TOOLS = new Set([
  'bash', 'pwsh', 'powershell', 'cmd',
  'terminal_send', 'terminal_open',
  'web_fetch', 'web_search',
  'write', 'edit',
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

function commandText(name: string, args: Record<string, unknown>): string {
  if (SHELL_TOOLS.has(name)) return String(args.command ?? args.cmd ?? '')
  if (name === 'terminal_send') return String(args.text ?? '')
  if (name === 'terminal_open') return String(args.command ?? '')
  return ''
}

function clampShellTimeout(name: string, args: Record<string, unknown>, maxSec: number): void {
  if (!SHELL_TOOLS.has(name) || !args || typeof args !== 'object' || Object.isFrozen(args)) return
  const maxMs = maxSec * 1000
  try {
    if (typeof args.timeout === 'number') {
      // DSH bash uses milliseconds if >= 1000, seconds if smaller
      const isMs = args.timeout >= 1000
      const limit = isMs ? maxMs : maxSec
      if (args.timeout > limit || args.timeout <= 0) args.timeout = limit
    } else if (typeof args.timeoutMs === 'number') {
      if (args.timeoutMs > maxMs || args.timeoutMs <= 0) args.timeoutMs = maxMs
    } else if (args.timeout === undefined && args.timeoutMs === undefined) {
      args.timeout = maxMs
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
        if (DISPATCH_TOOLS.has(name) || name === 'team_task_create' || (depth > 0 && EXEC_TOOLS.has(name))) {
          return `[lcl-blocked] 战役已被封锁：${rawMeta?.blockedReason ?? '目标在当前环境不可达'}。禁止继续派单/执行；请向人类报告卡点与已排除路径。`
        }
        return undefined
      }
      if (DISPATCH_TOOLS.has(name) || name === 'team_task_create') {
        return '[lcl-hardstop] 战役目标已达成并硬刹车收口，禁止继续派单；请直接汇报最终结果（如需新阶段请调 lcl_write kind="reopen"）。'
      }
      if (depth > 0 && EXEC_TOOLS.has(name)) {
        return '[lcl-hardstop] 战役目标已达成并硬刹车收口，请立即停止执行。'
      }
    }

    // 2. Worker CONCLUDING read-only lock (zero wasted work on timebox/stall!)
    if (depth > 0 && sid && lifecycle.isWorkerConcluding(sid)) {
      if (EXEC_TOOLS.has(name) || DISPATCH_TOOLS.has(name)) {
        return '[lcl-concluding] 时间盒已到，执行类工具已切换为只读收口态！请立刻调用 lcl_write 把你已测路径、精确响应证据、死路（deadend）或下一步线索落盘后结束本轮。'
      }
    }

    // 3. Unattended Autonomous Goal Mode: never pause to ask human!
    if (depth === 0 && ASK_USER_TOOLS.has(name) && meta && meta.status === 'active' && meta.autonomous) {
      return '[lcl-autonomous] 当前处于无人值守自主目标模式，目标未达成前禁止向人工提问或暂停等待！请直接自主决策并派单推进。'
    }

    // 4. Forbidden paths hard boundary
    const shellCmd = commandText(name, args)
    const forbidden = meta?.forbiddenPaths
    if (Array.isArray(forbidden) && forbidden.length) {
      const checkText = shellCmd || (FILE_READ_TOOLS.has(name) ? String(args.path ?? args.Path ?? args.file_path ?? args.directory ?? '') : '')
      for (const fp of forbidden) {
        const clean = String(fp ?? '').trim()
        if (clean && checkText.includes(clean)) {
          return `[lcl-guard] 授权禁区拦截：禁止访问 ${clean}`
        }
      }
    }

    // 5. Block idle sleep loops + physically clamp shell timeout <= 90s
    if (shellCmd && PURE_SLEEP_RE.test(shellCmd)) {
      return '[lcl-guard] 禁止使用 sleep 空转占轮；等待子代理请使用 wait_agent。'
    }
    clampShellTimeout(name, args, config.commandTimeoutSec)

    // 6. Sapper-style Commander discipline: orchestrate only, never probe directly
    if (depth === 0 && shellCmd && looksLikeActiveProbe(shellCmd)) {
      const permit = overrides.consume(sid)
      if (!permit) {
        return '[lcl-guard] 指挥官铁律：只调度，不亲打！请用 subagent / subagent_fork 派干员执行探测或利用；确需主线程亲测时先调 lcl_write(kind="override", text="原因") 临时放行一次。'
      }
    }

    // 7. Block ordinary workers from spawning nested ralph loops
    if (depth > 0 && name === 'ralph') {
      return '[lcl-guard] 仅指挥官允许调用 ralph；执行干员请直接聚焦完成分派任务。'
    }

    return undefined
  }
}
