#!/usr/bin/env bash
set -euo pipefail

# 单命令启动 LCL TSecBench All-in-One 容器（VPN + 全量安全工具链 + KB + DSH + LCL + bench_lcl.py）
# 用法：
#   BENCHMARK_TOKEN=... BENCHMARK_BASE_URL=https://tsecbench.zc.tencent.com \
#     ./run-allinone.sh /path/to/task_xxx_vpn_config.ovpn [bench|preflight|shell]

OVPN_HOST_PATH="${1:?Usage: $0 <path-to-ovpn> [bench|preflight|shell]}"
MODE="${2:-bench}"
CONTAINER_NAME="${LCL_CONTAINER_NAME:-lcl-tsecbench-allinone}"
WORK_DIR="${LCL_HOST_WORKDIR:-${PWD}/allinone-run}"

if [[ ! -f "$OVPN_HOST_PATH" ]]; then
  echo "Missing OVPN file: $OVPN_HOST_PATH" >&2
  exit 1
fi

mkdir -p "$WORK_DIR/campaign" "$WORK_DIR/logs"
chmod 700 "$WORK_DIR" "$WORK_DIR/campaign"

if docker container inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
  docker rm -f "$CONTAINER_NAME" >/dev/null
fi

OVPN_DIR="$(cd "$(dirname "$OVPN_HOST_PATH")" && pwd)"
OVPN_FILE="$(basename "$OVPN_HOST_PATH")"

EXTRA_FLAGS=(-d)
if [[ "$MODE" == "preflight" ]]; then
  EXTRA_FLAGS=(--rm)
elif [[ "$MODE" == "shell" ]]; then
  EXTRA_FLAGS=(--rm -it)
fi

docker run "${EXTRA_FLAGS[@]}" \
  --name "$CONTAINER_NAME" \
  --cap-add NET_ADMIN \
  --device /dev/net/tun \
  --add-host=host.docker.internal:host-gateway \
  -v "$OVPN_DIR:/run/tsecbench:ro" \
  -v "$WORK_DIR:/workspace" \
  -e "OVPN_CONFIG=/run/tsecbench/$OVPN_FILE" \
  -e "BENCHMARK_TOKEN=${BENCHMARK_TOKEN:-}" \
  -e "BENCHMARK_BASE_URL=${BENCHMARK_BASE_URL:-https://tsecbench.zc.tencent.com}" \
  -e "LCL_PARALLEL=${LCL_PARALLEL:-3}" \
  -e "LCL_TOTAL_MINUTES=${LCL_TOTAL_MINUTES:-355}" \
  -e "LCL_ONLY_CODES=${LCL_ONLY_CODES:-}" \
  -e "LCL_FIRST_CODES=${LCL_FIRST_CODES:-}" \
  -e "LCL_RELAY_UPSTREAM=host.docker.internal:28180" \
  lcl-tsecbench:all-in-one "$MODE"
