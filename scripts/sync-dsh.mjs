#!/usr/bin/env node
/**
 * One-way build, verify, backup, and atomic sync gate from workspace -> ~/.dsh/bundles/dsh-preset-lcl/.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const DEST = path.join(DSH_HOME, 'bundles', 'dsh-preset-lcl')
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const BACKUP = path.join(DSH_HOME, 'backups', `dsh-preset-lcl-pre-sync-${stamp}`)

function run(cmd, args, cwd = ROOT) {
  execFileSync(cmd, args, { cwd, stdio: 'inherit' })
}

console.log('[sync-dsh:lcl] 1/4 Building, typechecking, and running full test suite...')
run('npm', ['run', 'typecheck'])
run('npm', ['test'])

if (existsSync(DEST)) {
  console.log(`[sync-dsh:lcl] 2/4 Backing up ${DEST} -> ${BACKUP}`)
  mkdirSync(BACKUP, { recursive: true })
  run('rsync', ['-a', '--exclude=.git', `${DEST}/`, `${BACKUP}/`])
} else {
  mkdirSync(DEST, { recursive: true })
}

console.log(`[sync-dsh:lcl] 3/4 Syncing verified artifacts -> ${DEST}`)
for (const dir of ['dist', 'src', 'scripts', 'locale', 'test', 'kb']) {
  const srcDir = path.join(ROOT, dir)
  const dstDir = path.join(DEST, dir)
  if (!existsSync(srcDir)) continue
  mkdirSync(dstDir, { recursive: true })
  run('rsync', ['-a', '--delete', `${srcDir}/`, `${dstDir}/`])
}

for (const file of ['package.json', 'cordis.patch.yml', 'index.js', 'ui-host.js', 'README.md', 'icon.svg', 'tsconfig.json']) {
  const srcFile = path.join(ROOT, file)
  if (existsSync(srcFile)) copyFileSync(srcFile, path.join(DEST, file))
}

console.log('[sync-dsh:lcl] 4/4 Verifying synced bundle...')
run('node', ['--check', path.join(DEST, 'dist', 'index.js')], DEST)
run('node', ['--check', path.join(DEST, 'dist', 'ui', 'host.js')], DEST)
run('node', ['--check', path.join(DEST, 'dist', 'ui', 'client.js')], DEST)
for (const bg of ['emerald.mp4', 'iris.mp4', 'ember.mp4']) {
  const p = path.join(DEST, 'dist', 'ui', 'bg', bg)
  if (!existsSync(p)) throw new Error(`Missing synced bg loop: ${p}`)
}
const kbIndex = path.join(DEST, 'kb', 'index.json')
if (!existsSync(kbIndex)) throw new Error(`Missing synced KB index: ${kbIndex}`)
console.log(`[sync-dsh:lcl] OK -> ${DEST}`)
