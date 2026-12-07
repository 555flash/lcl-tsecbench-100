#!/usr/bin/env node
/**
 * Build deterministic offline knowledge-base index (kb/index.json) from dsh-preset-lcl/kb/.
 * Pure Node.js built-ins, zero external dependencies.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const KB_DIR = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'kb')

function toPosix(p) {
  return p.split(path.sep).join('/')
}

function slugify(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function clip(text, maxLen = 220) {
  const s = String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return s.length <= maxLen ? s : `${s.slice(0, maxLen - 1)}…`
}

function parseFrontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { meta: {}, body: md }
  const yaml = m[1]
  const body = md.slice(m[0].length)
  const meta = {}
  const lines = yaml.split(/\r?\n/)
  let curKey = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/)
    if (kv) {
      const k = kv[1].toLowerCase()
      let v = kv[2].trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1)
      }
      if (v === '>' || v === '|') {
        const block = []
        while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
          i++
          block.push(lines[i].trim())
        }
        v = block.join(' ')
      }
      meta[k] = v
      curKey = k
    } else if (curKey === 'tags' || line.trim().startsWith('tags:')) {
      const inlineArr = line.match(/tags:\s*\[([^\]]+)\]/)
      if (inlineArr) {
        meta.tags = inlineArr[1]
          .split(',')
          .map((x) => x.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean)
      }
    }
  }
  if (typeof meta.tags === 'string' && meta.tags.startsWith('[')) {
    meta.tags = meta.tags
      .slice(1, -1)
      .split(',')
      .map((x) => x.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean)
  }
  return { meta, body }
}

function extractFirstHeading(body) {
  const m = body.match(/^#{1,2}\s+(.+)$/m)
  return m ? m[1].replace(/[`*_#]/g, '').trim() : ''
}

function extractFirstParagraph(body) {
  const lines = body.split(/\r?\n/)
  const buf = []
  let inCode = false
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      inCode = !inCode
      continue
    }
    if (inCode) continue
    if (!line) {
      if (buf.length) break
      continue
    }
    if (line.startsWith('#') || line.startsWith('![') || line.startsWith('[![') || line.startsWith('|') || line.startsWith('---')) {
      if (buf.length) break
      continue
    }
    buf.push(line.replace(/^>\s*/, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'))
    if (buf.join(' ').length >= 200) break
  }
  return clip(buf.join(' '), 220)
}

function extractHeadings(body, limit = 10) {
  const out = []
  for (const m of body.matchAll(/^#{2,3}\s+(.+)$/gm)) {
    const h = m[1].replace(/[`*_#]/g, '').trim()
    if (h && !/^(when (not )?to use|references?|overview|license|summary|table of contents)$/i.test(h)) {
      out.push(h)
      if (out.length >= limit) break
    }
  }
  return out
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'when', 'use', 'using', 'into', 'over',
  'your', 'target', 'system', 'systems', 'application', 'applications', 'security', 'testing',
  'vulnerability', 'vulnerabilities', 'attack', 'attacks', 'attacking', 'exploiting', 'hunting',
  'skill', 'guide', 'readme', 'references', 'methodology', 'resources', 'based', 'only', 'check',
  'against', 'authorized', 'test', 'common', 'techniques', 'tools', 'overview', 'md',
])

function tokenizeTags(...parts) {
  const tags = new Set()
  for (const part of parts) {
    if (!part) continue
    const text = Array.isArray(part) ? part.join(' ') : String(part)
    for (const m of text.toLowerCase().matchAll(/[a-z0-9][a-z0-9._+-]{1,32}|[\u4e00-\u9fa5]{2,8}/g)) {
      const tok = m[0].replace(/^[._+-]+|[._+-]+$/g, '')
      if (tok.length < 2 || STOPWORDS.has(tok)) continue
      tags.add(tok)
      if (tok.includes('-')) {
        for (const sub of tok.split('-')) {
          if (sub.length >= 2 && !STOPWORDS.has(sub)) tags.add(sub)
        }
      }
    }
  }
  return [...tags].slice(0, 28)
}

function listRelFiles(dir, baseDir) {
  if (!existsSync(dir)) return []
  const out = []
  const walk = (cur) => {
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue
      const full = path.join(cur, ent.name)
      if (ent.isDirectory()) walk(full)
      else out.push(toPosix(path.relative(baseDir, full)))
    }
  }
  walk(dir)
  return out.sort()
}

function loadCuratedSet() {
  const file = path.join(KB_DIR, 'curated.txt')
  const set = new Set()
  if (!existsSync(file)) return set
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    set.add(line)
  }
  return set
}

function buildSkillEntry({ id, pack, skillDir, curated }) {
  const mdPath = path.join(skillDir, 'SKILL.md')
  if (!existsSync(mdPath)) return null
  const raw = readFileSync(mdPath, 'utf8')
  const { meta, body } = parseFrontmatter(raw)
  const heading = extractFirstHeading(body)
  const title = heading || meta.name || path.basename(skillDir)
  const description = clip(meta.description || extractFirstParagraph(body) || title, 220)
  const headings = extractHeadings(body, 8)
  const refs = listRelFiles(skillDir, skillDir).filter(
    (f) => f !== 'SKILL.md' && !/^LICENSE/i.test(f),
  )
  const tags = tokenizeTags(
    id,
    meta.name,
    title,
    meta.tags,
    description,
    headings.slice(0, 6),
    refs.slice(0, 8).map((r) => path.basename(r, path.extname(r))),
  )
  return {
    id,
    pack,
    title,
    description,
    relPath: toPosix(path.relative(KB_DIR, mdPath)),
    tags,
    ...(curated ? { curated: true } : {}),
    ...(refs.length ? { refs } : {}),
  }
}

function parseGtfoContexts(yamlText) {
  const contexts = new Set()
  for (const line of yamlText.split(/\r?\n/)) {
    const fnMatch = line.match(/^  ([a-z0-9-]+):\s*$/)
    if (fnMatch) contexts.add(fnMatch[1].toLowerCase())
    const ctxMatch = line.match(/^      ([a-z0-9-]+):\s*$/)
    if (ctxMatch) contexts.add(ctxMatch[1].toLowerCase())
  }
  return [...contexts].sort()
}

function main() {
  if (!existsSync(KB_DIR)) {
    console.error(`[build-kb-index] KB directory not found: ${KB_DIR}`)
    process.exit(1)
  }
  const curated = loadCuratedSet()
  const entries = []

  // 1. Core playbooks
  for (const coreName of ['pentest-playbook', 'iot-firmware-pwn']) {
    const dir = path.join(KB_DIR, 'skills', coreName)
    const entry = buildSkillEntry({ id: coreName, pack: 'playbook', skillDir: dir, curated: true })
    if (entry) entries.push(entry)
  }

  // 2. External skill packs
  const packSpecs = [
    { dir: 'secskills', prefix: 'secskills', pack: 'secskills', curatedPrefix: 'secskills/' },
    { dir: 'claude-bughunter', prefix: 'bughunter', pack: 'bughunter', curatedPrefix: 'claude-bughunter/' },
    { dir: 'recon-skills', prefix: 'recon', pack: 'recon', curatedPrefix: 'recon-skills/' },
  ]
  for (const spec of packSpecs) {
    const packRoot = path.join(KB_DIR, 'skills', spec.dir)
    if (!existsSync(packRoot)) continue
    for (const ent of readdirSync(packRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory() || ent.name.startsWith('_') || ent.name.startsWith('.')) continue
      const skillDir = path.join(packRoot, ent.name)
      const isCurated = curated.has(`${spec.curatedPrefix}${ent.name}`)
      const entry = buildSkillEntry({
        id: `${spec.prefix}/${ent.name}`,
        pack: spec.pack,
        skillDir,
        curated: isCurated,
      })
      if (entry) entries.push(entry)
    }
  }

  // 3. Kali-pentest main skill + its Chinese reference playbooks & tool docs
  const kaliRoot = path.join(KB_DIR, 'skills', 'kali-pentest')
  if (existsSync(kaliRoot)) {
    const mainKali = buildSkillEntry({
      id: 'kali/kali-pentest',
      pack: 'kali',
      skillDir: kaliRoot,
      curated: curated.has('kali-pentest'),
    })
    if (mainKali) {
      // Keep refs concise on main entry since sub-docs are indexed directly
      mainKali.refs = (mainKali.refs ?? []).filter((r) => r.startsWith('references/playbooks/'))
      entries.push(mainKali)
    }
    const kaliRefsDir = path.join(kaliRoot, 'references')
    if (existsSync(kaliRefsDir)) {
      const refFiles = listRelFiles(kaliRefsDir, kaliRefsDir).filter((f) => f.endsWith('.md'))
      for (const rel of refFiles) {
        if (path.basename(rel).toLowerCase() === 'readme.md') continue
        const full = path.join(kaliRefsDir, rel)
        const raw = readFileSync(full, 'utf8')
        const { body } = parseFrontmatter(raw)
        const stem = rel.replace(/\.md$/i, '')
        const id = `kali/${stem}`
        const title = extractFirstHeading(body) || path.basename(stem)
        const description = extractFirstParagraph(body) || title
        const tags = tokenizeTags(id, title, description, extractHeadings(body, 6))
        entries.push({
          id,
          pack: 'kali',
          title,
          description,
          relPath: toPosix(path.relative(KB_DIR, full)),
          tags,
        })
      }
    }
  }

  // 4. PayloadsAllTheThings
  const patRoot = path.join(KB_DIR, 'payloadsallthethings')
  if (existsSync(patRoot)) {
    for (const ent of readdirSync(patRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const topicDir = path.join(patRoot, ent.name)
      const readme = path.join(topicDir, 'README.md')
      const subFiles = listRelFiles(topicDir, topicDir).filter((f) => f !== 'README.md')

      // Methodology and Resources holds standalone high-value cheatsheets (Linux/Windows Privesc, Reverse Shell, AD, etc.)
      if (ent.name === 'Methodology and Resources') {
        for (const sub of subFiles) {
          if (!sub.endsWith('.md')) continue
          const full = path.join(topicDir, sub)
          const raw = readFileSync(full, 'utf8')
          const stem = path.basename(sub, '.md')
          const slug = slugify(stem)
          const title = extractFirstHeading(raw) || stem
          const headings = extractHeadings(raw, 8)
          const description = clip(`PayloadsAllTheThings — ${title}${headings.length ? ` (${headings.slice(0, 4).join(', ')})` : ''}`, 220)
          entries.push({
            id: `pat/${slug}`,
            pack: 'payloads',
            title,
            description,
            relPath: toPosix(path.relative(KB_DIR, full)),
            tags: tokenizeTags(slug, title, headings, 'payloadsallthethings'),
            curated: true,
          })
        }
        continue
      }

      const mainFile = existsSync(readme) ? readme : subFiles.find((f) => f.endsWith('.md')) ? path.join(topicDir, subFiles.find((f) => f.endsWith('.md'))) : null
      if (!mainFile) continue
      const raw = readFileSync(mainFile, 'utf8')
      const slug = slugify(ent.name)
      const title = extractFirstHeading(raw) || ent.name
      const headings = extractHeadings(raw, 8)
      const subNames = subFiles.filter((f) => f.endsWith('.md')).map((f) => path.basename(f, '.md'))
      const description = clip(
        `PayloadsAllTheThings: ${ent.name}${subNames.length ? ` (+${subNames.slice(0, 5).join(', ')})` : headings.length ? ` — ${headings.slice(0, 4).join(', ')}` : ''}`,
        220,
      )
      entries.push({
        id: `pat/${slug}`,
        pack: 'payloads',
        title,
        description,
        relPath: toPosix(path.relative(KB_DIR, mainFile)),
        tags: tokenizeTags(slug, ent.name, title, headings, subNames),
        ...(subFiles.length ? { refs: subFiles } : {}),
      })
    }
  }

  // 5. GTFOBins
  const gtfoRoot = path.join(KB_DIR, 'gtfobins')
  if (existsSync(gtfoRoot)) {
    for (const ent of readdirSync(gtfoRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isFile() || ent.name.startsWith('.') || ent.name === 'LICENSE' || ent.name === 'README.md') continue
      const full = path.join(gtfoRoot, ent.name)
      const raw = readFileSync(full, 'utf8')
      const contexts = parseGtfoContexts(raw)
      entries.push({
        id: `gtfo/${ent.name}`,
        pack: 'gtfobins',
        title: `GTFOBins: ${ent.name}`,
        description: `Unix binary ${ent.name} privesc/bypass (${contexts.join(', ') || 'abuse'})`,
        relPath: toPosix(path.relative(KB_DIR, full)),
        tags: [ent.name.toLowerCase(), 'gtfobins', ...contexts],
        contexts,
      })
    }
  }

  const counts = {}
  for (const e of entries) counts[e.pack] = (counts[e.pack] ?? 0) + 1
  const index = {
    version: 1,
    generatedAt: new Date().toISOString(),
    total: entries.length,
    counts,
    entries,
  }
  const outPath = path.join(KB_DIR, 'index.json')
  writeFileSync(outPath, JSON.stringify(index))
  const kbSize = Math.round(statSync(outPath).size / 1024)
  console.log(`[build-kb-index] OK -> ${outPath} (${entries.length} entries, ${kbSize} KB)`, counts)
}

main()
