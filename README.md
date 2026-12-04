# LCL (`dsh-preset-lcl`)

> **LCL**（*Link Connect Liquid* / *Lossless Context Layer*）——面向 DeepSeek Harness（DSH）的下一代极简自主攻防编排框架。

## 核心设计思想

1. **延续 Sapper 战地编排，充分信任模型智能**：指挥官（`depth=0`）只调度不亲打，先易后难、先快探再多假设并行扇出、实时广播突破；砍掉繁杂的业务流程状态机、`team_task_*` 账本税与 36 个冗余工具动作，核心作战代码零外部运行时依赖。
2. **神经元无损 Markdown 记忆（`.lcl/`）**：
   - 底层 `events.jsonl` 只追加不可变事实 + `raw/` 原始输出，**零 AI 转写、100% 无损**；
   - 表层确定性编译为 1 篇动态激活 Markdown 档案（`state.md` 与自动注入看板）：热区原文展开、冷区无损折叠为 1 行索引、命中实体/指纹或调 `lcl_read` 自动**突触再激活**；
   - 全员（指挥官 + 所有干员）同源共享**在跑队友表**与**⛔ 已证伪死路**，彻底消除盲撞与重复踩坑。
3. **死路反证机制（Dead-End Refutation）**：遇到 WAF、过滤、沙箱、权限校验等高价值拦截死路时，自动标记 `⚡ 待反证` 并引导指挥官扇出 **1 次全新干净上下文（Clean-Context）的 `high` 档反证子代理**专门推翻死路、寻找绕过活路；纯物理噪音（端口关闭/常规 404）直接归档不浪费 Token。
4. **3 态物理执行生命周期（无认知状态机）**：
   - `RUNNING`：单条 Shell 命令物理硬钳制 `<= 90s`，进度感知时间盒；
   - `CONCLUDING`：超时或停滞时**不直接强杀**，先切 25 秒只读收口态锁定执行工具、强制 `lcl_write` 落盘后再终止，保证零成果丢失；
   - `STOPPED`：Flag 达到目标数量或 `complete` 即秒级硬刹车，中止全部在跑干员。
5. **无人值守目标续航（Unattended Autonomy）**：一旦通过 `lcl_write(kind="init", ...)` 建立目标，自动进入无人值守模式——屏蔽 `ask_user_question` 人工打断，通过 `onTurnStopping` 自动驱动持续推进与死路反证，并在上下文压缩后无缝回注无损档案，直到目标达成。

## 快速验证

```bash
npm run typecheck
npm test
```

## 仅有的 2 个原生工具

- `lcl_write`：`init` / `finding` / `cred` / `deadend` / `refute` / `flag` / `complete` / `reopen` / `override`
- `lcl_read`：按 `section` 突触再激活展开全文 / 按 `refute_id` 生成反证任务简报 / 按 `query` 无损检索与同族 Pattern 召回 / 按 `raw` 安全读取原始日志
