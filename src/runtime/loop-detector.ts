/**
 * src/runtime/loop-detector.ts — 行为级重复循环检测器（支持 1-周期连击、2-周期乒乓震荡与 3 段骨架保留）。
 *
 * 设计哲学：
 *   - write / edit / apply_patch / lcl_write 视为推进状态变化，自动清零连击；
 *   - 剥离长 Bearer/Cookie/JWT/Hex，并保留首·中·尾三段骨架，消除中间分支或末尾参数差异误撞骨架；
 *   - 同骨架 4 次或 A↔B 往返 3 对（6 次）先发软纠偏并升档，8/10 次分级上报指挥官裁决（绝不擅自杀停）。
 */
const OBSERVED_EXEC_TOOLS = new Set([
  'bash',
  'pwsh',
  'powershell',
  'cmd',
  'terminal_send',
  'terminal_open',
  'web_fetch',
  'web_search',
  'lcl_shell',
  'lcl_eval',
])

const STATE_CHANGE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'lcl_write'])

export interface LoopObservation {
  level: 'none' | 'warn' | 'alert'
  pattern?: string
  streak: number
}

interface WorkerLoopState {
  lastPattern: string
  streak: number
  warnedPattern?: string
  alertedStreak?: number
  recent: string[]
  warnedCycleKey?: string
  lastCycleAlertCount?: number
}

function parseToolArgs(rawArgs: unknown): Record<string, unknown> {
  if (typeof rawArgs === 'string') {
    try {
      const obj = JSON.parse(rawArgs)
      if (obj && typeof obj === 'object') return obj as Record<string, unknown>
    } catch {
      return { raw: rawArgs }
    }
  } else if (rawArgs && typeof rawArgs === 'object') {
    return rawArgs as Record<string, unknown>
  }
  return {}
}

export function normalizeToolAction(toolName: string, rawArgs: unknown): string {
  const name = String(toolName ?? '').trim().toLowerCase()
  const parsed = parseToolArgs(rawArgs)

  const rawText = String(
    parsed.command
      ?? parsed.cmd
      ?? parsed.code
      ?? parsed.input
      ?? parsed.text
      ?? parsed.url
      ?? parsed.query
      ?? parsed.raw
      ?? '',
  ).trim()

  const normalized = rawText
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 <tok>')
    .replace(/\b(Cookie|Authorization|X-Api-Key)\s*:\s*[^"'\n]{24,}/gi, '$1: <tok>')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/g, '<jwt>')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '<hex>')
    .replace(/\b\d{10,13}\b/g, '<ts>')
    .replace(/\/tmp\/[A-Za-z0-9_.-]+/g, '/tmp/<f>')
    .replace(/([?&=])[A-Za-z0-9_-]*\d{1,6}\b/g, '$1<n>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()

  const mid = Math.max(0, Math.floor(normalized.length / 2) - 20)
  const skeleton = normalized.length > 160
    ? `${normalized.slice(0, 60)}…${normalized.slice(mid, mid + 40)}…${normalized.slice(-60)}`
    : normalized

  return `${name}:${skeleton}`
}

function twoCycleLength(recent: string[]): number {
  if (recent.length < 4) return 0
  const a = recent.at(-2)!
  const b = recent.at(-1)!
  if (a === b) return 0
  let count = 2
  for (let idx = recent.length - 3; idx >= 0; idx -= 1) {
    const expected = (recent.length - 1 - idx) % 2 === 0 ? b : a
    if (recent[idx] === expected) count += 1
    else break
  }
  return count
}

export class WorkerLoopDetector {
  private readonly states = new Map<string, WorkerLoopState>()

  observe(sessionId: string, toolName: string, rawArgs: unknown): LoopObservation {
    const name = String(toolName ?? '').trim().toLowerCase()
    if (STATE_CHANGE_TOOLS.has(name)) {
      this.states.delete(sessionId)
      return { level: 'none', streak: 0 }
    }
    if (!OBSERVED_EXEC_TOOLS.has(name)) return { level: 'none', streak: 0 }
    if (name === 'lcl_shell') {
      const parsed = parseToolArgs(rawArgs)
      if (String(parsed.action ?? '').trim().toLowerCase() !== 'exec') {
        return { level: 'none', streak: 0 }
      }
    }

    const pattern = normalizeToolAction(name, rawArgs)
    const cur = this.states.get(sessionId)
    if (!cur) {
      this.states.set(sessionId, { lastPattern: pattern, streak: 1, recent: [pattern] })
      return { level: 'none', pattern, streak: 1 }
    }

    cur.recent.push(pattern)
    if (cur.recent.length > 12) cur.recent.shift()

    if (cur.lastPattern !== pattern) {
      cur.lastPattern = pattern
      cur.streak = 1
      const osc = twoCycleLength(cur.recent)
      if (osc >= 6) {
        const cycleKey = [cur.recent.at(-2)!, cur.recent.at(-1)!].sort().join('||')
        if (osc >= 10 && (cur.lastCycleAlertCount === undefined || osc - cur.lastCycleAlertCount >= 6)) {
          cur.lastCycleAlertCount = osc
          return { level: 'alert', pattern: `${pattern} (往返震荡)`, streak: osc }
        }
        if (cur.warnedCycleKey !== cycleKey) {
          cur.warnedCycleKey = cycleKey
          return { level: 'warn', pattern: `${pattern} (往返震荡)`, streak: osc }
        }
      }
      return { level: 'none', pattern, streak: 1 }
    }

    cur.streak += 1
    if (cur.streak >= 8 && (cur.alertedStreak === undefined || cur.streak - cur.alertedStreak >= 8)) {
      cur.alertedStreak = cur.streak
      return { level: 'alert', pattern, streak: cur.streak }
    }
    if (cur.streak >= 4 && cur.warnedPattern !== pattern) {
      cur.warnedPattern = pattern
      return { level: 'warn', pattern, streak: cur.streak }
    }
    return { level: 'none', pattern, streak: cur.streak }
  }

  reset(sessionId: string | undefined): void {
    if (!sessionId) return
    this.states.delete(sessionId)
  }

  clear(sessionId: string | undefined): void {
    if (!sessionId) return
    this.states.delete(sessionId)
  }
}
