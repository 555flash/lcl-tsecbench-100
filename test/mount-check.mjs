import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

/** 是否仍有启用行处于 PENDING / LOADING（用于避免慢启动被误判为退化）。 */
function stillBooting(inventory) {
  if (!inventory || !Array.isArray(inventory.rows)) return true
  return inventory.rows.some((row) => {
    if (row.enabled !== true) return false
    const state = stateName(row.fiberState)
    return state === 'PENDING' || state === 'LOADING'
  })
}

async function main() {
  // DSH 运行时路径按可用性探测：桌面版把 dsh 打进 app.asar（普通 node 读不到），
  // 因此优先 DSH_RUNTIME 显式指定，其次桌面 asar，最后回落到 CLI 全局安装。
  const runtimeCandidates = [
    process.env.DSH_RUNTIME,
    '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules',
    path.join(homedir(), '.dsh', 'profiles', 'node_modules'),
  ].filter((p) => typeof p === 'string' && p.length > 0)
  const runtime = runtimeCandidates.find((p) =>
    existsSync(path.join(p, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')),
  )
  if (!runtime) {
    console.error('未找到可用的 DSH 运行时，可用 DSH_RUNTIME=<path/to/node_modules> 指定')
    process.exit(2)
  }
  console.log('DSH runtime:', runtime)
  const dshPkg = path.join(runtime, '@deepseek-ai', 'dsh')
  const lclDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const profileName = 'lclcheck'
  const bundles = [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    '@deepseek-ai/dsh-experimental-terminal-bundle',
    '@deepseek-ai/dsh-experimental-ralph-bundle',
    'dsh-preset-lcl',
  ]

  const port = await new Promise((resolve, reject) => {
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
  writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '[]\n')

  const overlay = path.join(home, 'web.patch.yml')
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

  const boot = await import(pathToFileURL(path.join(dshPkg, 'lib', 'profile-boot.js')).href)
  const appBoot = await import(pathToFileURL(path.join(runtime, '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')).href)
  const { ctx, shutdown } = await boot.runProfile({
    environment: appBoot.loadLayeredEnv('dsh'),
    profile: profileName,
    patchFiles: [overlay],
    args: [],
  })

  let failures = []
  try {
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
    failures = evaluateMountInventory(inventory, leaked)
  } finally {
    await shutdown.shutdown(0).catch(() => {})
  }

  if (failures.length > 0) {
    console.error('LCL MOUNT CHECK FAILED:')
    for (const reason of failures) console.error(`  - ${reason}`)
    process.exit(1)
  }
  console.log('LCL MOUNT CHECK PASSED')
  process.exit(0)
}

const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await main()
}
