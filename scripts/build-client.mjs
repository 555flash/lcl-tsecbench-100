import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SHELL_SRC = path.join(ROOT, 'src', 'ui', 'matrix-shell.js')
const SEA_SRC = path.join(ROOT, 'src', 'ui', 'sea-of-lcl.js')
const OUT = path.join(ROOT, 'dist', 'ui', 'client.js')
const ASSETS_DIR = path.join(ROOT, 'src', 'ui', 'assets')
const SRC_BG = path.join(ROOT, 'src', 'ui', 'bg')
const OUT_BG = path.join(ROOT, 'dist', 'ui', 'bg')

const INLINE_ASSETS = [
  ['__SAPPER_REI_GENGA_URI__', 'rei-genga.webp', 'image/webp'],
  ['__SAPPER_REI_CHIBI_PET_URI__', 'rei-chibi-pet.webp', 'image/webp'],
  ['__SAPPER_REI_CHIBI_PET_EXTRA_URI__', 'rei-chibi-pet-extra.webp', 'image/webp'],
  ['__SAPPER_WALL_POSTER_RAIN__', 'rei-poster-rain.webp', 'image/webp'],
  ['__SAPPER_WALL_POSTER_SKY__', 'rei-poster-sky.webp', 'image/webp'],
  ['__SAPPER_WALL_POSTER_BUTTERFLY__', 'rei-poster-butterfly.webp', 'image/webp'],
  ['__SAPPER_WALL_POSTER_TOKYO3__', 'rei-poster-tokyo3.webp', 'image/webp'],
  ['__SAPPER_WALL_POSTER_FLOWERS__', 'rei-poster-flowers.webp', 'image/webp'],
  ['__SAPPER_WALL_MP4_TOKYO3__', 'rei-wall-tokyo3.mp4', 'video/mp4'],
  ['__SAPPER_WALL_MP4_FLOWERS__', 'rei-wall-flowers.mp4', 'video/mp4'],
]

let code = `${readFileSync(SHELL_SRC, 'utf8')}\n${readFileSync(SEA_SRC, 'utf8')}`
let assetsInlined = 0
for (const [token, filename, mime] of INLINE_ASSETS) {
  if (!code.includes(token)) continue
  const filePath = path.join(ASSETS_DIR, filename)
  if (existsSync(filePath)) {
    const uri = `data:${mime};base64,${readFileSync(filePath).toString('base64')}`
    code = code.replaceAll(token, uri)
    assetsInlined += 1
  } else {
    code = code.replaceAll(token, '')
  }
}

new vm.Script(code, { filename: 'dist/ui/client.js' })
mkdirSync(path.dirname(OUT), { recursive: true })
writeFileSync(OUT, code, 'utf8')

let copiedBg = 0
if (existsSync(SRC_BG)) {
  mkdirSync(OUT_BG, { recursive: true })
  for (const name of readdirSync(SRC_BG)) {
    if (!name.endsWith('.mp4')) continue
    copyFileSync(path.join(SRC_BG, name), path.join(OUT_BG, name))
    copiedBg += 1
  }
}
console.log(`Built ${path.relative(ROOT, OUT)} (${Buffer.byteLength(code, 'utf8')} bytes, ${assetsInlined} assets inlined, ${copiedBg} bg loops)`)
