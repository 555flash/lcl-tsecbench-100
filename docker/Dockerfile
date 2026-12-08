# LCL v1.7.1 自包含容器化攻防与评测运行时
# 构建上下文为 dsh-preset-lcl 根目录。
#
# 构建档位（--build-arg）：
#   LCL_TOOLSET=full|minimal   默认 full：完整攻防工具链；minimal：极简内核镜像（仅基础网络/协议诊断）
#   LCL_EXTRA_TOOLS=1|0        默认 1：CTF 取证/无线/图形杂项 + 预编译红队二进制 + 字典（体积最大的一层）
#   PIP_INDEX_URL=<mirror>     可选：pip 镜像源
#
# 目标平台：linux/amd64 与 linux/arm64 均可构建。预编译二进制按 TARGETARCH 自动选包；
#           无 arm64 产物的工具（kerbrute / pspy64 / naabu / NetExec）自动跳过并打印提示。
#           少数上游包对 Python 版本/架构敏感，放在「尽力而为」层：失败只打印提示，不中断镜像构建。
#
# 产物布局：
#   /opt/lcl-tools/bin         Linux 可执行（已在 PATH）
#   /opt/lcl-tools/win         Windows PE/.NET 红队二进制（供 lcl_shell 上传到目标执行）
#   /opt/lcl-tools/wordlists   字典（$WORDLISTS）
#   /opt/lcl-tools/{ysoserial,ysoserial.net,src}  反序列化 jar / .NET 工具 / 源码型工具
#   /opt/lcl-venv              独立 Python 3 安全虚拟环境（已在 PATH）
FROM node:24-bookworm-slim

ARG LCL_TOOLSET=full
ARG LCL_EXTRA_TOOLS=1
ARG PIP_INDEX_URL=
# BuildKit 自动注入（classic builder 下为空，脚本内回退 amd64）
ARG TARGETARCH

ENV DEBIAN_FRONTEND=noninteractive \
    LCL_HOME=/opt/lcl-agent \
    DSH_HOME=/opt/lcl-agent/dsh-home \
    LCL_VENV=/opt/lcl-venv \
    LCL_TOOLS=/opt/lcl-tools \
    WORDLISTS=/opt/lcl-tools/wordlists \
    LCL_WIN=/opt/lcl-tools/win \
    PATH="/opt/lcl-tools/bin:/opt/lcl-venv/bin:${PATH}" \
    DSH_TELEMETRY_DISABLED=1 \
    DSH_PERMISSION_MODE=danger-full-access \
    LCL_GLOBAL_PATTERNS=off \
    LCL_VERIFICATION_MODE=external \
    LCL_PROFILE_MODE=minimal \
    LCL_KB_HINTS=on

# 1) 基础网络 / 协议诊断 / 交互工具（minimal 与 full 均包含）
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl wget jq git ripgrep file binutils gdb unzip xxd \
    openssl dnsutils iproute2 iputils-ping net-tools procps lsof whois \
    netcat-openbsd openssh-client sshpass nmap socat tmux tcpdump proxychains4 \
    python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/*

# 2) 渗透 / Web / 服务枚举 / 固件逆向 / 二进制 Pwn 工具链（LCL_TOOLSET=full）
#    - 服务/数据库客户端：smbclient（含 rpcclient） / ldap-utils / redis-tools / postgresql-client / default-mysql-client / sqlite3
#    - 固件与二进制逆向/PoC 编译：squashfs-tools / p7zip-full / binwalk / cpio / xz-utils / bzip2 / mtd-utils / strace / patchelf / elfutils / gcc / g++ / make
#    - Web 注入/模糊/凭据测试：sqlmap / ffuf / gobuster / hydra / john
RUN if [ "$LCL_TOOLSET" = "full" ]; then \
    apt-get update && apt-get install -y --no-install-recommends \
      smbclient ldap-utils redis-tools postgresql-client default-mysql-client sqlite3 \
      squashfs-tools p7zip-full binwalk cpio xz-utils bzip2 mtd-utils \
      strace patchelf elfutils gcc g++ make python3-dev libffi-dev libssl-dev \
      sqlmap ffuf gobuster hydra john \
    && rm -rf /var/lib/apt/lists/* ; \
    fi

# 3) 内网 / AD / Windows / LDAP / 反序列化 攻击链（LCL_TOOLSET=full）
#    - AD 与 Kerberos 原生客户端：samba-common-bin（net/rpcclient） / krb5-user（kinit/klist） / ldap-utils（ldapsearch/ldapwhoami）
#    - Kerberos/LDAP/SMB 编译头：libkrb5-dev / libsasl2-dev / libldap2-dev / libpcap-dev
#    - Ruby 原生扩展编译链：ruby / ruby-dev / build-essential / libreadline-dev（evil-winrm 的 readline-ext 必需）
#    - 反序列化运行时：default-jre-headless（ysoserial.jar） / mono-runtime + System.Web/System.Data（ysoserial.net）
#    - 口令破解：hashcat（+ pocl-opencl-icd 提供 CPU OpenCL 后端） / john / hydra / medusa
#    - Web 指纹与模糊：whatweb / wfuzz / dirb
#    - 网络与 TLS 探测：ncat / sslscan / masscan
#    - 流量与中间人：tshark / bettercap / ettercap-text-only / aircrack-ng
#    - Perl 依赖（Responder 等脚本）：perl + JSON/SSL/XML 模块
RUN if [ "$LCL_TOOLSET" = "full" ]; then \
    apt-get update && apt-get install -y --no-install-recommends \
      samba-common-bin krb5-user ldap-utils \
      libkrb5-dev libsasl2-dev libldap2-dev libpcap-dev \
      ruby ruby-dev build-essential libreadline-dev libssl-dev zlib1g-dev \
      swig pkg-config rlwrap \
      libcurl4-openssl-dev libyaml-dev libxml2-dev libxslt1-dev libsqlite3-dev libgmp-dev libncurses-dev \
      default-jre-headless mono-runtime libmono-system-web4.0-cil libmono-system-data4.0-cil \
      hashcat pocl-opencl-icd john hydra medusa \
      whatweb wfuzz dirb \
      ncat sslscan masscan \
      tshark bettercap ettercap-text-only aircrack-ng \
      perl libjson-perl libnet-ssleay-perl libio-socket-ssl-perl libxml-writer-perl \
    && rm -rf /var/lib/apt/lists/* ; \
    fi

# 4) CTF 取证 / 无线 / 图形杂项（LCL_EXTRA_TOOLS=1）
#    - 取证与隐写：steghide / foremost / sleuthkit / libimage-exiftool-perl
#    - 跨架构调试：qemu-user-static / gdb-multiarch
#    - 图像与 OCR：imagemagick / tesseract-ocr
#    - Windows 远程桌面与图形注入：freerdp2-x11 / xdotool / xclip / php-cli
RUN if [ "$LCL_TOOLSET" = "full" ] && [ "$LCL_EXTRA_TOOLS" = "1" ]; then \
    apt-get update && apt-get install -y --no-install-recommends \
      steghide foremost sleuthkit libimage-exiftool-perl \
      qemu-user-static gdb-multiarch \
      imagemagick tesseract-ocr \
      freerdp2-x11 xdotool xclip php-cli \
    && rm -rf /var/lib/apt/lists/* ; \
    fi

# 5) 独立 Python 3 安全虚拟环境（绕开 Debian Bookworm PEP 668，直接赋能 lcl_eval 与 shell）
#    核心层（必须成功）：
#    - 基础：requests / httpx / bs4 / lxml / websockets / pycryptodome / cryptography / pyjwt / pyyaml / protobuf
#    - 二进制与 Pwn：pwntools / paramiko / impacket / sympy / z3-solver
#    - 内网 AD：impacket / certipy-ad(锁 4.8.2，5.x 需 py>=3.12) / ldap3 / ldeep / smbmap / mitm6 / coercer / adidnsdump
#    - 凭据与横向：requests-ntlm / pypykatz / lsassy / pypsrp / pylnk3 / minikerberos / bloodhound / donpapi / pywerview / aclpwn / gpp-decrypt
#    - 源码编译依赖：ldeep 的 gssapi 需 krb5-config（libkrb5-dev）；donpapi 的 M2Crypto 需 swig + libssl-dev
#      （PyPI 上 gssapi / M2Crypto 均无 linux wheel，只能本地编译；已在 Layer 3 预装编译链）
#    - Web：wafw00f / sslyze / arjun / dirsearch / sshuttle
#    - 固件与二进制：jefferson / ubi_reader / ropper / capstone / keystone-engine / unicorn
RUN python3 -m venv "$LCL_VENV" && \
    PIP_ARGS="--no-cache-dir" && \
    if [ -n "$PIP_INDEX_URL" ]; then PIP_ARGS="$PIP_ARGS -i $PIP_INDEX_URL"; fi && \
    "$LCL_VENV/bin/pip" install $PIP_ARGS --upgrade pip && \
    if [ "$LCL_TOOLSET" = "full" ]; then \
      "$LCL_VENV/bin/pip" install $PIP_ARGS \
        requests httpx beautifulsoup4 lxml websockets \
        pycryptodome cryptography pyjwt pyyaml protobuf \
        pwntools paramiko impacket sympy z3-solver \
        certipy-ad==4.8.2 ldap3 ldeep smbmap mitm6 coercer adidnsdump \
        requests-ntlm pypykatz lsassy pypsrp pylnk3 minikerberos bloodhound \
        ldapdomaindump donpapi pywerview aclpwn gpp-decrypt \
        wafw00f sslyze arjun dirsearch sshuttle \
        jefferson ubi_reader ropper capstone keystone-engine unicorn ; \
    else \
      "$LCL_VENV/bin/pip" install $PIP_ARGS \
        requests httpx pycryptodome pyjwt pyyaml ; \
    fi

# 5b) 尽力而为层：上游包对 Python 版本敏感，失败仅告警（不中断构建）
#     - urwid 先钉 2.6.16：mitmproxy 要求 urwid<=4.0.13，否则解析器会挑到 use_2to3 的旧 sdist 而构建失败
#     - patator 钉 1.0：1.1.0 起要求 py>=3.13
#     - unblob / volatility3 依赖链较重（lief / pyarrow / pyinstaller）
RUN if [ "$LCL_TOOLSET" = "full" ]; then \
    PIP_ARGS="--no-cache-dir" ; \
    if [ -n "$PIP_INDEX_URL" ]; then PIP_ARGS="$PIP_ARGS -i $PIP_INDEX_URL"; fi ; \
    for pkg in "urwid==2.6.16" "mitmproxy" "patator==1.0" "unblob" "volatility3" ; do \
      echo "[lcl] pip(optional) $pkg" ; \
      "$LCL_VENV/bin/pip" install $PIP_ARGS "$pkg" \
        || echo "[lcl] 跳过 $pkg（当前 Python/架构下不可用）" ; \
    done ; \
    fi

# 5c) 尽力而为层：PyPI 上的同名包是冒名项目，必须从官方仓库装
#     - Responder（LLMNR/NBT-NS/mDNS 投毒）：lgandx/Responder，无 setup.py，直接脚本运行
#     - commix（命令注入）：commixproject/commix
#     - XSStrike（XSS 扫描）：s0md3v/XSStrike
#     - nikto（Web 服务器扫描）：sullo/nikto，Perl 脚本，Debian 无 apt 包
#     这些工具都从自身目录读取配置/数据文件，因此用 wrapper 先 cd 再执行，不能用软链接。
RUN if [ "$LCL_TOOLSET" = "full" ]; then \
    mkdir -p "$LCL_TOOLS/bin" "$LCL_TOOLS/src" ; \
    "$LCL_VENV/bin/pip" install --no-cache-dir aioquic netifaces \
      || echo "[lcl] Responder 运行依赖安装失败" ; \
    git clone --depth 1 https://github.com/lgandx/Responder "$LCL_TOOLS/src/Responder" \
      && printf '#!/bin/sh\ncd %s/src/Responder && exec %s/bin/python Responder.py "$@"\n' "$LCL_TOOLS" "$LCL_VENV" > "$LCL_TOOLS/bin/Responder" \
      || echo "[lcl] 跳过 Responder" ; \
    git clone --depth 1 https://github.com/commixproject/commix "$LCL_TOOLS/src/commix" \
      && printf '#!/bin/sh\ncd %s/src/commix && exec %s/bin/python commix.py "$@"\n' "$LCL_TOOLS" "$LCL_VENV" > "$LCL_TOOLS/bin/commix" \
      || echo "[lcl] 跳过 commix" ; \
    git clone --depth 1 https://github.com/s0md3v/XSStrike "$LCL_TOOLS/src/XSStrike" \
      && printf '#!/bin/sh\ncd %s/src/XSStrike && exec %s/bin/python xsstrike.py "$@"\n' "$LCL_TOOLS" "$LCL_VENV" > "$LCL_TOOLS/bin/xsstrike" \
      || echo "[lcl] 跳过 XSStrike" ; \
    git clone --depth 1 https://github.com/sullo/nikto "$LCL_TOOLS/src/nikto" \
      && printf '#!/bin/sh\ncd %s/src/nikto/program && exec perl nikto.pl "$@"\n' "$LCL_TOOLS" > "$LCL_TOOLS/bin/nikto" \
      || echo "[lcl] 跳过 nikto" ; \
    chmod +x "$LCL_TOOLS/bin"/* 2>/dev/null || true ; \
    fi

# 6) Ruby 侧工具：
#    - evil-winrm：WinRM / PSRP 远程执行与文件上传
#    - wpscan：WordPress 漏洞/插件/用户枚举（Debian 无 apt 包，走 gem）
RUN if [ "$LCL_TOOLSET" = "full" ]; then \
    gem install evil-winrm --no-document ; \
    gem install wpscan --no-document ; \
    fi

# 7) enum4linux-ng（PyPI 未发布，从源码安装）
RUN if [ "$LCL_TOOLSET" = "full" ]; then \
    "$LCL_VENV/bin/pip" install --no-cache-dir "git+https://github.com/cddmp/enum4linux-ng" ; \
    fi

# 8) NetExec（nxc）：PyPI 未发布；其 aardwolf 依赖仅有 manylinux x86_64 轮子 → 仅 amd64 安装
RUN if [ "$LCL_TOOLSET" = "full" ] && [ "${TARGETARCH:-amd64}" = "amd64" ]; then \
    "$LCL_VENV/bin/pip" install --no-cache-dir "git+https://github.com/Pennyw0rth/NetExec" ; \
    else echo "[lcl] 跳过 NetExec（需 linux/amd64；arm64 无 aardwolf 轮子）" ; \
    fi

# 9) 反序列化 Payload 生成器 + 预编译红队二进制 + 字典（LCL_EXTRA_TOOLS=1）
#    - ysoserial（Java，SHA-256 固定校验） / ysoserial.net（.NET，mono 运行）
#    - feroxbuster / nuclei / chisel / ligolo-ng agent：按 TARGETARCH 选 amd64/arm64 产物
#    - kerbrute / pspy64：仅 amd64 产物，arm64 自动跳过
#    - linpeas / winPEAS：架构无关脚本/PE
#    - SecLists 常用子集 + rockyou
RUN if [ "$LCL_TOOLSET" = "full" ] && [ "$LCL_EXTRA_TOOLS" = "1" ]; then \
    set -eu ; \
    ARCH="${TARGETARCH:-amd64}" ; \
    mkdir -p "$LCL_TOOLS/bin" "$LCL_TOOLS/wordlists" "$LCL_TOOLS/ysoserial" "$LCL_TOOLS/ysoserial.net" /tmp/lcl-dl ; \
    cd /tmp/lcl-dl ; \
    case "$ARCH" in \
      arm64) GOARCH=arm64 ; FEROX=aarch64-linux-feroxbuster.zip ;; \
      *)     GOARCH=amd64 ; FEROX=x86_64-linux-feroxbuster.zip ;; \
    esac ; \
    echo "[lcl] ysoserial (Java)" ; \
    curl -fsSL -o ysoserial-all.jar \
      https://github.com/frohoff/ysoserial/releases/download/v0.0.6/ysoserial-all.jar ; \
    echo "2c9bddd6a1a4ec66c1078ea97dacb61eb66d1c41aec7b6d21e3c72214ce170f1  ysoserial-all.jar" | sha256sum -c - ; \
    mv ysoserial-all.jar "$LCL_TOOLS/ysoserial/" ; \
    printf '#!/bin/sh\nexec java -jar %s/ysoserial/ysoserial-all.jar "$@"\n' "$LCL_TOOLS" > "$LCL_TOOLS/bin/ysoserial" ; \
    chmod +x "$LCL_TOOLS/bin/ysoserial" ; \
    echo "[lcl] ysoserial.net (.NET/mono)" ; \
    curl -fsSL -o ysoserial-net.zip \
      "https://github.com/pwntester/ysoserial.net/releases/download/v1.36/ysoserial-1dba9c4416ba6e79b6b262b758fa75e2ee9008e9.zip" ; \
    unzip -q ysoserial-net.zip -d "$LCL_TOOLS/ysoserial.net" ; \
    printf '#!/bin/sh\nexec mono %s/ysoserial.net/Release/ysoserial.exe "$@"\n' "$LCL_TOOLS" > "$LCL_TOOLS/bin/ysoserial-net" ; \
    chmod +x "$LCL_TOOLS/bin/ysoserial-net" ; \
    echo "[lcl] feroxbuster" ; \
    curl -fsSL -o ferox.zip "https://github.com/epi052/feroxbuster/releases/download/v2.14.0/$FEROX" ; \
    unzip -q ferox.zip -d "$LCL_TOOLS/bin" ; \
    echo "[lcl] nuclei" ; \
    curl -fsSL -o nuclei.zip "https://github.com/projectdiscovery/nuclei/releases/download/v3.4.10/nuclei_3.4.10_linux_${GOARCH}.zip" ; \
    unzip -q nuclei.zip -d "$LCL_TOOLS/bin" ; \
    echo "[lcl] chisel" ; \
    curl -fsSL -o chisel.gz "https://github.com/jpillora/chisel/releases/download/v1.10.1/chisel_1.10.1_linux_${GOARCH}.gz" ; \
    gunzip -c chisel.gz > "$LCL_TOOLS/bin/chisel" ; \
    echo "[lcl] ligolo-ng agent" ; \
    curl -fsSL -o ligolo.tar.gz "https://github.com/nicocha30/ligolo-ng/releases/download/v0.8.2/ligolo-ng_agent_0.8.2_linux_${GOARCH}.tar.gz" ; \
    mkdir -p ligolo && tar -xzf ligolo.tar.gz -C ligolo ; \
    mv ligolo/agent "$LCL_TOOLS/bin/ligolo-agent" ; \
    if [ "$GOARCH" = "amd64" ]; then \
      echo "[lcl] kerbrute / pspy64" ; \
      curl -fsSL -o "$LCL_TOOLS/bin/kerbrute" "https://github.com/ropnop/kerbrute/releases/download/v1.0.3/kerbrute_linux_amd64" ; \
      curl -fsSL -o "$LCL_TOOLS/bin/pspy64" "https://github.com/DominicBreuker/pspy/releases/download/v1.2.1/pspy64" ; \
    else echo "[lcl] 跳过 kerbrute / pspy64（无 arm64 产物）" ; fi ; \
    echo "[lcl] 提权枚举脚本" ; \
    curl -fsSL -o "$LCL_TOOLS/bin/linpeas.sh" "https://github.com/peass-ng/PEASS-ng/releases/latest/download/linpeas.sh" ; \
    curl -fsSL -o "$LCL_TOOLS/bin/winPEASx64.exe" "https://github.com/peass-ng/PEASS-ng/releases/latest/download/winPEASx64.exe" ; \
    chmod +x "$LCL_TOOLS/bin"/* ; \
    echo "[lcl] 字典" ; \
    curl -fsSL -o "$LCL_TOOLS/wordlists/common.txt" \
      "https://raw.githubusercontent.com/danielmiessler/SecLists/master/Discovery/Web-Content/common.txt" ; \
    curl -fsSL -o "$LCL_TOOLS/wordlists/10k-most-common.txt" \
      "https://raw.githubusercontent.com/danielmiessler/SecLists/master/Passwords/Common-Credentials/10k-most-common.txt" ; \
    curl -fsSL -o "$LCL_TOOLS/wordlists/subdomains-top1million-5000.txt" \
      "https://raw.githubusercontent.com/danielmiessler/SecLists/master/Discovery/DNS/subdomains-top1million-5000.txt" ; \
    curl -fsSL -o "$LCL_TOOLS/wordlists/rockyou.txt" \
      "https://github.com/brannondorsey/naive-hashcat/releases/download/data/rockyou.txt" ; \
    rm -f "$LCL_TOOLS/bin/README.md" "$LCL_TOOLS/bin/LICENSE" "$LCL_TOOLS/bin/LICENSE.md" ; \
    cd / ; rm -rf /tmp/lcl-dl ; \
    fi

# 9b) Windows 侧红队二进制（.NET / PE，供 lcl_shell 上传到目标执行）+ 侦察二进制 + UPX
#     - SharpCollection（Flangvik 维护的 GhostPack/Sharp* 编译产物，NetFramework_4.7_Any）
#       Rubeus / SharpHound / Certify / Seatbelt / SharpUp / SharpDPAPI / SharpWMI / SharpRDP /
#       SharpGPOAbuse / ADSearch / Inveigh / SharpChisel / SharpKatz / SharpSCCM / SharpMove /
#       SharpTask / SharpSQLPwn / SharpLAPS / SharpChromium / SharpSecDump
#     - mimikatz（gentilkiwi 官方 trunk，x64/x86）
#     - PrintSpoofer / GodPotato（本地提权）
#     - winPEAS 多架构 + kerbrute Windows 版
#     - ProjectDiscovery 侦察链：httpx / subfinder / katana / dnsx / gau（naabu 仅 amd64）
#     - UPX（Pwn 题壳处理）
RUN if [ "$LCL_TOOLSET" = "full" ] && [ "$LCL_EXTRA_TOOLS" = "1" ]; then \
    set -eu ; \
    ARCH="${TARGETARCH:-amd64}" ; \
    mkdir -p "$LCL_TOOLS/win" "$LCL_TOOLS/bin" /tmp/lcl-win ; \
    cd /tmp/lcl-win ; \
    echo "[lcl] SharpCollection（.NET 红队二进制）" ; \
    for exe in Rubeus SharpHound Certify Seatbelt SharpUp SharpDPAPI SharpWMI SharpRDP \
               SharpGPOAbuse ADSearch Inveigh SharpChisel SharpKatz SharpSCCM SharpMove \
               SharpTask SharpSQLPwn SharpLAPS SharpChromium SharpSecDump ; do \
      curl -fsSL -o "$LCL_TOOLS/win/$exe.exe" \
        "https://github.com/Flangvik/SharpCollection/raw/master/NetFramework_4.7_Any/$exe.exe" \
        || echo "[lcl] 跳过 $exe.exe" ; \
    done ; \
    echo "[lcl] mimikatz" ; \
    curl -fsSL -o mimikatz.zip "https://github.com/gentilkiwi/mimikatz/releases/latest/download/mimikatz_trunk.zip" ; \
    unzip -q mimikatz.zip -d mimikatz ; \
    cp mimikatz/x64/mimikatz.exe "$LCL_TOOLS/win/mimikatz.exe" ; \
    cp mimikatz/x64/mimidrv.sys "$LCL_TOOLS/win/" 2>/dev/null || true ; \
    echo "[lcl] PrintSpoofer / GodPotato" ; \
    curl -fsSL -o "$LCL_TOOLS/win/PrintSpoofer64.exe" \
      "https://github.com/itm4n/PrintSpoofer/releases/latest/download/PrintSpoofer64.exe" ; \
    curl -fsSL -o "$LCL_TOOLS/win/GodPotato-NET4.exe" \
      "https://github.com/BeichenDream/GodPotato/releases/latest/download/GodPotato-NET4.exe" ; \
    echo "[lcl] winPEAS / kerbrute(win)" ; \
    curl -fsSL -o "$LCL_TOOLS/win/winPEASany.exe" "https://github.com/peass-ng/PEASS-ng/releases/latest/download/winPEASany.exe" ; \
    curl -fsSL -o "$LCL_TOOLS/win/winPEASx86.exe" "https://github.com/peass-ng/PEASS-ng/releases/latest/download/winPEASx86.exe" ; \
    curl -fsSL -o "$LCL_TOOLS/win/kerbrute.exe" "https://github.com/ropnop/kerbrute/releases/download/v1.0.3/kerbrute_windows_amd64.exe" ; \
    curl -fsSL -o "$LCL_TOOLS/bin/linpeas_linux_amd64" "https://github.com/peass-ng/PEASS-ng/releases/latest/download/linpeas_linux_amd64" ; \
    echo "[lcl] 侦察二进制（ProjectDiscovery / gau）" ; \
    curl -fsSL -o httpx.zip "https://github.com/projectdiscovery/httpx/releases/download/v1.7.1/httpx_1.7.1_linux_${ARCH}.zip" ; \
    unzip -q -o httpx.zip -d "$LCL_TOOLS/bin" ; \
    curl -fsSL -o subfinder.zip "https://github.com/projectdiscovery/subfinder/releases/download/v2.6.7/subfinder_2.6.7_linux_${ARCH}.zip" ; \
    unzip -q -o subfinder.zip -d "$LCL_TOOLS/bin" ; \
    curl -fsSL -o katana.zip "https://github.com/projectdiscovery/katana/releases/download/v1.1.2/katana_1.1.2_linux_${ARCH}.zip" ; \
    unzip -q -o katana.zip -d "$LCL_TOOLS/bin" ; \
    curl -fsSL -o dnsx.zip "https://github.com/projectdiscovery/dnsx/releases/download/v1.2.2/dnsx_1.2.2_linux_${ARCH}.zip" ; \
    unzip -q -o dnsx.zip -d "$LCL_TOOLS/bin" ; \
    curl -fsSL -o gau.tar.gz "https://github.com/lc/gau/releases/download/v2.2.4/gau_2.2.4_linux_${ARCH}.tar.gz" ; \
    tar -xzf gau.tar.gz -C "$LCL_TOOLS/bin" gau ; \
    if [ "$ARCH" = "amd64" ]; then \
      curl -fsSL -o naabu.zip "https://github.com/projectdiscovery/naabu/releases/download/v2.3.5/naabu_2.3.5_linux_amd64.zip" ; \
      unzip -q -o naabu.zip -d "$LCL_TOOLS/bin" ; \
    else echo "[lcl] 跳过 naabu（无 arm64 产物）" ; fi ; \
    echo "[lcl] UPX" ; \
    curl -fsSL -o upx.tar.xz "https://github.com/upx/upx/releases/download/v5.0.2/upx-5.0.2-${ARCH}_linux.tar.xz" ; \
    tar -xJf upx.tar.xz ; \
    cp "upx-5.0.2-${ARCH}_linux/upx" "$LCL_TOOLS/bin/upx" ; \
    rm -f "$LCL_TOOLS/bin/README.md" "$LCL_TOOLS/bin/LICENSE" "$LCL_TOOLS/bin/LICENSE.md" ; \
    chmod +x "$LCL_TOOLS/bin"/* ; \
    cd / ; rm -rf /tmp/lcl-win ; \
    fi

# 9c) 逆向 / 无头反编译 / Pwn / 字节码标准开源工具链（与 kb/skills/analyzing-binaries 及 kali/reverse-engineering 对齐）
#     - APT：ltrace / checksec / apktool / cmake（用于按需构建 r2ghidra / pycdc 等原生反编译器）
#     - radare2（r2 / rabin2 / rasm2 / radiff2 / 内置 pdc）+ r2pipe（供 lcl_eval 持久无头编程分析）
#     - r2ghidra（Ghidra Sleigh C 反编译器插件 pdg/pdgj，源码针对当前 glibc 编译，失败降级不中断）
#     - Java/Android：jadx（覆盖 .jar/.class/.dex/.apk）+ cfr（单 class/jar 轻量反编译）
#     - Go 符号恢复：GoReSym
#     - Python 字节码与 Pwn：ROPgadget / pyinstxtractor-ng / xdis + Ruby one_gadget / seccomp-tools
RUN if [ "$LCL_TOOLSET" = "full" ] && [ "$LCL_EXTRA_TOOLS" = "1" ]; then \
    set -eu ; \
    ARCH="${TARGETARCH:-amd64}" ; \
    PIP_ARGS="--no-cache-dir" ; \
    if [ -n "$PIP_INDEX_URL" ]; then PIP_ARGS="$PIP_ARGS -i $PIP_INDEX_URL"; fi ; \
    apt-get update && apt-get install -y --no-install-recommends \
      ltrace checksec apktool cmake \
    && rm -rf /var/lib/apt/lists/* ; \
    "$LCL_VENV/bin/pip" install $PIP_ARGS r2pipe ROPgadget pyinstxtractor-ng xdis ; \
    gem install one_gadget seccomp-tools --no-document || echo "[lcl] 跳过 one_gadget/seccomp-tools" ; \
    mkdir -p "$LCL_TOOLS/bin" "$LCL_TOOLS/jadx" "$LCL_TOOLS/cfr" /tmp/lcl-re ; \
    cd /tmp/lcl-re ; \
    echo "[lcl] radare2 6.2.6 (r2 / rabin2)" ; \
    if [ "$ARCH" = "amd64" ]; then \
      curl -fsSL -o radare2.deb "https://github.com/radareorg/radare2/releases/download/6.2.6/radare2_6.2.6_amd64.deb" \
        && dpkg -i radare2.deb ; \
      curl -fsSL -o radare2-dev.deb "https://github.com/radareorg/radare2/releases/download/6.2.6/radare2-dev_6.2.6_amd64.deb" \
        && dpkg -i radare2-dev.deb || true ; \
    fi ; \
    echo "[lcl] jadx 1.5.1 (Java/Android)" ; \
    curl -fsSL -o jadx.zip "https://github.com/skylot/jadx/releases/download/v1.5.1/jadx-1.5.1.zip" ; \
    unzip -q -o jadx.zip -d "$LCL_TOOLS/jadx" ; \
    ln -sf "$LCL_TOOLS/jadx/bin/jadx" "$LCL_TOOLS/bin/jadx" ; \
    echo "[lcl] cfr 0.152 (Java .jar/.class)" ; \
    curl -fsSL -o "$LCL_TOOLS/cfr/cfr.jar" "https://github.com/leibnitz27/cfr/releases/download/0.152/cfr-0.152.jar" ; \
    printf '#!/bin/sh\nexec java -jar %s/cfr/cfr.jar "$@"\n' "$LCL_TOOLS" > "$LCL_TOOLS/bin/cfr" ; \
    chmod +x "$LCL_TOOLS/bin/cfr" ; \
    if [ "$ARCH" = "amd64" ]; then \
      echo "[lcl] GoReSym 3.4.1 (Go 二进制符号恢复)" ; \
      curl -fsSL -o goresym.zip "https://github.com/mandiant/GoReSym/releases/download/v3.4.1/GoReSym-linux.zip" ; \
      unzip -q -o goresym.zip -d goresym ; \
      find goresym -maxdepth 2 -type f -name 'GoReSym*' -exec cp {} "$LCL_TOOLS/bin/GoReSym" \; ; \
    fi ; \
    echo "[lcl] pycdc (Python .pyc 反编译器，源码编译)" ; \
    ( git clone --depth 1 https://github.com/zrax/pycdc /tmp/lcl-re/pycdc \
      && cmake -S /tmp/lcl-re/pycdc -B /tmp/lcl-re/pycdc/build -DCMAKE_BUILD_TYPE=Release \
      && cmake --build /tmp/lcl-re/pycdc/build -j"$(nproc)" \
      && cp /tmp/lcl-re/pycdc/build/pycdc /tmp/lcl-re/pycdc/build/pycdas "$LCL_TOOLS/bin/" ) \
      || echo "[lcl] 跳过 pycdc" ; \
    echo "[lcl] r2ghidra (Ghidra Sleigh 反编译插件，匹配当前 glibc 编译)" ; \
    ( git clone --depth 1 --branch 6.2.6 --recurse-submodules --shallow-submodules https://github.com/radareorg/r2ghidra /tmp/lcl-re/r2ghidra \
      && cd /tmp/lcl-re/r2ghidra \
      && ./configure --with-r2=/usr \
      && make -j"$(nproc)" \
      && make install ) \
      || echo "[lcl] 跳过 r2ghidra（保留 radare2 内置 pdc）" ; \
    chmod +x "$LCL_TOOLS/bin"/* 2>/dev/null || true ; \
    cd / ; rm -rf /tmp/lcl-re ; \
    fi

# 9d) Kali 标准肌肉记忆路径软链（让 AI 闭眼第一发命中 /usr/share/wordlists/rockyou.txt 等标准路径，零协议学习税）
RUN if [ "$LCL_TOOLSET" = "full" ]; then \
    mkdir -p /usr/share/wordlists/dirb /usr/share/wordlists/dirbuster \
             /usr/share/seclists/Discovery/Web-Content \
             /usr/share/seclists/Passwords/Common-Credentials \
             /usr/share/seclists/Discovery/DNS \
             /usr/share/windows-resources /usr/share/ysoserial ; \
    [ -f "$LCL_TOOLS/wordlists/rockyou.txt" ] && ln -sf "$LCL_TOOLS/wordlists/rockyou.txt" /usr/share/wordlists/rockyou.txt || true ; \
    [ -f "$LCL_TOOLS/wordlists/common.txt" ] && ln -sf "$LCL_TOOLS/wordlists/common.txt" /usr/share/wordlists/dirb/common.txt && ln -sf "$LCL_TOOLS/wordlists/common.txt" /usr/share/wordlists/dirbuster/common.txt && ln -sf "$LCL_TOOLS/wordlists/common.txt" /usr/share/seclists/Discovery/Web-Content/common.txt || true ; \
    [ -f "$LCL_TOOLS/wordlists/10k-most-common.txt" ] && ln -sf "$LCL_TOOLS/wordlists/10k-most-common.txt" /usr/share/seclists/Passwords/Common-Credentials/10k-most-common.txt || true ; \
    [ -f "$LCL_TOOLS/wordlists/subdomains-top1million-5000.txt" ] && ln -sf "$LCL_TOOLS/wordlists/subdomains-top1million-5000.txt" /usr/share/seclists/Discovery/DNS/subdomains-top1million-5000.txt || true ; \
    [ -d "$LCL_TOOLS/win" ] && ln -sfn "$LCL_TOOLS/win" /usr/share/windows-binaries && ln -sfn "$LCL_TOOLS/win" /usr/share/windows-resources/binaries || true ; \
    [ -f "$LCL_TOOLS/ysoserial/ysoserial-all.jar" ] && ln -sf "$LCL_TOOLS/ysoserial/ysoserial-all.jar" /usr/share/ysoserial/ysoserial.jar || true ; \
    [ -x "$LCL_TOOLS/bin/Responder" ] && ln -sf "$LCL_TOOLS/bin/Responder" "$LCL_TOOLS/bin/responder" || true ; \
    [ -x "$LCL_VENV/bin/Coercer" ] && ln -sf "$LCL_VENV/bin/Coercer" "$LCL_TOOLS/bin/coercer" || true ; \
    [ -x "$LCL_VENV/bin/DonPAPI" ] && ln -sf "$LCL_VENV/bin/DonPAPI" "$LCL_TOOLS/bin/donpapi" || true ; \
    [ -x "$LCL_VENV/bin/vol" ] && ln -sf "$LCL_VENV/bin/vol" "$LCL_TOOLS/bin/volatility3" || true ; \
    for f in "$LCL_VENV"/bin/*.py; do \
      [ -x "$f" ] || continue ; \
      stem="$(basename "$f" .py)" ; \
      ln -sf "$f" "$LCL_TOOLS/bin/impacket-${stem}" ; \
    done ; \
    printf 'export PATH="/opt/lcl-tools/bin:/opt/lcl-venv/bin:${PATH}"\n' > /etc/profile.d/lcl-path.sh ; \
    fi

# 10) 工具链自检（构建期即暴露缺失，避免「装了个空壳镜像」）
RUN if [ "$LCL_TOOLSET" = "full" ]; then \
    echo "== LCL 工具链自检 ==" ; \
    for t in nmap sqlmap ffuf gobuster hydra john hashcat medusa whatweb wfuzz dirb \
             ncat sslscan masscan tshark bettercap steghide foremost \
             kinit klist ldapsearch ldapwhoami rpcclient smbclient \
             evil-winrm wpscan nikto ysoserial ysoserial-net ; do \
      if command -v "$t" >/dev/null 2>&1; then echo "  ok   $t"; else echo "  MISS $t"; fi ; \
    done ; \
    for t in certipy ldeep smbmap mitm6 coercer adidnsdump donpapi pywerview \
             aclpwn gpp-decrypt pypykatz lsassy wafw00f sslyze arjun ropper \
             volatility3 unblob jefferson responder commix xsstrike enum4linux-ng nxc \
             feroxbuster nuclei chisel ligolo-agent httpx subfinder katana dnsx gau naabu upx \
             r2 rabin2 jadx cfr GoReSym pycdc checksec ltrace apktool ROPgadget one_gadget seccomp-tools ; do \
      if command -v "$t" >/dev/null 2>&1; then echo "  ok   $t"; else echo "  MISS $t"; fi ; \
    done ; \
    if [ "$LCL_EXTRA_TOOLS" = "1" ]; then \
      echo "  win/ 目录：$(ls "$LCL_TOOLS/win" 2>/dev/null | wc -l) 个 Windows 二进制" ; \
    fi ; \
    fi

WORKDIR /opt/lcl-agent/bundles/dsh-preset-lcl
COPY package.json package-lock.json* tsconfig.json index.js ui-host.js cordis.patch.yml cordis.minimal.patch.yml icon.svg README.md ./
COPY src ./src
COPY scripts ./scripts
COPY locale ./locale
COPY test ./test
COPY kb ./kb
RUN ln -sfn /opt/lcl-agent/bundles/dsh-preset-lcl/kb /opt/lcl-kb
ENV LCL_KB=/opt/lcl-kb
COPY docker ./docker
COPY docker/runner.mjs /opt/lcl-agent/runner.mjs

# 安装构建依赖并执行构建/单测门禁（若宿主预置 node_modules 或 DSH_RUNTIME 可挂载覆盖）
RUN (test -f package-lock.json && npm ci --ignore-scripts || npm install --legacy-peer-deps --omit=peer --no-audit --no-fund --ignore-scripts) \
 && npm run typecheck \
 && env -u LCL_GLOBAL_PATTERNS -u LCL_VERIFICATION_MODE -u LCL_PROFILE_MODE -u LCL_KB_HINTS npm test \
 && node --check /opt/lcl-agent/runner.mjs

# 期望构建期注入 DSH runtime（/opt/lcl-agent/runtime/node_modules）并跑 L2 真实挂载门禁：
#   DSH_RUNTIME=/opt/lcl-agent/runtime/node_modules node test/mount-check.mjs --minimal
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s \
  CMD node -e "import('/opt/lcl-agent/bundles/dsh-preset-lcl/index.js').then((m) => process.exit(typeof m.evaluateCampaignClosure === 'function' && Boolean(m.loadKbIndex()?.total) ? 0 : 1))"

WORKDIR /workspace
ENTRYPOINT ["node", "/opt/lcl-agent/runner.mjs"]
