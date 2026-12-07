# LCL (`dsh-preset-lcl`) v1.7.0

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

## 极简 4 个原生工具

- `lcl_write`：`init` / `finding` / `cred` / `primitive` / `deadend` / `refute` / `flag` / `claim` / `verify` / `complete` / `blocked` / `env_reset` / `reopen` / `override`
- `lcl_read`：按 `lcl://...` 伪协议无损读取动态视图与离线知识库（支持多态 ID 直达 `lcl://<任意ID>` 如 `lcl://o01` / `lcl://e001` / `lcl://e007.txt`，核心入口 `lcl://graph`、`lcl://scope`、`lcl://matrix`、`lcl://kb/search?q=<词>`，按需环境探测 `lcl://env` 与自解释目录 `lcl://help`；普通文件与 `.lcl/raw/` 亦可用原生 `read`/`grep`/`bash` 直接读取）
- `lcl_shell`：战役级持久共享终端池（底层由原生 `tmux` 驱动，看板暴露真实 `tmuxSession` 供 `bash` 无缝接管）
- `lcl_eval`：战役级持久化 Python 3 REPL（OS fd 1 隔离防 C 扩展污染，兼容 `r2pipe`/`pwntools`/`z3`）

## 领域无关实体图谱与声明式边界（`lcl://scope` · `lcl://graph` · `lcl://obj` · `lcl://matrix`）

LCL 内核零领域硬编码，通过统一 `lcl://` 伪协议与可插拔声明式 `ScopeRule[]`（由外部驱动或 `init` 按场景注入）提供三层闭环资产治理：

- **实体与视点定位符解耦**：逻辑实体使用稳定短句柄（`lcl://obj/o01`…，跨 `envEpoch` 不变），定位符按 `(context, canonicalKey, envEpoch)` 隔离（如 `root` vs `via:o01`、`fs:o01`、`tenant:A`），显式 `alias_of` 支持多网卡/多路径无损归并；
- **一等有向关系与正交状态**：`contains` / `reaches` / `derives` / `aliases` 四类关系边 + 正交状态轴（`scope: root|in_scope|infra|quarantined` × `coverage: unexplored|active|exhausted`），彻底杜绝「出过单个交付物就被标 `done`」的状态塌陷；
- **单一事实源边界引擎（`evaluateScope`）**：`guard.ts`（执行前拦截）、`lcl_write`（写入归属隔离与越界 Flag 短路）、`world.ts`（动量与覆盖率矩阵过滤）共用同一套纯函数，支持 `exact` / `prefix` / `suffix` / `regex` / `cidr` / `inherited_from(requireCapability)` 规则，适用于网段、云账号/ARN、固件/二进制与多模块代码仓等任意领域。

## 离线渗透知识库（`kb/` · `lcl://kb/...`）

内置 `ctf-pentest-kit` 全量离线知识库（1072 条预建索引：2 个主 SOP、202 个安全 Skill、Kali 中文工具手册、PayloadsAllTheThings、478 条 GTFOBins），零新增工具、零 System Prompt 膨胀：

- **按需无损检索**：支持中英文同义检索、行号切片（`#L1-L120`）与正则过滤（`?pattern=...`），且在 `.lcl/` 初始化前即可直接查阅；
- **轻突触推荐**：当看板或反证任务卡（`buildRefuterBrief`）命中高置信技术/漏洞指纹时，仅附 1 行精准 `lcl://kb/...` 句柄，绝不自动塞正文；
- **可配置覆盖**：`LCL_KB_DIR=/path` 覆盖知识库目录（`off` 禁用），`~/.dsh/lcl-kb/` 自动叠加个人自定义 Skill，`LCL_KB_HINTS=off` 关闭看板/反证卡自动推荐，`npm run build:kb` 重建 `kb/index.json`。

## 容器镜像与攻防工具链（`docker/Dockerfile`）

自包含镜像（`node:24-bookworm-slim` 基座），按档位构建，默认 `full`：

```bash
# 全量（含 AD / Windows / LDAP / 反序列化 / 预编译二进制 / 字典）
docker build -f docker/Dockerfile -t lcl-agent:full .

# 极简内核（仅基础网络与协议诊断，秒级构建）
docker build -f docker/Dockerfile --build-arg LCL_TOOLSET=minimal -t lcl-agent:minimal .

# 全量但去掉取证/无线/图形杂项与预编译二进制/字典
docker build -f docker/Dockerfile --build-arg LCL_EXTRA_TOOLS=0 -t lcl-agent:lean .
```

工具分层（`full` 档）：

| 分类 | 代表工具 |
| --- | --- |
| AD / Kerberos / LDAP | `impacket`、`certipy-ad`、`nxc`(NetExec)、`enum4linux-ng`、`ldapdomaindump`、`ldeep`、`smbmap`、`smbclient`、`rpcclient`、`kinit`/`klist`、`ldapsearch`、`kerbrute`、`mitm6`、`coercer`、`adidnsdump` |
| Windows 远程执行 | `evil-winrm`、`pypsrp`、`requests-ntlm`、`freerdp2-x11`、`wmiexec`/`smbexec`/`psexec`（impacket） |
| 凭据窃取 / 横向 | `Responder`（官方源码）、`pypykatz`、`donpapi`、`lsassy`、`pywerview`、`aclpwn`、`gpp-decrypt` |
| 反序列化 Payload | `ysoserial`（Java，SHA-256 校验）、`ysoserial-net`（.NET via mono） |
| 口令破解 | `hashcat`（CPU OpenCL）、`john`、`hydra`、`medusa` |
| Web | `sqlmap`、`ffuf`、`gobuster`、`feroxbuster`、`nuclei`、`whatweb`、`wfuzz`、`dirb`、`nikto`、`wpscan`、`dirsearch`、`arjun`、`commix`、`xsstrike`、`wafw00f`、`sslyze` |
| 侦察 | `httpx`、`subfinder`、`katana`、`dnsx`、`naabu`、`gau` |
| 隧道 / 代理 | `chisel`、`ligolo-agent`、`sshuttle`、`proxychains4`、`socat`、`ncat` |
| 固件 / 二进制 / Pwn | `binwalk`、`unblob`、`squashfs-tools`、`jefferson`、`ubi_reader`、`pwntools`、`ropper`、`capstone`、`keystone-engine`、`unicorn`、`qemu-user-static`、`gdb-multiarch`、`patchelf`、`upx` |
| 取证 / 隐写 | `steghide`、`foremost`、`sleuthkit`、`exiftool`、`volatility3`、`imagemagick`、`tesseract-ocr` |
| 提权枚举 / 字典 | `linpeas.sh`、`pspy64`、`rockyou.txt`、SecLists 常用子集（`WORDLISTS=/opt/lcl-tools/wordlists`） |
| Windows 侧二进制（`$LCL_WIN`） | `mimikatz`、`Rubeus`、`SharpHound`、`Certify`、`Seatbelt`、`SharpUp`、`SharpDPAPI`、`SharpWMI`、`SharpRDP`、`SharpGPOAbuse`、`ADSearch`、`Inveigh`、`SharpChisel`、`SharpKatz`、`SharpSCCM`、`SharpMove`、`SharpTask`、`SharpSQLPwn`、`SharpLAPS`、`SharpChromium`、`SharpSecDump`、`PrintSpoofer`、`GodPotato`、`winPEASany`/`winPEASx86`、`kerbrute.exe` |

架构说明：`feroxbuster`/`nuclei`/`chisel`/`ligolo-agent`/`httpx`/`subfinder`/`katana`/`dnsx`/`gau`/`upx` 按 `TARGETARCH` 自动选 amd64 或 arm64 产物；`kerbrute`/`pspy64`/`naabu`/NetExec 无 arm64 产物，arm64 构建时自动跳过并打印提示。Linux 可执行与字典落在 `/opt/lcl-tools/{bin,wordlists}` 并已加入 `PATH`；Windows PE/.NET 二进制落在 `/opt/lcl-tools/win`（`$LCL_WIN`），供 `lcl_shell` 上传到目标执行。

## 外部裁判协议（`.lcl/verdicts.jsonl`）

单向只追加，由评测驱动/CI 写入，Agent 只读：

```jsonc
{"type":"env_reset","envEpoch":2,"source":"tsecbench","ts":"..."}
{"type":"claim_verdict","envEpoch":2,"flag":"FLAG{...}","accepted":true,"verifiedCount":3,"expectedCount":6,"ts":"..."}
{"type":"claim_verdict","envEpoch":2,"flag":"FLAG{...}","accepted":false,"reason":"wrong","ts":"..."}
{"type":"campaign_status","envEpoch":2,"status":"completed","verifiedCount":6,"expectedCount":6,"ts":"..."}
```

`campaign_status` 支持 `active` / `completed` / `blocked` 三态；`active` 可覆盖本地完成态用于人工重新打开战役。
