/**
 * src/runtime/shell-pool.ts — 战役级共享持久终端池（底层由原生 `tmux` 驱动，彻底移除手写 Python PTY 桥接）。
 *
 * 设计哲学（开箱即用、回归成熟开源社区标准）：
 *   1. 优先采用原生 `tmux`：真实 VT 终端仿真、`capture-pane -p` 天然输出零 ANSI 乱码的干净文本、
 *      `remain-on-exit on` 保证短命进程退出码与尾屏绝不丢失；
 *   2. 看板与工具回显同步暴露原生 `tmuxSession` 名：干员既可用 `lcl_shell`，
 *      也可在 `bash` 里用最熟的 `tmux capture-pane -pt <session>` / `tmux send-keys` 无缝接管同一会话；
 *   3. 生命周期绑定到战役根目录（storeRoot），仅在主动 `close` 或战役硬刹车（`triggerHardStop`）时统一销毁；
 *   4. 无 `tmux` 的极简/Windows 宿主自动退化为标准管道子进程，零外部强依赖。
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SharedShellView } from '../memory/types.js'
import { canonicalRoot } from './registry.js'

const MAX_ALIVE_PER_CAMPAIGN = 12
const MAX_SCROLLBACK_CHARS = 256 * 1024
const DEFAULT_OPEN_WAIT_MS = 1200
const DEFAULT_OPEN_IDLE_MS = 350
const DEFAULT_EXEC_WAIT_MS = 8000
const MAX_WAIT_MS = 600_000
const DEFAULT_IDLE_MS = 800
const MIN_IDLE_MS = 150
const MAX_IDLE_MS = 10_000
const TMUX_POLL_MS = 50

let cachedTmuxAvailable: boolean | null = null

export function hasTmux(): boolean {
  if (process.env.LCL_SHELL_BACKEND === 'pipe') return false
  if (cachedTmuxAvailable !== null) return cachedTmuxAvailable
  if (process.platform === 'win32') {
    cachedTmuxAvailable = false
    return false
  }
  try {
    const res = spawnSync('tmux', ['-V'], { stdio: 'ignore', timeout: 2000 })
    cachedTmuxAvailable = res.status === 0
  } catch {
    cachedTmuxAvailable = false
  }
  return cachedTmuxAvailable
}

function sanitizeTerminalText(raw: string): string {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
}

function sanitizeShellId(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
}

function makeTmuxSessionName(storeRoot: string, id: string): string {
  const hash = createHash('sha1').update(storeRoot).digest('hex').slice(0, 6)
  const cleanId = sanitizeShellId(id).replace(/[^a-z0-9_-]/g, '-') || 'sh'
  return `lcl-${hash}-${cleanId}`
}

function clampMs(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? Math.floor(val) : fallback
  return Math.max(min, Math.min(max, n))
}

function killPidOrGroup(pid: number | undefined, sig: NodeJS.Signals): void {
  if (!pid || pid <= 0) return
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, sig)
      return
    } catch {
      // fallback to direct pid
    }
  }
  try {
    process.kill(pid, sig)
  } catch {
    // ignore already exited
  }
}

function runTmux(args: string[], timeoutMs = 4000): { ok: boolean; stdout: string; stderr: string; status: number | null } {
  const res = spawnSync('tmux', args, { encoding: 'utf8', timeout: timeoutMs })
  return {
    ok: res.status === 0,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : '',
    status: res.status,
  }
}

function captureTmuxPane(session: string, historyLines = 500): string {
  const res = runTmux(['capture-pane', '-p', '-J', '-S', `-${historyLines}`, '-t', session])
  if (!res.ok) return ''
  return res.stdout.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n+$/, '')
}

function queryTmuxPaneState(session: string): { exists: boolean; alive: boolean; pid?: number; exitCode: number | null } {
  const res = runTmux(['list-panes', '-t', session, '-F', '#{pane_pid} #{pane_dead} #{pane_dead_status}'])
  if (!res.ok || !res.stdout.trim()) {
    return { exists: false, alive: false, exitCode: null }
  }
  const first = res.stdout.trim().split('\n')[0]!.trim().split(/\s+/)
  const pid = Number.parseInt(first[0] ?? '', 10)
  const dead = first[1] === '1'
  const deadStatus = Number.parseInt(first[2] ?? '', 10)
  return {
    exists: true,
    alive: !dead,
    ...(Number.isFinite(pid) ? { pid } : {}),
    exitCode: dead && Number.isFinite(deadStatus) ? deadStatus : null,
  }
}

function computeScreenDelta(before: string, after: string): string {
  if (!before) return after
  if (after === before) return ''
  if (after.startsWith(before)) {
    return after.slice(before.length).replace(/^\n+/, '')
  }
  const beforeLines = before.split('\n')
  const afterLines = after.split('\n')
  let prefix = 0
  const minLen = Math.min(beforeLines.length, afterLines.length)
  while (prefix < minLen && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1
  }
  if (prefix > 0) {
    return afterLines.slice(prefix).join('\n').replace(/^\n+/, '')
  }
  // Scrollback shifted: align tail of beforeLines with a prefix of afterLines
  const maxAnchor = Math.min(beforeLines.length, afterLines.length)
  for (let overlap = maxAnchor; overlap >= 1; overlap -= 1) {
    let matched = true
    for (let k = 0; k < overlap; k += 1) {
      if (beforeLines[beforeLines.length - overlap + k] !== afterLines[k]) {
        matched = false
        break
      }
    }
    if (matched) {
      return afterLines.slice(overlap).join('\n').replace(/^\n+/, '')
    }
  }
  return after
}

export type SharedShellSignal = 'ctrl-c' | 'ctrl-d' | 'ctrl-z' | 'SIGTERM' | 'SIGKILL'

interface ShellRecord {
  id: string
  storeRoot: string
  backend: 'tmux' | 'pipe'
  tmuxSession?: string
  node?: string
  command?: string
  summary?: string
  createdBy: string
  startedAt: number
  lastUsedAt: number
  status: 'alive' | 'exited'
  pid?: number
  exitCode: number | null
  child?: ChildProcess
  buffer: string
  totalChars: number
  outputSeq: number
  listeners: Set<() => void>
  execQueue: Promise<unknown>
}

const LIVE_POOLS = new Set<WeakRef<LclShellPool>>()
let exitHookRegistered = false

function ensureGlobalExitHook(): void {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.once('exit', () => {
    for (const ref of LIVE_POOLS) {
      ref.deref()?.disposeAll()
    }
    LIVE_POOLS.clear()
  })
}

export class LclShellPool {
  private readonly campaigns = new Map<string, Map<string, ShellRecord>>()
  private readonly selfRef: WeakRef<LclShellPool>

  constructor() {
    this.selfRef = new WeakRef(this)
    LIVE_POOLS.add(this.selfRef)
    ensureGlobalExitHook()
  }

  private campaignMap(storeRoot: string): Map<string, ShellRecord> {
    const key = canonicalRoot(storeRoot) ?? storeRoot
    let map = this.campaigns.get(key)
    if (!map) {
      map = new Map<string, ShellRecord>()
      this.campaigns.set(key, map)
    }
    return map
  }

  private refreshTmuxState(rec: ShellRecord): void {
    if (rec.backend !== 'tmux' || !rec.tmuxSession) return
    const st = queryTmuxPaneState(rec.tmuxSession)
    if (st.pid) rec.pid = st.pid
    rec.status = st.alive ? 'alive' : 'exited'
    if (!st.alive && st.exitCode !== null) rec.exitCode = st.exitCode
    if (st.exists) {
      const cap = captureTmuxPane(rec.tmuxSession)
      if (cap) rec.buffer = cap
    }
  }

  private findShell(storeRoot: string, id: string): ShellRecord {
    const cleanId = String(id ?? '').trim()
    if (!cleanId) throw new Error('必须提供共享 Shell 的 id（先调 action="list" 查看）')
    const map = this.campaignMap(storeRoot)
    const hit =
      map.get(cleanId)
      ?? [...map.values()].find(
        (s) => s.id.toLowerCase() === cleanId.toLowerCase() || s.tmuxSession?.toLowerCase() === cleanId.toLowerCase(),
      )
    if (!hit) {
      const avail = [...map.values()].map((s) => `${s.id}(${s.status})`).join(', ')
      throw new Error(`未找到共享 Shell "${cleanId}"（当前可用: ${avail || '无'}）`)
    }
    if (hit.backend === 'tmux') this.refreshTmuxState(hit)
    return hit
  }

  private allocateId(map: Map<string, ShellRecord>, requested?: string): string {
    const base = requested ? sanitizeShellId(requested) : ''
    if (base) {
      const existing = map.get(base)
      if (!existing || existing.status === 'exited') return base
      for (let i = 2; i <= 99; i += 1) {
        const candidate = `${base.slice(0, 24)}-${i}`
        const hit = map.get(candidate)
        if (!hit || hit.status === 'exited') return candidate
      }
    }
    for (let i = 1; i <= 999; i += 1) {
      const candidate = `sh-${i}`
      const hit = map.get(candidate)
      if (!hit || hit.status === 'exited') return candidate
    }
    return `sh-${Date.now().toString(36)}`
  }

  private toView(rec: ShellRecord): SharedShellView {
    const lines = rec.buffer.split('\n').map((l) => l.trim()).filter(Boolean)
    const lastLine = lines.at(-1)?.slice(-120)
    const pid = rec.pid ?? rec.child?.pid
    return {
      id: rec.id,
      ...(rec.tmuxSession ? { tmuxSession: rec.tmuxSession } : {}),
      ...(rec.node ? { node: rec.node } : {}),
      status: rec.status,
      ...(pid ? { pid } : {}),
      ...(rec.command ? { command: rec.command } : {}),
      ...(rec.summary ? { summary: rec.summary } : {}),
      createdBy: rec.createdBy,
      startedAt: rec.startedAt,
      lastUsedAt: rec.lastUsedAt,
      ...(lastLine ? { lastLine } : {}),
      ...(rec.status === 'exited' ? { exitCode: rec.exitCode } : {}),
    }
  }

  private appendOutput(rec: ShellRecord, chunk: Buffer | string): void {
    const clean = sanitizeTerminalText(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
    if (!clean) return
    rec.totalChars += clean.length
    rec.buffer += clean
    if (rec.buffer.length > MAX_SCROLLBACK_CHARS) {
      rec.buffer = rec.buffer.slice(rec.buffer.length - MAX_SCROLLBACK_CHARS)
    }
    for (const notify of rec.listeners) notify()
  }

  private sliceFrom(rec: ShellRecord, startOffset: number): string {
    const delta = rec.totalChars - startOffset
    if (delta <= 0) return ''
    return rec.buffer.slice(Math.max(0, rec.buffer.length - delta))
  }

  private archiveAndCapOutput(rec: ShellRecord, output: string, maxChars = 7_200): string {
    if (output.length <= maxChars) return output
    try {
      const rawDir = path.join(rec.storeRoot, 'raw')
      mkdirSync(rawDir, { recursive: true })
      rec.outputSeq += 1
      const rawFile = `shell-${rec.id}-${rec.outputSeq}.txt`
      writeFileSync(path.join(rawDir, rawFile), `${output}\n`, 'utf8')
      const lineCount = output.split(/\r?\n/).length
      const head = output.slice(0, 3000)
      const tail = output.slice(-3000)
      return `[输出共 ${output.length} 字符/${lineCount} 行，全文已归档 raw:${rawFile}（.lcl/raw/${rawFile}，可用原生 read/grep 或 lcl_read(uri="lcl://raw/${rawFile}?pattern=...") 检索）]\n${head}\n... [中间省略 ${output.length - 6000} 字符] ...\n${tail}`
    } catch {
      return `${output.slice(0, maxChars)}\n... [truncated]`
    }
  }

  private async waitForTmuxSettle(
    rec: ShellRecord,
    beforeScreen: string,
    waitMs: number,
    idleMs: number,
  ): Promise<{ output: string; timedOut: boolean }> {
    const session = rec.tmuxSession!
    const begin = Date.now()
    let lastScreen = beforeScreen
    let lastChangedAt = begin
    let sawChange = false

    for (;;) {
      const now = Date.now()
      const st = queryTmuxPaneState(session)
      if (st.pid) rec.pid = st.pid
      rec.status = st.alive ? 'alive' : 'exited'
      if (!st.alive && st.exitCode !== null) rec.exitCode = st.exitCode

      const curScreen = st.exists ? captureTmuxPane(session) : rec.buffer
      if (curScreen) rec.buffer = curScreen

      if (curScreen !== lastScreen) {
        lastScreen = curScreen
        lastChangedAt = now
        sawChange = true
      }

      if (!st.alive) {
        return { output: computeScreenDelta(beforeScreen, lastScreen), timedOut: false }
      }
      if (sawChange && now - lastChangedAt >= idleMs) {
        return { output: computeScreenDelta(beforeScreen, lastScreen), timedOut: false }
      }
      if (now - begin >= waitMs) {
        return { output: computeScreenDelta(beforeScreen, lastScreen), timedOut: true }
      }
      await new Promise((resolve) => setTimeout(resolve, TMUX_POLL_MS))
    }
  }

  private async waitForPipeSettle(
    rec: ShellRecord,
    startOffset: number,
    waitMs: number,
    idleMs: number,
  ): Promise<{ output: string; timedOut: boolean }> {
    const begin = Date.now()
    let lastDataAt = begin
    let sawData = rec.totalChars > startOffset

    if (rec.status === 'exited') {
      return { output: this.sliceFrom(rec, startOffset), timedOut: false }
    }

    await new Promise<void>((resolve) => {
      let done = false
      let hardTimer: NodeJS.Timeout | undefined
      let idleTimer: NodeJS.Timeout | undefined

      const finish = () => {
        if (done) return
        done = true
        if (hardTimer) clearTimeout(hardTimer)
        if (idleTimer) clearTimeout(idleTimer)
        rec.listeners.delete(onActivity)
        resolve()
      }

      const armIdle = () => {
        if (idleTimer) clearTimeout(idleTimer)
        if (!sawData && rec.status === 'alive') return
        idleTimer = setTimeout(() => {
          if (Date.now() - lastDataAt >= idleMs - 15 || rec.status === 'exited') {
            finish()
          } else {
            armIdle()
          }
        }, idleMs)
        idleTimer.unref?.()
      }

      const onActivity = () => {
        if (rec.totalChars > startOffset) {
          sawData = true
          lastDataAt = Date.now()
        }
        if (rec.status === 'exited') {
          setTimeout(finish, 30).unref?.()
          return
        }
        armIdle()
      }

      rec.listeners.add(onActivity)
      hardTimer = setTimeout(finish, waitMs)
      hardTimer.unref?.()
      if (sawData) armIdle()
    })

    const output = this.sliceFrom(rec, startOffset)
    const timedOut = rec.status === 'alive' && Date.now() - begin >= waitMs - 20
    return { output, timedOut }
  }

  async open(
    storeRoot: string,
    opts: {
      name?: string
      node?: string
      command?: string
      cwd?: string
      summary?: string
      worker?: string
      waitMs?: number
      idleMs?: number
    } = {},
  ): Promise<{ view: SharedShellView; output: string }> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const map = this.campaignMap(canonical)
    for (const rec of map.values()) {
      if (rec.backend === 'tmux') this.refreshTmuxState(rec)
    }
    const aliveCount = [...map.values()].filter((s) => s.status === 'alive').length
    if (aliveCount >= MAX_ALIVE_PER_CAMPAIGN) {
      throw new Error(`当前战役存活共享 Shell 已达上限 (${MAX_ALIVE_PER_CAMPAIGN})，请先 list 并 close 不再需要的会话。`)
    }

    const id = this.allocateId(map, opts.name)
    const command = typeof opts.command === 'string' && opts.command.trim() ? opts.command.trim() : undefined
    const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : process.cwd()
    const tmpDir = path.join(canonical, 'tmp')
    try {
      mkdirSync(tmpDir, { recursive: true })
    } catch {
      // ignore
    }

    const waitMs = clampMs(opts.waitMs, DEFAULT_OPEN_WAIT_MS, 100, MAX_WAIT_MS)
    const idleMs = clampMs(opts.idleMs, DEFAULT_OPEN_IDLE_MS, MIN_IDLE_MS, MAX_IDLE_MS)

    // Path A: Native tmux backend (clean VT rendering + zero ANSI noise + native bash takeover)
    if (hasTmux()) {
      const tmuxSession = makeTmuxSessionName(canonical, id)
      // Clean up any stale session with the exact same name
      runTmux(['kill-session', '-t', tmuxSession])

      const envPrefix = [
        'env',
        '-u', 'BENCHMARK_TOKEN',
        '-u', 'BENCHMARK_BASE_URL',
        'PS1=lcl> ',
        'TERM=xterm-256color',
        `TMPDIR=${tmpDir}`,
      ]
      const shellCmd = command
        ? [...envPrefix, '/bin/bash', '--noprofile', '--norc', '-c', command]
        : [...envPrefix, '/bin/bash', '--noprofile', '--norc', '-i']

      const created = runTmux([
        'new-session', '-d',
        '-s', tmuxSession,
        '-x', '160', '-y', '40',
        '-c', cwd,
        '--', ...shellCmd,
        ';', 'set-option', '-t', tmuxSession, 'remain-on-exit', 'on',
        ';', 'set-option', '-t', tmuxSession, 'history-limit', '5000',
      ])

      if (created.ok) {
        const now = Date.now()
        const rec: ShellRecord = {
          id,
          storeRoot: canonical,
          backend: 'tmux',
          tmuxSession,
          ...(opts.node?.trim() ? { node: opts.node.trim() } : {}),
          ...(command ? { command } : {}),
          ...(opts.summary?.trim() ? { summary: opts.summary.trim() } : {}),
          createdBy: opts.worker?.trim() || 'worker',
          startedAt: now,
          lastUsedAt: now,
          status: 'alive',
          exitCode: null,
          buffer: '',
          totalChars: 0,
          outputSeq: 0,
          listeners: new Set(),
          execQueue: Promise.resolve(),
        }
        map.set(id, rec)
        const { output } = await this.waitForTmuxSettle(rec, '', waitMs, idleMs)
        return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output) }
      }
    }

    // Path B: Minimal pipe fallback when tmux is unavailable (e.g. bare Windows / minimal host)
    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      PS1: 'lcl> ',
      TERM: 'xterm-256color',
      TMPDIR: tmpDir,
    }
    delete childEnv.BENCHMARK_TOKEN
    delete childEnv.BENCHMARK_BASE_URL

    const spawnCmd = process.platform === 'win32' ? 'cmd.exe' : '/bin/bash'
    const spawnArgs = process.platform === 'win32'
      ? (command ? ['/c', command] : [])
      : (command ? ['--noprofile', '--norc', '-c', command] : ['--noprofile', '--norc', '-s'])

    const child = spawn(spawnCmd, spawnArgs, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      env: childEnv as NodeJS.ProcessEnv,
    })

    const now = Date.now()
    const rec: ShellRecord = {
      id,
      storeRoot: canonical,
      backend: 'pipe',
      ...(opts.node?.trim() ? { node: opts.node.trim() } : {}),
      ...(command ? { command } : {}),
      ...(opts.summary?.trim() ? { summary: opts.summary.trim() } : {}),
      createdBy: opts.worker?.trim() || 'worker',
      startedAt: now,
      lastUsedAt: now,
      status: 'alive',
      ...(child.pid ? { pid: child.pid } : {}),
      exitCode: null,
      child,
      buffer: '',
      totalChars: 0,
      outputSeq: 0,
      listeners: new Set(),
      execQueue: Promise.resolve(),
    }
    map.set(id, rec)

    child.stdout?.on('data', (chunk: Buffer) => this.appendOutput(rec, chunk))
    child.stderr?.on('data', (chunk: Buffer) => this.appendOutput(rec, chunk))
    child.on('exit', (code) => {
      rec.status = 'exited'
      rec.exitCode = code
      for (const notify of rec.listeners) notify()
    })
    child.on('error', (err) => {
      this.appendOutput(rec, `\n[shell error] ${err.message}\n`)
      rec.status = 'exited'
      rec.exitCode = 1
      for (const notify of rec.listeners) notify()
    })

    const { output } = await this.waitForPipeSettle(rec, 0, waitMs, idleMs)
    return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output) }
  }

  async exec(
    storeRoot: string,
    id: string,
    opts: { input: string; newline?: boolean; waitMs?: number; idleMs?: number; worker?: string },
  ): Promise<{ view: SharedShellView; output: string; timedOut: boolean }> {
    const rec = this.findShell(storeRoot, id)
    const run = async (): Promise<{ view: SharedShellView; output: string; timedOut: boolean }> => {
      const waitMs = clampMs(opts.waitMs, DEFAULT_EXEC_WAIT_MS, 100, MAX_WAIT_MS)
      const idleMs = clampMs(opts.idleMs, DEFAULT_IDLE_MS, MIN_IDLE_MS, MAX_IDLE_MS)
      const rawInput = String(opts.input ?? '')
      rec.lastUsedAt = Date.now()

      if (rec.backend === 'tmux' && rec.tmuxSession) {
        this.refreshTmuxState(rec)
        if (rec.status !== 'alive') {
          throw new Error(`共享 Shell "${rec.id}" 已退出 (exitCode=${rec.exitCode ?? '?'})，无法继续写入。`)
        }
        const beforeScreen = captureTmuxPane(rec.tmuxSession)
        const normalized = rawInput.replace(/\r\n/g, '\n').replace(/\n$/, '')
        const lines = normalized.split('\n')
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]!
          if (line.length > 0) {
            runTmux(['send-keys', '-t', rec.tmuxSession, '-l', '--', line])
          }
          const isLast = i === lines.length - 1
          if (!isLast || opts.newline !== false) {
            runTmux(['send-keys', '-t', rec.tmuxSession, 'Enter'])
          }
        }
        const { output, timedOut } = await this.waitForTmuxSettle(rec, beforeScreen, waitMs, idleMs)
        rec.lastUsedAt = Date.now()
        return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output), timedOut }
      }

      if (rec.status !== 'alive' || !rec.child?.stdin || rec.child.stdin.destroyed) {
        throw new Error(`共享 Shell "${rec.id}" 已退出 (exitCode=${rec.exitCode ?? '?'})，无法继续写入。`)
      }
      const startOffset = rec.totalChars
      const payload = opts.newline === false ? rawInput : `${rawInput.replace(/\r?\n$/, '')}\n`
      await new Promise<void>((resolve, reject) => {
        rec.child!.stdin!.write(payload, 'utf8', (err) => (err ? reject(err) : resolve()))
      })
      const { output, timedOut } = await this.waitForPipeSettle(rec, startOffset, waitMs, idleMs)
      rec.lastUsedAt = Date.now()
      return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output), timedOut }
    }

    const next = rec.execQueue.then(run, run)
    rec.execQueue = next.catch(() => undefined)
    return await next
  }

  read(storeRoot: string, id: string, opts: { tailLines?: number } = {}): { view: SharedShellView; output: string } {
    const rec = this.findShell(storeRoot, id)
    const limit = clampMs(opts.tailLines, 80, 1, 300)
    if (rec.backend === 'tmux' && rec.tmuxSession) {
      const cap = captureTmuxPane(rec.tmuxSession, Math.max(limit * 2, 500))
      if (cap) rec.buffer = cap
    }
    const lines = rec.buffer.split('\n')
    const output = this.archiveAndCapOutput(rec, lines.slice(-limit).join('\n'))
    return { view: this.toView(rec), output }
  }

  async signal(
    storeRoot: string,
    id: string,
    sig: SharedShellSignal,
  ): Promise<{ view: SharedShellView; output: string }> {
    const rec = this.findShell(storeRoot, id)
    if (rec.status !== 'alive') {
      return { view: this.toView(rec), output: '' }
    }
    rec.lastUsedAt = Date.now()

    if (rec.backend === 'tmux' && rec.tmuxSession) {
      const beforeScreen = captureTmuxPane(rec.tmuxSession)
      if (sig === 'SIGTERM' || sig === 'SIGKILL') {
        killPidOrGroup(rec.pid, sig)
        const { output } = await this.waitForTmuxSettle(rec, beforeScreen, 400, 150)
        return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output) }
      }
      const key = sig === 'ctrl-c' ? 'C-c' : sig === 'ctrl-d' ? 'C-d' : 'C-z'
      runTmux(['send-keys', '-t', rec.tmuxSession, key])
      const { output } = await this.waitForTmuxSettle(rec, beforeScreen, 600, 200)
      return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output) }
    }

    const startOffset = rec.totalChars
    if (sig === 'SIGTERM' || sig === 'SIGKILL') {
      killPidOrGroup(rec.child?.pid, sig)
      await this.waitForPipeSettle(rec, startOffset, 400, 150)
      return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, this.sliceFrom(rec, startOffset)) }
    }
    const ctrlByte = sig === 'ctrl-c' ? '\x03' : sig === 'ctrl-d' ? '\x04' : '\x1a'
    if (rec.child?.stdin && !rec.child.stdin.destroyed) {
      rec.child.stdin.write(ctrlByte, 'utf8')
    }
    const { output } = await this.waitForPipeSettle(rec, startOffset, 600, 200)
    return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output) }
  }

  async close(storeRoot: string, id: string): Promise<boolean> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const map = this.campaignMap(canonical)
    const rec = this.findShell(canonical, id)

    if (rec.backend === 'tmux' && rec.tmuxSession) {
      runTmux(['kill-session', '-t', rec.tmuxSession])
      rec.status = 'exited'
      map.delete(rec.id)
      return true
    }

    if (rec.status === 'alive' && rec.child) {
      try {
        rec.child.stdin?.end()
      } catch {
        // ignore
      }
      killPidOrGroup(rec.child.pid, 'SIGTERM')
      await new Promise<void>((resolve) => {
        if (rec.status === 'exited' || !rec.child) {
          resolve()
          return
        }
        const t = setTimeout(() => {
          if (rec.status === 'alive') killPidOrGroup(rec.child?.pid, 'SIGKILL')
          resolve()
        }, 250)
        t.unref?.()
        rec.child.once('exit', () => {
          clearTimeout(t)
          resolve()
        })
      })
    }
    map.delete(rec.id)
    return true
  }

  list(storeRoot?: string | null): SharedShellView[] {
    const canonical = storeRoot ? canonicalRoot(storeRoot) ?? storeRoot : null
    const out: ShellRecord[] = []
    for (const [root, map] of this.campaigns) {
      if (canonical && root !== canonical) continue
      for (const rec of map.values()) {
        if (rec.backend === 'tmux') this.refreshTmuxState(rec)
        out.push(rec)
      }
    }
    return out
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'alive' ? -1 : 1
        return b.lastUsedAt - a.lastUsedAt
      })
      .map((rec) => this.toView(rec))
  }

  async closeCampaign(storeRoot: string): Promise<number> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const map = this.campaigns.get(canonical)
    if (!map) return 0
    const ids = [...map.keys()]
    for (const id of ids) {
      await this.close(canonical, id).catch(() => {})
    }
    this.campaigns.delete(canonical)
    return ids.length
  }

  disposeAll(): void {
    LIVE_POOLS.delete(this.selfRef)
    for (const map of this.campaigns.values()) {
      for (const rec of map.values()) {
        if (rec.backend === 'tmux' && rec.tmuxSession) {
          runTmux(['kill-session', '-t', rec.tmuxSession])
          rec.status = 'exited'
        } else if (rec.status === 'alive' && rec.child) {
          try {
            rec.child.stdin?.end()
          } catch {
            // ignore
          }
          killPidOrGroup(rec.child.pid, 'SIGKILL')
          rec.status = 'exited'
        }
      }
      map.clear()
    }
    this.campaigns.clear()
  }
}
