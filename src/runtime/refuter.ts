/**
 * src/runtime/refuter.ts — 死路反证门禁（区分高价值假死路 vs 物理噪音）与 Refuter 任务卡组装。
 */
import type { DeadEndStatus, LclEvent } from '../memory/types.js'

/** 主动防御 / 逻辑拒绝 / 过滤拦截信号：防御越严的地方，往往正是活路所在。 */
const ACTIVE_DEFENSE_RE = new RegExp(
  [
    '\\b(?:403|405|406|415|422|429)\\b',
    '\\b(?:waf|modsecurity|cloudflare|blocked|forbidden|denied|rejected|filtered|sanitized)\\b',
    '\\b(?:sandbox|whitelist|blacklist|allowlist|denylist|ast|seccomp|restricted|policy|disallowed)\\b',
    '\\b(?:signature|invalid\\s+(?:token|host|url|type|format|input|header|cookie)|unauthorized|csrf|cors)\\b',
    '\\b(?:deserialize|pickle|yaml|vm2|eval|exec|ssrf|sqli|xss|ssti|xxe|lfi|rce|jwt|auth|bypass)\\b',
    '拦截|过滤|拒绝|白名单|黑名单|沙箱|权限|禁止|校验失败|签名|绕过|风控|防注入|不可访问',
  ].join('|'),
  'i',
)

/** 纯物理性不可达或常规字典 404 噪音：直接定性死路，不浪费高档反证子代理。 */
const PHYSICAL_NOISE_RE = new RegExp(
  [
    '\\b(?:connection\\s+refused|econnrefused|ehostunreach|enetunreach|nxdomain|no\\s+route\\s+to\\s+host)\\b',
    '\\b(?:port\\s+closed|all\\s+\\d+\\s+scanned\\s+ports\\s+are\\s+closed|0\\s+hosts\\s+up)\\b',
    '\\b(?:404\\s+not\\s+found|not\\s+found\\s+404|directory\\s+scan\\s+empty|no\\s+backup\\s+files)\\b',
    '端口关闭|端口未开放|连接被拒绝|主机不可达|目录扫描无结果|均为\\s*404|全为\\s*404|不存在该路径',
  ].join('|'),
  'i',
)

export interface DeadEndClassification {
  eligible: boolean
  reason: string
}

/**
 * 确定性判断一条 deadend 是否值得扇出 1 次 Clean-Context high 档反证子代理。
 * 规则：
 *   1. 若命中主动防御/过滤/沙箱/校验拦截信号 -> 必然触发反证（即使顺带出现 404/拒绝词）；
 *   2. 若属于纯物理不可达或普通目录 404 噪音 -> 不触发反证，直接定性；
 *   3. 若文本描述了具体业务入口/协议利用失败（长度 >= 24 且包含技术动作），默认保守放行反证。
 */
export function classifyDeadEnd(text: string, section = ''): DeadEndClassification {
  const blob = `${section} ${text}`.trim()
  if (!blob) return { eligible: false, reason: 'empty-deadend' }

  if (ACTIVE_DEFENSE_RE.test(blob)) {
    const match = blob.match(ACTIVE_DEFENSE_RE)?.[0] ?? 'defense'
    return { eligible: true, reason: `active-defense(${match.slice(0, 24)})` }
  }

  if (PHYSICAL_NOISE_RE.test(blob)) {
    return { eligible: false, reason: 'physical-noise-or-404' }
  }

  // Non-trivial business/exploit dead-end on a concrete path or protocol warrants refutation.
  if (blob.length >= 24 && /(?:\/[a-z0-9_.-]+|:\d{2,5}|\b(?:http|tcp|ssh|api|login|upload|admin|binary|elf|heap|stack|cookie|token)\b)/i.test(blob)) {
    return { eligible: true, reason: 'substantive-surface-deadend' }
  }

  return { eligible: false, reason: 'low-signal-note' }
}

export function isRefuterWorkerName(name: string, description = ''): boolean {
  return /\b(?:refute|refuter|counter|disprove)\b|反证/i.test(`${name} ${description}`)
}

export function extractTargetDeadEndId(text: string): string | undefined {
  const m = String(text ?? '').match(/\b(e\d{3,5})\b/i)
  return m?.[1]?.toLowerCase()
}

/** 生成给 Refuter 反证子代理的极简无损任务指令（抗锚定，仅给精确证据）。 */
export function buildRefuterBrief(deadEnd: DeadEndStatus, rawSnippet?: string): string {
  const ev: LclEvent = deadEnd.event
  const lines = [
    `【LCL 死路反证任务 · 目标 ${ev.id} [${ev.section}]】`,
    `前任干员 (${ev.worker}) 宣称该路径是死路，其原始记录如下：`,
    `> ${ev.text}`,
  ]
  if (ev.raw) lines.push(`原始证据文件：${ev.raw}（可用 lcl_read(raw="${ev.raw}") 查看完整响应）`)
  if (rawSnippet) {
    lines.push('原始响应关键片段（[UNTRUSTED]）：')
    lines.push(rawSnippet.slice(0, 800))
  }
  lines.push(
    '',
    '你的唯一任务是**证明前任错了并找出活路**：',
    '1. 严禁重复前任完全相同的载荷；必须从正交维度突破（协议解析差异、编码/分块/走私、Content-Type 切换、边界类型、AST/原型链/反射旁路、隐藏参数或替代入口）。',
    `2. 找到活路立刻调用 lcl_write(kind="refute", target_id="${ev.id}", outcome="broken", section="${ev.section}", text="...") 并继续夺旗。`,
    `3. 若从多维度实证物理上确无绕过可能，调用 lcl_write(kind="refute", target_id="${ev.id}", outcome="confirmed", section="${ev.section}", text="...") 写明不可绕过的硬根因后结束。`,
  )
  return lines.join('\n')
}
