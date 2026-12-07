import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const FIBER_STATE = ['PENDING', 'LOADING', 'ACTIVE', 'FAILED', 'DISPOSED', 'UNLOADING']

export function stateName(state) {
  return FIBER_STATE[state] ?? String(state)
}

/**
 * L2 挂载门禁的唯一判定函数。
 *
 * 返回空数组 = 通过；返回失败原因列表 = 挂载已退化，调用方必须以非零退出码失败。
 * 这里刻意做成纯函数，让 `node --test` 能用构造输入覆盖每一种退化，而不必真的启动 DSH。
 */
export function evaluateMountInventory(inventory, leaked = []) {
  const failures = []
  if (!inventory) {
    failures.push('preset "lcl" 未出现在 compositionInventory 中')
    return failures
  }
  if (inventory.broken) {
    failures.push(`preset "lcl" broken: ${inventory.broken}`)
  }
  if (!Array.isArray(inventory.rows) || inventory.rows.length === 0) {
    failures.push('preset "lcl" rows 为空（插件未挂载）')
  }
  const rows = Array.isArray(inventory.rows) ? inventory.rows : []
  for (const row of rows) {
    if (row.enabled !== true) continue
    const state = stateName(row.fiberState)
    if (state !== 'ACTIVE') {
      failures.push(`启用行未激活: ${row.entryId} (${row.moduleName}) state=${state}`)
    }
  }
  const nativeRow = rows.find((row) => row.entryId === 'lcl-native')
  if (!nativeRow) {
    failures.push('缺少 lcl-native 行（LCL 原生插件未挂载）')
  } else if (nativeRow.enabled !== true || stateName(nativeRow.fiberState) !== 'ACTIVE') {
    failures.push(
      `lcl-native 未处于 ACTIVE: enabled=${nativeRow.enabled} state=${stateName(nativeRow.fiberState)}`,
    )
  }
  if (!Array.isArray(leaked)) {
    failures.push('leakedServices 不是数组')
  } else if (leaked.length > 0) {
    failures.push(`leakedServices 非空: ${JSON.stringify(leaked)}`)
  }
  return failures
}

// ---------------------------------------------------------------------------
// v1.4 独立最小 Profile 门禁
// ---------------------------------------------------------------------------

/** 最小 Profile 必须提供的宿主服务（缺一个 LCL 就无法工作）。 */
export const MINIMAL_REQUIRED_SERVICES = ['agents', 'subagents', 'tools', 'llm', 'systemPrompt']

/** 最小 Profile 必须注册的 LCL 工具（缺一个就说明插件没真正挂上）。 */
export const MINIMAL_REQUIRED_TOOLS = ['lcl_write', 'lcl_read', 'lcl_shell', 'lcl_eval', 'subagent']

/**
 * 最小 Profile 绝不允许出现的「臃肿模块」。
 *
 * 这是本特性的核心断言：如果 `dsh-base` 或 `dsh-web-app` 出现在行里，说明
 * 我们又在偷偷叠整包，独立 Profile 的启动开销与故障面会立刻回退到 v1.3。
 */
export const MINIMAL_FORBIDDEN_MODULES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

/**
 * 独立最小 Profile 的挂载判定（纯函数）。
 *
 * 与 `evaluateMountInventory` 的区别：预设模式有 `agentPresets` 帮我们做组合
 * 校验，而独立模式下**没有预设层**，所以必须自己断言「服务齐、工具齐、零臃肿」。
 *
 * @param {{
 *   rows?: Array<{ entryId?: string, moduleName?: string, enabled?: boolean, fiberState?: number, missingInjects?: string[] }>,
 *   services?: string[],
 *   tools?: string[],
 * }} snapshot
 * @returns {string[]} 失败原因列表（空数组 = 通过）
 */
export function evaluateMinimalMount(snapshot) {
  const failures = []
  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : []
  const services = Array.isArray(snapshot?.services) ? snapshot.services : []
  const tools = Array.isArray(snapshot?.tools) ? snapshot.tools : []

  if (rows.length === 0) {
    failures.push('最小 Profile rows 为空（cordis.minimal.patch.yml 未生效）')
    return failures
  }

  for (const row of rows) {
    if (row?.enabled !== true) continue
    const state = stateName(row.fiberState)
    if (state !== 'ACTIVE') {
      failures.push(`启用行未激活: ${row.entryId} (${row.moduleName}) state=${state}`)
    }
    const missing = Array.isArray(row.missingInjects) ? row.missingInjects : []
    if (missing.length > 0) {
      failures.push(`启用行缺少注入服务: ${row.entryId} (${row.moduleName}) -> ${missing.join(', ')}`)
    }
  }

  const nativeRow = rows.find((row) => row?.entryId === 'lcl-native')
  if (!nativeRow) {
    failures.push('缺少 lcl-native 行（LCL 原生插件未挂载）')
  } else if (nativeRow.enabled !== true || stateName(nativeRow.fiberState) !== 'ACTIVE') {
    failures.push(
      `lcl-native 未处于 ACTIVE: enabled=${nativeRow.enabled} state=${stateName(nativeRow.fiberState)}`,
    )
  }

  for (const moduleName of MINIMAL_FORBIDDEN_MODULES) {
    if (rows.some((row) => row?.moduleName === moduleName)) {
      failures.push(`最小 Profile 不得挂载臃肿模块: ${moduleName}`)
    }
  }

  for (const service of MINIMAL_REQUIRED_SERVICES) {
    if (!services.includes(service)) failures.push(`缺少必需服务: ${service}`)
  }

  for (const tool of MINIMAL_REQUIRED_TOOLS) {
    if (!tools.includes(tool)) failures.push(`缺少必需工具: ${tool}`)
  }

  return failures
}

/** 是否仍有启用行处于 PENDING / LOADING（用于避免慢启动被误判为退化）。 */
function stillBooting(inventory) {
  if (!inventory || !Array.isArray(inventory.rows)) return true
  return inventory.rows.some((row) => {
    if (row.enabled !== true) return false
    const state = stateName(row.fiberState)
    return state === 'PENDING' || state === 'LOADING'
  })
}

function stillBootingRows(rows) {
  return rows.some((row) => {
    if (row.enabled !== true) return false
    const state = stateName(row.fiberState)
    return state === 'PENDING' || state === 'LOADING'
  })
}

/**
 * 解析内核包路径。
 *
 * Homebrew / CLI 布局把依赖平铺在 `<runtime>/@deepseek-ai/<pkg>`，而 npm 布局
 * 把它们嵌在 `<runtime>/@deepseek-ai/dsh/node_modules/@deepseek-ai/<pkg>`。
 * 两种都试，避免把某一种安装方式写死。
 */
function resolveRuntimeModule(runtime, pkg, entry = 'lib/index.js') {
  const candidates = [
    path.join(runtime, '@deepseek-ai', pkg, entry),
    path.join(runtime, '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', pkg, entry),
  ]
  return candidates.find((candidate) => existsSync(candidate))
}

async function main() {
  const minimal = process.argv.includes('--minimal')
  // DSH 运行时路径按可用性探测：桌面版把 dsh 打进 app.asar（普通 node 读不到），
  // 因此优先 DSH_RUNTIME 显式指定，其次桌面 asar，最后回落到 CLI 全局安装。
  const runtimeCandidates = [
    process.env.DSH_RUNTIME,
    '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules',
    path.join(homedir(), '.dsh', 'profiles', 'node_modules'),
    '/opt/homebrew/lib/node_modules',
    '/usr/local/lib/node_modules',
  ].filter((p) => typeof p === 'string' && p.length > 0)
  const runtime = runtimeCandidates.find((p) =>
    existsSync(path.join(p, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')),
  )
  if (!runtime) {
    console.error('未找到可用的 DSH 运行时，可用 DSH_RUNTIME=<path/to/node_modules> 指定')
    process.exit(2)
  }
  console.log('DSH runtime:', runtime)
  console.log('Profile mode:', minimal ? 'minimal' : 'preset')
  const dshPkg = path.join(runtime, '@deepseek-ai', 'dsh')
  const lclDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const profileName = minimal ? 'lclminimal' : 'lclcheck'
  const bundles = minimal
    ? []
    : [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@deepseek-ai/dsh-experimental-terminal-bundle',
      '@deepseek-ai/dsh-experimental-ralph-bundle',
      'dsh-preset-lcl',
    ]

  // 只有预设模式需要 Web 服务；最小 Profile 完全无头，不占端口。
  const port = minimal
    ? null
    : await new Promise((resolve, reject) => {
      const s = net.createServer()
      s.listen(0, '127.0.0.1', () => {
        const p = s.address().port
        s.close(() => resolve(p))
      })
      s.on('error', reject)
    })

  const home = mkdtempSync(path.join(tmpdir(), 'lcl-mount-'))
  const cleanup = () => {
    try {
      rmSync(path.join(home, 'profiles', profileName, 'node_modules', 'dsh-preset-lcl'), { force: true, recursive: true })
      rmSync(home, { recursive: true, force: true })
    } catch {}
  }
  process.on('exit', cleanup)
  process.env.DSH_HOME = home
  process.env.DSH_TELEMETRY_DISABLED = '1'

  const profileDir = path.join(home, 'profiles', profileName)
  const linkPath = path.join(profileDir, 'node_modules', 'dsh-preset-lcl')
  mkdirSync(path.dirname(linkPath), { recursive: true })
  symlinkSync(lclDir, linkPath, 'dir')
  writeFileSync(path.join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({
    name: `dsh-profile-${profileName}`,
    private: true,
    dependencies: { 'dsh-preset-lcl': `link:${lclDir}` },
    dsh: { profile: { bundles } },
  }, null, 2) + '\n')

  let overlay = null
  if (minimal) {
    // 最小 Profile：cordis.minimal.patch.yml 就是完整树，不叠任何 bundle。
    writeFileSync(path.join(profileDir, 'cordis.patch.yml'), readFileSync(path.join(lclDir, 'cordis.minimal.patch.yml'), 'utf8'))
  } else {
    writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '[]\n')
    overlay = path.join(home, 'web.patch.yml')
    writeFileSync(overlay, [
      '- id: webserver',
      '  config:',
      '    host: 127.0.0.1',
      `    port: ${port}`,
      '    tls: null',
      '- id: web-runtime',
      '  config:',
      '    openBrowser: false',
      '    printUrl: false',
      '    publicUrl: null',
      '    surfaceContext: true',
      '',
    ].join('\n'))
  }

  const bootPath = path.join(dshPkg, 'lib', 'profile-boot.js')
  const appBootPath = resolveRuntimeModule(runtime, 'dsh-app-boot')
  if (!appBootPath) {
    console.error('未找到 @deepseek-ai/dsh-app-boot，可用 DSH_RUNTIME 指定完整运行时')
    process.exit(2)
  }
  const boot = await import(pathToFileURL(bootPath).href)
  const appBoot = await import(pathToFileURL(appBootPath).href)
  const { ctx, shutdown } = await boot.runProfile({
    environment: appBoot.loadLayeredEnv('dsh'),
    profile: profileName,
    patchFiles: overlay ? [overlay] : [],
    args: [],
  })

  let failures = []
  try {
    if (minimal) {
      failures = await checkMinimal(ctx)
    } else {
      failures = await checkPreset(ctx)
    }
  } finally {
    await shutdown.shutdown(0).catch(() => {})
  }

  if (failures.length > 0) {
    console.error(minimal ? 'LCL MINIMAL MOUNT CHECK FAILED:' : 'LCL MOUNT CHECK FAILED:')
    for (const reason of failures) console.error(`  - ${reason}`)
    process.exit(1)
  }
  console.log(minimal ? 'LCL MINIMAL MOUNT CHECK PASSED' : 'LCL MOUNT CHECK PASSED')
  process.exit(0)
}

/** 预设模式：沿用 agentPresets 组合校验。 */
async function checkPreset(ctx) {
  const presets = ctx.get('agentPresets')
  await ctx.get('loader')?.await?.().catch(() => {})
  let inventory
  for (let tries = 0; tries < 200; tries += 1) {
    inventory = (await presets.compositionInventory()).find((item) => item.id === 'lcl')
    if (inventory?.rows?.length && !stillBooting(inventory)) break
    await new Promise((r) => setTimeout(r, 100))
  }
  console.log('ALL PRESETS:', (await presets.compositionInventory()).map((x) => ({ id: x.id, broken: x.broken, rows: x.rows.length })))
  if (inventory) {
    console.log('LCL broken:', inventory.broken)
    for (const row of inventory.rows) {
      const state = row.fiberState === undefined ? '-' : stateName(row.fiberState)
      console.log(`  ${String(row.enabled).padEnd(11)} ${state.padEnd(9)} ${String(row.entryId).padEnd(24)} ${row.moduleName}`)
    }
  } else {
    console.log('LCL NOT IN INVENTORY!')
  }
  const leaked = presets.inspectCompositions().filter((item) => item.id === 'lcl').flatMap((item) => item.leakedServices)
  console.log('LCL leakedServices:', leaked)
  return evaluateMountInventory(inventory, leaked)
}

/** 独立最小模式：直接审计 loader 行、宿主服务与工具清单。 */
async function checkMinimal(ctx) {
  const loader = ctx.get('loader')
  await loader?.await?.().catch(() => {})

  const collectRows = () => {
    const rows = []
    let entries = []
    try {
      entries = loader?.entries ? [...loader.entries()] : []
    } catch {
      entries = []
    }
    for (const entry of entries) {
      const fiber = entry?.fiber
      const injectNames = fiber?.inject && typeof fiber.inject === 'object' ? Object.keys(fiber.inject) : []
      const missingInjects = injectNames.filter((name) => {
        try {
          return fiber?.ctx?.get?.(name) === undefined
        } catch {
          return true
        }
      })
      rows.push({
        entryId: entry?.options?.id,
        moduleName: entry?.options?.name,
        enabled: !entry?.disabled,
        fiberState: fiber?.state,
        missingInjects,
      })
    }
    return rows
  }

  let rows = collectRows()
  for (let tries = 0; tries < 200 && stillBootingRows(rows); tries += 1) {
    await new Promise((r) => setTimeout(r, 100))
    rows = collectRows()
  }

  const serviceCandidates = [
    'agents', 'subagents', 'tools', 'llm', 'systemPrompt',
    'sessionProjections', 'tokenMeter', 'sessions', 'sessionPersistence',
    'fs', 'shell', 'shellEnv', 'subprocess', 'jobs', 'spill',
    'workingDirectory', 'terminals', 'agentPresets', 'webServer',
  ]
  const services = serviceCandidates.filter((name) => {
    try {
      return ctx.get(name) !== undefined
    } catch {
      return false
    }
  })
  let tools = []
  try {
    tools = (ctx.get('tools')?.schemas?.() ?? []).map((schema) => schema?.name).filter(Boolean)
  } catch {
    tools = []
  }

  console.log('MINIMAL ROWS:')
  for (const row of rows) {
    const state = row.fiberState === undefined ? '-' : stateName(row.fiberState)
    const missing = row.missingInjects.length > 0 ? ` missing=${row.missingInjects.join(',')}` : ''
    console.log(`  ${String(row.enabled).padEnd(11)} ${state.padEnd(9)} ${String(row.entryId).padEnd(28)} ${row.moduleName}${missing}`)
  }
  console.log('MINIMAL SERVICES:', services.join(', ') || '(none)')
  console.log('MINIMAL TOOLS:', tools.join(', ') || '(none)')

  return evaluateMinimalMount({ rows, services, tools })
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await main()
}
