# 第三方来源与许可

本目录内容来自以下公开仓库，按原许可再分发。除「按 skill 平铺、去掉图片与演示资源」外，文件内容未改写；各仓库的 LICENSE 均随目录保留。

## trilwu/secskills

- 仓库：https://github.com/trilwu/secskills
- 许可：MIT（`secskills/LICENSE`）
- 范围：`secskills-offense/skills/` 与 `secskills-core/skills/` 全量，共 70 个 skill（含各 skill 的 `references/`）

## elementalsouls/Claude-BugHunter

- 仓库：https://github.com/elementalsouls/Claude-BugHunter
- 许可：代码 MIT（`claude-bughunter/LICENSE`）；文档内容 CC BY 4.0（`claude-bughunter/LICENSE-CONTENT`）
- 范围：`skills/` 全量 84 个 skill，另收 `commands/` 的 15 个 slash command 到 `_commands/`

## uphiago/recon-skills

- 仓库：https://github.com/uphiago/recon-skills
- 许可：MIT（`recon-skills/LICENSE`）
- 范围：原仓库 `recon/`、`chains/`、`meta/`、`infra/` 共 47 个 skill。`redteam/` 与 Claude-BugHunter 内容重叠，未重复收录；`meta/pentest-playbook` 与本包同名 skill 冲突，未收录。

## x-glacier/kali-pentest

- 仓库：https://github.com/x-glacier/kali-pentest
- 许可：Apache-2.0（`kali-pentest/LICENSE`）
- 范围：中文版 `kali-pentest-zh/` 的 SKILL 与 `references/`（工具手册、16 类场景）；未收 demo 截图与录屏。

## swisskyrepo/PayloadsAllTheThings

- 仓库：https://github.com/swisskyrepo/PayloadsAllTheThings
- 许可：MIT（`payloadsallthethings/LICENSE`）
- 范围：仅保留 `.md` / `.py` / `.sh` / `.json` / `.yaml` / `.txt` 文本文件，去掉图片与二进制；目录名保持原样。

## GTFOBins/GTFOBins.github.io

- 仓库：https://github.com/GTFOBins/GTFOBins.github.io
- 许可：GPL-3.0（`gtfobins/LICENSE`）
- 范围：`_gtfobins/*.md` 命令速查共 478 个文件；未收站点构建代码。

## predyy/CVE-2026-34990

- 仓库：https://github.com/predyy/CVE-2026-34990
- 许可：MIT
- 形式：`skills/pentest-playbook/scripts/cups_cve_2026_34990.py`，文件头保留原始出处与用途说明。

## 本地内容

`skills/pentest-playbook/`、`skills/iot-firmware-pwn/` 由 9ue33 编写，MIT。
