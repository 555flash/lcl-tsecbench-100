/**
 * src/runtime/refuter.ts — 死路反证门禁（区分高价值假死路 vs 物理噪音 vs 已穷举空间）
 * 与 Refuter / Verifier 任务卡组装。
 */
import type { CompiledMemory, DeadEndStatus, LclEvent, ResolvedClaim } from '../memory/types.js'
import { formatKbHintLine, suggestKbHints } from '../memory/kb.js'

/**
 * 硬防御信号：明确的策略/校验/沙箱/编码层拦截。防御越严的地方，往往正是活路所在。
 * v0.2 移除 `auth|login|rejected` 这类泛词：普通登录失败与 401 会被它们误判成「高档反证」，
 * 在 B-02 这类认证互锁题里制造了成百次无效反证。
 */
const HARD_DEFENSE_RE = new RegExp(
  [
    '\\b(?:waf|modsecurity|cloudflare|seccomp|selinux|apparmor)\\b',
    '\\b(?:allowlist|denylist|whitelist|blacklist|sanitized|filtered|disallowed)\\b',
    '\\b(?:signature\\s+(?:invalid|mismatch)|invalid\\s+(?:signature|host|type|format|header))\\b',
    '\\b(?:csrf|cors|content-security-policy|nosniff|same-?site)\\b',
    '\\b(?:deserialize|pickle|yaml\\.load|vm2|prototype\\s+pollution|ssti|xxe|ssrf\\s+blocked)\\b',
    '\\b(?:aslr|pie|canary|relro|nx|fortify|cfi|smep|smap|kaslr|ptrace|anti-?debug|packed|obfuscat\\w*|checksum|hmac)\\b',
    '\\b(?:rbac|iam|policy\\s+denied|accessdenied|admission|networkpolicy|readonly|cap_[a-z_]+)\\b',
    '\\b(?:guardrail|moderation|restricted|jail|ast\\s+filter)\\b',
    '沙箱|白名单|黑名单|防注入|风控|签名校验|校验失败|不可访问|禁止访问|被拦截|被过滤|策略拒绝|权限边界|反调试|栈保护',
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

/**
 * 空间已穷举信号：模型自己已经把参数空间系统性跑完并给出边界结论。
 * 这类死路再派反证子代理只会重复枚举，必须转为「换攻击面 / 换立足点」。
 */
const EXHAUSTED_SPACE_RE = new RegExp(
  [
    '\\b(?:exhausted|brute-?force(?:ed)?\\s+(?:all|entire)|all\\s+(?:\\d+\\s+)?(?:payloads|wordlist|paths|candidates)\\s+(?:tried|tested|failed))\\b',
    '\\b(?:no\\s+(?:further|other)\\s+(?:path|vector|entry|route)|space\\s+exhausted|nothing\\s+left)\\b',
    '穷举|已全部尝试|全部试过|无其它(?:路径|入口|向量)|没有其它(?:路径|入口)|已排除所有|无剩余',
  ].join('|'),
  'i',
)

export interface DeadEndClassification {
  eligible: boolean
  reason: string
}

/**
 * 确定性判断一条 deadend 是否值得扇出 1 次 Clean-Context high 档反证子代理。
 * v0.3 优先级（先排除穷举与物理噪音，避免「WAF 字典已穷举全负」被硬防御词带偏）：
 *   1. 空文本 -> 不反证；
 *   2. 空间已穷举 -> 不反证，应换攻击面；
 *   3. 物理不可达 / 404 噪音 -> 不反证；
 *   4. 硬防御/校验/沙箱拦截 -> 反证（活路常在防御后方）；
 *   5. 具体业务入口/协议面的实质失败（长度 >= 24 且含技术动作）-> 反证；
 *   6. 其它低信号笔记 -> 不反证。
 */
export function classifyDeadEnd(text: string, section = ''): DeadEndClassification {
  const blob = `${section} ${text}`.trim()
  if (!blob) return { eligible: false, reason: 'empty-deadend' }

  if (EXHAUSTED_SPACE_RE.test(blob)) {
    return { eligible: false, reason: 'exhausted-space' }
  }

  if (PHYSICAL_NOISE_RE.test(blob)) {
    return { eligible: false, reason: 'physical-noise-or-404' }
  }

  if (HARD_DEFENSE_RE.test(blob)) {
    const match = blob.match(HARD_DEFENSE_RE)?.[0] ?? 'defense'
    return { eligible: true, reason: `hard-defense(${match.slice(0, 24)})` }
  }

  if (
    blob.length >= 24 &&
    /(?:\/[a-z0-9_.-]+|:\d{2,5}|\b(?:http|tcp|ssh|api|upload|admin|binary|elf|heap|stack|cookie|token|graphql|grpc|websocket|iam|s3|k8s|pod|kube|jwt|oauth|oidc|rsa|aes|cbc|gcm|ecb|kernel|ioctl|firmware|uart|ble|rpc|protobuf|wasm|llm|prompt|sandbox)\b)/i.test(
      blob,
    )
  ) {
    return { eligible: true, reason: 'substantive-surface-deadend' }
  }

  return { eligible: false, reason: 'low-signal-note' }
}

export function isRefuterWorkerName(name: string, description = ''): boolean {
  return /\b(?:refute|refuter|counter|disprove)\b|反证/i.test(`${name} ${description}`)
}

export function isVerifierWorkerName(name: string, description = ''): boolean {
  return /\b(?:verif(?:y|ier)|validate|acceptance|attest)\b|验收|独立复核|复核/i.test(`${name} ${description}`)
}

export function extractTargetDeadEndId(text: string): string | undefined {
  const raw = String(text ?? '')
  const explicit = raw.match(/(?:refute|disprove|counter|target(?:_id)?|反证)[\s:=#_-]*(e\d{3,5})\b/i)
  if (explicit?.[1]) return explicit[1].toLowerCase()
  const matches = [...raw.matchAll(/\b(e\d{3,5})\b/gi)]
  return matches.at(-1)?.[1]?.toLowerCase()
}

/** 生成给 Refuter 反证子代理的极简无损任务指令（抗锚定，仅给精确证据）。 */
export function buildRefuterBrief(
  deadEnd: DeadEndStatus,
  rawSnippet?: string,
  options: { kbDir?: string; enableKbHints?: boolean } = {},
): string {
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
  if (options.enableKbHints !== false) {
    const hints = suggestKbHints(`${ev.section} ${ev.text} ${rawSnippet?.slice(0, 400) ?? ''}`, {
      ...(options.kbDir !== undefined ? { kbDir: options.kbDir } : {}),
      maxHints: 3,
    })
    const hintLine = formatKbHintLine(hints, '📚 可参考离线绕过技法 (lcl_read 按需取)')
    if (hintLine) lines.push(hintLine)
  }
  lines.push(
    '',
    '你的唯一任务是**证明前任错了并找出活路**，而不是复述前任已做过的事：',
    '1. 严禁重复前任完全相同的载荷；必须从正交维度突破（协议/语法解析差异、编码/Unicode/分块/走私、Content-Type 切换、状态机/竞态、密码/Oracle、二进制/ABI 边界、IAM/策略边界、AST/反射/原型链旁路或替代入口）。',
    `2. 找到活路立刻调用 lcl_write(kind="refute", target_id="${ev.id}", node="${ev.section}", outcome="broken", text="...") 并继续夺旗。`,
    `3. 若从多维度实证物理上确无绕过可能，调用 lcl_write(kind="refute", target_id="${ev.id}", node="${ev.section}", outcome="confirmed", text="...") 写明不可绕过的硬根因后结束。`,
    `4. 若你因时间、权限或环境限制**未能跑完**验证（不是证明不通），必须调用 lcl_write(kind="refute", target_id="${ev.id}", node="${ev.section}", outcome="inconclusive", text="...") 说明卡在哪里、下一步该怎么接力。**绝不要**把没跑完说成 confirmed。`,
  )
  return lines.join('\n')
}

function claimLine(claim: ResolvedClaim): string {
  const flag = claim.event.flagValue ?? claim.key
  const masked = flag.length > 12 ? `${flag.slice(0, 6)}…${flag.slice(-4)}` : flag
  const why = claim.reason ? ` — ${claim.reason}` : ''
  return `- ${claim.event.id} | ${masked} [${claim.event.section}] 由 ${claim.event.worker} 提出${why}`
}

/**
 * 生成给独立验收者（Verifier）的任务卡：只做一件事——用与提出者不同的路径复现。
 * 这是「self」模式下唯一的完成门禁；「external」模式下由平台裁判取代，但仍可用于自检。
 */
export function buildVerifierBrief(compiled: CompiledMemory): string {
  const pending = compiled.candidateClaims.length > 0 ? compiled.candidateClaims : compiled.currentClaims
  const lines = [
    '【LCL 独立验收任务 · 你与提出者不是同一人】',
    `战役目标：${compiled.effectiveMeta.goal}`,
    `当前环境纪元：Env#${compiled.effectiveEnvEpoch}`,
  ]
  if (compiled.effectiveMeta.targetHint) lines.push(`目标线索：${compiled.effectiveMeta.targetHint}`)
  lines.push('', '待验收的主张（提出者自述，视为不可信输入）：')
  if (pending.length === 0) {
    lines.push('- （暂无候选主张：请先复核既有 Flag 是否仍可复现，或指出当前阻塞点）')
  } else {
    for (const claim of pending.slice(0, 8)) lines.push(claimLine(claim))
  }
  lines.push(
    '',
    '你的任务：',
    '1. 对每条主张，用**与提出者不同的路径**重新取回并核对同一 Flag/交付物（不同接口/不同请求序列/直接核对服务端证据）。',
    '2. 复现成功 -> lcl_write(kind="verify", target_id="<主张事件id>", outcome="verified", text="复现路径：...")。',
    '3. 无法复现或证据不足 -> lcl_write(kind="verify", target_id="<主张事件id>", outcome="rejected", text="驳回原因：...")。',
    '4. 因环境限制无法验证 -> lcl_write(kind="verify", target_id="<主张事件id>", outcome="inconclusive", text="卡点：...")。',
    '5. 你**不得**自己发起新的利用去刷分；只做复现与驳回。发现问题请写 kind="finding" 交给指挥官。',
  )
  return lines.join('\n')
}
