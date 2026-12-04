/**
 * src/memory/fs-atomic.ts — 跨平台原子写（对齐 Windows EACCES/EBUSY/EPERM 退避）与无死锁文件锁。
 */
import { promises as fs, existsSync, unlinkSync } from 'node:fs'
import path from 'node:path'

const WINDOWS_TRANSIENT_RENAME_ERRORS = new Set(['EACCES', 'EBUSY', 'EPERM'])
const WINDOWS_RETRY_INITIAL_MS = 20
const WINDOWS_RETRY_MAX_MS = 200
const WINDOWS_RETRY_LIMIT = 8

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export async function renameWithRetry(
  src: string,
  dst: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  let delay = WINDOWS_RETRY_INITIAL_MS
  for (let retries = 0; ; retries += 1) {
    try {
      await fs.rename(src, dst)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      const transient = platform === 'win32' && typeof code === 'string' && WINDOWS_TRANSIENT_RENAME_ERRORS.has(code)
      if (!transient || retries >= WINDOWS_RETRY_LIMIT) throw err
    }
    await sleep(delay)
    delay = Math.min(delay * 2, WINDOWS_RETRY_MAX_MS)
  }
}

export async function atomicWriteText(file: string, text: string): Promise<void> {
  const dir = path.dirname(file)
  await fs.mkdir(dir, { recursive: true })
  const tmp = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  let handle: fs.FileHandle | null = null
  try {
    handle = await fs.open(tmp, 'wx', 0o600)
    await handle.writeFile(text, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    await renameWithRetry(tmp, file)
  } catch (err) {
    await handle?.close().catch(() => {})
    await fs.unlink(tmp).catch(() => {})
    throw err
  }
}

export async function atomicWriteJson(file: string, value: unknown): Promise<void> {
  await atomicWriteText(file, `${JSON.stringify(value, null, 2)}\n`)
}

/** 轻量跨进程文件锁：独占创建 .lock + 陈旧锁自动回收，绝不忙等自旋。 */
export class FileLock {
  private readonly lockFile: string

  constructor(dir: string) {
    this.lockFile = path.join(dir, '.lock')
  }

  async run<T>(fn: () => Promise<T>, { timeoutMs = 8_000, staleMs = 15_000 } = {}): Promise<T> {
    await fs.mkdir(path.dirname(this.lockFile), { recursive: true })
    const start = Date.now()
    let delay = 12
    for (;;) {
      try {
        const fh = await fs.open(this.lockFile, 'wx', 0o600)
        try {
          await fh.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')
        } finally {
          await fh.close().catch(() => {})
        }
        break
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code
        if (code !== 'EEXIST') throw err
        // Check stale lock
        try {
          const st = await fs.stat(this.lockFile)
          if (Date.now() - st.mtimeMs > staleMs) {
            await fs.unlink(this.lockFile).catch(() => {})
            continue
          }
        } catch {
          continue
        }
        if (Date.now() - start >= timeoutMs) {
          throw new Error(`LCL 文件锁获取超时 (${this.lockFile})`)
        }
        await sleep(delay)
        delay = Math.min(delay * 2, 120)
      }
    }

    try {
      return await fn()
    } finally {
      try {
        if (existsSync(this.lockFile)) unlinkSync(this.lockFile)
      } catch {
        // ignore unlock errors
      }
    }
  }
}
