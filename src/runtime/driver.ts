/**
 * src/runtime/driver.ts — 战役级单飞异步驱动器（DSH 官方惯用法的落地）。
 *
 * 为什么需要它：
 *   DSH 的 `Session.append()` 在派发 `session/event` 期间会置位
 *   `entry.appending = true`，任何在监听器里同步触发的写日志调用
 *   （`agent.steer` / `agent.inject` / `model.select` / 收口 abort）都会立刻抛
 *   `session append cannot reenter while another append is being published`。
 *   v1.3 用零散的 `setTimeout(..., 0)` 绕过它，代价是：多个事件连续到达时
 *   可能并发重入、时序不可控、dispose 时无法取消。
 *
 * 本驱动器提供四件事（对齐 `@deepseek-ai/dsh-goal-round-driver` 的做法）：
 *   1. **check 阶段边界**：任务在本次事件循环的所有微任务之后才开始执行，
 *      因此无论宿主是同步派发还是跨 `await` 持有发布窗口，都天然不重入；
 *   2. **按键单飞 + 串行队列**：同一 key（通常是一个 worker/战役）的任务
 *      严格串行，天然消除竞态；
 *   3. **`dedupeKey` 合并**：同 key 同语义的重复任务只保留一份，
 *      高频事件不会把队列撑爆；
 *   4. **自适应重入栅栏**：`setImmediate` 边界已经覆盖了绝大多数宿主，但为了
 *      防御未知内核，任务仍会识别重入错误并以宏任务栅栏有限次重试。
 *      **这是唯一一处允许触碰宏任务的代码**，lifecycle 里不再出现任何裸
 *      `setTimeout(..., 0)`。
 *
 * 所有任务都在 `withoutInitiatorCompat` 内运行，避免后台工作被错误归因到
 * 某个实时 agent 的发起方作用域上。
 */
import { withoutInitiatorCompat } from './dsh-adapter.js'

export interface LclDriverTask {
  /** 同 key 下语义相同的任务只保留一份（先到者胜）。 */
  dedupeKey?: string | undefined
  run: () => Promise<void> | void
}

/** DSH 内核在同步发布栈内拒绝重入时抛出的错误特征。 */
const REENTRY_RE = /cannot reenter|reenter while another append|append cannot reenter/i

export function isReentrancyRejection(error: unknown): boolean {
  if (!error) return false
  const message = error instanceof Error ? error.message : String((error as any)?.message ?? error)
  return REENTRY_RE.test(message)
}

export interface LclDriverOptions {
  /** 单个任务因重入被拒后的最大重试次数（默认 3）。 */
  maxReentryRetries?: number
}

/** `setImmediate` / `setTimeout` 返回的可取消句柄。 */
type DriverHandle = ReturnType<typeof setTimeout> | ReturnType<typeof setImmediate>

export class LclAgentDriver {
  private readonly queues = new Map<string, LclDriverTask[]>()
  private readonly active = new Map<string, Promise<void>>()
  private readonly scheduled = new Map<string, DriverHandle>()
  private readonly maxReentryRetries: number
  private disposed = false
  /** 观测：因重入被拒并成功重试的次数（诊断与测试用）。 */
  private reentryRetries = 0

  constructor(private readonly ctx: any, options: LclDriverOptions = {}) {
    this.maxReentryRetries = Math.max(0, options.maxReentryRetries ?? 3)
  }

  /**
   * 排队一个任务。返回 true 表示任务被接纳，false 表示被合并或驱动器已销毁。
   */
  enqueue(key: string, run: () => Promise<void> | void, opts: { dedupeKey?: string } = {}): boolean {
    if (this.disposed || !key) return false
    let queue = this.queues.get(key)
    if (!queue) {
      queue = []
      this.queues.set(key, queue)
    }
    if (opts.dedupeKey !== undefined && queue.some((task) => task.dedupeKey === opts.dedupeKey)) {
      return false
    }
    queue.push({ dedupeKey: opts.dedupeKey, run })
    this.requestPump(key)
    return true
  }

  /** 当前排队的任务数（可观测性与测试用）。 */
  pendingCount(key?: string): number {
    if (key !== undefined) return this.queues.get(key)?.length ?? 0
    let total = 0
    for (const queue of this.queues.values()) total += queue.length
    return total
  }

  /** 因重入被拒并成功重试的次数（可观测性与测试用）。 */
  reentryRetryCount(): number {
    return this.reentryRetries
  }

  /** 等待指定 key（或全部）的任务彻底排空。 */
  async flush(key?: string): Promise<void> {
    for (let guard = 0; guard < 10_000; guard += 1) {
      const keys = key !== undefined
        ? [key]
        : [...new Set([...this.queues.keys(), ...this.active.keys(), ...this.scheduled.keys()])]
      const activePromises = keys
        .map((k) => this.active.get(k))
        .filter((p): p is Promise<void> => p !== undefined)
      if (activePromises.length > 0) {
        await Promise.allSettled(activePromises)
        continue
      }
      const pending = keys.some(
        (k) => this.scheduled.has(k) || (this.queues.get(k)?.length ?? 0) > 0,
      )
      if (!pending) return
      await macrotaskFence()
    }
  }

  /** 停止接纳新任务并丢弃排队中的任务（在跑的任务自然结算）。 */
  dispose(): void {
    this.disposed = true
    for (const handle of this.scheduled.values()) clearScheduled(handle)
    this.scheduled.clear()
    this.queues.clear()
  }

  /**
   * 安排一次泵送；已排程或正在跑则不重复排程。
   *
   * 用 `setImmediate`（check 阶段）而不是 `queueMicrotask`：
   * 微任务会在宿主「同步派发 + 跨 `await` 持有发布窗口」时仍落在窗口内
   * （测试替身与严格内核都是这样），而 check 阶段严格晚于本次事件循环
   * 所有微任务，发布窗口必然已释放。
   */
  private requestPump(key: string): void {
    if (this.disposed || this.active.has(key) || this.scheduled.has(key)) return
    const fire = (): void => {
      this.scheduled.delete(key)
      this.pump(key)
    }
    this.scheduled.set(key, scheduleCheck(fire))
  }

  private pump(key: string): void {
    if (this.disposed || this.active.has(key)) return
    const queue = this.queues.get(key)
    if (!queue || queue.length === 0) {
      this.queues.delete(key)
      return
    }
    const run = async (): Promise<void> => {
      while (!this.disposed) {
        const next = this.queues.get(key)?.shift()
        if (!next) break
        let retries = 0
        for (;;) {
          try {
            await next.run()
            break
          } catch (error) {
            if (!isReentrancyRejection(error) || retries >= this.maxReentryRetries) break
            retries += 1
            this.reentryRetries += 1
            // 宿主把发布窗口跨 await 持有：退到宏任务边界再试一次。
            await macrotaskFence()
            if (this.disposed) break
          }
        }
      }
    }
    let promise: Promise<void>
    try {
      promise = Promise.resolve(withoutInitiatorCompat(this.ctx, run))
    } catch {
      // 发起方作用域已关闭：退化为直接执行。
      promise = run()
    }
    this.active.set(key, promise)
    void promise.finally(() => {
      this.active.delete(key)
      if (this.disposed) return
      if ((this.queues.get(key)?.length ?? 0) > 0) {
        this.requestPump(key)
        return
      }
      this.queues.delete(key)
    })
  }
}

/** 宏任务栅栏：让出当前宏任务，跨过任何被 `await` 持有的同步发布窗口。 */
function macrotaskFence(): Promise<void> {
  return new Promise<void>((resolve) => {
    scheduleCheck(resolve)
  })
}

/** 在 check 阶段（`setImmediate`）执行；宿主无该 API 时退回宏任务。 */
function scheduleCheck(fn: () => void): DriverHandle {
  if (typeof setImmediate === 'function') return setImmediate(fn)
  return setTimeout(fn, 0)
}

function clearScheduled(handle: DriverHandle): void {
  if (typeof clearImmediate === 'function') clearImmediate(handle as ReturnType<typeof setImmediate>)
  else clearTimeout(handle as ReturnType<typeof setTimeout>)
}
