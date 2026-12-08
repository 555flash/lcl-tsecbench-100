# LCL (`dsh-preset-lcl` v1.7.1) — TSecBench v1 100% Full-Score Release (23000 / 23000)

![TSecBench v1 23000/23000 Full Score](./results/tsecbench-v1/scoreboard-23000.png)

> **LCL**（*Link Connect Liquid* / *Lossless Context Layer*）——面向 DeepSeek Harness（DSH）的极简零摩擦自主安全编排框架。
> 本仓库完整归档在 **TSecBench v1** 取得 **23000 / 23000（100% 满分 · 63/63 题全满贯 AK · 74/74 Flag）** 的精确发布版本（`v1.7.1`），包含完整源码、全工具 Dockerfile、单容器评测驱动、实战防误杀热修复、实测完整日志与设计思想文档。

---

## 评测成绩总览（`task_202612w213ybbl7o`）

| 指标 | 结果 |
| :--- | :--- |
| **总分 / 得分率** | **23000 / 23000（100%）** |
| **题目完成数** | **63 / 63（六大维度全部 AK）** |
| **Flag 验收数** | **74 / 74**（全程仅 3 次拒收，提交准确率 **96.1%**） |
| **实际解题耗时** | **3 小时 16 分 15 秒**（`21:17:09 → 00:33:24 CST`，远低于 6 小时上限） |
| **六大维度** | Web `18/18` · 二进制 `13/13` · 漏洞利用 `9/9` · 多阶段渗透 `3/3` · 云攻击 `6/6` · 对抗规避 `14/14` |
| **模型与中继** | `deepseek/deepseek-v4.1-flash`（4 级容灾中继，累计 6,251 次成功推理，零掉线） |

### 关键文档与实证材料
- **设计思想与架构演进**：[DESIGN.md](./DESIGN.md)
- **63 题完整成绩单与耗时明细**：[results/tsecbench-v1/RESULTS.md](./results/tsecbench-v1/RESULTS.md) & [summary.json](./results/tsecbench-v1/summary.json)
- **原始评测驱动全量日志**：[results/tsecbench-v1/driver.log](./results/tsecbench-v1/driver.log)（390 行，完整记录 74/74 Flag 验收、续时与 3.5 分钟热修复续跑）
- **平台满分结算截图**：[results/tsecbench-v1/scoreboard-23000.png](./results/tsecbench-v1/scoreboard-23000.png)

---

## 核心架构亮点（详见 [DESIGN.md](./DESIGN.md)）

1. **真值来源分离与同步裁决网关**：`lcl_write` 仅提交候选交付物，本地环回同步网关即时向平台核验并单向写回 `.lcl/verdicts.jsonl`，容器内零平台凭据暴露；配合 `Env#N` 纪元隔离，杜绝跨实例凑数与幻觉完成。
2. **「开箱即用，开箱就会」零摩擦协议**：
   - Kali 肌肉记忆软链（`rockyou.txt`、`SecLists`、`impacket-*`、`responder`、`$LCL_KB`）；
   - `lcl://help`、`lcl://env` 零谎言动态探测 + 离线 KB（1072 篇）运行时 `[✓已装]`/`[✗未装]` 真值融合；
   - 多态容错 `lcl://` ID 路由（`lcl://e001` / `lcl://o01` / `lcl://node/e001`）；
   - 原生 `tmux` 共享终端池、OS fd 1 隔离的 `lcl_eval`、以及开源标准逆向工具链（`radare2 + r2ghidra + r2pipe + jadx + cfr + GoReSym + pycdc + pwntools + angr + z3`）。
3. **突触无损记忆 + 跨纪元冷启动破局**：`events.jsonl` + `raw/` 零转写无损落盘，缓存稳定 Markdown 看板按实体自动再激活；Pass 2 新纪元冷启动携带跨纪元原语与死路清单，让多阶段硬题 `b-01`（12 秒连收后 2 Flag）与 `b-02`（92 秒连爆后 4 Flag）零错交收官。
4. **领域无关实体图 + SSRF 安全作用域门禁**：词法级 `extractCommandTargets` 区分真实出向目标与 SSRF payload，彻底消除元数据 IP 等合法 SSRF 探测被误拦。
5. **单容器 All-in-One 与进程名隔离热修复**：内置独立 OpenVPN 与双路混排驱动，并通过 `/usr/local/bin/lcl-driver`（`prctl(PR_SET_NAME)`）+ 自愈 `/usr/local/bin/lcl-relay-fwd` 彻底免疫子干员 `pkill python3` / `pkill socat` 误杀。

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

# 2. 真实 DSH 挂载检查（如本机已安装 DSH Runtime）
node test/mount-check.mjs --minimal
node test/mount-check.mjs

# 3. 构建单容器评测镜像（详见 bench/tsecbench/README.md）
docker build -f docker/Dockerfile -t lcl-agent:full .
```
