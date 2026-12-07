/**
 * src/memory/uri.ts — LCL 统一伪协议寻址解析器（lcl://...）。
 *
 * 把繁琐的多参数工具调用压缩为单一可读语义句柄，同时允许看板/工具回显直接输出
 * 可复制执行的 URI：
 *   - lcl://world
 *   - lcl://leads
 *   - lcl://state
 *   - lcl://verify
 *   - lcl://node/<id>
 *   - lcl://section/<name>
 *   - lcl://refute/<eventId>
 *   - lcl://search?q=<keyword> | lcl://query/<keyword>
 *   - lcl://raw/list | lcl://raw/<file>?pattern=<re>&start=<n>&lines=<n>#L10-L50
 */

export type ParsedLclUri =
  | { kind: 'world' }
  | { kind: 'leads' }
  | { kind: 'state' }
  | { kind: 'verify' }
  | { kind: 'node'; node: string }
  | { kind: 'section'; section: string }
  | { kind: 'refute'; refuteId: string }
  | { kind: 'query'; query: string }
  | {
      kind: 'raw'
      raw: string
      pattern?: string
      startLine?: number
      maxLines?: number
    }

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function parseLclUri(input: string): ParsedLclUri | null {
  const trimmed = String(input ?? '').trim()
  if (!/^lcl:\/\//i.test(trimmed)) return null

  let body = trimmed.slice('lcl://'.length)
  let fragment = ''
  const hashIdx = body.indexOf('#')
  if (hashIdx >= 0) {
    fragment = body.slice(hashIdx + 1)
    body = body.slice(0, hashIdx)
  }

  let queryStr = ''
  const qIdx = body.indexOf('?')
  if (qIdx >= 0) {
    queryStr = body.slice(qIdx + 1)
    body = body.slice(0, qIdx)
  }

  const slashIdx = body.indexOf('/')
  const host = (slashIdx >= 0 ? body.slice(0, slashIdx) : body).trim().toLowerCase()
  const restRaw = slashIdx >= 0 ? body.slice(slashIdx + 1) : ''
  const rest = safeDecode(restRaw.replace(/^\/+|\/+$/g, ''))
  const params = new URLSearchParams(queryStr)

  switch (host) {
    case 'world':
      return { kind: 'world' }
    case 'leads':
      return { kind: 'leads' }
    case 'state':
    case '':
      return { kind: 'state' }
    case 'verify':
      return { kind: 'verify' }
    case 'node':
      return rest ? { kind: 'node', node: rest } : { kind: 'world' }
    case 'section':
      return rest ? { kind: 'section', section: rest } : { kind: 'state' }
    case 'refute':
      return rest ? { kind: 'refute', refuteId: rest } : null
    case 'search':
    case 'query': {
      const q = (params.get('q') ?? params.get('query') ?? rest).trim()
      return q ? { kind: 'query', query: q } : null
    }
    case 'raw': {
      const file = !rest || rest.toLowerCase() === 'list' ? 'list' : safeDecode(restRaw.replace(/^\/+/, ''))
      let startLine: number | undefined
      let maxLines: number | undefined

      const fragMatch = fragment.match(/^L?(\d+)(?:-L?(\d+))?$/i)
      if (fragMatch) {
        const from = Math.max(1, Number.parseInt(fragMatch[1]!, 10))
        startLine = from
        if (fragMatch[2]) {
          const to = Math.max(from, Number.parseInt(fragMatch[2], 10))
          maxLines = to - from + 1
        }
      }

      const qsStart = params.get('start') ?? params.get('start_line')
      if (qsStart && /^\d+$/.test(qsStart)) {
        startLine = Math.max(1, Number.parseInt(qsStart, 10))
      }
      const qsLines = params.get('lines')
      if (qsLines && /^\d+$/.test(qsLines)) {
        maxLines = Math.max(1, Number.parseInt(qsLines, 10))
      }
      const pattern = params.get('pattern')?.trim() || undefined

      return {
        kind: 'raw',
        raw: file,
        ...(pattern ? { pattern } : {}),
        ...(startLine !== undefined ? { startLine } : {}),
        ...(maxLines !== undefined ? { maxLines } : {}),
      }
    }
    default:
      return null
  }
}
