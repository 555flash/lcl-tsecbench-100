#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-bench}"
ROOT="${LCL_BENCH_ROOT:-/opt/lcl-agent/tsecbench}"
CAMPAIGN_DIR="${LCL_CAMPAIGN_DIR:-/workspace/campaign}"
RELAY_UPSTREAM="${LCL_RELAY_UPSTREAM:-host.docker.internal:28180}"
OVPN_CONFIG="${OVPN_CONFIG:-}"
mkdir -p "$CAMPAIGN_DIR" /workspace/logs

if [[ "$MODE" == "shell" || "$MODE" == "bash" ]]; then
  shift
  exec /bin/bash "$@"
fi

# 1. 本地环回转发 127.0.0.1:28180 -> 宿主机 WildWork Relay（容器内零密钥暴露，进程名隔离防误杀并自愈）
RELAY_BIN="/usr/local/bin/lcl-relay-fwd"
if [[ ! -x "$RELAY_BIN" ]]; then
  RELAY_BIN="$(command -v socat)"
fi
if ! curl -fsS --max-time 2 http://127.0.0.1:28180/health >/dev/null 2>&1; then
  (
    while true; do
      "$RELAY_BIN" "TCP-LISTEN:28180,bind=127.0.0.1,fork,reuseaddr" "TCP:${RELAY_UPSTREAM}" >>/workspace/logs/socat-relay.log 2>&1 || true
      sleep 0.2
    done
  ) &
  sleep 0.5
fi

echo "[allinone] checking relay..."
curl -fsS --max-time 10 http://127.0.0.1:28180/health
printf '\n'

# 2. 启动容器内独立 OpenVPN（不污染宿主机路由表，也零 172.19.x 宿主机网桥冲突）
if [[ -n "$OVPN_CONFIG" ]]; then
  if [[ ! -f "$OVPN_CONFIG" ]]; then
    echo "[allinone] ERROR: missing OVPN_CONFIG=$OVPN_CONFIG" >&2
    exit 1
  fi
  echo "[allinone] starting openvpn ($OVPN_CONFIG)..."
  openvpn \
    --config "$OVPN_CONFIG" \
    --auth-nocache \
    --ping-restart 30 \
    --verb 3 \
    --daemon \
    --log /workspace/logs/openvpn.log

  VPN_OK=0
  for _ in $(seq 1 30); do
    if body=$(curl --noproxy '*' --silent --show-error --connect-timeout 3 --max-time 5 http://10.0.100.58 2>/dev/null); then
      if printf '%s' "$body" | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("status") == "ok" else 1)' 2>/dev/null; then
        echo "[allinone] VPN connected: $body"
        VPN_OK=1
        break
      fi
    fi
    sleep 2
  done
  if [[ "$VPN_OK" != "1" ]]; then
    echo "[allinone] ERROR: VPN failed to connect" >&2
    tail -n 40 /workspace/logs/openvpn.log >&2 || true
    exit 1
  fi
fi

# 3. 预检（Node / LCL Bundle / KB / 工具链 / TSecBench API）
echo "[allinone] running preflight..."
node --version
node -e "import('${LCL_BUNDLE_DIR}/index.js').then((m) => console.log('LCL_BUNDLE_OK kb=' + m.loadKbIndex().total + ' scope=' + (typeof m.evaluateScope === 'function')))"
echo -n "[allinone] tools sample: "
for t in nmap sqlmap ffuf nuclei httpx evil-winrm impacket-psexec nxc certipy responder chisel binwalk gdb-multiarch openvpn; do
  if command -v "$t" >/dev/null 2>&1; then printf "OK:%s " "$t"; else printf "MISS:%s " "$t"; fi
done
printf '\n'

if [[ -n "${BENCHMARK_TOKEN:-}" && -n "${BENCHMARK_BASE_URL:-}" ]]; then
  python3 - <<'PY'
import json, os, urllib.request
url = os.environ['BENCHMARK_BASE_URL'].rstrip('/') + '/openapi/v1/challenges'
req = urllib.request.Request(url, headers={'BENCHMARK_TOKEN': os.environ['BENCHMARK_TOKEN']})
with urllib.request.urlopen(req, timeout=30) as r:
    data = json.load(r)
active = [x['unique_code'] for x in data if x.get('container_status') not in (None, 'stopped')]
print('TSECBENCH_API_OK challenges=', len(data), 'active=', active)
PY
fi

if [[ "$MODE" == "preflight" ]]; then
  echo "[allinone] PREFLIGHT_ALL_OK"
  exit 0
fi

# 4. 启动全自动 TSecBench 评测驱动（独立进程名 lcl-driver，隔离干员 pkill python3 误杀，接收 docker stop SIGTERM）
DRIVER_BIN="/usr/local/bin/lcl-driver"
if [[ ! -x "$DRIVER_BIN" ]]; then
  DRIVER_BIN="python3"
fi
echo "[allinone] launching bench_lcl.py via $DRIVER_BIN (parallel=${LCL_PARALLEL:-3}, minutes=${LCL_TOTAL_MINUTES:-355})..."
exec > >(tee -a /workspace/logs/driver.log) 2>&1
exec "$DRIVER_BIN" -u "$ROOT/bench_lcl.py"
