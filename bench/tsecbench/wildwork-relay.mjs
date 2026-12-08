import http from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'

const WILDWORK_UPSTREAM = (process.env.WILDWORK_UPSTREAM || 'http://127.0.0.1:7863').replace(/\/+$/, '')
const COMMANDCODE_UPSTREAM = (process.env.COMMANDCODE_UPSTREAM || 'https://api.commandcode.ai/provider').replace(/\/+$/, '')
const COMMANDCODE_MODEL = process.env.COMMANDCODE_MODEL || 'deepseek/deepseek-v4.1-flash'
const PORT = Number(process.env.RELAY_PORT || 28180)
const KEY_FILE =
  process.env.WILDWORK_KEY_FILE ||
  path.join(process.env.HOME || '', '.dsh', '.wildwork-key')
const CC_CREDENTIALS_FILE =
  process.env.CC_CREDENTIALS_FILE ||
  path.join(process.env.HOME || '', '.dsh', '.credentials.yaml')

function loadWildWorkApiKey() {
  if (process.env.WILDWORK_API_KEY) return process.env.WILDWORK_API_KEY.trim()
  if (existsSync(KEY_FILE)) {
    const raw = readFileSync(KEY_FILE, 'utf8').trim()
    if (raw) return raw
  }
  return ''
}

const CC_KEY_NAMES = [
  'COMMAND_CODE_API_KEY',
  'COMMAND_CODE_API_KEY_2',
  'COMMAND_CODE_API_KEY_3',
  'COMMAND_CODE_API_KEY_4',
]

function loadCommandCodeKeys() {
  const values = new Map()
  for (const name of CC_KEY_NAMES) {
    if (process.env[name]?.trim()) values.set(name, process.env[name].trim())
  }
  if (existsSync(CC_CREDENTIALS_FILE)) {
    const lines = readFileSync(CC_CREDENTIALS_FILE, 'utf8').split('\n')
    for (const line of lines) {
      const match = line.match(/^\s*([A-Z0-9_]+):\s*(.*)$/)
      if (!match) continue
      const name = match[1]
      if (!CC_KEY_NAMES.includes(name) || values.has(name)) continue
      let value = match[2].trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      if (value) values.set(name, value)
    }
  }
  const seen = new Set()
  const out = []
  for (const name of CC_KEY_NAMES) {
    const value = values.get(name)
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push({ name, value })
  }
  return out
}

const WILDWORK_API_KEY = loadWildWorkApiKey()
const CC_KEYS = loadCommandCodeKeys()

// Priority-ordered DeepSeek V4.1 Flash routes:
// 1. workbuddyai/deepseek-v4.1-flash (wild-work local, free, fastest TPS)
// 2. workbuddy/deepseek-v4.1-flash (wild-work local, 2k+ credits, fast TTFT)
// 3. qwenwork/deepseek-flash (wild-work local, 2.9k+ credits, always-thinking)
// 4. commandcode-goat (https://api.commandcode.ai/provider, deepseek/deepseek-v4.1-flash, GOAT failover)
const ROUTES = [
  ...(WILDWORK_API_KEY
    ? [
        { name: 'workbuddyai', kind: 'wildwork', upstream: WILDWORK_UPSTREAM, apiKey: WILDWORK_API_KEY, model: 'workbuddyai/deepseek-v4.1-flash', priority: 1 },
        { name: 'workbuddy', kind: 'wildwork', upstream: WILDWORK_UPSTREAM, apiKey: WILDWORK_API_KEY, model: 'workbuddy/deepseek-v4.1-flash', priority: 2 },
        { name: 'qwenwork', kind: 'wildwork', upstream: WILDWORK_UPSTREAM, apiKey: WILDWORK_API_KEY, model: 'qwenwork/deepseek-flash', priority: 3 },
      ]
    : []),
  ...CC_KEYS.map((entry, idx) => ({
    name: idx === 0 ? 'commandcode-goat' : `commandcode-goat-${idx + 1}`,
    kind: 'commandcode',
    upstream: COMMANDCODE_UPSTREAM,
    apiKey: entry.value,
    model: COMMANDCODE_MODEL,
    priority: 4,
    userAgent: 'command-code-cli/1.0',
  })),
].map((r) => ({
  ...r,
  inFlight: 0,
  cooldownUntil: 0,
  lastError: null,
  stats: { ok: 0, rate429: 0, quota: 0, err: 0 },
}))

if (ROUTES.length === 0) {
  throw new Error('No routes configured (neither wild-work API key nor Command Code credentials found)')
}

const QUOTA_COOLDOWN_MS = 15 * 60 * 1000
const RATE_COOLDOWN_MS = 30 * 1000
const ERR_COOLDOWN_MS = 20 * 1000
const QUOTA_PATTERN = /monthly|weekly|exhaust|credit|balance|plan limit|quota|FreeUsageLimit/i

function log(message) {
  console.log(`[wildwork-relay ${new Date().toISOString()}] ${message}`)
}

function orderRoutes() {
  const now = Date.now()
  const ready = ROUTES.filter((r) => r.cooldownUntil <= now).sort(
    (a, b) => a.priority - b.priority || a.inFlight - b.inFlight
  )
  const cooling = ROUTES.filter((r) => r.cooldownUntil > now).sort(
    (a, b) => a.cooldownUntil - b.cooldownUntil || a.priority - b.priority
  )
  return ready.concat(cooling)
}

function classifyFailure(status, bodyText) {
  if (status === 402) return 'quota'
  if (QUOTA_PATTERN.test(bodyText)) return 'quota'
  if (status === 429) return 'rate'
  if (status >= 500 || status === 502 || status === 503 || status === 504) return 'err'
  return 'none'
}

function rewriteChatBody(rawBody, route) {
  let obj
  try {
    obj = JSON.parse(rawBody.toString('utf8'))
  } catch {
    return rawBody
  }
  if (!obj || typeof obj !== 'object') return rawBody
  const origModel = String(obj.model || '')
  if (!origModel || origModel.includes('deepseek')) {
    obj.model = route.model
  }
  // WorkBuddy disables thinking if reasoning_effort is omitted; enforce explicit effort
  if (obj.reasoning_effort === undefined || obj.reasoning_effort === null || obj.reasoning_effort === '') {
    obj.reasoning_effort = 'high'
  } else if (route.kind === 'wildwork' && obj.reasoning_effort === 'medium') {
    obj.reasoning_effort = 'high'
  }
  return Buffer.from(JSON.stringify(obj), 'utf8')
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function buildHeaders(req, route) {
  const headers = {}
  for (const [k, v] of Object.entries(req.headers)) {
    const lk = k.toLowerCase()
    if (['host', 'authorization', 'content-length', 'connection', 'x-api-key', 'accept-encoding', 'x-opencode-session'].includes(lk)) continue
    if (v !== undefined) headers[lk] = Array.isArray(v) ? v.join(', ') : v
  }
  headers.authorization = `Bearer ${route.apiKey}`
  if (route.userAgent) {
    headers['user-agent'] = route.userAgent
  }
  if (!headers['content-type'] && req.method === 'POST') {
    headers['content-type'] = 'application/json'
  }
  return headers
}

async function forwardChat(req, res, rawBody) {
  const candidates = orderRoutes()
  let lastResp = null
  let lastErr = null

  for (let i = 0; i < candidates.length; i++) {
    const route = candidates[i]
    const body = rewriteChatBody(rawBody, route)
    const controller = new AbortController()
    const onClose = () => controller.abort()
    res.once('close', onClose)
    route.inFlight += 1
    try {
      const upstream = await fetch(`${route.upstream}${req.url}`, {
        method: req.method,
        headers: buildHeaders(req, route),
        body,
        signal: controller.signal,
      })

      if (upstream.ok) {
        route.stats.ok += 1
        route.lastError = null
        res.statusCode = upstream.status
        for (const [k, v] of upstream.headers.entries()) {
          const lk = k.toLowerCase()
          if (['transfer-encoding', 'connection', 'keep-alive', 'content-encoding'].includes(lk)) continue
          res.setHeader(k, v)
        }
        res.setHeader('x-wildwork-route', route.name)
        res.setHeader('x-relay-model', route.model)
        if (upstream.body) {
          const nodeStream = Readable.fromWeb(upstream.body)
          await new Promise((resolve, reject) => {
            nodeStream.on('error', reject)
            res.on('error', reject)
            res.on('finish', resolve)
            nodeStream.pipe(res)
          }).catch((e) => {
            if (!res.writableEnded) res.end()
            log(`stream end on ${route.name}: ${e.message}`)
          })
        } else {
          res.end()
        }
        return
      }

      const errText = await upstream.text().catch(() => '')
      const kind = classifyFailure(upstream.status, errText)
      route.lastError = `${upstream.status}: ${errText.slice(0, 180)}`
      if (kind === 'quota') {
        route.stats.quota += 1
        route.cooldownUntil = Date.now() + QUOTA_COOLDOWN_MS
        log(`route=${route.name} QUOTA (${upstream.status}) cooldown 15m -> failover`)
      } else if (kind === 'rate') {
        route.stats.rate429 += 1
        route.cooldownUntil = Date.now() + RATE_COOLDOWN_MS
        log(`route=${route.name} RATE (${upstream.status}) cooldown 30s -> failover`)
      } else if (kind === 'err') {
        route.stats.err += 1
        route.cooldownUntil = Date.now() + ERR_COOLDOWN_MS
        log(`route=${route.name} ERR (${upstream.status}) cooldown 20s -> failover`)
      } else {
        // 400 / invalid request: return directly without retrying across routes
        res.statusCode = upstream.status
        res.setHeader('content-type', upstream.headers.get('content-type') || 'application/json')
        res.end(errText)
        return
      }
      lastResp = { status: upstream.status, contentType: upstream.headers.get('content-type') || 'application/json', body: errText }
    } catch (err) {
      route.stats.err += 1
      route.cooldownUntil = Date.now() + ERR_COOLDOWN_MS
      route.lastError = String(err.message || err)
      lastErr = err
      log(`route=${route.name} fetch exception: ${route.lastError} -> failover`)
      if (res.destroyed || res.writableEnded) return
    } finally {
      route.inFlight = Math.max(0, route.inFlight - 1)
      res.off('close', onClose)
    }
  }

  if (!res.writableEnded) {
    if (lastResp) {
      res.statusCode = lastResp.status
      res.setHeader('content-type', lastResp.contentType)
      res.end(lastResp.body)
    } else {
      res.statusCode = 502
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: { message: `all relay routes unreachable: ${lastErr?.message || 'unknown'}` } }))
    }
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/health') {
      res.statusCode = 200
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          ok: true,
          wildworkUpstream: WILDWORK_UPSTREAM,
          commandcodeUpstream: COMMANDCODE_UPSTREAM,
          pool: ROUTES.map((r) => ({
            name: r.name,
            kind: r.kind,
            model: r.model,
            priority: r.priority,
            inFlight: r.inFlight,
            coolingSec: Math.max(0, Math.ceil((r.cooldownUntil - Date.now()) / 1000)),
            stats: r.stats,
            lastError: r.lastError,
          })),
        })
      )
      return
    }

    if (req.url?.startsWith('/v1/chat/completions') && req.method === 'POST') {
      const rawBody = await readBody(req)
      await forwardChat(req, res, rawBody)
      return
    }

    // Pass-through for /v1/models and other endpoints (try primary ready route, fallback across routes)
    const rawBody = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req)
    const candidates = orderRoutes()
    let lastErr = null
    for (const route of candidates) {
      try {
        const upstream = await fetch(`${route.upstream}${req.url}`, {
          method: req.method,
          headers: buildHeaders(req, route),
          body: rawBody,
          signal: AbortSignal.timeout(30000),
        })
        res.statusCode = upstream.status
        for (const [k, v] of upstream.headers.entries()) {
          const lk = k.toLowerCase()
          if (['transfer-encoding', 'connection', 'keep-alive', 'content-encoding'].includes(lk)) continue
          res.setHeader(k, v)
        }
        const buf = Buffer.from(await upstream.arrayBuffer())
        res.end(buf)
        return
      } catch (e) {
        lastErr = e
      }
    }
    throw lastErr || new Error('no upstream reachable')
  } catch (err) {
    if (!res.writableEnded) {
      res.statusCode = 502
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: { message: String(err.message || err) } }))
    }
  }
})

server.requestTimeout = 0
server.headersTimeout = 60000
server.keepAliveTimeout = 65000

const BIND_HOSTS = (process.env.RELAY_HOSTS || '127.0.0.1')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

for (const host of BIND_HOSTS) {
  const srv = host === BIND_HOSTS[0] ? server : http.createServer(server.listeners('request')[0])
  srv.requestTimeout = 0
  srv.headersTimeout = 60000
  srv.keepAliveTimeout = 65000
  srv.listen(PORT, host, () => {
    log(`listening on ${host}:${PORT} (routes: ${ROUTES.map((r) => `${r.name}[p${r.priority}]:${r.model}`).join(' -> ')})`)
  })
}
