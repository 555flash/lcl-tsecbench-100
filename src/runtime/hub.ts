/**
 * src/runtime/hub.ts — 进程内运行时桥接（连接 lcl-native 作战内核与 lcl-ui-host 生命之海可视化服务端）。
 */
import type { ActiveWorkerView, ResidentWorkerView, SharedShellView } from '../memory/types.js'
import type { LclLifecycleEngine } from './lifecycle.js'
import { canonicalRoot, type LclSessionRegistry } from './registry.js'

export interface LclRuntimeInstance {
  id: string
  registry: LclSessionRegistry
  lifecycle: LclLifecycleEngine
}

interface LclHubState {
  instances: Map<string, LclRuntimeInstance>
  knownRoots: Set<string>
}

const HUB_KEY = Symbol.for('dsh-preset-lcl.runtime-hub.v1')

function getHub(): LclHubState {
  const g = globalThis as Record<symbol, LclHubState | undefined>
  let hub = g[HUB_KEY]
  if (!hub) {
    hub = { instances: new Map(), knownRoots: new Set() }
    g[HUB_KEY] = hub
  }
  return hub
}

export function registerLclRuntime(instance: LclRuntimeInstance): () => void {
  const hub = getHub()
  hub.instances.set(instance.id, instance)
  return () => {
    hub.instances.delete(instance.id)
  }
}

export function noteKnownLclRoot(storeRoot: string | null | undefined): void {
  const c = canonicalRoot(storeRoot)
  if (c) getHub().knownRoots.add(c)
}

export function listKnownLclRoots(): string[] {
  const hub = getHub()
  const out = new Set<string>(hub.knownRoots)
  for (const inst of hub.instances.values()) {
    for (const r of inst.registry.storeBySession.values()) {
      const c = canonicalRoot(r)
      if (c) out.add(c)
    }
  }
  return [...out]
}

export function lookupLclRootForSession(sessionId: string | undefined): string | null {
  if (!sessionId) return null
  for (const inst of getHub().instances.values()) {
    const hit = inst.registry.storeBySession.get(sessionId)
    if (hit) return canonicalRoot(hit) ?? hit
  }
  return null
}

export function listLiveLclWorkers(storeRoot?: string | null): ActiveWorkerView[] {
  const out = new Map<string, ActiveWorkerView>()
  for (const inst of getHub().instances.values()) {
    for (const w of inst.lifecycle.getActiveWorkers(storeRoot)) {
      out.set(w.id, w)
    }
  }
  return [...out.values()]
}

export function listLiveLclShells(storeRoot?: string | null): SharedShellView[] {
  const out = new Map<string, SharedShellView>()
  for (const inst of getHub().instances.values()) {
    for (const sh of inst.lifecycle.getSharedShells(storeRoot)) {
      out.set(sh.id, sh)
    }
  }
  return [...out.values()]
}

export function listResidentLclWorkers(storeRoot?: string | null): ResidentWorkerView[] {
  const out = new Map<string, ResidentWorkerView>()
  for (const inst of getHub().instances.values()) {
    for (const r of inst.lifecycle.getResidentWorkers(storeRoot)) {
      out.set(r.id, r)
    }
  }
  return [...out.values()]
}

export function getLiveExpandedSections(storeRoot: string): ReadonlySet<string> {
  const merged = new Set<string>()
  for (const inst of getHub().instances.values()) {
    for (const s of inst.lifecycle.getExpandedSections(storeRoot)) merged.add(s)
  }
  return merged
}

export function getLiveLclInstances(): LclRuntimeInstance[] {
  return [...getHub().instances.values()]
}
