/**
 * src/memory/kb.ts — LCL 离线渗透知识库引擎（零外部依赖 · 按需无损加载 · 轻突触推荐）。
 *
 * 通过统一伪协议 `lcl://kb/...` 接入 `lcl_read`（零新增工具、零 System Prompt 膨胀）：
 *   - `lcl://kb` / `lcl://kb/list?pack=...` / `lcl://kb/curated`
 *   - `lcl://kb/search?q=<关键词>&pack=<可选>&limit=<可选>`
 *   - `lcl://kb/gtfo/<bin>` / `lcl://kb/gtfo?context=suid`
 *   - `lcl://kb/pat/<topic>`
 *   - `lcl://kb/<id>[/<subpath>][?pattern=<re>&start=<n>&lines=<n>][#L1-L120]`
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isToolInstalledInEnv, probeEnvironment } from './env.js'

export type KbPack =
  | 'playbook'
  | 'secskills'
  | 'bughunter'
  | 'recon'
  | 'kali'
  | 'payloads'
  | 'gtfobins'

export interface KbIndexEntry {
  id: string
  pack: KbPack
  title: string
  description: string
  relPath: string
  tags: string[]
  curated?: boolean
  refs?: string[]
  contexts?: string[]
  /** 外部覆盖目录（如 ~/.dsh/lcl-kb）条目的绝对根路径。 */
  rootDir?: string
}

export interface KbIndex {
  version: number
  generatedAt: string
  total: number
  counts: Record<string, number>
  entries: KbIndexEntry[]
}

export interface KbSearchHit {
  entry: KbIndexEntry
  score: number
}

export interface KbHint {
  uri: string
  id: string
  label: string
  score: number
}

export interface KbReadOptions {
  kbDir?: string
  pattern?: string
  startLine?: number
  maxLines?: number
}

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BUNDLED_KB_DIR = path.join(PKG_DIR, 'kb')
const VALID_PACKS = new Set<KbPack>([
  'playbook', 'secskills', 'bughunter', 'recon', 'kali', 'payloads', 'gtfobins',
])

interface CachedIndex {
  kbDir: string
  mtimeMs: number
  index: KbIndex
  byId: Map<string, KbIndexEntry>
  byShortSlug: Map<string, KbIndexEntry[]>
}

let indexCache: CachedIndex | null = null

export function clearKbCache(): void {
  indexCache = null
}

/** 解析有效 KB 根目录；显式 'off' / 'none' 返回 null 表示禁用。 */
export function resolveKbDir(customDir?: string): string | null {
  const raw = (customDir ?? process.env.LCL_KB_DIR ?? '').trim()
  if (raw === 'off' || raw === 'none') return null
  if (raw) {
    const resolved = path.resolve(raw)
    return existsSync(resolved) ? resolved : null
  }
  return existsSync(BUNDLED_KB_DIR) ? BUNDLED_KB_DIR : null
}

function defaultOverlayDir(): string | null {
  const dshHome = process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
  const overlay = path.join(dshHome, 'lcl-kb')
  return existsSync(overlay) ? overlay : null
}

function clipText(text: string, maxLen: number): string {
  const s = String(text ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return s.length <= maxLen ? s : `${s.slice(0, Math.max(0, maxLen - 1))}…`
}

function scanOverlayEntries(overlayDir: string): KbIndexEntry[] {
  const out: KbIndexEntry[] = []
  try {
    for (const ent of readdirSync(overlayDir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue
      if (ent.isDirectory()) {
        const skillMd = path.join(overlayDir, ent.name, 'SKILL.md')
        if (!existsSync(skillMd)) continue
        const content = readFileSync(skillMd, 'utf8').slice(0, 1200)
        const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || ent.name
        const desc = content.match(/^description:\s*(.+)$/m)?.[1]?.trim() || title
        out.push({
          id: `custom/${ent.name}`,
          pack: 'playbook',
          title,
          description: clipText(desc, 200),
          relPath: `${ent.name}/SKILL.md`,
          tags: [ent.name.toLowerCase(), ...title.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2)],
          curated: true,
          rootDir: overlayDir,
        })
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        const stem = ent.name.replace(/\.md$/i, '')
        const content = readFileSync(path.join(overlayDir, ent.name), 'utf8').slice(0, 1200)
        const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || stem
        out.push({
          id: `custom/${stem}`,
          pack: 'playbook',
          title,
          description: clipText(title, 200),
          relPath: ent.name,
          tags: [stem.toLowerCase(), ...title.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2)],
          curated: true,
          rootDir: overlayDir,
        })
      }
    }
  } catch {
    // Ignore unreadable overlay
  }
  return out
}

function loadCached(customDir?: string): CachedIndex | null {
  const kbDir = resolveKbDir(customDir)
  if (!kbDir) return null
  const idxPath = path.join(kbDir, 'index.json')
  if (!existsSync(idxPath)) return null
  let mtimeMs = 0
  try {
    mtimeMs = statSync(idxPath).mtimeMs
  } catch {
    return null
  }
  if (indexCache && indexCache.kbDir === kbDir && indexCache.mtimeMs === mtimeMs) {
    return indexCache
  }
  try {
    const parsed = JSON.parse(readFileSync(idxPath, 'utf8')) as KbIndex
    const entries: KbIndexEntry[] = Array.isArray(parsed.entries)
      ? parsed.entries.map((e) => ({ ...e, rootDir: kbDir }))
      : []

    const overlay = !customDir ? defaultOverlayDir() : null
    if (overlay && path.resolve(overlay) !== path.resolve(kbDir)) {
      const customEntries = scanOverlayEntries(overlay)
      entries.unshift(...customEntries)
    }

    const byId = new Map<string, KbIndexEntry>()
    const byShortSlug = new Map<string, KbIndexEntry[]>()
    const counts: Record<string, number> = {}
    for (const e of entries) {
      byId.set(e.id.toLowerCase(), e)
      counts[e.pack] = (counts[e.pack] ?? 0) + 1
      const leaf = e.id.split('/').at(-1)?.toLowerCase()
      if (leaf) {
        const list = byShortSlug.get(leaf) ?? []
        list.push(e)
        byShortSlug.set(leaf, list)
      }
    }
    const index: KbIndex = {
      version: parsed.version ?? 1,
      generatedAt: parsed.generatedAt ?? '',
      total: entries.length,
      counts,
      entries,
    }
    indexCache = { kbDir, mtimeMs, index, byId, byShortSlug }
    return indexCache
  } catch {
    return null
  }
}

export function loadKbIndex(customDir?: string): KbIndex | null {
  return loadCached(customDir)?.index ?? null
}

// ---------------------------------------------------------------------------
// 双语同义词与分词
// ---------------------------------------------------------------------------

const BILINGUAL_SYNONYMS: Array<[RegExp, string[]]> = [
  [/提权|privesc|privilege/i, ['privesc', 'privilege', 'escalation', 'sudo', 'suid', 'capabilities', 'gtfobins']],
  [/固件|firmware|nvr|摄像头|ipc/i, ['firmware', 'iot', 'squashfs', 'jffs2', 'cgi', 'nvr']],
  [/反序列化|deser/i, ['deserialization', 'pickle', 'yaml', 'ysoserial', 'unserialize']],
  [/注入|sqli|sql注入/i, ['sql', 'sqli', 'injection', 'union', 'mysql', 'sqlite', 'postgres']],
  [/模板注入|ssti/i, ['ssti', 'template', 'jinja', 'jinja2', 'twig', 'smarty', 'freemarker']],
  [/绕过|bypass|waf|403|401/i, ['bypass', '401', '403', 'waf', 'smuggling', 'normalization']],
  [/内网|域|横移|横向|ad域/i, ['active-directory', 'adcs', 'kerberos', 'pivoting', 'tunneling', 'smb', 'ldap']],
  [/容器|逃逸|docker|k8s/i, ['container', 'docker', 'kubernetes', 'escape', 'eks', 'gke', 'aks']],
  [/云|cloud|aws|s3|iam/i, ['cloud', 'aws', 's3', 'iam', 'gcp', 'azure']],
  [/上传|upload|webshell/i, ['upload', 'file-upload', 'multipart', 'webshell']],
  [/目录穿越|路径遍历|文件包含|lfi/i, ['traversal', 'lfi', 'directory', 'path', 'file-inclusion']],
  [/竞态|并发|race/i, ['race', 'condition', 'toctou']],
  [/越权|idor|未授权/i, ['idor', 'auth-bypass', 'noauth', 'authorization', 'access-control']],
  [/源码|泄露|密钥|js/i, ['source-leak', 'js-secrets', 'secrets', 'git', 'leak']],
  [/逆向|二进制|pwn|堆|栈/i, ['binary', 'binaries', 'reverse', 'pwn', 'memory', 'elf', 'rop', 'heap']],
  [/走私|smuggl/i, ['smuggling', 'http-smuggling', 'desync']],
  [/原型链|proto/i, ['prototype', 'pollution', 'proto']],
  [/隧道|跳板|代理|rdp|vpn/i, ['pivoting', 'tunneling', 'rdp', 'vpn', 'pentest-playbook', 'socks']],
  [/反弹|shell|revshell/i, ['reverse', 'shell', 'cheatsheet']],
  [/侦察|子域|信息收集|recon/i, ['recon', 'reconnaissance', 'subdomain', 'enumeration']],
  [/报告|复盘|证据/i, ['report', 'reporting', 'evidence']],
]

const PAT_ALIASES: Record<string, string> = {
  sqli: 'pat/sql-injection',
  'sql': 'pat/sql-injection',
  xss: 'pat/xss-injection',
  ssti: 'pat/server-side-template-injection',
  ssrf: 'pat/server-side-request-forgery',
  xxe: 'pat/xxe-injection',
  jwt: 'pat/json-web-token',
  lfi: 'pat/file-inclusion',
  rfi: 'pat/file-inclusion',
  csrf: 'pat/cross-site-request-forgery',
  cors: 'pat/cors-misconfiguration',
  idor: 'pat/insecure-direct-object-references',
  nosql: 'pat/nosql-injection',
  nosqli: 'pat/nosql-injection',
  deser: 'pat/insecure-deserialization',
  deserialization: 'pat/insecure-deserialization',
  upload: 'pat/upload-insecure-files',
  'file-upload': 'pat/upload-insecure-files',
  graphql: 'pat/graphql-injection',
  saml: 'pat/saml-injection',
  oauth: 'pat/oauth-misconfiguration',
  proto: 'pat/prototype-pollution',
  smuggling: 'pat/request-smuggling',
  'http-smuggling': 'pat/request-smuggling',
  'cmd-injection': 'pat/command-injection',
  cmdi: 'pat/command-injection',
  rce: 'pat/command-injection',
  'linux-privesc': 'pat/linux-privilege-escalation',
  'windows-privesc': 'pat/windows-privilege-escalation',
  'revshell': 'pat/reverse-shell-cheatsheet',
  'reverse-shell': 'pat/reverse-shell-cheatsheet',
  ad: 'pat/active-directory-attack',
  'active-directory': 'pat/active-directory-attack',
  crlf: 'pat/crlf-injection',
  traversal: 'pat/directory-traversal',
  'path-traversal': 'pat/directory-traversal',
  race: 'pat/race-condition',
  ldap: 'pat/ldap-injection',
  xpath: 'pat/xpath-injection',
  xslt: 'pat/xslt-injection',
  latex: 'pat/latex-injection',
  csv: 'pat/csv-injection',
  'zip-slip': 'pat/zip-slip',
  'open-redirect': 'pat/open-redirect',
  'type-juggling': 'pat/type-juggling',
  'mass-assignment': 'pat/mass-assignment',
}

function tokenizeQuery(query: string): { rawTokens: string[]; expandedTokens: string[] } {
  const q = String(query ?? '').trim().toLowerCase()
  const raw = new Set<string>()
  for (const m of q.matchAll(/[a-z0-9][a-z0-9._+-]{0,36}|[\u4e00-\u9fa5]{1,8}/g)) {
    const t = m[0].replace(/^[._+-]+|[._+-]+$/g, '')
    if (t.length >= 2 || (t.length === 1 && /^[a-z]$/.test(t) && q.includes('gtfo'))) {
      raw.add(t)
    }
    if (t.includes('-')) {
      for (const sub of t.split('-')) {
        if (sub.length >= 2) raw.add(sub)
      }
    }
  }
  const expanded = new Set<string>(raw)
  for (const [re, syns] of BILINGUAL_SYNONYMS) {
    if (re.test(q)) {
      for (const s of syns) expanded.add(s)
    }
  }
  return { rawTokens: [...raw], expandedTokens: [...expanded] }
}

// ---------------------------------------------------------------------------
// 检索
// ---------------------------------------------------------------------------

export function searchKb(
  query: string,
  options: { kbDir?: string; pack?: string; limit?: number } = {},
): KbSearchHit[] {
  const cached = loadCached(options.kbDir)
  if (!cached) return []
  const qRaw = String(query ?? '').trim()
  if (!qRaw) return []
  const qLc = qRaw.toLowerCase()
  const packFilter = options.pack?.trim().toLowerCase()
  const limit = Math.max(1, Math.min(25, options.limit ?? 8))

  const { rawTokens, expandedTokens } = tokenizeQuery(qRaw)
  const wantsGtfo = /\b(?:gtfo|gtfobins|suid|sudo|capabilities|cap_|privesc|binary)\b|提权/i.test(qRaw)

  const hits: KbSearchHit[] = []
  for (const entry of cached.index.entries) {
    if (packFilter && VALID_PACKS.has(packFilter as KbPack) && entry.pack !== packFilter) continue

    const idLc = entry.id.toLowerCase()
    const leafLc = idLc.split('/').at(-1) ?? idLc
    const titleLc = entry.title.toLowerCase()
    const descLc = entry.description.toLowerCase()
    const tagSet = new Set(entry.tags.map((t) => t.toLowerCase()))

    let score = 0
    if (idLc === qLc || leafLc === qLc) score += 50
    else if (idLc.includes(qLc)) score += 24
    else if (titleLc.includes(qLc)) score += 18

    for (const tok of rawTokens) {
      if (leafLc === tok) score += 28
      else if (idLc.includes(tok)) score += 12
      if (titleLc.includes(tok)) score += 9
      if (tagSet.has(tok)) score += 8
      else if (entry.tags.some((t) => t.includes(tok))) score += 3
      if (descLc.includes(tok)) score += 3
    }

    for (const tok of expandedTokens) {
      if (rawTokens.includes(tok)) continue
      if (leafLc === tok) score += 10
      else if (idLc.includes(tok)) score += 6
      if (tagSet.has(tok)) score += 4
      else if (titleLc.includes(tok)) score += 3
      else if (descLc.includes(tok)) score += 1
    }

    if (score <= 0) continue

    // GTFOBins 降噪：除非显式提到二进制名/提权/suid/sudo，否则不压过方法论 Skill
    if (entry.pack === 'gtfobins' && !wantsGtfo && !rawTokens.includes(leafLc)) {
      score *= 0.35
    }
    if (entry.curated) score += 4.5
    if (entry.pack === 'playbook') score += 3
    if (entry.pack === 'kali' && entry.id.includes('/tools/') && isToolInstalledInEnv(leafLc)) {
      score += 3.5
    }

    hits.push({ entry, score })
  }

  hits.sort((a, b) => b.score - a.score || Number(Boolean(b.entry.curated)) - Number(Boolean(a.entry.curated)) || a.entry.id.localeCompare(b.entry.id))
  return hits.slice(0, limit)
}

export function formatKbSearchResult(
  query: string,
  options: { kbDir?: string; pack?: string; limit?: number } = {},
): string {
  const cached = loadCached(options.kbDir)
  if (!cached) {
    return '离线知识库未启用或未找到索引（检查 dsh-preset-lcl/kb/index.json 或 LCL_KB_DIR）。'
  }
  const hits = searchKb(query, options)
  if (hits.length === 0) {
    return `离线知识库未命中 "${query}"（共 ${cached.index.total} 条）。可换英文漏洞关键词（如 sqli / ssrf / jwt / adcs / privesc / firmware）或调 lcl_read(uri="lcl://kb") 浏览分类。`
  }
  const lines = [
    `# LCL 离线知识库检索: "${query}"${options.pack ? ` [pack=${options.pack}]` : ''} (命中 ${hits.length} / 总 ${cached.index.total})`,
    '',
  ]
  const envSnap = probeEnvironment()
  for (const { entry } of hits) {
    const star = entry.curated ? '★ ' : ''
    const refNote = entry.refs?.length ? ` · +${entry.refs.length}附文` : ''
    let envTag = ''
    if (entry.pack === 'kali' && entry.id.includes('/tools/')) {
      const leaf = entry.id.split('/').at(-1) ?? ''
      envTag = isToolInstalledInEnv(leaf, envSnap) ? ' · ✓已装' : ' · ✗未装'
    }
    lines.push(`- ${star}\`lcl://kb/${entry.id}\` [${entry.pack}${envTag}${refNote}] — ${entry.title}: ${clipText(entry.description, 130)}`)
  }
  lines.push('', '用法: `lcl_read(uri="lcl://kb/<id>")` · 查本机真实已装工具与非交互用法: `lcl_read(uri="lcl://env")`')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// 分类浏览与 GTFOBins 过滤
// ---------------------------------------------------------------------------

export function formatKbList(options: { kbDir?: string; pack?: string; curatedOnly?: boolean; context?: string } = {}): string {
  const cached = loadCached(options.kbDir)
  if (!cached) {
    return '离线知识库未启用或未找到索引（检查 dsh-preset-lcl/kb/index.json 或 LCL_KB_DIR）。'
  }
  const { index } = cached

  if (options.context) {
    const ctx = options.context.trim().toLowerCase()
    const bins = index.entries.filter((e) => e.pack === 'gtfobins' && e.contexts?.includes(ctx))
    if (!bins.length) {
      return `GTFOBins 中未找到 context="${ctx}" 的命令（常见: sudo / suid / capabilities / shell / file-read / file-write / reverse-shell）。`
    }
    const names = bins.map((b) => b.id.replace(/^gtfo\//, ''))
    return [
      `# GTFOBins [context=${ctx}] (${names.length} 个命令)`,
      names.slice(0, 120).join(', ') + (names.length > 120 ? ` … (+${names.length - 120})` : ''),
      '',
      '查看具体利用命令: `lcl_read(uri="lcl://kb/gtfo/<命令名>")`',
    ].join('\n')
  }

  if (options.curatedOnly) {
    const curated = index.entries.filter((e) => e.curated)
    const lines = [`# LCL 精选渗透技法 (${curated.length} 条 · 按需读)`, '']
    for (const e of curated) {
      lines.push(`- \`lcl://kb/${e.id}\` [${e.pack}] — ${clipText(e.title, 50)}: ${clipText(e.description, 95)}`)
    }
    return lines.join('\n')
  }

  const packFilter = options.pack?.trim().toLowerCase()
  if (packFilter && VALID_PACKS.has(packFilter as KbPack)) {
    const items = index.entries.filter((e) => e.pack === packFilter)
    const lines = [`# LCL 知识库分类: ${packFilter} (${items.length} 条)`, '']
    for (const e of items.slice(0, 60)) {
      const star = e.curated ? '★ ' : ''
      lines.push(`- ${star}\`lcl://kb/${e.id}\` — ${clipText(e.title, 55)}: ${clipText(e.description, 85)}`)
    }
    if (items.length > 60) {
      lines.push(`- … 另有 ${items.length - 60} 条，请用 \`lcl_read(uri="lcl://kb/search?q=<词>&pack=${packFilter}")\` 精确过滤。`)
    }
    return lines.join('\n')
  }

  const counts = index.counts
  return [
    `# LCL 离线渗透知识库概览 (总计 ${index.total} 条 · 零膨胀按需读取)`,
    '',
    '## 常用查法',
    '- 关键词检索: `lcl_read(uri="lcl://kb/search?q=<漏洞/产品/中文关键词>")`',
    '- 直接读主 SOP: `lcl_read(uri="lcl://kb/pentest-playbook")` / `lcl_read(uri="lcl://kb/iot-firmware-pwn")`',
    '- GTFOBins 提权速查: `lcl_read(uri="lcl://kb/gtfo/<命令>")` 或 `lcl_read(uri="lcl://kb/gtfo?context=suid")`',
    '- PayloadsAllTheThings: `lcl_read(uri="lcl://kb/pat/<主题>?pattern=<正则>")`（如 `pat/sqli`, `pat/ssti`, `pat/ssrf`, `pat/jwt`）',
    '- 精选清单: `lcl_read(uri="lcl://kb/curated")`',
    '',
    '## 知识包分布（`lcl://kb/list?pack=<名>`）',
    `- \`playbook\` (${counts.playbook ?? 0}): 靶场标准 SOP（含 VPN/RDP/提权/CVE 参考与脚本）、IoT 固件逆向 Pwn`,
    `- \`secskills\` (${counts.secskills ?? 0}): 单点专项（JWT/OAuth/SAML/GraphQL/SSRF/XXE/AD/ADCS/容器/云/固件/二进制）`,
    `- \`bughunter\` (${counts.bughunter ?? 0}): Web 全漏洞类狩猎判据与现代框架（SQLi/SSTI/上传/竞态/IDOR/Next.js/SpringBoot/LLM）`,
    `- \`recon\` (${counts.recon ?? 0}): 外网侦察、401/403 绕过、JS 密钥、源码泄露、攻击链`,
    `- \`kali\` (${counts.kali ?? 0}): 中文 Kali 工具手册与 16 类实战场景剧本`,
    `- \`payloads\` (${counts.payloads ?? 0}): PayloadsAllTheThings 漏洞 Payload 与提权/反弹 Shell 速查`,
    `- \`gtfobins\` (${counts.gtfobins ?? 0}): 478 个 Unix 命令的 SUID/sudo/capabilities 利用速查`,
  ].join('\n')
}

// ---------------------------------------------------------------------------
// 精确/模糊解析与安全无损读取
// ---------------------------------------------------------------------------

function resolveSafeFile(baseDir: string, relPath: string): string | null {
  if (!relPath || relPath.includes('\0')) return null
  const baseReal = existsSync(baseDir) ? realpathSync(baseDir) : path.resolve(baseDir)
  const candidate = path.resolve(baseReal, relPath)
  if (candidate !== baseReal && !candidate.startsWith(`${baseReal}${path.sep}`)) return null
  if (!existsSync(candidate)) return null
  try {
    const real = realpathSync(candidate)
    if (real !== baseReal && !real.startsWith(`${baseReal}${path.sep}`)) return null
    if (!statSync(real).isFile()) return null
    return real
  } catch {
    return null
  }
}

interface ResolvedTarget {
  entry: KbIndexEntry
  filePath: string
  subpath?: string
}

function resolveKbTarget(cached: CachedIndex, rawTarget: string): ResolvedTarget | null {
  let clean = String(rawTarget ?? '').trim().replace(/^\/+|\/+$/g, '')
  if (!clean) return null
  // 兼容模型可能写的 skill/<slug> 前缀
  if (/^skill\//i.test(clean)) clean = clean.slice('skill/'.length)
  const cleanLc = clean.toLowerCase()

  // 1. 直接命中 id
  const exact = cached.byId.get(cleanLc)
  if (exact) {
    const filePath = resolveSafeFile(exact.rootDir ?? cached.kbDir, exact.relPath)
    return filePath ? { entry: exact, filePath } : null
  }

  // 2. PayloadsAllTheThings 别名（如 pat/sqli -> pat/sql-injection，也支持 pat/sqli/MySQL Injection.md）
  if (cleanLc.startsWith('pat/')) {
    const rest = clean.slice(4)
    const slashIdx = rest.indexOf('/')
    const topicRaw = (slashIdx >= 0 ? rest.slice(0, slashIdx) : rest).toLowerCase()
    const sub = slashIdx >= 0 ? rest.slice(slashIdx + 1) : undefined
    const aliasId = PAT_ALIASES[topicRaw]
    const entry =
      (aliasId ? cached.byId.get(aliasId) : undefined)
      ?? cached.byId.get(`pat/${topicRaw}`)
      ?? cached.index.entries.find((e) => e.pack === 'payloads' && e.id.toLowerCase().includes(topicRaw))
    if (entry) {
      const base = entry.rootDir ?? cached.kbDir
      if (sub) {
        const entryDir = path.dirname(entry.relPath)
        const subPath = resolveSafeFile(base, path.join(entryDir, sub))
        if (subPath) return { entry, filePath: subPath, subpath: sub }
      }
      const filePath = resolveSafeFile(base, entry.relPath)
      return filePath ? { entry, filePath } : null
    }
  }

  // 3. 命中 `<entryId>/<subpath>`（例如 pentest-playbook/references/linux-privesc.md 或 secskills/attacking-jwt/references/...）
  const parts = clean.split('/')
  for (let i = parts.length - 1; i >= 1; i--) {
    const prefixId = parts.slice(0, i).join('/').toLowerCase()
    const sub = parts.slice(i).join('/')
    const parent = cached.byId.get(prefixId)
    if (parent) {
      const base = parent.rootDir ?? cached.kbDir
      const entryDir = path.dirname(parent.relPath)
      const subPath = resolveSafeFile(base, path.join(entryDir, sub))
      if (subPath) return { entry: parent, filePath: subPath, subpath: sub }
    }
  }

  // 4. 短名解析（例如 attacking-jwt / hunt-sqli / 401-403-bypass / find）
  const shortHits = cached.byShortSlug.get(cleanLc)
  if (shortHits?.length) {
    const picked = shortHits.find((e) => e.curated) ?? shortHits.find((e) => e.pack !== 'gtfobins') ?? shortHits[0]!
    const filePath = resolveSafeFile(picked.rootDir ?? cached.kbDir, picked.relPath)
    return filePath ? { entry: picked, filePath } : null
  }

  // 5. 裸 PAT 别名（如直接写 lcl://kb/sqli）
  const directPat = PAT_ALIASES[cleanLc]
  if (directPat) {
    const entry = cached.byId.get(directPat)
    if (entry) {
      const filePath = resolveSafeFile(entry.rootDir ?? cached.kbDir, entry.relPath)
      return filePath ? { entry, filePath } : null
    }
  }

  return null
}

export function readKbEntry(target: string, options: KbReadOptions = {}): { ok: boolean; message: string } {
  const cached = loadCached(options.kbDir)
  if (!cached) {
    return { ok: false, message: '离线知识库未启用或未找到索引（检查 dsh-preset-lcl/kb/index.json 或 LCL_KB_DIR）。' }
  }
  const resolved = resolveKbTarget(cached, target)
  if (!resolved) {
    const fallbackHits = searchKb(target.replace(/\//g, ' '), {
      ...(options.kbDir !== undefined ? { kbDir: options.kbDir } : {}),
      limit: 5,
    })
    if (fallbackHits.length > 0) {
      const suggestions = fallbackHits.map((h) => `  - \`lcl://kb/${h.entry.id}\` — ${clipText(h.entry.title, 60)}`).join('\n')
      return {
        ok: false,
        message: `未找到精确条目 "${target}"，最相近条目：\n${suggestions}`,
      }
    }
    return {
      ok: false,
      message: `未找到知识库条目 "${target}"。请用 \`lcl_read(uri="lcl://kb/search?q=<关键词>")\` 检索或 \`lcl_read(uri="lcl://kb")\` 浏览目录。`,
    }
  }

  const { entry, filePath, subpath } = resolved
  const raw = readFileSync(filePath, 'utf8')
  const allLines = raw.split(/\r?\n/)
  const totalLines = allLines.length
  const uriLabel = subpath ? `lcl://kb/${entry.id}/${subpath}` : `lcl://kb/${entry.id}`

  // 正则/子串过滤模式（避免把大文件整段塞入上下文）
  if (options.pattern && options.pattern.trim()) {
    const pat = options.pattern.trim()
    let re: RegExp
    try {
      re = new RegExp(pat, 'i')
    } catch {
      re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
    }
    const matchedLines: string[] = []
    const emitted = new Set<number>()
    for (let i = 0; i < totalLines; i++) {
      if (!re.test(allLines[i]!)) continue
      for (let j = Math.max(0, i - 1); j <= Math.min(totalLines - 1, i + 1); j++) {
        if (emitted.has(j)) continue
        emitted.add(j)
        matchedLines.push(`${j + 1}: ${allLines[j]}`)
        if (matchedLines.length >= 120) break
      }
      if (matchedLines.length >= 120) break
    }
    if (matchedLines.length === 0) {
      return {
        ok: true,
        message: `# [${entry.pack}] ${entry.title} (${uriLabel} · 共 ${totalLines} 行)\n未匹配到 pattern="${pat}"；可省略 pattern 或换关键词重试。`,
      }
    }
    return {
      ok: true,
      message: [
        `# [${entry.pack}] ${entry.title} (${uriLabel} · pattern="${pat}" 命中 ${matchedLines.length} 行 / 共 ${totalLines} 行)`,
        ...matchedLines,
      ].join('\n'),
    }
  }

  const startLine = Math.max(1, options.startLine ?? 1)
  const maxLines = Math.max(1, Math.min(250, options.maxLines ?? 120))
  const slice = allLines.slice(startLine - 1, startLine - 1 + maxLines)
  const endLine = startLine + slice.length - 1

  const header = [`# [${entry.pack}] ${entry.title} (${uriLabel} · L${startLine}-L${endLine}/${totalLines})`]
  if (!subpath && entry.refs?.length) {
    const preview = entry.refs.slice(0, 8).map((r) => `\`lcl://kb/${entry.id}/${r}\``).join(' · ')
    const extra = entry.refs.length > 8 ? ` … (+${entry.refs.length - 8})` : ''
    header.push(`附带参考: ${preview}${extra}`)
  }
  const footer: string[] = []
  if (endLine < totalLines) {
    const nextEnd = Math.min(totalLines, endLine + maxLines)
    footer.push(
      '',
      `… (已展示至 L${endLine}/${totalLines}；续读 \`lcl_read(uri="${uriLabel}#L${endLine + 1}-L${nextEnd}")\` 或过滤 \`${uriLabel}?pattern=<关键词>\`)`,
    )
  }
  return {
    ok: true,
    message: [...header, '', ...slice, ...footer].join('\n'),
  }
}

// ---------------------------------------------------------------------------
// 轻突触推荐：基于高置信技术/漏洞指纹返回 1-3 条精准句柄（绝不塞正文）
// ---------------------------------------------------------------------------

interface HintRule {
  pattern: RegExp
  ids: string[]
  weight: number
}

const SYNAPTIC_HINT_RULES: HintRule[] = [
  { pattern: /\b(?:jwt|eyJ[a-zA-Z0-9_-]{4,}|jwk|jku|x5u|rs256|hs256)\b/i, ids: ['secskills/attacking-jwt', 'pat/json-web-token'], weight: 10 },
  { pattern: /\b(?:graphql|__schema|introspection)\b/i, ids: ['secskills/attacking-graphql', 'pat/graphql-injection'], weight: 10 },
  { pattern: /\b(?:oauth|oidc|redirect_uri|pkce|authorization_code)\b/i, ids: ['secskills/attacking-oauth-oidc', 'pat/oauth-misconfiguration'], weight: 10 },
  { pattern: /\b(?:saml|samlresponse|xml\s*signature)\b/i, ids: ['secskills/attacking-saml', 'pat/saml-injection'], weight: 10 },
  { pattern: /\b(?:ssrf|169\.254\.169\.254|gopher:\/\/|imds)\b/i, ids: ['secskills/exploiting-ssrf', 'pat/server-side-request-forgery'], weight: 10 },
  { pattern: /\b(?:ssti|jinja2?|twig|smarty|freemarker|mako|velocity|pebble|template\s+injection)\b/i, ids: ['bughunter/hunt-ssti', 'pat/server-side-template-injection'], weight: 10 },
  { pattern: /\b(?:sqli|sql\s+injection|union\s+select|sqlmap|information_schema|sqlite_master)\b/i, ids: ['bughunter/hunt-sqli', 'pat/sql-injection'], weight: 9 },
  { pattern: /\b(?:nosql|mongodb|\$where|\$regex|\$ne)\b/i, ids: ['bughunter/hunt-nosqli', 'pat/nosql-injection'], weight: 10 },
  { pattern: /\b(?:xxe|external\s+entity|<!entity)\b/i, ids: ['secskills/exploiting-xxe', 'pat/xxe-injection'], weight: 10 },
  { pattern: /\b(?:pickle|yaml\.load|fastjson|jackson|ysoserial|deserializ\w*|unserialize|objectinputstream)\b|反序列化/i, ids: ['secskills/exploiting-deserialization', 'pat/insecure-deserialization'], weight: 10 },
  { pattern: /\b(?:prototype\s+pollution|__proto__|constructor\.prototype|vm2|isolated-vm|pydash)\b|原型链/i, ids: ['bughunter/hunt-prototype-pollution', 'pat/prototype-pollution'], weight: 10 },
  { pattern: /\b(?:smuggl\w*|desync|transfer-encoding|cl\.te|te\.cl|http\/2\s+downgrade)\b|走私/i, ids: ['bughunter/hunt-http-smuggling', 'pat/request-smuggling'], weight: 10 },
  { pattern: /\b(?:waf|modsecurity|cloudflare|403\s+forbidden|401\s+unauthorized|x-original-url|x-rewrite-url)\b|被拦截|白名单/i, ids: ['recon/401-403-bypass', 'bughunter/hunt-auth-bypass'], weight: 8 },
  { pattern: /\b(?:file\s+upload|multipart\/form-data|webshell|polyglot)\b|文件上传/i, ids: ['bughunter/hunt-file-upload', 'pat/upload-insecure-files'], weight: 8 },
  { pattern: /\b(?:lfi|path\s+traversal|directory\s+traversal|php:\/\/filter|zip\s*slip)\b|目录穿越|路径遍历/i, ids: ['bughunter/hunt-path-traversal', 'pat/directory-traversal'], weight: 9 },
  { pattern: /\b(?:race\s+condition|toctou|single-packet)\b|竞态/i, ids: ['bughunter/hunt-race-condition', 'pat/race-condition'], weight: 9 },
  { pattern: /\b(?:idor|bola|bfla|broken\s+access)\b|越权/i, ids: ['bughunter/hunt-idor', 'bughunter/hunt-auth-bypass'], weight: 8 },
  { pattern: /\b(?:cors|access-control-allow-origin|csrf|same-?site)\b/i, ids: ['bughunter/hunt-cors', 'bughunter/hunt-csrf'], weight: 8 },
  { pattern: /\b(?:xss|content-security-policy|dom\s+clobber\w*)\b/i, ids: ['bughunter/hunt-xss', 'pat/xss-injection'], weight: 8 },
  { pattern: /\b(?:firmware|squashfs|jffs2|binwalk|salted__|nvr|cgi-bin|busybox|u-boot|uart)\b|固件/i, ids: ['iot-firmware-pwn', 'secskills/analyzing-firmware-images'], weight: 11 },
  { pattern: /\b(?:cups|cupsd|cve-2026-34990|suid|sudo\s+-l|capabilities|cap_[a-z_]+|privesc|linpeas|www-data)\b|提权/i, ids: ['secskills/escalating-linux-privileges', 'pentest-playbook', 'pat/linux-privilege-escalation'], weight: 9 },
  { pattern: /\b(?:adcs|certipy|esc[1-8]|kerberos|kerberoast|bloodhound|impacket|ntlm|dcsync|active\s+directory)\b|域控/i, ids: ['secskills/attacking-active-directory', 'secskills/abusing-adcs', 'secskills/attacking-kerberos-delegation'], weight: 11 },
  { pattern: /\b(?:seccomp|apparmor|selinux|docker\.sock|container\s+escape|kubernetes|kubelet|rbac|eks|gke|aks)\b|容器逃逸/i, ids: ['secskills/exploiting-containers', 'secskills/escaping-hardened-containers'], weight: 10 },
  { pattern: /\b(?:aws|s3\s+bucket|iam\s+policy|assume-role|minio|gcp|azure)\b/i, ids: ['secskills/exploiting-cloud-platforms'], weight: 8 },
  { pattern: /\b(?:aslr|pie|canary|relro|rop|glibc|heap|pwn|elf|gdb|anti-?debug|ptrace)\b|栈保护|反调试/i, ids: ['secskills/analyzing-binaries', 'secskills/exploiting-memory-corruption'], weight: 9 },
  { pattern: /\b(?:radare2|rabin2|r2ghidra|ghidra|jadx|diec|pyinstaller|\.pyc\b|\.jar\b|\.class\b|\.apk\b|decompile|upx)\b|反编译|加壳/i, ids: ['secskills/analyzing-binaries', 'kali/reverse-engineering/tools/radare2', 'kali/reverse-engineering/tools/jadx'], weight: 9.5 },
  { pattern: /\b(?:grpc|protobuf)\b/i, ids: ['secskills/attacking-grpc-protobuf'], weight: 10 },
  { pattern: /\b(?:next\.js|nextjs|x-middleware-subrequest|rsc)\b/i, ids: ['bughunter/hunt-nextjs'], weight: 10 },
  { pattern: /\b(?:spring\s*boot|springboot|actuator|spel)\b/i, ids: ['bughunter/hunt-springboot'], weight: 10 },
  { pattern: /\b(?:prompt\s+injection|guardrail|rag\b|mcp\s+server|jailbreak)\b/i, ids: ['bughunter/hunt-llm-ai', 'secskills/auditing-mcp-servers'], weight: 9 },
  { pattern: /\b(?:xfreerdp|rdp\b|3389|openvpn|server\s+poll\s+timeout|ligolo|chisel|pivoting)\b/i, ids: ['pentest-playbook', 'secskills/pivoting-and-tunneling'], weight: 8 },
]

const GTFO_TRIGGER_RE = /\b(?:suid|sudo|capabilities|cap_[a-z_]+|privesc|gtfobins)\b|提权/i
const COMMON_NON_BIN_WORDS = new Set([
  'id', 'as', 'at', 'by', 'do', 'go', 'if', 'in', 'is', 'it', 'no', 'of', 'on', 'or', 'to', 'up', 'us',
  'yes', 'all', 'and', 'any', 'are', 'but', 'can', 'for', 'get', 'has', 'let', 'log', 'man', 'new',
  'not', 'now', 'one', 'out', 'run', 'see', 'set', 'the', 'top', 'try', 'two', 'use', 'who', 'why',
  'file', 'find', 'read', 'root', 'test', 'time', 'user', 'wait', 'watch', 'write', 'check', 'login',
])

export function suggestKbHints(
  contextText: string,
  options: { kbDir?: string; maxHints?: number } = {},
): KbHint[] {
  const blob = String(contextText ?? '').trim()
  if (blob.length < 4) return []
  const cached = loadCached(options.kbDir)
  if (!cached) return []

  const maxHints = Math.max(1, Math.min(4, options.maxHints ?? 3))
  const scores = new Map<string, number>()

  for (const rule of SYNAPTIC_HINT_RULES) {
    if (!rule.pattern.test(blob)) continue
    for (let i = 0; i < rule.ids.length; i++) {
      const id = rule.ids[i]!
      if (!cached.byId.has(id.toLowerCase())) continue
      const w = rule.weight - i * 1.2
      scores.set(id, Math.max(scores.get(id) ?? 0, w))
    }
  }

  // 若出现 SUID/sudo/capabilities 信号，检查文本中是否点名了具体 GTFOBins 命令
  if (GTFO_TRIGGER_RE.test(blob)) {
    const tokens = new Set(
      [...blob.matchAll(/(?:\/usr\/(?:local\/)?(?:s?bin)\/|\/bin\/|\b)([a-z0-9][a-z0-9._+-]{1,20})\b/gi)]
        .map((m) => m[1]!.toLowerCase()),
    )
    for (const tok of tokens) {
      const gtfoId = `gtfo/${tok}`
      const entry = cached.byId.get(gtfoId)
      if (!entry) continue
      // 像 `find` 这种英文常用词只在明确带路径或紧邻 suid/sudo/NOPASSWD/chmod 时触发，防误报
      if (COMMON_NON_BIN_WORDS.has(tok)) {
        const strictRe = new RegExp(`(?:/(?:usr/)?(?:s?bin)/|nopasswd[^\\n]{0,30}|suid[^\\n]{0,25}|sudo[^\\n]{0,25})\\b${tok}\\b`, 'i')
        if (!strictRe.test(blob)) continue
      }
      scores.set(gtfoId, Math.max(scores.get(gtfoId) ?? 0, 10.5))
    }
  }

  const out: KbHint[] = []
  for (const [id, score] of scores) {
    const entry = cached.byId.get(id.toLowerCase())
    if (!entry) continue
    out.push({ uri: `lcl://kb/${entry.id}`, id: entry.id, label: entry.title, score })
  }
  out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  return out.slice(0, maxHints)
}

export function formatKbHintLine(hints: KbHint[], prefix = '📚 可查离线技法 (lcl_read 按需取)'): string {
  if (!hints.length) return ''
  return `${prefix}: ${hints.map((h) => h.uri).join(' · ')}`
}
