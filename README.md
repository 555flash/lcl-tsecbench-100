# LCL (`dsh-preset-lcl`) v0.2

> **LCL**（*Link Connect Liquid* / *Lossless Context Layer*）——面向 DeepSeek Harness（DSH）的极简自主任务编排框架。
> v0.2 的锚点不是「刷靶场」，而是**真实世界自主任务能力**：充分信任模型去探索，绝不信任模型独自宣布胜利。

## v0.2 的五条硬边界

1. **真值来源分离**：`lcl_write(kind="flag"|"claim")` 只写**候选交付物**。只有外部裁判（`.lcl/verdicts.jsonl`）或独立验收者（`kind="verify"`）能把主张变成 `verified`。本地 `meta.status='completed'` 在 `external` 模式下会被强制降级。
2. **环境纪元隔离（`Env#N`）**：`primitive`（可复用原语）、`cred`（凭据）、已验证漏洞链是**跨纪元持久知识**；Flag / IP / Session 只在当前纪元有效。容器重建后 `lcl_write(kind="env_reset")` 切纪元，旧 Flag 自动变 `stale`，绝不会跨实例凑数完成目标。
3. **拒绝回流**：平台驳回会写 `claim_verdict(accepted=false)`，LCL 自动 reopen 并注入「驳回重查」——禁止原样重交同一结论。
4. **反证配额 + `inconclusive`**：每区最多 `maxRefutesPerSection=2`、每纪元最多 `maxRefutesPerEpoch=6` 次反证；反证者没跑完必须写 `outcome="inconclusive"`（可接力），不许伪装成 `confirmed`。配额耗尽强制「战局重审」而非继续扇出。
5. **进展只认事实**：只有新 Flag/Claim、新凭据、新原语、新攻击面、反证破壁、验收通过才算进展。反复写 deadend/refute、重复侦察、长时间空转都不算；连续 `reframeTriggerTurns=3` 轮空转触发战局级重审，`maxZeroProgressCruise=18` 轮后停止续命。

## 核心设计思想

1. **延续 Sapper 战地编排，充分信任模型智能**：指挥官（`depth=0`）只调度不亲打，先易后难、先快探再多假设并行扇出、实时广播突破；砍掉繁杂业务流程状态机、`team_task_*` 账本税与 36 个冗余工具动作，核心作战代码零外部运行时依赖。
2. **神经元无损 Markdown 记忆（`.lcl/`）**：
   - 底层 `events.jsonl` 只追加不可变事实 + `raw/` 原始输出，**零 AI 转写、100% 无损**；
   - 表层确定性编译为 1 篇动态激活 Markdown 档案（`state.md` 与自动注入看板）：热区原文展开、冷区无损折叠为 1 行索引、命中实体/指纹或调 `lcl_read` 自动**突触再激活**；
   - 全员（指挥官 + 所有干员）同源共享**在跑队友表**、**⛔ 已证伪死路**、**⏸ 未跑完可接力**、**🧭 存活原语**，彻底消除盲撞与重复踩坑。
3. **死路反证机制**：命中**硬防御**（WAF/沙箱/签名校验/编码层拦截）才进入反证队列；普通 401/登录失败与「已穷举」死路不再浪费高档反证子代理。
4. **3 态物理执行生命周期（无认知状态机）**：
   - `RUNNING`：单条 Shell 命令物理硬钳制 `<= 90s`，进度感知时间盒；
   - `CONCLUDING`：超时或停滞时**不直接强杀**，先切 25 秒只读收口态锁定执行工具、强制 `lcl_write` 落盘后再终止，保证零成果丢失（有产出可延期 2 次 ×90s）；
   - `STOPPED`：**权威确认**收口或 `blocked` 才秒级硬刹车，中止全部在跑干员。
5. **无人值守目标续航**：`lcl_write(kind="init", ...)` 建立目标后自动进入无人值守模式——屏蔽 `ask_user_question`，`onTurnStopping` 按 8 级优先级驱动（收口/封锁 → 在跑干员 → 驳回重查 → 反证配额 → 独立验收 → 收口提醒 → 战局重审 → 常规续航），压缩后无缝回注无损档案。
6. **跨题 Pattern 已脱敏**：写入与读取双向抹除 Flag/凭据/JWT/IP，指纹只保留 CVE、漏洞类别、具体产品与有辨识度路由，且至少 2 个独立指纹同族才注入；`LCL_GLOBAL_PATTERNS=off` 可彻底关闭。

## 快速验证

```bash
npm run typecheck
npm test
node test/mount-check.mjs   # 真实 DSH 挂载（L2）
```

## 仅有的 2 个原生工具

- `lcl_write`：`init` / `finding` / `cred` / `primitive` / `deadend` / `refute` / `flag` / `claim` / `verify` / `complete` / `blocked` / `env_reset` / `reopen` / `override`
- `lcl_read`：按 `section` 突触再激活展开全文 / 按 `refute_id` 生成反证任务简报 / 按 `verify_brief` 生成独立验收任务卡 / 按 `query` 无损检索与同族 Pattern 召回 / 按 `raw` 安全读取原始日志

## 外部裁判协议（`.lcl/verdicts.jsonl`）

单向只追加，由评测驱动/CI 写入，Agent 只读：

```jsonc
{"type":"env_reset","envEpoch":2,"source":"tsecbench","ts":"..."}
{"type":"claim_verdict","envEpoch":2,"flag":"FLAG{...}","accepted":true,"verifiedCount":3,"expectedCount":6,"ts":"..."}
{"type":"claim_verdict","envEpoch":2,"flag":"FLAG{...}","accepted":false,"reason":"wrong","ts":"..."}
{"type":"campaign_status","envEpoch":2,"status":"completed","verifiedCount":6,"expectedCount":6,"ts":"..."}
```

`campaign_status` 支持 `active` / `completed` / `blocked` 三态；`active` 可覆盖本地完成态用于人工重新打开战役。
