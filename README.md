# HerdrLink · Quiet Intelligence

本机 Herdr 只读查看器。需要 Node.js 20+ 和可从 `PATH` 调用的 Herdr CLI（按 0.9.5 的 JSON 格式实现）。无第三方运行时依赖。

## 一行安装

需要 Node.js 20+、npm 和 Herdr TUI。只在获准安装的机器上使用，先核对[发布页](https://github.com/Polly2014/HerdrLink/releases/latest)上的脚本来源。脚本下载固定版本，校验 SHA-256，再通过 npm 安装，不更改执行策略、不安装 Hook、不创建隧道。

Windows PowerShell：

```powershell
irm https://github.com/Polly2014/HerdrLink/releases/latest/download/install.ps1 | iex
```

macOS / Linux：

```sh
curl -fsSL https://github.com/Polly2014/HerdrLink/releases/latest/download/install.sh | sh
```

启动用 `herdrlink`，诊断用 `herdrlink doctor`，卸载用 `npm uninstall -g herdrlink`。Windows 如果 npm 的 PowerShell shim 不可用，使用 `herdrlink.cmd`。如果组织不允许远程脚本，请使用批准的软件分发方式。

维护者：同一 GitHub Release 必须包含 `install.ps1`、`install.sh` 和 `herdrlink-0.5.0.tgz`。每次重新执行 `npm pack` 后需核对并同步两个脚本中的版本及摘要。离线测试可用 `HERDRLINK_ARCHIVE` 指向已校验的本地包。

## Windows DevBox 离线安装

前提：DevBox 已有 Node.js 20+、npm、Herdr TUI，组织允许安装此工具。若远程桌面已将 Mac 上的 `HerdrLink` 文件夹映射为 `\\tsclient\HerdrLink`，并且目录中已有 `npm pack` 生成的包，在 Windows PowerShell 执行一行（映射名不同时替换路径）：

```powershell
npm.cmd install -g --offline --ignore-scripts --no-audit --no-fund "\\tsclient\HerdrLink\herdrlink-0.5.0.tgz"; if ($LASTEXITCODE -eq 0) { herdrlink.cmd }
```

安装后无需保持映射，日常运行 `herdrlink.cmd`。单独诊断用 `herdrlink.cmd doctor`，卸载用 `npm.cmd uninstall -g herdrlink`。如果全局 npm 目录未加入 PATH，使用 `& "$(npm.cmd prefix -g)\herdrlink.cmd"`。该命令从已可访问的包安装，不会下载 Node 或安装 Herdr、修改用户配置或开启隧道。

### ZIP 备选方式

在允许使用此工具的 DevBox 上，用运行 Herdr TUI 的 Windows 用户解压完整包，双击 `Start-HerdrLink.cmd`。它检查本机 Node.js 和 Herdr、运行只读诊断，成功监听后请求默认浏览器打开工作台。若浏览器没有自动打开，在 **DevBox 内** 访问窗口打印的地址（默认 `http://127.0.0.1:4317/`）。若不允许批处理脚本，遵循组织软件使用政策，不更改执行策略。

从 Mac 使用已有的 Remote Desktop 连接时，工作台位于远程桌面内，不是 Mac 本机的同名地址。看到预期的工作区、能切换终端并看到新输出才算接入成功。若只有「终端」，先看上报诊断，勿为了验证而关闭有任务运行的窗格。此启动器不会安装软件、修改 Hook、创建隧道或开启远程访问。

## 命令行启动

```sh
npm run doctor
npm start
```

在同一台机器打开 `http://127.0.0.1:4317/`。在运行 Herdr 的用户下启动；不需要指定会话或 socket。按 Ctrl+C 停止查看器，不会关闭 Herdr。若端口已占用，可在 macOS 上执行 `HERDRLINK_PORT=4318 npm start`。无需 `npm install`。

`npm run doctor` 是可选的只读检查，报告 Node / Herdr 版本、活动会话数、Claude 和 Copilot 集成状态与已上报标识的窗格数。不会安装 Hook、读取对话或显示会话 ID。集成已就绪不代表旧窗格补报了标识；此类窗格在列表中标注「仅终端」。上报成功也不保证本机有对应的对话文件。

- 自动发现正在运行的默认和命名会话，按 Herdr 报告的状态分组。普通终端也可查看；未识别的状态不会被当作任务完成。
- 按工作区、会话名、Agent、标签或 Pane ID 筛选；不搜索对话正文。切换窗格和对话 / 终端视图时分别记住滚动位置，在底部时继续跟随。位置只保存在当前页面内存中，页面刷新、目标消失或连接中断后清除。
- 选择终端后才读取最近 120 行纯文本，约每 1.5 秒刷新；未选择时约每 3 秒刷新列表。隐藏页面时暂停。向上滚动可暂停跟随底部。
- 终端保留原始换行和列对齐，超宽内容可在终端区域左右滚动；对话正文仍按可用宽度换行。
- 以会话名、Pane ID、终端 ID 和 Herdr 上报的 Agent 会话标识区分目标，读取前后核对快照。终端消失或标识改变时需要重新选择。如果 Herdr 没有上报线程切换，查看器不能独立识别。
- 只在 IPv4 回环地址监听，没有登录系统。本机其他进程和用户也可能读取终端内容，只适用于可信的单用户环境。不要转发端口或接入隧道。手机布局仅供本机浏览器窄屏预览。

正式入口不包含发送、审批、启动 Agent 或远程连接功能。

## 对话与终端

只有选中终端后，才按 Herdr `agent_session` 中明确的 ID 或路径查找本机 JSONL。使用 Herdr 的相应 Agent 集成上报标识。没有标识、存在歧义、格式不支持或读取失败时，退回终端并显示原因，不按工作目录或时间推断。

| Agent | 默认目录 | 自定义根目录变量 |
| --- | --- | --- |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-…-<id>.jsonl` | `CODEX_HOME` |
| Claude Code | `~/.claude/projects/<project>/<id>.jsonl` | `CLAUDE_CONFIG_DIR` |
| Copilot CLI | `~/.copilot/session-state/<id>/events.jsonl` | `COPILOT_HOME` |

对话默认显示最近 80 条用户及助手消息。顶部的「加载更早消息」每次将显示范围扩大 80 条，最多 400 条，始终限于文件末尾 2 MiB。上翻时尽量保持当前段落的位置；若该段已移出读取范围，则无法保留。页面刷新后恢复默认范围。

助手回复支持标题、引用、单层列表、粗体、行内代码、围栏代码块和简单 Markdown 表格。表格每行列数需一致，单元格内的竖线写作 `\|`；宽表可在表格内横向滚动。「复制原文」复制未经排版的回复。HTML、链接和图片地址只显示文字，不执行或加载外部内容。对话不展示工具结果和推理字段，不是完整历史或完整 Markdown 渲染器。终端视图仍会显示原始可见输出。更新后端后重启 `npm start` 并刷新页面。

Claude Code 和 Copilot CLI 有工具调用时，可点「记录」查看当前会话最近 2 MiB 中最多 50 次调用。按调用 ID 关联请求与返回，只列出工具名和记录中的状态，不返回工具参数、结果正文或调用 ID。「已请求」「已启动」表示尚未观察到对应返回，不代表工具仍在运行；「已返回」不代表任务整体成功。

### Codex 提示「Herdr 未上报会话标识」

先用 `herdr integration status` 检查 Codex 集成，并在 Codex `/hooks` 中确认 Herdr 的 `SessionStart` 已审核、已启用。如果仍未上报，在 Herdr 的新窗格中启动：

```sh
codex --no-daemon
```

这只让本次启动使用独立进程，不停止共享服务，也不会给旧窗格补报标识。在 macOS、Herdr 0.9.5 和 Codex CLI 0.179.0 的一次实测中，普通启动的 Hook 缺少 Herdr 窗格环境变量；独立启动并完成一轮对话后，HerdrLink 成功读取了该线程。

## 验收

`npm test` 运行 Node 自带测试。可选浏览器回归测试 `python3 test/reader.py` 需要 Python Playwright 和 Chromium，使用独立的 14317 端口和模拟响应，不调用真实 Agent。
