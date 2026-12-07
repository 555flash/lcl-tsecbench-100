import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Docker 容器自包含无头启动器：
 *   - 零宿主机硬编码路径，全部由环境变量传入；
 *   - 唯一收口真值直接复用 dsh-preset-lcl 导出的 evaluateCampaignClosure；
 *   - 绝不向 Agent 进程泄露任何 BENCHMARK_TOKEN 等外置评测凭据。
 */
const workspace = path.resolve(process.env.LCL_WORKSPACE || process.cwd())
const storeDir = path.resolve(process.env.LCL_STORE_DIR || path.join(workspace, '.lcl'))
const bundleDir = path.resolve(process.env.LCL_BUNDLE_DIR || '/opt/lcl-agent/bundles/dsh-preset-lcl')
const runtimePath = path.resolve(process.env.LCL_RUNTIME_PATH || '/opt/lcl-agent/runtime/node_modules')
const dshHome = path.resolve(process.env.DSH_HOME || '/opt/lcl-agent/dsh-home')
const profileName = process.env.LCL_PROFILE || 'lclbench'
const profileDir = path.join(dshHome, 'profiles', profileName)
/**
 * `minimal`（默认）：只挂 `cordis.minimal.patch.yml` 的完整 Cordis 树，零 dsh-base。
 * `preset`：传统 Desktop/Web 预设模式，叠在 dsh-base 上并走 agentPresets.mount。
 */
const profileMode = (process.env.LCL_PROFILE_MODE || 'minimal').trim().toLowerCase() === 'preset'
  ? 'preset'
  : 'minimal'
const requiredServices = ['agents', 'subagents', 'tools', 'llm', 'systemPrompt']
const requiredTools = ['lcl_write', 'lcl_read', 'lcl_shell', 'lcl_eval', 'subagent']
const provider = process.env.LCL_PROVIDER || 'opencode-go'
const model = process.env.LCL_MODEL || 'deepseek-v4.1-flash'
const reasoningEffort = process.env.LCL_REASONING_EFFORT || 'high'
const requireExternalAuthority = (process.env.LCL_VERIFICATION_MODE || 'external') === 'external'

const bundleApiCache = new Map()

export async function loadBundleApi(dir = bundleDir) {
  const resolved = path.resolve(dir)
  if (bundleApiCache.has(resolved)) return bundleApiCache.get(resolved)
  const mod = await import(pathToFileURL(path.join(resolved, 'index.js')).href)
  if (typeof mod.evaluateCampaignClosure !== 'function') {
    throw new Error(`bundle ${resolved} 未导出 evaluateCampaignClosure，请先构建 >= 0.2.0`)
  }
  bundleApiCache.set(resolved, mod)
  return mod
}

export async function isAuthoritativelyClosed(targetRoot = storeDir, dir = bundleDir) {
  const api = await loadBundleApi(dir)
  return api.evaluateCampaignClosure(targetRoot, { requireExternalAuthority }).closed
}

async function readMission() {
  if (process.env.LCL_MISSION?.trim()) return process.env.LCL_MISSION.trim()
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8').trim()
}

async function main() {
  process.env.DSH_HOME = dshHome
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.DSH_PERMISSION_MODE = 'danger-full-access'
  if (process.env.LCL_GLOBAL_PATTERNS === undefined) process.env.LCL_GLOBAL_PATTERNS = 'off'
  if (process.env.LCL_ISOLATE_TMPDIR !== '0') {
    const tmpDir = path.join(storeDir, 'tmp')
    mkdirSync(tmpDir, { recursive: true })
    process.env.TMPDIR = tmpDir
  }
  delete process.env.BENCHMARK_TOKEN
  delete process.env.BENCHMARK_BASE_URL

  await loadBundleApi(bundleDir)
  const mission = await readMission()
  if (!mission) throw new Error('LCL mission text is required via stdin or LCL_MISSION')

  mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true })
  try {
    symlinkSync(bundleDir, path.join(profileDir, 'node_modules', 'dsh-preset-lcl'), 'dir')
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  writeFileSync(path.join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  writeFileSync(
    path.join(profileDir, 'package.json'),
    `${JSON.stringify({
      name: `dsh-profile-${profileName}`,
      private: true,
      dependencies: { 'dsh-preset-lcl': `link:${bundleDir}` },
      dsh: {
        profile: {
          // minimal：cordis.minimal.patch.yml 就是完整树，不再叠任何 bundle。
          bundles: profileMode === 'minimal'
            ? []
            : [
              '@deepseek-ai/dsh-base',
              '@deepseek-ai/dsh-experimental-terminal-bundle',
              '@deepseek-ai/dsh-experimental-ralph-bundle',
              'dsh-preset-lcl',
            ],
        },
      },
    }, null, 2)}\n`,
  )
  writeFileSync(
    path.join(profileDir, 'cordis.patch.yml'),
    profileMode === 'minimal'
      ? readFileSync(path.join(bundleDir, 'cordis.minimal.patch.yml'), 'utf8')
      : '[]\n',
  )

  const patchFiles = []
  if (process.env.LCL_PATCH_FILE && existsSync(process.env.LCL_PATCH_FILE)) {
    patchFiles.push(path.resolve(process.env.LCL_PATCH_FILE))
  }

  /**
   * 解析内核包：Homebrew/CLI 布局把依赖平铺在 `runtimePath` 下，而 npm 布局
   * 把它们嵌在 `@deepseek-ai/dsh/node_modules` 里。两种都试，避免路径硬编码。
   */
  const resolveRuntimeModule = (pkg, entry = 'lib/index.js') => {
    const candidates = [
      path.join(runtimePath, pkg, entry),
      path.join(runtimePath, '@deepseek-ai', 'dsh', 'node_modules', pkg, entry),
    ]
    const found = candidates.find((p) => existsSync(p))
    if (!found) throw new Error(`runtime module not found: ${pkg} (${candidates.join(' | ')})`)
    return found
  }
  const boot = await import(pathToFileURL(resolveRuntimeModule('@deepseek-ai/dsh', 'lib/profile-boot.js')).href)
  const appBoot = await import(pathToFileURL(resolveRuntimeModule('@deepseek-ai/dsh-app-boot')).href)
  const { createUserMessage } = await import(pathToFileURL(resolveRuntimeModule('@deepseek-ai/dsh-llm')).href)

  const booted = await boot.runProfile({
    environment: appBoot.loadLayeredEnv('dsh'),
    profile: profileName,
    patchFiles,
    args: [],
  })
  const { ctx, shutdown } = booted
  const activeSubagents = new Set()
  let rootHandle
  let stopping = false

  const stop = async () => {
    if (stopping) return
    stopping = true
    try {
      await rootHandle?.agent?.abort?.()
    } catch {}
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)

  try {
    await ctx.get('loader')?.await?.()

    if (profileMode === 'minimal') {
      // 无 agentPresets 可查：直接审计内核服务与 LCL 工具是否齐全。
      const missingServices = requiredServices.filter((name) => ctx.get(name) === undefined)
      if (missingServices.length > 0) {
        throw new Error(`minimal profile missing services: ${missingServices.join(', ')}`)
      }
      const toolNames = (ctx.get('tools')?.schemas?.() ?? []).map((schema) => schema?.name)
      const missingTools = requiredTools.filter((name) => !toolNames.includes(name))
      if (missingTools.length > 0) {
        throw new Error(`minimal profile missing LCL tools: ${missingTools.join(', ')} (have: ${toolNames.join(', ')})`)
      }
      rootHandle = await ctx.agents.create({
        sessionId: `session-${randomUUID()}`,
        meta: { cwd: workspace, agentPreset: 'lcl' },
        agentOptions: { provider, model, reasoningEffort },
      })
    } else {
      const inventory = (await ctx.agentPresets.compositionInventory()).find((item) => item.id === 'lcl')
      if (!inventory) throw new Error('lcl preset not found')
      if (inventory.broken) throw new Error(`lcl preset broken: ${inventory.broken}`)

      rootHandle = await ctx.agents.create({
        sessionId: `session-${randomUUID()}`,
        meta: { cwd: workspace, agentPreset: 'lcl' },
        agentOptions: { provider, model, reasoningEffort },
        setup: async (agentCtx) => {
          await ctx.agentPresets.mount(agentCtx, 'lcl')
        },
      })
    }
    let allowedModels = [{ provider, model }]
    if (process.env.LCL_ALLOWED_MODELS?.trim()) {
      try {
        const parsed = JSON.parse(process.env.LCL_ALLOWED_MODELS)
        if (Array.isArray(parsed) && parsed.length > 0) allowedModels = parsed
      } catch {
        // ignore invalid override JSON
      }
    }
    rootHandle.agent.session.append('subagent/model-selection-policy', { allowedModels })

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

    process.stdout.write(`${JSON.stringify({ type: 'lcl_boot', sessionId: rootHandle.agent.session.id, preset: 'lcl', profileMode, storeDir })}\n`)
    rootHandle.agent.followup(createUserMessage({ content: [{ type: 'text', text: mission }], source: { kind: 'user' } }))

    while (!stopping) {
      await rootHandle.agent.whenIdle()
      const idleSeq = rootHandle.agent.session.seq
      if (await isAuthoritativelyClosed(storeDir, bundleDir)) break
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
  } finally {
    await rootHandle?.dispose?.().catch(() => {})
    await shutdown?.shutdown?.(0).catch(() => {})
  }
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await main()
}
