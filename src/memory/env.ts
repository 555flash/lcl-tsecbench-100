/**
 * src/memory/env.ts — 运行时单一真值环境能力探测与自解释 `lcl://env` / `lcl://help` 视图。
 *
 * 设计哲学（开盒即用、开盒就会、绝不撒谎）：
 *   1. 单一真值：不维护第二份手工 manifest，直接按需探测当前进程的真实 PATH、
 *      Python venv `*.dist-info` 与资产目录（$WORDLISTS / $LCL_WIN / $GHIDRA_HOME），
 *      进程内缓存（可传 `?refresh=1` 强制重扫）；
 *   2. 零幻觉：宿主机跑就报宿主机真装的，All-in-One 容器跑就报容器全量清单，未装绝不虚报；
 *   3. 自解释（HATEOAS）：每个视图都自带可直接复制调用的下一跳 `lcl://...` 句柄，
 *      且对易误用为交互式的开源重工具（radare2/r2pipe/rabin2/diec/gdb/jadx/unblob/pyghidra 等）
 *      在确认已装后直接附 1 行标准非交互社区范式，零私造土脚本、开盒即会。
 */
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type EnvCategory = 're' | 'web' | 'ad' | 'firmware' | 'crypto' | 'python' | 'assets'

export interface EnvToolSpec {
  /** 主命令名（或别名数组，命中任一即视为已装） */
  bins: string[]
  /** 展示名（默认取第一个命中的命令名） */
  label?: string
  /** 仅在确认已装时展示的一行标准非交互开源用法/用途 */
  idiom: string
}

export interface EnvAssetFile {
  name: string
  path: string
  sizeBytes: number
}

export interface EnvProbeSnapshot {
  platform: string
  arch: string
  nodeVersion: string
  probedAt: number
  /** 小写可执行名 -> 真实绝对路径 */
  bins: Map<string, string>
  /** 小写已装 Python 包名（dist-info 标准化，`-` 与 `_` 均做小写 `-` 归一） */
  pyPackages: Set<string>
  pythonBin?: string
  venvDir?: string
  wordlistsDir?: string
  wordlists: EnvAssetFile[]
  winToolsDir?: string
  winTools: EnvAssetFile[]
  ghidraHome?: string
}

export interface EnvProbeOptions {
  refresh?: boolean
  env?: NodeJS.ProcessEnv
  /** 测试注入：覆盖 PATH 搜索目录 */
  pathDirs?: string[]
  /** 测试注入：覆盖 Python site-packages 目录 */
  sitePackagesDirs?: string[]
}

interface CategoryDef {
  id: EnvCategory
  title: string
  summary: string
  kbHint: string
  tools: EnvToolSpec[]
}

const CURATED_CATEGORIES: CategoryDef[] = [
  {
    id: 're',
    title: '逆向 / 反编译 / Pwn / 字节码',
    summary: 'ELF/PE/Mach-O 体检、无头反编译、动态调试、ROP 与 Java/Python/Go 逆向',
    kbHint: 'lcl://kb/secskills/analyzing-binaries · lcl://kb/search?q=reverse',
    tools: [
      { bins: ['diec'], idiom: '查壳/编译器/熵值 JSON：`diec -j <bin>`' },
      { bins: ['rabin2'], idiom: '跨格式结构体检 JSON：`rabin2 -j -I/-i/-S/-z <bin>`' },
      { bins: ['r2', 'radare2'], label: 'r2 (radare2)', idiom: '无头反编译：`r2 -qc "aaa; afl; pdg @ main" <bin>`（长分析优先在 `lcl_eval` 用 `import r2pipe`）' },
      { bins: ['rizin'], idiom: '无头分析/反编译：`rizin -qc "aaa; afl; pdg @ main" <bin>`' },
      { bins: ['analyzeHeadless'], idiom: 'Ghidra 无头分析（或在 `lcl_eval` 用 `import pyghidra`）' },
      { bins: ['jadx'], idiom: 'Java/Android 反编译（覆盖 .jar/.class/.dex/.apk）：`jadx -d <out> <file>`' },
      { bins: ['cfr'], idiom: 'Java 字节码反编译：`cfr <jar_or_class> --outputdir <out>`' },
      { bins: ['pycdc'], idiom: 'Python .pyc 反编译：`pycdc <file.pyc>`' },
      { bins: ['pyinstxtractor-ng', 'pyinstxtractor'], idiom: 'PyInstaller 可执行解包：`pyinstxtractor-ng <bin>`' },
      { bins: ['GoReSym'], idiom: 'Go 去符号二进制符号恢复：`GoReSym -t -p <bin>`' },
      { bins: ['checksec', 'pwn'], label: 'checksec', idiom: '保护机制检测：`checksec --file=<bin>` 或 `pwn checksec <bin>`' },
      { bins: ['gdb-multiarch', 'gdb'], idiom: '非交互动态调试：`gdb -batch -ex "b main" -ex "r" -ex "bt" <bin>`' },
      { bins: ['ROPgadget', 'ropper'], idiom: 'ROP/JOP gadget 搜索：`ROPgadget --binary <bin>` / `ropper -f <bin>`' },
      { bins: ['one_gadget'], idiom: 'glibc one_gadget 搜索：`one_gadget <libc.so.6>`' },
      { bins: ['seccomp-tools'], idiom: 'seccomp 沙箱规则导出：`seccomp-tools dump <bin>`' },
      { bins: ['strace'], idiom: '系统调用跟踪：`strace -f -s 200 <bin>`' },
      { bins: ['ltrace'], idiom: '库函数调用跟踪：`ltrace -s 200 <bin>`' },
      { bins: ['patchelf'], idiom: '修改 ELF interpreter/RPATH（切 libc）：`patchelf --set-interpreter ... <bin>`' },
      { bins: ['upx'], idiom: 'UPX 脱壳：`upx -d <bin> -o <out>`' },
      { bins: ['qemu-x86_64-static', 'qemu-arm-static', 'qemu-aarch64-static', 'qemu-mips-static'], label: 'qemu-user-static', idiom: '跨架构用户态仿真：`qemu-<arch>-static -L <sysroot> <bin>`' },
      { bins: ['readelf'], idiom: 'ELF 头/段/符号：`readelf -hSd <bin>`' },
      { bins: ['objdump'], idiom: '反汇编：`objdump -d -M intel <bin>`' },
      { bins: ['strings'], idiom: '字符串提取：`strings -n 6 -t x <bin>`（UTF-16LE 用 `-e l`）' },
      { bins: ['apktool'], idiom: 'APK 反编译资源与 smali：`apktool d <app.apk>`' },
    ],
  },
  {
    id: 'web',
    title: 'Web 侦察 / 模糊 / 注入 / 反序列化',
    summary: 'HTTP 指纹、目录/参数模糊、漏洞扫描、SQLi/XSS/CMS 与反序列化载荷',
    kbHint: 'lcl://kb/search?q=sqli · lcl://kb/search?q=deserialization',
    tools: [
      { bins: ['httpx'], idiom: 'HTTP 探测与指纹：`httpx -u <url> -title -tech-detect -status-code`' },
      { bins: ['ffuf'], idiom: '高速路径/参数模糊：`ffuf -u <url>/FUZZ -w $WORDLISTS/common.txt -mc all -fc 404`' },
      { bins: ['feroxbuster'], idiom: '递归目录扫描：`feroxbuster -u <url> -w $WORDLISTS/common.txt --no-state`' },
      { bins: ['gobuster'], idiom: '目录/VHost/DNS 枚举：`gobuster dir -u <url> -w $WORDLISTS/common.txt`' },
      { bins: ['dirsearch'], idiom: 'Web 路径枚举：`dirsearch -u <url>`' },
      { bins: ['arjun'], idiom: '隐藏 HTTP 参数发现：`arjun -u <url>`' },
      { bins: ['katana'], idiom: '无头爬虫端点提取：`katana -u <url> -silent`' },
      { bins: ['nuclei'], idiom: '模板化漏洞探测：`nuclei -u <url> -silent`' },
      { bins: ['sqlmap'], idiom: '非交互 SQL 注入验证：`sqlmap -u <url> --batch --level=2`' },
      { bins: ['commix'], idiom: '命令注入检测：`commix -u <url> --batch`' },
      { bins: ['xsstrike'], idiom: 'XSS 载荷分析：`xsstrike -u <url>`' },
      { bins: ['nikto'], idiom: 'Web 服务器配置扫描：`nikto -h <url>`' },
      { bins: ['whatweb'], idiom: '技术栈指纹识别：`whatweb <url>`' },
      { bins: ['wpscan'], idiom: 'WordPress 枚举：`wpscan --url <url> --no-update`' },
      { bins: ['ysoserial'], idiom: 'Java 反序列化链生成：`ysoserial <Gadget> "<cmd>"`' },
      { bins: ['ysoserial-net'], idiom: '.NET 反序列化链生成：`ysoserial-net -g <Gadget> -f <Formatter> -c "<cmd>"`' },
      { bins: ['wafw00f'], idiom: 'WAF 识别：`wafw00f <url>`' },
      { bins: ['sslscan', 'sslyze'], idiom: 'TLS 证书与套件审计：`sslscan <host:port>`' },
      { bins: ['subfinder', 'dnsx', 'gau'], idiom: '子域/历史 URL 发现' },
    ],
  },
  {
    id: 'ad',
    title: '内网 / AD / Kerberos / SMB / 横向与隧道',
    summary: '端口发现、ADCS/Kerberos/SMB/LDAP/WinRM 利用与内网穿透',
    kbHint: 'lcl://kb/secskills/attacking-active-directory · lcl://kb/secskills/abusing-adcs',
    tools: [
      { bins: ['nmap'], idiom: '端口与服务识别：`nmap -sV -sC -Pn <ip>`' },
      { bins: ['naabu', 'masscan'], idiom: '高速全端口发现：`naabu -host <ip> -silent`' },
      { bins: ['nxc', 'netexec'], idiom: 'AD/SMB/WinRM/LDAP/SSH 瑞士军刀：`nxc smb <ip> -u <user> -p <pass>`' },
      { bins: ['impacket-secretsdump', 'secretsdump.py'], idiom: '凭据转储（SAM/LSASS/DCSync）：`impacket-secretsdump <domain>/<user>:<pass>@<ip>`' },
      { bins: ['impacket-psexec', 'psexec.py'], idiom: 'SMB 远程执行：`impacket-psexec <domain>/<user>:<pass>@<ip>`' },
      { bins: ['impacket-wmiexec', 'wmiexec.py'], idiom: 'WMI 无落地执行：`impacket-wmiexec <domain>/<user>:<pass>@<ip>`' },
      { bins: ['impacket-GetNPUsers', 'GetNPUsers.py'], idiom: 'AS-REP Roasting 枚举' },
      { bins: ['impacket-GetUserSPNs', 'GetUserSPNs.py'], idiom: 'Kerberoasting 枚举' },
      { bins: ['impacket-ntlmrelayx', 'ntlmrelayx.py'], idiom: 'NTLM 中继攻击' },
      { bins: ['certipy'], idiom: 'ADCS 证书服务漏洞（ESC1-ESC16）：`certipy find -u ... -dc-ip <ip>`' },
      { bins: ['evil-winrm'], idiom: 'WinRM 远程 Shell（优先用 `lcl_shell`）：`evil-winrm -i <ip> -u <user> -p <pass>`' },
      { bins: ['kerbrute'], idiom: 'Kerberos 用户名枚举/密码喷洒：`kerbrute userenum --dc <ip> -d <domain> <list>`' },
      { bins: ['responder', 'Responder'], idiom: 'LLMNR/NBT-NS/mDNS 投毒' },
      { bins: ['coercer', 'Coercer'], idiom: '强制认证（PetitPotam/PrinterBug）' },
      { bins: ['bloodhound-python'], idiom: '远程 AD 攻击路径采集' },
      { bins: ['ldeep', 'ldapsearch', 'ldapdomaindump'], idiom: 'LDAP/AD 目录查询' },
      { bins: ['smbclient', 'smbmap', 'rpcclient', 'enum4linux-ng'], idiom: 'SMB/RPC 共享与用户枚举' },
      { bins: ['donpapi', 'DonPAPI', 'lsassy', 'pypykatz'], idiom: 'DPAPI / LSASS 凭据提取' },
      { bins: ['kinit', 'klist'], idiom: 'Kerberos 票据申请与查看（`KRB5CCNAME=...`）' },
      { bins: ['chisel'], idiom: 'HTTP/SOCKS5 反向隧道：`chisel server -p <port> --reverse`' },
      { bins: ['ligolo-agent'], idiom: 'Ligolo-ng 三层隧道代理' },
      { bins: ['proxychains4', 'sshuttle', 'socat'], idiom: '代理链 / 端口转发 / 流量桥接' },
      { bins: ['linpeas.sh', 'pspy64'], idiom: 'Linux 提权枚举 / 无 root 进程监控（可投递到目标）' },
      { bins: ['redis-cli', 'psql', 'mysql', 'sqlite3'], idiom: '数据库直连客户端' },
    ],
  },
  {
    id: 'firmware',
    title: '固件解包 / 取证 / 流量分析',
    summary: '多文件系统递归解包、镜像/隐写/内存取证与 pcap 解析',
    kbHint: 'lcl://kb/iot-firmware-pwn · lcl://kb/secskills/analyzing-firmware-images',
    tools: [
      { bins: ['unblob'], idiom: '通用固件/归档递归解包（首选）：`unblob -e <out_dir> <image>`' },
      { bins: ['binwalk'], idiom: '固件签名扫描/熵值/提取：`binwalk -Me <image>` / `binwalk -E <image>`' },
      { bins: ['unsquashfs'], idiom: 'SquashFS 文件系统解压：`unsquashfs -d <out> <fs.squashfs>`' },
      { bins: ['jefferson'], idiom: 'JFFS2 固件提取：`jefferson -d <out> <fs.jffs2>`' },
      { bins: ['ubireader_extract_files'], idiom: 'UBI/UBIFS 固件提取' },
      { bins: ['tshark'], idiom: '非交互 pcap 流量解析：`tshark -r <cap.pcap> -Y "<filter>" -T fields ...`' },
      { bins: ['volatility3', 'vol'], idiom: '内存镜像取证：`volatility3 -f <mem.raw> <plugin>`' },
      { bins: ['exiftool', 'foremost', 'steghide', 'fls'], idiom: '元数据 / 文件雕刻 / 隐写 / 磁盘取证' },
      { bins: ['tesseract'], idiom: '图像 OCR 文本提取：`tesseract <img.png> stdout`' },
    ],
  },
  {
    id: 'crypto',
    title: '口令爆破 / 哈希破解 / 密码学',
    summary: '离线哈希破解、在线协议爆破与证书/密钥分析',
    kbHint: 'lcl://kb/secskills/cracking-passwords',
    tools: [
      { bins: ['hashcat'], idiom: '离线哈希破解（配 `$WORDLISTS/rockyou.txt`）：`hashcat -m <mode> <hashfile> $WORDLISTS/rockyou.txt`' },
      { bins: ['john'], idiom: 'John the Ripper 破解：`john --wordlist=$WORDLISTS/rockyou.txt <hashfile>`' },
      { bins: ['hydra'], idiom: '在线协议爆破：`hydra -l <user> -P $WORDLISTS/10k-most-common.txt <ip> <proto>`' },
      { bins: ['medusa'], idiom: '并行在线登录爆破' },
      { bins: ['openssl'], idiom: '证书/加解密/TLS 调试：`openssl x509 / enc / rsa / s_client`' },
    ],
  },
]

const CURATED_PY_PACKAGES: Array<{ pkg: string; importName: string; role: string }> = [
  { pkg: 'r2pipe', importName: 'r2pipe', role: '持久 radare2/r2ghidra 编程接口（`r2=r2pipe.open(bin); r2.cmdj("aflj"); r2.cmd("pdg @ main")`）' },
  { pkg: 'pyghidra', importName: 'pyghidra', role: 'Ghidra Headless Python API（批量反编译/P-code）' },
  { pkg: 'pwntools', importName: 'pwn', role: 'ELF/ROP/fmtstr/远程交互/shellcraft（`from pwn import *`）' },
  { pkg: 'z3-solver', importName: 'z3', role: 'SMT 约束求解（逆向算法/keygen/密码学）' },
  { pkg: 'capstone', importName: 'capstone', role: '多架构反汇编引擎' },
  { pkg: 'keystone-engine', importName: 'keystone', role: '多架构汇编引擎' },
  { pkg: 'unicorn', importName: 'unicorn', role: '多架构 CPU 指令仿真引擎' },
  { pkg: 'sympy', importName: 'sympy', role: '符号数学/数论求解（RSA/格/方程）' },
  { pkg: 'pycryptodome', importName: 'Crypto', role: 'AES/RSA/ECC/Hash 密码学原语' },
  { pkg: 'cryptography', importName: 'cryptography', role: '现代 TLS/X.509/JWK/AEAD 密码学' },
  { pkg: 'pyjwt', importName: 'jwt', role: 'JWT 解析/伪造/密钥破解' },
  { pkg: 'impacket', importName: 'impacket', role: 'SMB/Kerberos/DCE-RPC/LDAP/MSSQL 协议栈' },
  { pkg: 'paramiko', importName: 'paramiko', role: '编程式 SSH/SFTP 客户端' },
  { pkg: 'requests', importName: 'requests', role: '持久 Session HTTP 客户端' },
  { pkg: 'httpx', importName: 'httpx', role: 'HTTP/1.1 + HTTP/2 异步/同步客户端' },
  { pkg: 'beautifulsoup4', importName: 'bs4', role: 'HTML/XML 解析' },
  { pkg: 'websockets', importName: 'websockets', role: 'WebSocket 交互测试' },
  { pkg: 'protobuf', importName: 'google.protobuf', role: 'Protobuf/gRPC 编解码' },
  { pkg: 'ldap3', importName: 'ldap3', role: '编程式 LDAP/AD 枚举与修改' },
  { pkg: 'pypsrp', importName: 'pypsrp', role: '编程式 WinRM/PSRP 远程执行' },
  { pkg: 'pypykatz', importName: 'pypykatz', role: '纯 Python LSASS/SAM/NTDS 解析' },
]

function normalizePyName(name: string): string {
  return name.trim().toLowerCase().replace(/[._]+/g, '-')
}

function isExecutableFile(fullPath: string): boolean {
  try {
    const st = statSync(fullPath)
    if (!st.isFile()) return false
    if (process.platform === 'win32') return true
    accessSync(fullPath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function listDirFiles(dir: string | undefined, maxFiles = 80): EnvAssetFile[] {
  if (!dir || !existsSync(dir)) return []
  try {
    const entries = readdirSync(dir, { withFileTypes: true })
    const out: EnvAssetFile[] = []
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue
      const full = path.join(dir, ent.name)
      try {
        const st = statSync(full)
        if (!st.isFile()) continue
        out.push({ name: ent.name, path: full, sizeBytes: st.size })
      } catch {
        // ignore broken symlink
      }
      if (out.length >= maxFiles) break
    }
    out.sort((a, b) => a.name.localeCompare(b.name))
    return out
  } catch {
    return []
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

function discoverSitePackages(venvDir?: string): string[] {
  const dirs: string[] = []
  if (venvDir && existsSync(venvDir)) {
    const libDir = path.join(venvDir, 'lib')
    if (existsSync(libDir)) {
      try {
        for (const ent of readdirSync(libDir)) {
          const sp = path.join(libDir, ent, 'site-packages')
          if (existsSync(sp)) dirs.push(sp)
        }
      } catch {
        // ignore
      }
    }
    const winSp = path.join(venvDir, 'Lib', 'site-packages')
    if (existsSync(winSp)) dirs.push(winSp)
  }
  return dirs
}

function scanPyDistInfo(siteDirs: string[]): Set<string> {
  const pkgs = new Set<string>()
  for (const dir of siteDirs) {
    if (!existsSync(dir)) continue
    try {
      for (const ent of readdirSync(dir)) {
        const m = ent.match(/^([A-Za-z0-9._-]+?)-\d[^/]*\.(?:dist-info|egg-info)$/i)
        if (m?.[1]) pkgs.add(normalizePyName(m[1]))
      }
    } catch {
      // ignore
    }
  }
  return pkgs
}

let cachedSnapshot: EnvProbeSnapshot | null = null

export function probeEnvironment(options: EnvProbeOptions = {}): EnvProbeSnapshot {
  const isCustom = Boolean(options.env || options.pathDirs || options.sitePackagesDirs)
  if (!isCustom && !options.refresh && cachedSnapshot) {
    return cachedSnapshot
  }

  const env = options.env ?? process.env
  const pathRaw = String(env.PATH ?? '')
  const searchDirs: string[] = options.pathDirs
    ? [...options.pathDirs]
    : [
        ...(env.LCL_TOOLS ? [path.join(env.LCL_TOOLS, 'bin')] : []),
        ...(env.LCL_VENV ? [path.join(env.LCL_VENV, 'bin')] : []),
        ...(env.GHIDRA_HOME ? [path.join(env.GHIDRA_HOME, 'support')] : []),
        ...pathRaw.split(path.delimiter).filter(Boolean),
      ]

  const seenDirs = new Set<string>()
  const bins = new Map<string, string>()
  for (const dir of searchDirs) {
    const resolved = path.resolve(dir)
    if (seenDirs.has(resolved) || !existsSync(resolved)) continue
    seenDirs.add(resolved)
    try {
      for (const name of readdirSync(resolved)) {
        if (name.startsWith('.')) continue
        const lc = name.toLowerCase()
        if (bins.has(lc)) continue
        const full = path.join(resolved, name)
        if (isExecutableFile(full)) {
          bins.set(lc, full)
        }
      }
    } catch {
      // ignore unreadable directory
    }
  }

  const venvDir = env.LCL_VENV && existsSync(env.LCL_VENV)
    ? env.LCL_VENV
    : env.VIRTUAL_ENV && existsSync(env.VIRTUAL_ENV)
      ? env.VIRTUAL_ENV
      : undefined
  const siteDirs = options.sitePackagesDirs ?? discoverSitePackages(venvDir)
  const pyPackages = scanPyDistInfo(siteDirs)

  const wordlistsDir = env.WORDLISTS && existsSync(env.WORDLISTS)
    ? env.WORDLISTS
    : env.LCL_TOOLS && existsSync(path.join(env.LCL_TOOLS, 'wordlists'))
      ? path.join(env.LCL_TOOLS, 'wordlists')
      : undefined
  const winToolsDir = env.LCL_WIN && existsSync(env.LCL_WIN)
    ? env.LCL_WIN
    : env.LCL_TOOLS && existsSync(path.join(env.LCL_TOOLS, 'win'))
      ? path.join(env.LCL_TOOLS, 'win')
      : undefined
  const ghidraHome = env.GHIDRA_HOME && existsSync(env.GHIDRA_HOME) ? env.GHIDRA_HOME : undefined
  const pythonBin = bins.get('python3') ?? bins.get('python')

  const snap: EnvProbeSnapshot = {
    platform: `${os.platform()}/${os.arch()}`,
    arch: os.arch(),
    nodeVersion: process.version,
    probedAt: Date.now(),
    bins,
    pyPackages,
    ...(pythonBin ? { pythonBin } : {}),
    ...(venvDir ? { venvDir } : {}),
    ...(wordlistsDir ? { wordlistsDir } : {}),
    wordlists: listDirFiles(wordlistsDir),
    ...(winToolsDir ? { winToolsDir } : {}),
    winTools: listDirFiles(winToolsDir),
    ...(ghidraHome ? { ghidraHome } : {}),
  }

  if (!isCustom) cachedSnapshot = snap
  return snap
}

export function resetEnvironmentProbeCache(): void {
  cachedSnapshot = null
}

/** O(1) 检查某工具名（含常见别名）是否在当前环境中真实可执行。 */
export function isToolInstalledInEnv(toolName: string, snap: EnvProbeSnapshot = probeEnvironment()): boolean {
  const raw = String(toolName ?? '').trim().toLowerCase()
  if (!raw) return false
  if (snap.bins.has(raw)) return true
  const aliases: Record<string, string[]> = {
    'ghidra-headless': ['analyzeheadless'],
    ghidra: ['analyzeheadless', 'ghidrarun'],
    radare2: ['r2', 'radare2'],
    netexec: ['nxc', 'netexec'],
    crackmapexec: ['nxc', 'crackmapexec'],
    impacket: ['impacket-secretsdump', 'secretsdump.py'],
    'enum4linux-ng': ['enum4linux-ng', 'enum4linux-ng.py'],
    'volatility3': ['volatility3', 'vol'],
    volatility: ['volatility3', 'vol'],
    responder: ['responder'],
    metasploit: ['msfconsole'],
    burpsuite: ['burpsuite'],
    'john-the-ripper': ['john'],
    pwntools: ['pwn'],
    'detect-it-easy': ['diec'],
    'detectiteasy': ['diec'],
    'ropgadget': ['ropgadget'],
    'pyinstxtractor': ['pyinstxtractor-ng', 'pyinstxtractor'],
  }
  const cand = aliases[raw]
  if (cand) return cand.some((c) => snap.bins.has(c))
  if (snap.pyPackages.has(normalizePyName(raw))) return true
  return false
}

function resolveInstalledTool(spec: EnvToolSpec, snap: EnvProbeSnapshot): { bin: string; path: string } | null {
  for (const b of spec.bins) {
    const hit = snap.bins.get(b.toLowerCase())
    if (hit) return { bin: spec.label ?? b, path: hit }
  }
  return null
}

export function renderEnvOverview(snap: EnvProbeSnapshot = probeEnvironment()): string {
  const lines: string[] = [
    `# 当前运行环境真实能力清单（实时探测 · 零虚报）`,
    `平台: ${snap.platform} · Node ${snap.nodeVersion}${snap.pythonBin ? ` · Python=${snap.pythonBin}` : ''}${snap.venvDir ? ` (venv=${snap.venvDir})` : ''} · PATH 可执行=${snap.bins.size}`,
    '',
    '## 按领域展开（复制 URI 即可查看已装工具与标准非交互用法）',
  ]

  for (const cat of CURATED_CATEGORIES) {
    const installed = cat.tools
      .map((t) => resolveInstalledTool(t, snap))
      .filter((x): x is { bin: string; path: string } => x !== null)
    const preview = installed.slice(0, 8).map((x) => x.bin).join(', ')
    const extra = installed.length > 8 ? ` …(+${installed.length - 8})` : ''
    lines.push(
      `- \`lcl://env/${cat.id}\` — **${cat.title}** (${installed.length}/${cat.tools.length} 已装)${preview ? `: ${preview}${extra}` : ': （本机未装）'}`,
    )
  }

  const pyInstalled = CURATED_PY_PACKAGES.filter((p) => snap.pyPackages.has(normalizePyName(p.pkg)))
  lines.push(
    `- \`lcl://env/python\` — **\`lcl_eval\` 持久 Python 库** (${pyInstalled.length} 核心库 / 共 ${snap.pyPackages.size} 包)${pyInstalled.length ? `: ${pyInstalled.slice(0, 8).map((p) => p.importName).join(', ')}${pyInstalled.length > 8 ? '…' : ''}` : ''}`,
  )

  const assetParts: string[] = []
  if (snap.wordlists.length) assetParts.push(`$WORDLISTS (${snap.wordlists.length} 个字典: ${snap.wordlists.slice(0, 4).map((f) => f.name).join(', ')})`)
  if (snap.winTools.length) assetParts.push(`$LCL_WIN (${snap.winTools.length} 个 Windows PE)`)
  if (snap.ghidraHome) assetParts.push(`$GHIDRA_HOME=${snap.ghidraHome}`)
  lines.push(
    `- \`lcl://env/assets\` — **预置字典与二进制资产**: ${assetParts.length ? assetParts.join(' · ') : '（当前环境未配置额外资产目录）'}`,
  )

  lines.push(
    '',
    '快捷查任意命令/库/字典：`lcl_read(uri="lcl://env?q=<工具或关键词>")` · 全部伪协议目录：`lcl_read(uri="lcl://help")`',
  )
  return lines.join('\n')
}

export function renderEnvCategory(categoryRaw: string, snap: EnvProbeSnapshot = probeEnvironment()): string {
  const cat = categoryRaw.trim().toLowerCase()
  const aliases: Record<string, EnvCategory> = {
    re: 're',
    reverse: 're',
    pwn: 're',
    binary: 're',
    bin: 're',
    web: 'web',
    http: 'web',
    ad: 'ad',
    net: 'ad',
    network: 'ad',
    intranet: 'ad',
    lateral: 'ad',
    firmware: 'firmware',
    iot: 'firmware',
    forensics: 'firmware',
    crypto: 'crypto',
    crack: 'crypto',
    password: 'crypto',
    python: 'python',
    py: 'python',
    eval: 'python',
    assets: 'assets',
    wordlists: 'assets',
    wordlist: 'assets',
    win: 'assets',
    windows: 'assets',
  }
  const resolved = aliases[cat]
  if (!resolved) {
    return [
      `未知环境分类 "${categoryRaw}"。可用分类：\`re\` | \`web\` | \`ad\` | \`firmware\` | \`crypto\` | \`python\` | \`assets\`，或用 \`lcl://env?q=${encodeURIComponent(categoryRaw)}\` 全量搜索。`,
      '',
      renderEnvOverview(snap),
    ].join('\n')
  }

  if (resolved === 'python') {
    const installed = CURATED_PY_PACKAGES.filter((p) => snap.pyPackages.has(normalizePyName(p.pkg)))
    const lines: string[] = [
      `# lcl_eval 持久 Python 运行时（${snap.pythonBin ?? 'python3'} · 已装 ${snap.pyPackages.size} 包）`,
      '',
      ...(installed.length
        ? installed.map((p) => `- \`import ${p.importName}\` (${p.pkg}) — ${p.role}`)
        : ['- （未在 venv 中检测到预装安全库；可用 `lcl_eval` 查看 `sys.path`）']),
      '',
      '提示：`lcl_eval` 跨步骤保持内存变量与 Session；遇逆向优先 `import r2pipe` / `from pwn import *` / `import z3`。返回总览：`lcl_read(uri="lcl://env")`',
    ]
    return lines.join('\n')
  }

  if (resolved === 'assets') {
    const lines: string[] = ['# 预置字典与二进制资产（真实路径，直接引用勿全盘 find）', '']
    if (snap.wordlistsDir && snap.wordlists.length) {
      lines.push(`## $WORDLISTS (${snap.wordlistsDir})`)
      for (const f of snap.wordlists) {
        lines.push(`- \`${f.path}\` (${formatSize(f.sizeBytes)})`)
      }
      lines.push('')
    } else {
      lines.push('## $WORDLISTS', '- （当前环境未配置 $WORDLISTS 目录）', '')
    }
    if (snap.winToolsDir && snap.winTools.length) {
      lines.push(`## $LCL_WIN (${snap.winToolsDir} · 共 ${snap.winTools.length} 个，供上传到目标 Windows 执行)`)
      lines.push(snap.winTools.map((f) => `\`${f.name}\``).join(' · '))
      lines.push('')
    } else {
      lines.push('## $LCL_WIN', '- （当前环境未配置 $LCL_WIN 目录）', '')
    }
    if (snap.ghidraHome) {
      lines.push(`## $GHIDRA_HOME`, `- \`${snap.ghidraHome}\`（无头入口：\`${snap.ghidraHome}/support/analyzeHeadless\`）`, '')
    }
    lines.push('返回总览：`lcl_read(uri="lcl://env")`')
    return lines.join('\n')
  }

  const def = CURATED_CATEGORIES.find((c) => c.id === resolved)!
  const installed: Array<{ bin: string; path: string; idiom: string }> = []
  const missing: string[] = []
  for (const spec of def.tools) {
    const hit = resolveInstalledTool(spec, snap)
    if (hit) installed.push({ ...hit, idiom: spec.idiom })
    else missing.push(spec.label ?? spec.bins[0]!)
  }

  const lines: string[] = [
    `# 环境工具 · ${def.title}（${installed.length} 已装 / ${missing.length} 未装）`,
    def.summary,
    '',
    '## ✓ 已装可用（附标准非交互开源用法）',
    ...(installed.length
      ? installed.map((t) => `- **\`${t.bin}\`** — ${t.idiom}`)
      : ['- （当前分类在本机无预装工具）']),
  ]

  if (resolved === 're') {
    const rePy = CURATED_PY_PACKAGES
      .filter((p) => ['r2pipe', 'pyghidra', 'pwntools', 'z3-solver', 'capstone', 'keystone-engine', 'unicorn'].includes(p.pkg))
      .filter((p) => snap.pyPackages.has(normalizePyName(p.pkg)))
    if (rePy.length) {
      lines.push('', '## ✓ `lcl_eval` 持久 Python 逆向库（零交互挂起）')
      for (const p of rePy) {
        lines.push(`- \`import ${p.importName}\` — ${p.role}`)
      }
    }
  }

  if (missing.length) {
    lines.push('', `未装（勿盲调）：${missing.join(', ')}`)
  }
  lines.push('', `配套离线技法：\`${def.kbHint}\` · 返回总览：\`lcl_read(uri="lcl://env")\``)
  return lines.join('\n')
}

export function renderEnvSearch(query: string, snap: EnvProbeSnapshot = probeEnvironment()): string {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return renderEnvOverview(snap)

  const binHits: Array<{ name: string; fullPath: string; idiom?: string }> = []
  const idiomByBin = new Map<string, string>()
  for (const cat of CURATED_CATEGORIES) {
    for (const spec of cat.tools) {
      for (const b of spec.bins) idiomByBin.set(b.toLowerCase(), spec.idiom)
    }
  }

  for (const [name, fullPath] of snap.bins) {
    const idiom = idiomByBin.get(name)
    if (name.includes(q) || (idiom && idiom.toLowerCase().includes(q))) {
      binHits.push({ name, fullPath, ...(idiom ? { idiom } : {}) })
    }
  }
  binHits.sort((a, b) => (a.name === q ? -1 : b.name === q ? 1 : a.name.localeCompare(b.name)))

  const pyHits = [...snap.pyPackages].filter((p) => p.includes(normalizePyName(q))).sort()
  const assetHits = [...snap.wordlists, ...snap.winTools].filter((f) => f.name.toLowerCase().includes(q))

  const lines: string[] = [`# 环境实时检索："${query}"`, '']
  if (binHits.length) {
    lines.push(`## ✓ 可执行命令 (${binHits.length})`)
    for (const h of binHits.slice(0, 20)) {
      lines.push(`- \`${h.name}\` (\`${h.fullPath}\`)${h.idiom ? ` — ${h.idiom}` : ''}`)
    }
    if (binHits.length > 20) lines.push(`- … 另有 ${binHits.length - 20} 个匹配`)
    lines.push('')
  }
  if (pyHits.length) {
    lines.push(`## ✓ Python venv 包 (${pyHits.length})`, pyHits.slice(0, 20).map((p) => `\`${p}\``).join(', '), '')
  }
  if (assetHits.length) {
    lines.push(`## ✓ 资产文件 (${assetHits.length})`)
    for (const f of assetHits.slice(0, 15)) {
      lines.push(`- \`${f.path}\` (${formatSize(f.sizeBytes)})`)
    }
    lines.push('')
  }
  if (!binHits.length && !pyHits.length && !assetHits.length) {
    lines.push(`未在当前环境 PATH / Python venv / 资产目录中找到 "${query}"。`, '')
  }
  lines.push('查看完整分类：`lcl_read(uri="lcl://env")` · 查离线技法：`lcl_read(uri="lcl://kb/search?q=' + encodeURIComponent(query) + '")`')
  return lines.join('\n')
}

export function renderLclHelp(invalidUri?: string): string {
  const lines: string[] = []
  if (invalidUri) {
    lines.push(`未识别的 LCL URI: \`${invalidUri}\` — 下方为完整自解释目录，直接复制对应 URI 即可：`, '')
  }
  lines.push(
    '# LCL 伪协议目录（lcl:// · 开盒即用）',
    '',
    '## 1. 环境与离线知识（初始化 .lcl/ 前后均可直接读）',
    '- `lcl://env` — 查看本机真实预装工具、`$WORDLISTS`、`$LCL_WIN` 与 `lcl_eval` Python 库（别名 `lcl://tools`）',
    '- `lcl://env/<re|web|ad|firmware|crypto|python|assets>` — 展开单类工具及标准非交互用法',
    '- `lcl://env?q=<词>` — 实时检索任意命令、Python 包或字典文件',
    '- `lcl://kb` · `lcl://kb/search?q=<词>` — 检索 1,072 篇离线渗透/逆向 SOP 与工具技法（自动标注本环境 `[✓ 已装]`）',
    '- `lcl://kb/gtfo/<命令>` · `lcl://kb/pat/<主题>` — 直读 GTFOBins 提权或 PayloadsAllTheThings',
    '',
    '## 2. 作业边界与规范实体图（资产与防串题）',
    '- `lcl://scope` — 当前纪元声明式边界规则（allow/deny/via:* 继承规则）',
    '- `lcl://graph` · `lcl://graph?include=all` — 规范实体关系图（含隔离区审计视图）',
    '- `lcl://obj/<id>` · `lcl://obj/<id>/children` · `lcl://obj/<id>/neighbors` — 单实体完整档案、包含子节点与邻接边',
    '- `lcl://matrix` · `lcl://matrix?obj=<id>` — 实体 × 未消费线索覆盖率缺口矩阵',
    '',
    '## 3. 记忆回溯、反证与原始归档',
    '- `lcl://leads` — 未消费关键线索原文 · `lcl://state` — 完整记忆快照 · `lcl://search?q=<词>` — 全量事件检索',
    '- `lcl://refute/<eXXX>` — 为死路生成洁净反证任务卡',
    '- `lcl://raw/list` · `lcl://raw/<文件>?pattern=<正则>#L1-L80` — 检索大输出无损归档',
  )
  return lines.join('\n')
}
