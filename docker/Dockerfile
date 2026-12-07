# LCL v1.0 自包含容器化评测运行时模板
# 构建上下文应包含 dsh-preset-lcl 与预置 runtime/node_modules（通过 build-arg 或挂载传入）。
FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LCL_HOME=/opt/lcl-agent \
    DSH_HOME=/opt/lcl-agent/dsh-home \
    DSH_TELEMETRY_DISABLED=1 \
    DSH_PERMISSION_MODE=danger-full-access \
    LCL_GLOBAL_PATTERNS=off \
    LCL_VERIFICATION_MODE=external \
    LCL_PROFILE_MODE=minimal

# 容器内预置多领域通用诊断与分析工具，消除临时编轮子与离线环境摩擦
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl wget jq git ripgrep file binutils gdb unzip xxd \
    python3 python3-pip iproute2 netcat-openbsd openssh-client nmap socat tmux \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/lcl-agent/bundles/dsh-preset-lcl
COPY package.json package-lock.json* tsconfig.json index.js ui-host.js cordis.patch.yml cordis.minimal.patch.yml icon.svg README.md ./
COPY src ./src
COPY scripts ./scripts
COPY locale ./locale
COPY test ./test
COPY docker/runner.mjs /opt/lcl-agent/runner.mjs

# 安装开发/构建依赖（若宿主预置 node_modules 或 DSH_RUNTIME 可挂载覆盖）
RUN npm ci --ignore-scripts && npm run typecheck && npm test && node --check /opt/lcl-agent/runner.mjs

# 期望构建期注入 DSH runtime（/opt/lcl-agent/runtime/node_modules）并跑 L2 真实挂载门禁：
#   DSH_RUNTIME=/opt/lcl-agent/runtime/node_modules node test/mount-check.mjs
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s \
  CMD node -e "import('/opt/lcl-agent/bundles/dsh-preset-lcl/index.js').then((m) => process.exit(typeof m.evaluateCampaignClosure === 'function' ? 0 : 1))"

WORKDIR /workspace
ENTRYPOINT ["node", "/opt/lcl-agent/runner.mjs"]
