/**
 * src/memory/uri.ts — LCL 统一伪协议寻址解析器（lcl://...）。
 *
 * 把繁琐的多参数工具调用压缩为单一可读语义句柄，同时允许看板/工具回显直接输出
 * 可复制执行的 URI：
 *   - lcl://help | lcl://index
 *   - lcl://env[/re|web|ad|firmware|crypto|python|assets][?q=<kw>&refresh=1] | lcl://tools
 *   - lcl://world
 *   - lcl://scope
 *   - lcl://graph[?include=all] | lcl://assets
 *   - lcl://obj/<id>[/children|/neighbors] | lcl://asset/<id> | lcl://entity/<id>
 *   - lcl://matrix[?obj=<id>&kind=<kind>] | lcl://gaps
 *   - lcl://leads
 *   - lcl://state
 *   - lcl://verify
 *   - lcl://node/<id>
 *   - lcl://section/<name>
 *   - lcl://refute/<eventId>
 *   - lcl://search?q=<keyword> | lcl://query/<keyword>
 *   - lcl://raw/list | lcl://raw/<file>?pattern=<re>&start=<n>&lines=<n>#L10-L50
 *   - lcl://kb | lcl://kb/list?pack=... | lcl://kb/curated
 *   - lcl://kb/search?q=<keyword>&pack=<optional>&limit=<n>
 *   - lcl://kb/gtfo/<bin> | lcl://kb/gtfo?context=suid
 *   - lcl://kb/pat/<topic> | lcl://kb/<id>[/<subpath>][?pattern=<re>&start=<n>&lines=<n>][#L1-L120]
 */

export type ParsedLclUri =
  | { kind: 'help' }
  | { kind: 'env'; category?: string; query?: string; refresh?: boolean }
  | { kind: 'event'; eventId: string }
  | { kind: 'world' }
  | { kind: 'scope' }
  | { kind: 'graph'; includeAll?: boolean }
  | { kind: 'obj'; target: string; subview?: 'overview' | 'children' | 'neighbors' }
  | { kind: 'matrix'; obj?: string; leadKind?: string }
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
  | {
      kind: 'kb'
      action: 'list' | 'curated' | 'search' | 'read'
      target?: string
      query?: string
      pack?: string
      context?: string
      limit?: number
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
    case 'help':
    case 'index':
      return { kind: 'help' }
    case 'env':
    case 'tools':
    case 'tool':
    case 'runtime': {
      const q = (params.get('q') ?? params.get('query'))?.trim() || undefined
      const refresh = ['1', 'true', 'yes'].includes((params.get('refresh') ?? '').trim().toLowerCase())
      return {
        kind: 'env',
        ...(rest ? { category: rest } : {}),
        ...(q ? { query: q } : {}),
        ...(refresh ? { refresh: true } : {}),
      }
    }
    case 'event':
    case 'ev':
      return rest ? { kind: 'event', eventId: rest } : { kind: 'state' }
    case 'world':
      return { kind: 'world' }
    case 'scope':
      return { kind: 'scope' }
    case 'graph':
    case 'assets': {
      const inc = (params.get('include') ?? '').trim().toLowerCase()
      return { kind: 'graph', ...(inc === 'all' || inc === '1' || inc === 'true' ? { includeAll: true } : {}) }
    }
    case 'obj':
    case 'asset':
    case 'entity': {
      if (!rest) return { kind: 'graph' }
      const segs = rest.split('/').filter(Boolean)
      const lastLc = segs.length >= 2 ? segs[segs.length - 1]!.toLowerCase() : ''
      if (lastLc === 'children' || lastLc === 'neighbors') {
        const target = segs.slice(0, -1).join('/')
        return target ? { kind: 'obj', target, subview: lastLc } : { kind: 'graph' }
      }
      return { kind: 'obj', target: rest, subview: 'overview' }
    }
    case 'matrix':
    case 'gaps': {
      const obj = (params.get('obj') ?? params.get('asset') ?? params.get('node') ?? rest).trim() || undefined
      const leadKind = (params.get('kind') ?? '').trim() || undefined
      return { kind: 'matrix', ...(obj ? { obj } : {}), ...(leadKind ? { leadKind } : {}) }
    }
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
    case 'kb':
    case 'skill':
    case 'skills': {
      const pack = params.get('pack')?.trim() || undefined
      const context = params.get('context')?.trim() || undefined
      const qsLimit = params.get('limit')
      const limit = qsLimit && /^\d+$/.test(qsLimit) ? Number.parseInt(qsLimit, 10) : undefined
      const qParam = (params.get('q') ?? params.get('query'))?.trim() || undefined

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
      if (qsStart && /^\d+$/.test(qsStart)) startLine = Math.max(1, Number.parseInt(qsStart, 10))
      const qsLines = params.get('lines')
      if (qsLines && /^\d+$/.test(qsLines)) maxLines = Math.max(1, Number.parseInt(qsLines, 10))
      const pattern = params.get('pattern')?.trim() || undefined

      const restLc = rest.toLowerCase()
      if (!rest || restLc === 'list' || restLc === 'index') {
        if (qParam) {
          return { kind: 'kb', action: 'search', query: qParam, ...(pack ? { pack } : {}), ...(limit ? { limit } : {}) }
        }
        return { kind: 'kb', action: 'list', ...(pack ? { pack } : {}), ...(context ? { context } : {}) }
      }
      if (restLc === 'curated') {
        return { kind: 'kb', action: 'curated' }
      }
      if (restLc === 'gtfo' || restLc === 'gtfobins') {
        return {
          kind: 'kb',
          action: 'list',
          pack: 'gtfobins',
          ...(context ? { context } : {}),
        }
      }
      if (restLc === 'search' || restLc.startsWith('search/')) {
        const subQ = rest.length > 6 ? rest.slice(7).trim() : ''
        const q = qParam || subQ
        if (!q) return { kind: 'kb', action: 'list', ...(pack ? { pack } : {}) }
        return { kind: 'kb', action: 'search', query: q, ...(pack ? { pack } : {}), ...(limit ? { limit } : {}) }
      }
      return {
        kind: 'kb',
        action: 'read',
        target: rest,
        ...(pattern ? { pattern } : {}),
        ...(startLine !== undefined ? { startLine } : {}),
        ...(maxLines !== undefined ? { maxLines } : {}),
      }
    }
    default: {
      // Polymorphic zero-error shorthand resolution ("开箱即用"):
      //   - lcl://o01[/children|/neighbors] -> obj
      //   - lcl://e001 -> event
      //   - lcl://e007.txt -> raw file
      if (/^o\d+$/i.test(host)) {
        const sub = rest.toLowerCase()
        if (sub === 'children' || sub === 'neighbors') {
          return { kind: 'obj', target: host, subview: sub }
        }
        return { kind: 'obj', target: host, subview: 'overview' }
      }
      if (/^e\d+$/i.test(host) && !rest) {
        return { kind: 'event', eventId: host }
      }
      if (/\.(?:txt|log|out|json|md)$/i.test(host) && !rest) {
        const pattern = params.get('pattern')?.trim() || undefined
        return {
          kind: 'raw',
          raw: host,
          ...(pattern ? { pattern } : {}),
        }
      }
      return null
    }
  }
}
