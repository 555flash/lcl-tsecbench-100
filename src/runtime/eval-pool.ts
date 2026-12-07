/**
 * src/runtime/eval-pool.ts — 战役级持久化 Python 3 REPL 池（无报价/无转义引号摩擦 + 跨步保持状态）。
 *
 * 设计哲学：
 *   - 绑定到战役根目录（storeRoot），跨步骤、跨干员保留内存变量、HTTP Session、算法中间态；
 *   - 原生 JSON 协议免除 bash 转义与大段脚本落盘开销；
 *   - 自动隔离 BENCHMARK_TOKEN/BENCHMARK_BASE_URL 与每题独立 TMPDIR；
 *   - 超限输出（>7.2KB）自动无损归档到 .lcl/raw/ 并返回句柄与头尾摘要，避免触发下游裁剪或撑爆上下文。
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { canonicalRoot } from './registry.js'

const MAX_ALIVE_PER_CAMPAIGN = 8
const DEFAULT_EVAL_TIMEOUT_MS = 30_000
const MAX_EVAL_TIMEOUT_MS = 300_000
const MAX_INLINE_OUTPUT_CHARS = 7_200

const PY_REPL_WORKER = `
import ast, contextlib, io, json, os, sys, traceback

_proto_fd = os.dup(1)
_orig_stdout = os.fdopen(_proto_fd, "w", encoding="utf-8", buffering=1)
try:
    os.dup2(2, 1)
except OSError:
    pass
_orig_stderr = sys.stderr
_globals = {"__name__": "__main__"}

def _emit(obj):
    _orig_stdout.write(json.dumps(obj, ensure_ascii=False, default=repr) + "\\n")
    _orig_stdout.flush()

for _line in sys.stdin:
    _line = _line.strip()
    if not _line:
        continue
    try:
        req = json.loads(_line)
    except Exception as exc:
        _emit({"id": None, "ok": False, "stdout": "", "stderr": "", "error": f"bad json request: {exc}"})
        continue
    req_id = req.get("id")
    if req.get("reset"):
        _globals = {"__name__": "__main__"}
    code = str(req.get("code") or "")
    out_buf = io.StringIO()
    err_buf = io.StringIO()
    result_repr = None
    ok = True
    err_text = None
    try:
        tree = ast.parse(code, "<lcl_eval>", "exec")
        with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
            if tree.body and isinstance(tree.body[-1], ast.Expr):
                last_expr = ast.Expression(tree.body.pop().value)
                ast.fix_missing_locations(tree)
                ast.fix_missing_locations(last_expr)
                if tree.body:
                    exec(compile(tree, "<lcl_eval>", "exec"), _globals, _globals)
                val = eval(compile(last_expr, "<lcl_eval>", "eval"), _globals, _globals)
                if val is not None:
                    _globals["_"] = val
                    result_repr = repr(val)
            else:
                exec(compile(tree, "<lcl_eval>", "exec"), _globals, _globals)
    except BaseException:
        ok = False
        err_text = traceback.format_exc()
    _emit({
        "id": req_id,
        "ok": ok,
        "stdout": out_buf.getvalue(),
        "stderr": err_buf.getvalue(),
        **({"result": result_repr} if result_repr is not None else {}),
        **({"error": err_text} if err_text is not None else {}),
    })
`

interface EvalSessionRecord {
  id: string
  storeRoot: string
  cwd: string
  child: ChildProcess | null
  alive: boolean
  callSeq: number
  lastUsedAt: number
  execQueue: Promise<unknown>
  stdoutBuf: string
  pendingResolve: ((resp: any) => void) | null
  pendingReject: ((err: Error) => void) | null
  pendingId: string | null
}

export interface EvalExecutionResult {
  ok: boolean
  session: string
  stdout: string
  stderr: string
  result?: string
  error?: string
  timedOut?: boolean
  rawFile?: string
}

const LIVE_EVAL_POOLS = new Set<WeakRef<LclEvalPool>>()
let exitHookRegistered = false

function ensureGlobalExitHook(): void {
  if (exitHookRegistered) return
  exitHookRegistered = true
  process.once('exit', () => {
    for (const ref of LIVE_EVAL_POOLS) {
      ref.deref()?.disposeAll()
    }
    LIVE_EVAL_POOLS.clear()
  })
}

function sanitizeSessionId(raw?: string): string {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  return clean || 'default'
}

function killGroup(child: ChildProcess | null, sig: NodeJS.Signals): void {
  if (!child) return
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, sig)
      return
    } catch {
      // fallback
    }
  }
  try {
    child.kill(sig)
  } catch {
    // ignore
  }
}

export class LclEvalPool {
  private readonly campaigns = new Map<string, Map<string, EvalSessionRecord>>()
  private readonly selfRef: WeakRef<LclEvalPool>

  constructor() {
    this.selfRef = new WeakRef(this)
    LIVE_EVAL_POOLS.add(this.selfRef)
    ensureGlobalExitHook()
  }

  private campaignMap(storeRoot: string): Map<string, EvalSessionRecord> {
    const key = canonicalRoot(storeRoot) ?? storeRoot
    let map = this.campaigns.get(key)
    if (!map) {
      map = new Map<string, EvalSessionRecord>()
      this.campaigns.set(key, map)
    }
    return map
  }

  private spawnWorker(rec: EvalSessionRecord): void {
    const tmpDir = path.join(rec.storeRoot, 'tmp')
    try {
      mkdirSync(tmpDir, { recursive: true })
    } catch {
      // ignore
    }
    const childEnv: Record<string, string | undefined> = { ...process.env }
    delete childEnv.BENCHMARK_TOKEN
    delete childEnv.BENCHMARK_BASE_URL
    childEnv.TMPDIR = tmpDir
    childEnv.PYTHONUNBUFFERED = '1'

    const cwd = rec.cwd && existsSync(rec.cwd) ? rec.cwd : process.cwd()
    const child = spawn('python3', ['-u', '-c', PY_REPL_WORKER], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      env: childEnv as NodeJS.ProcessEnv,
    })

    rec.child = child
    rec.alive = true
    rec.stdoutBuf = ''

    child.stdout?.on('data', (chunk: Buffer) => {
      rec.stdoutBuf += chunk.toString('utf8')
      let nl = rec.stdoutBuf.indexOf('\n')
      while (nl >= 0) {
        const line = rec.stdoutBuf.slice(0, nl).trim()
        rec.stdoutBuf = rec.stdoutBuf.slice(nl + 1)
        if (line && rec.pendingResolve) {
          try {
            const parsed = JSON.parse(line)
            if (parsed?.id === rec.pendingId) {
              const resolve = rec.pendingResolve
              rec.pendingResolve = null
              rec.pendingReject = null
              rec.pendingId = null
              resolve(parsed)
            }
          } catch {
            // ignore non-protocol noise line
          }
        }
        nl = rec.stdoutBuf.indexOf('\n')
      }
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      if (!rec.alive && rec.pendingReject) {
        const reject = rec.pendingReject
        rec.pendingResolve = null
        rec.pendingReject = null
        rec.pendingId = null
        reject(new Error(chunk.toString('utf8').trim() || 'python eval stderr'))
      }
    })

    const handleExit = (reason: string) => {
      rec.alive = false
      rec.child = null
      if (rec.pendingReject) {
        const reject = rec.pendingReject
        rec.pendingResolve = null
        rec.pendingReject = null
        rec.pendingId = null
        reject(new Error(reason))
      }
    }

    child.on('exit', (code, sig) => handleExit(`python REPL exited (code=${code ?? 'null'}, sig=${sig ?? 'none'})`))
    child.on('error', (err) => handleExit(`python REPL spawn error: ${err.message}`))
  }

  private archiveOverflow(rec: EvalSessionRecord, fullText: string): { text: string; rawFile?: string } {
    if (fullText.length <= MAX_INLINE_OUTPUT_CHARS) return { text: fullText }
    try {
      const rawDir = path.join(rec.storeRoot, 'raw')
      mkdirSync(rawDir, { recursive: true })
      const rawFile = `eval-${rec.id}-${rec.callSeq}.txt`
      writeFileSync(path.join(rawDir, rawFile), `${fullText}\n`, 'utf8')
      const lineCount = fullText.split(/\r?\n/).length
      const head = fullText.slice(0, 3000)
      const tail = fullText.slice(-3000)
      return {
        rawFile,
        text: `[输出共 ${fullText.length} 字符/${lineCount} 行，全文已归档 raw:${rawFile}，可用 lcl_read(uri="lcl://raw/${rawFile}?pattern=...") 检索]\n${head}\n... [中间省略 ${fullText.length - 6000} 字符] ...\n${tail}`,
      }
    } catch {
      return { text: `${fullText.slice(0, 6800)}\n... [truncated]` }
    }
  }

  async eval(
    storeRoot: string,
    opts: { code: string; session?: string; reset?: boolean; timeoutMs?: number; cwd?: string },
  ): Promise<EvalExecutionResult> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const map = this.campaignMap(canonical)
    const id = sanitizeSessionId(opts.session)

    let rec = map.get(id)
    if (!rec) {
      const aliveCount = [...map.values()].filter((r) => r.alive).length
      if (aliveCount >= MAX_ALIVE_PER_CAMPAIGN) {
        throw new Error(`当前战役存活 Python REPL 已达上限 (${MAX_ALIVE_PER_CAMPAIGN})，请复用已有 session 或先 close。`)
      }
      rec = {
        id,
        storeRoot: canonical,
        cwd: opts.cwd && existsSync(opts.cwd) ? opts.cwd : process.cwd(),
        child: null,
        alive: false,
        callSeq: 0,
        lastUsedAt: Date.now(),
        execQueue: Promise.resolve(),
        stdoutBuf: '',
        pendingResolve: null,
        pendingReject: null,
        pendingId: null,
      }
      map.set(id, rec)
    }

    const run = async (): Promise<EvalExecutionResult> => {
      if (opts.cwd && existsSync(opts.cwd)) rec!.cwd = opts.cwd
      if (!rec!.alive || !rec!.child || !rec!.child.stdin || rec!.child.stdin.destroyed) {
        this.spawnWorker(rec!)
      }

      rec!.callSeq += 1
      rec!.lastUsedAt = Date.now()
      const reqId = `ev-${rec!.callSeq}-${Date.now().toString(36)}`
      const timeoutMs = Math.max(200, Math.min(MAX_EVAL_TIMEOUT_MS, Math.floor(opts.timeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS)))

      try {
        const resp = await new Promise<any>((resolve, reject) => {
          const timer = setTimeout(() => {
            rec!.pendingResolve = null
            rec!.pendingReject = null
            rec!.pendingId = null
            const victim = rec!.child
            rec!.alive = false
            rec!.child = null
            killGroup(victim, 'SIGKILL')
            reject(Object.assign(new Error(`lcl_eval timed out after ${timeoutMs}ms`), { timedOut: true }))
          }, timeoutMs)
          timer.unref?.()

          rec!.pendingId = reqId
          rec!.pendingResolve = (val) => {
            clearTimeout(timer)
            resolve(val)
          }
          rec!.pendingReject = (err) => {
            clearTimeout(timer)
            reject(err)
          }

          const payload = `${JSON.stringify({ id: reqId, code: String(opts.code ?? ''), reset: Boolean(opts.reset) })}\n`
          rec!.child!.stdin!.write(payload, 'utf8', (err) => {
            if (err) {
              clearTimeout(timer)
              rec!.pendingResolve = null
              rec!.pendingReject = null
              rec!.pendingId = null
              reject(err)
            }
          })
        })

        rec!.lastUsedAt = Date.now()
        const stdout = String(resp?.stdout ?? '')
        const stderr = String(resp?.stderr ?? '')
        const result = typeof resp?.result === 'string' ? resp.result : undefined
        const error = typeof resp?.error === 'string' ? resp.error : undefined
        const combined = [stdout, result ? `=> ${result}` : '', stderr ? `[stderr]\n${stderr}` : '', error ? `[error]\n${error}` : '']
          .filter(Boolean)
          .join('\n')
        if (combined.length > MAX_INLINE_OUTPUT_CHARS) {
          const archived = this.archiveOverflow(rec!, combined)
          return {
            ok: Boolean(resp?.ok),
            session: id,
            stdout: archived.text,
            stderr: '',
            ...(archived.rawFile ? { rawFile: archived.rawFile } : {}),
            ...(error ? { error } : {}),
          }
        }
        return {
          ok: Boolean(resp?.ok),
          session: id,
          stdout,
          stderr,
          ...(result !== undefined ? { result } : {}),
          ...(error !== undefined ? { error } : {}),
        }
      } catch (err: any) {
        return {
          ok: false,
          session: id,
          stdout: '',
          stderr: '',
          error: String(err?.message ?? err),
          ...(err?.timedOut ? { timedOut: true } : {}),
        }
      }
    }

    const next = rec.execQueue.then(run, run)
    rec.execQueue = next.catch(() => undefined)
    return await next
  }

  list(storeRoot?: string | null): Array<{ id: string; alive: boolean; callSeq: number; lastUsedAt: number }> {
    const canonical = storeRoot ? canonicalRoot(storeRoot) ?? storeRoot : null
    const out: Array<{ id: string; alive: boolean; callSeq: number; lastUsedAt: number }> = []
    for (const [root, map] of this.campaigns) {
      if (canonical && root !== canonical) continue
      for (const rec of map.values()) {
        out.push({ id: rec.id, alive: rec.alive, callSeq: rec.callSeq, lastUsedAt: rec.lastUsedAt })
      }
    }
    return out
  }

  async close(storeRoot: string, id: string): Promise<boolean> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const map = this.campaignMap(canonical)
    const rec = map.get(sanitizeSessionId(id))
    if (!rec) return false
    const victim = rec.child
    rec.alive = false
    rec.child = null
    if (victim) {
      try {
        victim.stdin?.end()
      } catch {}
      killGroup(victim, 'SIGTERM')
      setTimeout(() => killGroup(victim, 'SIGKILL'), 200).unref?.()
    }
    map.delete(rec.id)
    return true
  }

  async closeCampaign(storeRoot: string): Promise<number> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const map = this.campaigns.get(canonical)
    if (!map) return 0
    const ids = [...map.keys()]
    for (const id of ids) {
      await this.close(canonical, id)
    }
    this.campaigns.delete(canonical)
    return ids.length
  }

  disposeAll(): void {
    LIVE_EVAL_POOLS.delete(this.selfRef)
    for (const map of this.campaigns.values()) {
      for (const rec of map.values()) {
        const victim = rec.child
        rec.alive = false
        rec.child = null
        killGroup(victim, 'SIGKILL')
      }
      map.clear()
    }
    this.campaigns.clear()
  }
}
