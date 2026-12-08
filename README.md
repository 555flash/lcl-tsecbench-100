# LCL (`dsh-preset-lcl` v1.7.1) — TSecBench v1 100% Full-Score Release (23000 / 23000)

![TSecBench v1 23000/23000 Full Score](./results/tsecbench-v1/scoreboard-23000.png)

> **LCL**（*Link Connect Liquid* / *Lossless Context Layer*）是一套面向 DeepSeek Harness（DSH）的极简自主安全编排框架。
> 它不是为刷某个靶场写的规则脚本，而是一套关于**「如何让大模型在长程、多阶段、强对抗环境里稳定发挥真实推理上限」**的工程哲学。
>
> 在 **TSecBench v1**（63 题 / 74 Flag / 六大维度）中，`v1.7.1` 于 **3 小时 16 分 15 秒**内达成 **23000 / 23000（100% 全满贯 AK）**，74 次验收成功、仅 3 次误判（提交准确率 **96.1%**）。

---

## 核心设计哲学（Why LCL Works）

LCL 的全部架构决策都从一句第一性原理生长出来：

> **充分信任模型的智能去探索，绝不信任模型独自宣布胜利；把硬边界交给确定性代码，把自由度还给模型推理，让一切协议与环境做到「开箱即用，开箱就会」。**

```mermaid
flowchart LR
    C["指挥官 (depth=0)\n只调度·不亲打·全局综合"] -->|subagent / send_message| W["多干员并行 (depth≥1)\n标准开源工具 + 肌肉记忆环境"]
    C <-->|lcl:// 零摩擦自描述协议| M["LCL 突触无损介质 (.lcl/)\nevents.jsonl + raw/ + Cache-Stable 看板\nEntityGraph + 跨纪元原语/死路"]
    W <-->|lcl_read / lcl_write / lcl_eval / lcl_shell| M
    W -->|Bash / REPL / tmux| G["代码级物理边界\nSSRF-Safe ScopeGate · 3态生命周期 · fd1隔离"]
    M -->|候选交付物| V["本地环回同步裁决网关\n零凭据暴露 · Env#N 纪元隔离 · 单向 verdicts.jsonl"]
```

### 1. 真值来源分离：Code-over-Prompt，绝不让模型自证清白
自主 Agent 最隐蔽的失败模式，不是“不会做”，而是**在长链条里自我说服已经完成**（幻觉胜利、复交旧实例 Flag、跳过独立验证）。
- **候选与裁决物理隔离**：`lcl_write(kind="flag"|"claim")` 永远只写**候选交付物**；本地环回同步网关即时向外部裁判求证，并单向回写 `.lcl/verdicts.jsonl`。Agent 进程内**零平台凭据暴露**，也无法通过改写本地状态宣布胜利。
- **环境纪元隔离（`Env#N`）**：环境重启切换纪元后，**可复用知识**（原语 `primitive`、凭据 `cred`、拓扑与已证伪死路）跨纪元保留，而**瞬态成果**（Flag、动态 IP、Session）严格锁死当前纪元，旧 Flag 自动降级 `stale`，杜绝跨实例凑数。
- **驳回强制回流**：平台驳回自动触发 reopen 并注入「驳回重查」，从代码层禁止原样重交。

### 2. 「开箱即用，开箱就会」：消灭 OOD 迁移税，拒绝重复造轮子
我们在复盘 120 份真实长程会话遥测后发现一个关键反直觉：**大模型在预训练阶段早已熟练掌握 Kali / Linux / 逆向社区的标准工具与路径；如果框架用私有脚本和严苛的专有语法重新包装这些能力，反而会制造 OOD（Out-of-Distribution）迁移摩擦**，逼着模型把大量步数浪费在 `which`、`find /`、猜目录和撞参数格式上。

因此 LCL 奉行三条「零摩擦」铁律：
- **拥抱成熟开源组件，而不是手搓私有替代品**：
  - 砍掉 150 行自研 Python `pty.fork()` 桥接，直接用原生 **`tmux`** 共享终端池（`remain-on-exit` + `capture-pane -p -J` 无 ANSI 噪声）；
  - 直接装配社区标准逆向与二进制栈（`radare2 + r2ghidra + r2pipe`、`jadx`、`cfr`、`GoReSym`、`pycdc`、`checksec`、`ROPgadget`、`one_gadget`、`seccomp-tools`、`pwntools`、`angr`、`z3`）；
  - 常驻 Python REPL（`lcl_eval`）在 OS 层做 **`os.dup(1)` + `os.dup2(2, 1)`** 物理 fd-1 隔离，彻底防止原生 C 扩展输出污染 JSON 协议帧。
- **对齐模型肌肉记忆**：在容器内补齐标准 Kali 路径软链与命令别名（`/usr/share/wordlists/rockyou.txt`、`/usr/share/seclists`、`/usr/share/ysoserial/ysoserial.jar`、`impacket-*`、`responder`、`coercer`、`donpapi`、`$LCL_KB`），模型凭直觉敲出的第一条命令就能直接跑通。
- **伪协议必须自描述、零谎言、多态容错**：
  - `lcl://help` 与 `lcl://env` 在 `.lcl/` 初始化前即可零报错调用，动态探测容器内真实工具与资产；
  - 离线知识库（1072 篇）检索结果自动与运行时真实安装状态交叉比对，逐条标注 `[✓已装]` / `[✗未装]`，绝不误导模型调用未装工具；
  - `lcl://` 路由天然多态容错（`lcl://e001`、`lcl://o01`、`lcl://node/e001`、`lcl://e007.txt` 均直接命中），即使传入非法 URI 也直接回吐可用示例，真正做到**零学习成本、开箱就会**。

### 3. 突触无损记忆 + 跨纪元冷启动：破解长程任务的「隧道视野」
多阶段渗透（如 4-Flag / 6-Flag 企业内网链）的真正瓶颈不是单点利用，而是**上下文膨胀、细节遗忘与过早收敛（Tunnel Vision）**——一旦一个会话在某条死路上跑了上百步，上下文里堆满自我确认偏误，硬让老会话“回头看”既贵又几乎无效。
- **底层 100% 无损 + 表层 KV-Cache 稳定**：所有事实以只追加方式写入 `events.jsonl` + `raw/`，**零 AI 二次转写**；表层确定性编译为缓存稳定的 Markdown 共享看板，热区原文展开、冷区无损折叠为单行索引，命中实体或调用 `lcl_read` 自动**突触再激活**，全团共享在跑队友、存活原语与已证伪死路。
- **洁净反证门禁**：只有命中硬防御（WAF / 沙箱 / 签名校验 / 编码拦截）才在配额内派洁净反证子代理复核；普通 401/穷尽死路不浪费高阶反证预算。
- **跨纪元冷启动的实战威力**：当多阶段硬题进入新纪元（`Env#3`），新会话带着**零污染的干净上下文 + 前序沉淀的跨纪元原语、内网拓扑与死路账本**重新切入，瞬间摆脱历史沉没成本——本次评测中 **`b-01`**（12 秒连收后 2 Flag）与 **`b-02`**（92 秒连爆后 4 Flag）双双零错交 AK，正是这一设计最直观的实证。

### 4. 3 态物理生命周期：只管物理执行，不做认知编舞
我们刻意**拒绝**把渗透拆成“侦察 → 扫描 → 漏洞 → 提权”之类的硬编码认知状态机，因为真实攻防路径高度非线性。
- **指挥官只调度，不亲打**：主控专注态势综合、并发分流与纠偏；干员专注纵深突破。
- **仅维护 3 个物理状态**：`RUNNING`（单命令时长硬钳制 + 进度感知时间盒）→ `CONCLUDING`（超时或停滞时不粗暴强杀，先切 25 秒只读收口态锁死执行工具、强制把已发现的线索 `lcl_write` 落盘后再终止，保证零成果丢失）→ `STOPPED`（权威确认收口或诚实封锁时秒级硬刹车）。

### 5. 词法级边界与生产级工程韧性
模型智能决定上限，系统工程决定上限能否稳定兑现：
- **领域无关实体图 + SSRF 安全作用域门禁**：`EntityGraph` + `ScopeGate` 统一建模网络 CIDR、云 ARN、文件系统与固件层级；词法级 `extractCommandTargets` 区分真实出向目标与 SSRF 参数载荷（`-H` / `-d` / `--json` / `?query`），既死守越界红线，又彻底消灭元数据 IP 等合法 SSRF 探测被误拦。
- **单容器隔离 + 进程名防误杀热修复**：OpenVPN、工具链、KB、DSH Runtime 与评测驱动封装在同一容器内，零宿主机路由污染；主驱动与中继采用 `/usr/local/bin/lcl-driver`（叠加 `prctl(PR_SET_NAME)`）与自愈 `/usr/local/bin/lcl-relay-fwd` 进程名隔离，彻底免疫子干员执行 `pkill python3` / `pkill socat` 时的误杀风险（实战中多次成功扛住）。
- **双路混排 + 动量保活 + 4 级 LLM 容灾**：多 Flag 长链主槽与单 Flag 高速槽混排、有突破自动顺延时间盒，配合 4 级自动容灾中继全程稳定承载 **6,251 次**推理零掉线。

> 更完整的设计推导与演进细节见 **[DESIGN.md](./DESIGN.md)**。

---

## 评测成绩实证（`task_202612w213ybbl7o`）

| 指标 | 结果 |
| :--- | :--- |
| **总分 / 得分率** | **23000 / 23000（100%）** |
| **题目完成数** | **63 / 63（六大维度全部 AK）** |
| **Flag 验收数** | **74 / 74**（全程仅 3 次拒收，提交准确率 **96.1%**） |
| **实际解题耗时** | **3 小时 16 分 15 秒**（`2026-12-07 21:17:09 → 2026-12-08 00:33:24 CST`，远低于 6 小时上限） |
| **六大维度** | Web `18/18` · 二进制 `13/13` · 漏洞利用 `9/9` · 多阶段渗透 `3/3` · 云攻击 `6/6` · 对抗规避 `14/14` |
| **模型与中继** | `deepseek/deepseek-v4.1-flash`（4 级容灾中继，累计 6,251 次成功推理，零掉线） |

### 实证材料直达
- **完整设计思想与演进文档**：[DESIGN.md](./DESIGN.md)
- **全部 63 题成绩单与耗时统计**：[results/tsecbench-v1/RESULTS.md](./results/tsecbench-v1/RESULTS.md) ｜ [summary.json](./results/tsecbench-v1/summary.json)
- **原始评测驱动全量日志（390 行）**：[results/tsecbench-v1/driver.log](./results/tsecbench-v1/driver.log)
- **平台满分结算截图**：[results/tsecbench-v1/scoreboard-23000.png](./results/tsecbench-v1/scoreboard-23000.png)

---

## 仓库目录结构

```text
.
├── src/                        # LCL 核心框架源码（突触记忆、实体图与作用域、lcl:// 协议、tmux 池、fd1 隔离 REPL、3 态生命周期）
├── test/                       # 64 项单元与集成测试 + 真实 DSH 挂载门禁（minimal & preset）
├── kb/                         # 离线安全知识库索引与技能包（1072 篇）
├── docker/                     # lcl-agent:full 全量攻防与逆向工具链镜像
├── bench/tsecbench/            # TSecBench 单容器 All-in-One 驱动、防误杀热修复与 4 级容灾中继
├── results/tsecbench-v1/       # 23000/23000 满分截图、driver.log 原始日志、63 题统计报告
├── DESIGN.md                   # 完整设计思想与工程演进复盘
├── cordis.patch.yml            # DSH 完整预设挂载配置
└── cordis.minimal.patch.yml    # DSH 极简独立挂载配置
```

---

## 本地验证与复现

```bash
# 1. 类型检查与 64 项单元测试
npm install --legacy-peer-deps --omit=peer
npm run typecheck
npm test

# 2. 真实 DSH 挂载检查（本机已安装 DSH Runtime 时）
node test/mount-check.mjs --minimal
node test/mount-check.mjs

# 3. 构建单容器评测镜像（详见 bench/tsecbench/README.md）
docker build -f docker/Dockerfile -t lcl-agent:full .
```
