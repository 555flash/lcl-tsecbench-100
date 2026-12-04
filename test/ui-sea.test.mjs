import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { LclStore } from '../index.js'
import { buildSeaPayload, createLclUiRequestHandler } from '../ui-host.js'

test('Sea of LCL UI Host API: projects, synaptic neuron topology, cue_bridge, refuter brief, raw jail & bg manifest', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lcl-ui-api-'))
  const lclRoot = path.join(dir, '.lcl')
  const store = new LclStore(lclRoot)
  await store.init({ goal: '绕过边界 WAF 取得管理员 flag', expectedFlags: 1 })
  mkdirSync(path.join(lclRoot, 'raw'), { recursive: true })
  writeFileSync(path.join(lclRoot, 'raw', 'waf.log'), 'HTTP/1.1 403 Forbidden\nX-WAF-ID: sec-01\n', 'utf8')

  await store.appendEvent({
    kind: 'finding',
    section: '10.0.1.5:8080',
    worker: 'scout-1',
    text: '10.0.1.5:8080 网关响应带 X-WAF-ID 与 /api/login',
    raw: 'waf.log',
  })
  for (let i = 1; i <= 5; i += 1) {
    await store.appendEvent({ kind: 'finding', section: `scan-${i}`, worker: 'w1', text: `探针 ${i}` })
  }
  const dead = await store.appendEvent({
    kind: 'deadend',
    section: 'login-waf',
    worker: 'w-sqli',
    raw: 'waf.log',
    text: '/api/login 单引号 SQLi 被 403 WAF 拦截',
  })
  await store.appendEvent({
    kind: 'cred',
    section: 'js-leak',
    worker: 'w-js',
    text: '拿到 X-WAF-ID 签名绕过密钥 k991',
  })

  const sea = buildSeaPayload(lclRoot)
  assert.ok(sea && !sea.empty)
  assert.equal(sea.nucleus.autonomous, true)
  assert.ok(sea.neurons.some((n) => n.section === '10.0.1.5:8080' && n.status === 'active'), 'dormant neuron reactivated by x-waf-id')
  assert.ok(sea.synapses.some((s) => s.kind === 'cue_bridge' && s.to === 'sec:10.0.1.5:8080'), 'cue_bridge edge must link cue source to reactivated neuron')
  assert.equal(sea.pendingRefutes.length, 1)

  const handler = createLclUiRequestHandler({})
  const server = http.createServer((req, res) => void handler(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const base = `http://127.0.0.1:${port}/lcl-ui/api`

  try {
    const manifest = await (await fetch(`${base}/bg/manifest`)).json()
    assert.equal(manifest.ok, true)
    assert.equal(manifest.themes.emerald, true)

    const seaRes = await (await fetch(`${base}/sea?root=${encodeURIComponent(lclRoot)}`)).json()
    assert.equal(seaRes.ok, true)
    assert.equal(seaRes.pendingRefutes.length, 1)

    const briefRes = await (await fetch(`${base}/sea/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: lclRoot, action: 'refuter_brief', deadEndId: dead.event.id }),
    })).json()
    assert.equal(briefRes.ok, true)
    assert.match(briefRes.brief, /证明前任错了并找出活路/)
    assert.match(briefRes.brief, /X-WAF-ID/)

    const rawRes = await (await fetch(`${base}/raw?root=${encodeURIComponent(lclRoot)}&file=waf.log`)).json()
    assert.equal(rawRes.ok, true)
    assert.match(rawRes.content, /X-WAF-ID/)

    const toggleRes = await (await fetch(`${base}/sea/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: lclRoot, action: 'toggle_autonomous', autonomous: false }),
    })).json()
    assert.equal(toggleRes.ok, true)
    assert.equal(toggleRes.sea.nucleus.autonomous, false)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Built dist/ui/client.js contract: loads cleanly, registers conversation.view as 生命之海, and honors DSH React constraints', () => {
  const clientPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist', 'ui', 'client.js')
  const code = readFileSync(clientPath, 'utf8')

  assert.doesNotMatch(code, /\bReact\.Fragment\b/, 'must not use React.Fragment')
  assert.doesNotMatch(code, /\buseLayoutEffect\b/, 'must not use useLayoutEffect')
  assert.doesNotMatch(code, /__SAPPER_REI_GENGA_URI__/, 'assets must be inlined')

  let loaded = null
  const registeredSlots = []
  const registeredRightTabs = []

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(mod) {
          loaded = mod
        },
      },
    },
    localStorage: { getItem: () => null, setItem() {} },
    console,
    URL,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  }
  vm.runInNewContext(code, sandbox, { filename: 'dist/ui/client.js' })
  assert.ok(loaded, 'module loader must register plugin')
  assert.equal(loaded.id, 'dsh-preset-lcl')

  const plugin = loaded.factory(() => ({
    createElement: () => null,
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
  }))

  const dispose = plugin.apply({
    slots: {
      inject(_name, fn) {
        return fn()
      },
      register(meta, comp) {
        registeredSlots.push({ meta, comp })
        return () => {}
      },
    },
    get(svc) {
      if (svc === 'sidebarRightTabs') {
        return {
          register(tab) {
            registeredRightTabs.push(tab)
            return () => {}
          },
        }
      }
      return undefined
    },
  })

  const convView = registeredSlots.find((s) => s.meta?.name === 'conversation.view')
  assert.ok(convView, 'conversation.view slot must be registered')
  assert.equal(convView.meta.id, 'lcl-sea')
  assert.equal(convView.meta.label(), '生命之海')

  const sidebarPanel = registeredSlots.find((s) => s.meta?.name === 'sidebar.panellist')
  assert.equal(sidebarPanel?.meta?.id, 'lcl')
  assert.equal(sidebarPanel?.meta?.label(), 'LCL 生命之海')

  const dock = registeredSlots.find((s) => s.meta?.name === 'conversation.input.dock')
  assert.equal(dock?.meta?.id, 'lcl-mode-dock')

  assert.equal(registeredRightTabs[0]?.title?.(), 'LCL 生命之海')
  dispose()
})
