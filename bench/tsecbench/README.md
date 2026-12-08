# TSecBench All-in-One Harness (`dsh-preset-lcl`)

该目录包含完整复现 TSecBench **`63/63` 题、`74/74` Flag、`23000/23000`（100% 满分，3 小时 16 分钟）** 的单容器评测驱动与运行时热修复：

## 目录结构

- `bench_lcl.py`：TSecBench 全自动评测调度器
  - 本地环回同步裁决网关（容器内零平台凭据泄露）
  - 跨纪元状态切换（`Env#N`）与双路混排 + 动量续时
  - `LCL_ONLY_CODES` / `LCL_FIRST_CODES` 定向筛选与优先调度
  - `prctl(PR_SET_NAME, "lcl-driver")` 进程名隔离，免疫子干员 `pkill python3` 误杀
- `run-lcl.mjs`：DSH Runtime 挂接器（校验并复用 `evaluateCampaignClosure` 权威收口契约）
- `tsec-provider.patch.yml`：DSH 模型路由补丁（指向 `http://127.0.0.1:28180/v1` 本地容灾中继，零密钥明文）
- `Dockerfile.allinone`：基于 `lcl-agent:full` 叠加 OpenVPN、DSH Runtime、驱动与进程隔离软链（`/usr/local/bin/lcl-driver`、`/usr/local/bin/lcl-relay-fwd`）
- `entrypoint-allinone.sh`：容器入口（`lcl-relay-fwd` 自动拉起环回转发 + 容器独立 OpenVPN + 预检 + `lcl-driver` 主进程）
- `run-allinone.sh`：单命令启动脚本
- `wildwork-relay.mjs`：宿主机 4 级容灾中继（`workbuddyai` → `workbuddy` → `qwenwork` → `commandcode-goat`，凭据仅从环境变量或 `~/.dsh/` 读取）

## 构建与运行

```bash
# 1. 构建底座全工具镜像（在仓库根目录）
docker build -f docker/Dockerfile -t lcl-agent:full .

# 2. 准备 allinone 构建上下文（将 runtime/node_modules 与本目录复制到同一上下文目录）
docker build -f Dockerfile.allinone -t lcl-tsecbench:all-in-one <allinone-ctx>

# 3. 宿主机启动容灾中继（监听 28180）
node bench/tsecbench/wildwork-relay.mjs

# 4. 启动全自动单容器评测
BENCHMARK_TOKEN="<token>" \
BENCHMARK_BASE_URL="https://tsecbench.zc.tencent.com" \
LCL_PARALLEL=3 \
LCL_TOTAL_MINUTES=355 \
  ./bench/tsecbench/run-allinone.sh /path/to/task_vpn_config.ovpn bench
```

可选定向调度环境变量：
- `LCL_FIRST_CODES="b-02,b-03,a-03,c-02,c-03,e3-04"`：指定题目置顶优先攻克，完成后无缝续跑剩余题目
- `LCL_ONLY_CODES="b-02,b-03"`：仅运行指定题目
