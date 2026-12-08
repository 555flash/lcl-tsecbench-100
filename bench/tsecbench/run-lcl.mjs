import { randomUUID } from 'node:crypto'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = process.env.LCL_BENCH_ROOT || '/opt/lcl-agent/tsecbench'
const runtimePath = process.env.LCL_RUNTIME_PATH || '/opt/lcl-agent/runtime/node_modules'
const dshHome = path.join(root, 'dsh-home')
const profileName = 'lclbench'
const profileDir = path.join(dshHome, 'profiles', profileName)
const defaultBundleDir = process.env.LCL_BUNDLE_DIR || path.join(root, 'bundle')
const activeSubagents = new Set()

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

// ---------------------------------------------------------------------------
// 权威收口判定：直接复用插件导出的唯一真值实现，绝不在此复制一份纪元推导。
// ---------------------------------------------------------------------------

const bundleApiCache = new Map()

/**
 * 加载 LCL bundle 并确认它导出了 `evaluateCampaignClosure`。
 *
 * 旧版 bundle（0.1.0）没有这个导出：此时必须**启动即失败**，而不是让驱动退回
 * 本地复制品悄悄跑出一份可能不同的结论。
 */
export async function loadBundleApi(bundleDir = defaultBundleDir) {
  const resolved = path.resolve(bundleDir)
  const cached = bundleApiCache.get(resolved)
  if (cached) return cached
  const mod = await import(pathToFileURL(path.join(resolved, 'index.js')).href)
  if (typeof mod.evaluateCampaignClosure !== 'function') {
    throw new Error(
      `bundle ${resolved} 未导出 evaluateCampaignClosure：请先把 dsh-preset-lcl 重新打包为 >= 0.2.0 再跑评测`,
    )
  }
  bundleApiCache.set(resolved, mod)
  return mod
}

/**
 * 只有外部裁判能宣布战役结束。
 *
 * 判定逻辑的唯一实现在 `dsh-preset-lcl` 的 `evaluateCampaignClosure`（见
 * `src/memory/store.ts`），与插件内部 guard / lifecycle / UI 共用同一套语义。
 */
export async function isAuthoritativelyClosed(workspace, opts = {}) {
  const api = await loadBundleApi(opts.bundleDir ?? defaultBundleDir)
  return api.evaluateCampaignClosure(workspace, { requireExternalAuthority: true }).closed
}

async function main() {
  process.env.DSH_HOME = dshHome
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.DSH_PERMISSION_MODE = 'danger-full-access'
  process.env.COMMAND_CODE_API_KEY = 'relay-only'
  delete process.env.OPENCODE_API_KEY
  // TSecBench 默认关闭跟题 Pattern：避免把其他题的真实 Flag/凭据注入本题。
  // 父进程可用 LCL_ENABLE_PATTERNS=1 打开（它会显式设置 LCL_GLOBAL_PATTERNS）。
  if (process.env.LCL_GLOBAL_PATTERNS === undefined) process.env.LCL_GLOBAL_PATTERNS = 'off'
  delete process.env.BENCHMARK_TOKEN
  delete process.env.BENCHMARK_BASE_URL

  // 启动即校验 bundle 契约：旧包 / 缺导出必须在这里失败，而不是跑完一轮才暴露。
  await loadBundleApi(defaultBundleDir)

  const workspace = process.cwd()
  if (!process.env.TMPDIR) {
    const tmpDir = path.join(workspace, '.lcl', 'tmp')
    mkdirSync(tmpDir, { recursive: true })
    process.env.TMPDIR = tmpDir
  }
  const mission = await readStdin()
  mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true })
  try {
    symlinkSync(path.join(defaultBundleDir), path.join(profileDir, 'node_modules', 'dsh-preset-lcl'), 'dir')
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  writeFileSync(path.join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  writeFileSync(path.join(profileDir, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-lclbench',
    private: true,
    dependencies: { 'dsh-preset-lcl': `link:${defaultBundleDir}` },
    dsh: {
      profile: {
        bundles: [
          '@deepseek-ai/dsh-base',
          '@deepseek-ai/dsh-experimental-terminal-bundle',
          '@deepseek-ai/dsh-experimental-ralph-bundle',
          'dsh-preset-lcl',
        ],
      },
    },
  }, null, 2)}\n`)

  const importRuntime = (specifier) => import(pathToFileURL(path.join(runtimePath, specifier)).href)
  const boot = await importRuntime('@deepseek-ai/dsh/lib/profile-boot.js')
  const appBoot = await importRuntime('@deepseek-ai/dsh-app-boot/lib/index.js')
  const { createUserMessage } = await importRuntime('@deepseek-ai/dsh-llm/lib/index.js')
  const booted = await boot.runProfile({
    environment: appBoot.loadLayeredEnv('dsh'),
    profile: profileName,
    patchFiles: [path.join(root, 'tsec-provider.patch.yml')],
    args: [],
  })
  const { ctx, shutdown } = booted
  let rootHandle
  let stopping = false

  async function stop() {
    if (stopping) return
    stopping = true
    try { await rootHandle?.agent?.abort?.() } catch {}
  }

  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)

  try {
    await ctx.get('loader')?.await?.()
    const inventory = (await ctx.agentPresets.compositionInventory()).find((item) => item.id === 'lcl')
    if (!inventory) throw new Error('lcl preset not found')
    if (inventory.broken) throw new Error(`lcl preset broken: ${inventory.broken}`)

    rootHandle = await ctx.agents.create({
      sessionId: `session-${randomUUID()}`,
      meta: { cwd: workspace, agentPreset: 'lcl' },
      agentOptions: { provider: 'command-code', model: 'deepseek/deepseek-v4.1-flash', reasoningEffort: 'high' },
      setup: async (agentCtx) => {
        await ctx.agentPresets.mount(agentCtx, 'lcl')
      },
    })
    rootHandle.agent.session.append('subagent/model-selection-policy', {
      allowedModels: [{ provider: 'command-code', model: 'deepseek/deepseek-v4.1-flash' }],
    })

    ctx.on('subagent/start', (info) => {
      if (info?.id) activeSubagents.add(info.id)
    })
    ctx.on('subagent/end', (info) => activeSubagents.delete(info?.id))
    ctx.on('session/event', (session, event) => {
      try {
        process.stdout.write(`${JSON.stringify({ type: event.type, sessionId: session.id, data: event.data ?? event })}\n`)
      } catch {
        process.stdout.write(`${JSON.stringify({ type: event.type, sessionId: session.id })}\n`)
      }
    })
    process.stdout.write(`${JSON.stringify({ type: 'lcl_boot', sessionId: rootHandle.agent.session.id, preset: 'lcl' })}\n`)

    rootHandle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: mission }],
      source: { kind: 'user' },
    }))

    while (!stopping) {
      await rootHandle.agent.whenIdle()
      const idleSeq = rootHandle.agent.session.seq
      if (await isAuthoritativelyClosed(workspace)) break
      if (activeSubagents.size === 0 && rootHandle.agent.status === 'idle' && rootHandle.agent.session.seq === idleSeq) {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        if (activeSubagents.size === 0 && rootHandle.agent.session.seq === idleSeq) break
      } else {
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }
    await ctx.get('sessions')?.flush?.(rootHandle.agent.session)
    process.stdout.write(`${JSON.stringify({ type: 'lcl_done', stopping })}\n`)
    process.exitCode = stopping ? 130 : 0
  } catch (error) {
    console.error(error?.stack || String(error))
    process.exitCode = 1
  } finally {
    await rootHandle?.dispose?.().catch(() => {})
    await shutdown?.shutdown?.(0).catch(() => {})
  }
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await main()
}
