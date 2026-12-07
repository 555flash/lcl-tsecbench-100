/**
 * src/runtime/shell-pool.ts — 战役级共享持久 PTY Shell 池（彻底消除干员退出导致会话销毁）。
 *
 * 生命周期绑定到战役根目录（storeRoot），而非单个子代理会话：
 *   - 任意干员 open 的交互式 Shell / SSH / 反弹监听 / 代理隧道，在干员退出或换人后继续存活；
 *   - 其它干员可直接通过 shell_id exec/read/signal 无缝接管同一上下文；
 *   - 仅当主动 close 或战役进入 completed/blocked 硬刹车（triggerHardStop）时统一销毁。
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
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

const PTY_HELPER_PY = `
import errno, fcntl, os, pty, select, signal, struct, sys, termios, time

argv = sys.argv[1:]
if not argv:
    sys.exit(2)

pid, master_fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.environ["COLUMNS"] = "160"
    os.environ["LINES"] = "40"
    try:
        os.execvp(argv[0], argv)
    except Exception as exc:
        sys.stderr.write(f"exec failed: {exc}\\n")
        os._exit(127)

try:
    fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 160, 0, 0))
except Exception:
    pass

stopping = False

def terminate_child():
    try:
        os.killpg(pid, signal.SIGTERM)
    except Exception:
        try:
            os.kill(pid, signal.SIGTERM)
        except Exception:
            pass
    deadline = time.monotonic() + 0.3
    while time.monotonic() < deadline:
        try:
            wpid, _ = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                return
        except ChildProcessError:
            return
        time.sleep(0.03)
    try:
        os.killpg(pid, signal.SIGKILL)
    except Exception:
        try:
            os.kill(pid, signal.SIGKILL)
        except Exception:
            pass

def on_signal(signum, frame):
    global stopping
    stopping = True
    terminate_child()
    try:
        os.close(master_fd)
    except Exception:
        pass
    os._exit(0)

signal.signal(signal.SIGTERM, on_signal)
signal.signal(signal.SIGHUP, on_signal)

stdin_fd = sys.stdin.fileno()
stdout_fd = sys.stdout.fileno()
stdin_open = True
exit_code = 0

while not stopping:
    rlist = [master_fd]
    if stdin_open:
        rlist.append(stdin_fd)
    try:
        ready, _, _ = select.select(rlist, [], [], 0.05)
    except InterruptedError:
        continue
    except Exception:
        break

    if master_fd in ready:
        try:
            data = os.read(master_fd, 8192)
        except OSError as exc:
            if exc.errno == errno.EIO:
                data = b""
            else:
                break
        if not data:
            break
        try:
            os.write(stdout_fd, data)
        except Exception:
            break

    if stdin_open and stdin_fd in ready:
        try:
            chunk = os.read(stdin_fd, 4096)
        except OSError:
            chunk = b""
        if not chunk:
            stdin_open = False
            terminate_child()
            break
        off = 0
        while off < len(chunk):
            try:
                written = os.write(master_fd, chunk[off:])
                off += max(1, written)
            except OSError:
                break

    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            exit_code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else ((status >> 8) & 0xff)
            while True:
                try:
                    rr, _, _ = select.select([master_fd], [], [], 0.02)
                    if not rr:
                        break
                    tail = os.read(master_fd, 8192)
                    if not tail:
                        break
                    os.write(stdout_fd, tail)
                except Exception:
                    break
            break
    except ChildProcessError:
        break

try:
    os.close(master_fd)
except Exception:
    pass
sys.exit(exit_code)
`

let cachedPythonPty: boolean | null = null

function hasPythonPty(): boolean {
  if (cachedPythonPty !== null) return cachedPythonPty
  if (process.platform === 'win32') {
    cachedPythonPty = false
    return false
  }
  try {
    const res = spawnSync('python3', ['-c', 'import pty'], { stdio: 'ignore', timeout: 3000 })
    cachedPythonPty = res.status === 0
  } catch {
    cachedPythonPty = false
  }
  return cachedPythonPty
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

function clampMs(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? Math.floor(val) : fallback
  return Math.max(min, Math.min(max, n))
}

function killChildProcessGroup(child: ChildProcess, sig: NodeJS.Signals): void {
  const pid = child.pid
  if (pid && process.platform !== 'win32') {
    try {
      process.kill(-pid, sig)
      return
    } catch {
      // fallback to direct child signal
    }
  }
  try {
    child.kill(sig)
  } catch {
    // ignore already exited child
  }
}

export type SharedShellSignal = 'ctrl-c' | 'ctrl-d' | 'ctrl-z' | 'SIGTERM' | 'SIGKILL'

interface ShellRecord {
  id: string
  storeRoot: string
  node?: string
  command?: string
  summary?: string
  createdBy: string
  startedAt: number
  lastUsedAt: number
  status: 'alive' | 'exited'
  exitCode: number | null
  child: ChildProcess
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

  private findShell(storeRoot: string, id: string): ShellRecord {
    const cleanId = String(id ?? '').trim()
    if (!cleanId) throw new Error('必须提供共享 Shell 的 id（先调 action="list" 查看）')
    const map = this.campaignMap(storeRoot)
    const hit = map.get(cleanId) ?? [...map.values()].find((s) => s.id.toLowerCase() === cleanId.toLowerCase())
    if (!hit) {
      const avail = [...map.values()].map((s) => `${s.id}(${s.status})`).join(', ')
      throw new Error(`未找到共享 Shell "${cleanId}"（当前可用: ${avail || '无'}）`)
    }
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
    return {
      id: rec.id,
      ...(rec.node ? { node: rec.node } : {}),
      status: rec.status,
      ...(rec.child.pid ? { pid: rec.child.pid } : {}),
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
      return `[输出共 ${output.length} 字符/${lineCount} 行，全文已归档 raw:${rawFile}，可用 lcl_read(uri="lcl://raw/${rawFile}?pattern=...") 检索]\n${head}\n... [中间省略 ${output.length - 6000} 字符] ...\n${tail}`
    } catch {
      return `${output.slice(0, maxChars)}\n... [truncated]`
    }
  }

  private async waitForSettle(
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
    const aliveCount = [...map.values()].filter((s) => s.status === 'alive').length
    if (aliveCount >= MAX_ALIVE_PER_CAMPAIGN) {
      throw new Error(`当前战役存活共享 Shell 已达上限 (${MAX_ALIVE_PER_CAMPAIGN})，请先 list 并 close 不再需要的会话。`)
    }

    const id = this.allocateId(map, opts.name)
    const command = typeof opts.command === 'string' && opts.command.trim() ? opts.command.trim() : undefined
    const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : process.cwd()

    const usePty = hasPythonPty()
    const targetArgv = command
      ? ['/bin/bash', '--noprofile', '--norc', '-lc', command]
      : ['/bin/bash', '--noprofile', '--norc', usePty ? '-i' : '-s']

    const spawnCmd = usePty ? 'python3' : process.platform === 'win32' ? 'cmd.exe' : targetArgv[0]!
    const spawnArgs = usePty
      ? ['-u', '-c', PTY_HELPER_PY, ...targetArgv]
      : process.platform === 'win32'
        ? (command ? ['/c', command] : [])
        : targetArgv.slice(1)

    const tmpDir = path.join(canonical, 'tmp')
    try {
      mkdirSync(tmpDir, { recursive: true })
    } catch {
      // ignore
    }
    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      PS1: 'lcl> ',
      TERM: 'xterm-256color',
      TMPDIR: tmpDir,
    }
    delete childEnv.BENCHMARK_TOKEN
    delete childEnv.BENCHMARK_BASE_URL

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
      ...(opts.node?.trim() ? { node: opts.node.trim() } : {}),
      ...(command ? { command } : {}),
      ...(opts.summary?.trim() ? { summary: opts.summary.trim() } : {}),
      createdBy: opts.worker?.trim() || 'worker',
      startedAt: now,
      lastUsedAt: now,
      status: 'alive',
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

    const waitMs = clampMs(opts.waitMs, DEFAULT_OPEN_WAIT_MS, 100, MAX_WAIT_MS)
    const idleMs = clampMs(opts.idleMs, DEFAULT_OPEN_IDLE_MS, MIN_IDLE_MS, MAX_IDLE_MS)
    const { output } = await this.waitForSettle(rec, 0, waitMs, idleMs)
    return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output) }
  }

  async exec(
    storeRoot: string,
    id: string,
    opts: { input: string; newline?: boolean; waitMs?: number; idleMs?: number; worker?: string },
  ): Promise<{ view: SharedShellView; output: string; timedOut: boolean }> {
    const rec = this.findShell(storeRoot, id)
    const run = async (): Promise<{ view: SharedShellView; output: string; timedOut: boolean }> => {
      if (rec.status !== 'alive' || !rec.child.stdin || rec.child.stdin.destroyed) {
        throw new Error(`共享 Shell "${rec.id}" 已退出 (exitCode=${rec.exitCode ?? '?'})，无法继续写入。`)
      }
      const startOffset = rec.totalChars
      const rawInput = String(opts.input ?? '')
      const payload = opts.newline === false ? rawInput : `${rawInput.replace(/\r?\n$/, '')}\n`
      rec.lastUsedAt = Date.now()

      await new Promise<void>((resolve, reject) => {
        rec.child.stdin!.write(payload, 'utf8', (err) => (err ? reject(err) : resolve()))
      })

      const waitMs = clampMs(opts.waitMs, DEFAULT_EXEC_WAIT_MS, 100, MAX_WAIT_MS)
      const idleMs = clampMs(opts.idleMs, DEFAULT_IDLE_MS, MIN_IDLE_MS, MAX_IDLE_MS)
      const { output, timedOut } = await this.waitForSettle(rec, startOffset, waitMs, idleMs)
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
    const startOffset = rec.totalChars
    rec.lastUsedAt = Date.now()
    if (sig === 'SIGTERM' || sig === 'SIGKILL') {
      killChildProcessGroup(rec.child, sig)
      await this.waitForSettle(rec, startOffset, 400, 150)
      return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, this.sliceFrom(rec, startOffset)) }
    }
    const ctrlByte = sig === 'ctrl-c' ? '\x03' : sig === 'ctrl-d' ? '\x04' : '\x1a'
    if (rec.child.stdin && !rec.child.stdin.destroyed) {
      rec.child.stdin.write(ctrlByte, 'utf8')
    }
    const { output } = await this.waitForSettle(rec, startOffset, 600, 200)
    return { view: this.toView(rec), output: this.archiveAndCapOutput(rec, output) }
  }

  async close(storeRoot: string, id: string): Promise<boolean> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const map = this.campaignMap(canonical)
    const rec = this.findShell(canonical, id)
    if (rec.status === 'alive') {
      try {
        rec.child.stdin?.end()
      } catch {
        // ignore
      }
      killChildProcessGroup(rec.child, 'SIGTERM')
      await new Promise<void>((resolve) => {
        if (rec.status === 'exited') {
          resolve()
          return
        }
        const t = setTimeout(() => {
          if (rec.status === 'alive') killChildProcessGroup(rec.child, 'SIGKILL')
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
      for (const rec of map.values()) out.push(rec)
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
        if (rec.status === 'alive') {
          try {
            rec.child.stdin?.end()
          } catch {
            // ignore
          }
          killChildProcessGroup(rec.child, 'SIGKILL')
          rec.status = 'exited'
        }
      }
      map.clear()
    }
    this.campaigns.clear()
  }
}
