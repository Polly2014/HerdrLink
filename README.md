# HerdrLink · Quiet Intelligence

Herdr TUI 的本机优先工作台。需要 Node.js 20+、npm 和 `PATH` 中的 Herdr CLI（以 0.9.5 为基线）。默认本机只读；控制和手机连接需要主机显式开启。当前为 **1.0.0-rc.8 候选版**，稳定版仍为 0.5.0。

## 从候选版启动

源码目录先运行 `npm ci --ignore-scripts` 和 `npm run build`，再用 `node cli.js` 代替以下命令中的 `herdrlink`。也可以用 `npm install -g --ignore-scripts ./herdrlink-1.0.0-rc.8.tgz` 安装候选包。为避免覆盖已安装的稳定版，优先从源码启动。若 4317 已占用，macOS 在命令前加 `HERDRLINK_PORT=4319`，PowerShell 先执行 `$env:HERDRLINK_PORT='4319'`。

```sh
herdrlink doctor
herdrlink serve default --control --tunnel
```

### RC8：按需使用增强依赖

`ws` 和 `@lydell/node-pty` 是可选依赖。默认安装会尝试获取它们；只需要手机收件箱时，也可以用 `npm install -g --omit=optional --ignore-scripts ./herdrlink-1.0.0-rc.8.tgz`。仍需要 npm 能获取其余运行依赖，这不是离线安装包。

- 未安装指定版本的 `ws` 时，主机提示使用 HTTP 轮询，页面不再尝试连接 WebSocket。前台收件箱约每 3 秒刷新，查看会话时约每 1.5 秒刷新。Agent 回复、单选、提醒与记住设备不依赖 WebSocket。
- 有 `ws` 但没有 PTY 时，仍可实时刷新。只有原始终端接管（`--control --terminal`）需要两者及对应平台的 PTY 组件。显式请求接管而缺少依赖时，服务会在监听、签发配对码和开启隧道之前退出。
- 用 `herdrlink doctor` 检查可用能力。需要接管终端时，待获准的软件源提供相应版本后，用 `--include=optional` 重新安装并重启，不必更换源或降低版本。

在受信任的项目目录、独立的主机终端运行，**不要从准备共享的窗格中启动服务**。`default` 可换成指定的 Herdr Session。新建工作区使用启动目录。未指定 `--tunnel` 时仅使用本机回环地址。通过 `--tunnel` 使用已登录且获准的 Microsoft Dev Tunnels CLI，默认创建临时私有入口，过期参数为 1 小时。在 iPhone Safari 扫描二维码、完成身份登录、添加至主屏幕后，在实际使用的窗口配对。二维码仅含地址，不含配对码。主机必须保持唤醒。入口无效或隧道关闭时保留本机服务，不回退到匿名访问。

如需固定地址，先使用 Dev Tunnels 官方工具准备仅所有者可用、只有一个 HTTP 端口且端口号与 HerdrLink 一致的专用持久隧道，再使用 `--tunnel NAME`。不附加到已有多端口隧道。若固定入口的 Host 和 Origin 都被改为回环地址，脚本和收件箱请求须由当前私有入口的 Referer 和浏览器同源标记佐证；写入还要求页面来源、请求模式和专用请求头匹配。读取收件箱时若浏览器未发送 Origin，须有该入口的页面 Referer。WebSocket 不使用此兼容规则。入口校验不替代设备配对。

### 固定入口与记住设备（可选）

使用已配置的专用私有 Dev Tunnel，`NAME` 替换为其真实名称，端口和 Session 也替换为你的配置。**不带名称的临时隧道不能使用 `--remember`**。以下命令不负责创建隧道。

```sh
HERDRLINK_PORT=14337 HERDRLINK_PUSH_CONTACT=mailto:you@example.com \
  node cli.js serve hl-phone --control --push --tunnel NAME --remember
```

1. 从临时入口迁到固定入口时，先在 Safari 登录并把**新地址**添加至主屏幕。以后从这个图标打开。不要在普通 Safari 标签页里替主屏幕应用配对。
2. 手机配对时主动勾选「记住此设备 30 天」。需要回复时用主机的 `agent` 码。只读码不会升级成 Agent，终端码不能记住。
3. 重启服务时使用相同的隧道、端口、Session、工作目录和 `HERDRLINK_PROJECTS`。在固定入口重新打开时自动获取新的短会话，最长 8 小时且不超过原 30 天期限。去掉 `--control` 后只恢复只读权限。继续带 `--push` 时，主机也会恢复已开启的等待提醒，初次快照不补发积压通知。
4. 手机点「忘记设备」，或主机用 `list` 查看设备和截止时间、`revoke 编号` 撤销。删除图标或清空浏览器数据不等于主机撤销。入口变化、系统清理 Cookie、超过 30 天或撤销后需要重新配对。Dev Tunnel 自己的登录仍可能过期；本功能不会跳过微软或 GitHub 登录。

恢复凭据使用仅固定 HTTPS 站点可用的 `Secure`、`HttpOnly`、`SameSite=Strict` Cookie；主机保存摘要，不持久化短会话令牌。状态保存在用户目录 `~/.herdrlink/`（Windows 为 `%LOCALAPPDATA%\HerdrLink\trusted`），包含设备角色、有效期、来源和范围绑定；启用推送时还含 VAPID 私钥及已记住设备的订阅。文件依赖当前用户的系统访问权限保护，不要同步、提交、截图或共享。仅在个人设备和长期由自己控制的私有入口启用；取消或转让隧道前先撤销已记住的设备。

**Safari 入口验证失败**：`403 · PENDING` 或 `HOST-*` 表示私有入口尚未就绪或转发地址不匹配，`HOST-LOCAL` 表示转发使用了本机地址。请核对主机显示的最新网址。若登录返回时看到 `ORIGIN-NULL`、`ORIGIN` 或 `FETCH-SITE`，确认是主机显示的地址后点「重新打开首页」。仍失败时只需报告错误代号，不要分享网址、二维码或配对码。

### iPhone 等待提醒（实验功能）

一台主机、一个私有 HTTPS 入口，不依赖 FarPilot。默认不推送。若要试用，请将下方示例替换为实际的 VAPID 联系邮箱（推送服务商可见），并在 HerdrLink 源码目录运行：

```sh
HERDRLINK_PUSH_CONTACT=mailto:you@example.com node cli.js serve default --control --push --tunnel
```

PowerShell 先设置 `$env:HERDRLINK_PUSH_CONTACT='mailto:you@example.com'`，再运行 `node cli.js serve default --control --push --tunnel`。只查看时去掉 `--control`。

1. iOS 16.4+ 在 Safari 登录私有入口，分享 → 添加到主屏幕，从主屏幕图标重新进入并配对。要回复时在主机控制台输入 `agent` 领取相应配对码。
2. 点右上角铃铛 → 开启提醒 → 允许通知 → 发送测试提醒。推送服务接收不等于手机已送达，需实际锁屏验证。
3. 主机在有订阅时约每 3 秒检查一次指定范围的状态，不为提醒读取终端或对话。仅已上报会话标识且观察到状态转入 `blocked` 的目标触发，不补发已有等待项。短于采样间隔的变化可能错过。
4. 通知只含通用提示，使用不透明目标键定位。点开后重新检查配对、目标身份和等待状态，目标更换或已处理时不跳转。系统回收窗口后可能需要重新配对。打开不等于审批或解锁。
5. Herdr 0.9.5 拒绝在 `blocked` 时发送普通消息。已获 Agent 权限的设备可点选 Claude `AskUserQuestion` 的单题单选项：在「对话」或「终端」点带边框的答案，核对问题、选项和会话后确认。不需要接管终端。
6. 优先核对未完成的工具调用、题干、2–4 个选项和光标。若新问题尚未写入对话记录，仅在当前用户轮次、等待状态序号和可见终端中的完整单选菜单一致时提供候选按钮。此时确认框会标明「根据当前终端识别」；请核对后再提交。多选、自由输入、聊天分支和未知菜单仍请在主机处理。提交状态不明时不自动重试。恢复为 `idle` 或 `done` 后才能手动发送草稿。

采用标准 `web-push` 库和 Service Worker，不缓存业务响应。仅接受 Apple Web Push、Chrome FCM 和 Mozilla 的指定 HTTPS 端点。默认订阅仅在服务进程内存中存在；只有上述固定入口的已记住设备支持恢复。解绑、撤销或有效期结束后停止新提醒，已发出的通知可能延迟送达。临时隧道地址变化时需要重新添加主屏幕入口。

### 设备与控制

桌面回复框用 Enter 发送、Shift+Enter 换行，中文输入法选词时不发送。触屏设备回车换行，点箭头发送；也可用外接键盘的 ⌘/Ctrl+Enter 发送。等待审批时回车不会批准操作。

「＋」分为添加 Agent、新建命名会话、恢复线程。可选新工作区或已有工作区的新 Tab，并指定名称。项目默认为启动目录；主机可通过 `HERDRLINK_PROJECTS` 追加允许的绝对目录（macOS 用 `:` 分隔，Windows 用 `;`）。只向已授权控制设备提供目录简称及临时编号，浏览器不能提交任意路径。

按 ⌘/Ctrl+K 快速切换，支持方向键与 Enter。最近活动优先使用本页已经打开的对话时间和末条摘要，未打开的窗格只按会话内状态序号和焦点排序，不读取其他对话。触屏长按、右键或点「•••」可管理有权限的 Agent 窗格：改名、主机聚焦、归档、二次确认关闭。归档只在当前浏览器标签页保存窗格键和状态，刷新后保留，从非阻塞转为等待输入时自动移回。「关闭窗格」才会终止进程，两者都不删除 Herdr 的命名会话或历史文件。

### 组件来源

`vendor/herdr-mobile/` 从 [ErythroME/herdr-mobile 55dd014](https://github.com/ErythroME/herdr-mobile/tree/55dd0144f9c8d28c1ef684c1e2878d39b3de4783/web/src) 引入 QuickSwitcherModal、SessionActionSheet、useVisualViewport、useDesktopControls、格式化函数与类型，沿用 [MIT 许可](vendor/herdr-mobile/LICENSE)。本项目调整中文文案、移动端聚焦和样式，`mobile.jsx` 适配跨 Session 唯一键，按同一版本 SessionList 的逻辑移植长按和最近排序。组件不直接调用主机接口。修改组件后执行 `npm run build`；`npm pack` 会自动构建。

`serve` 使用单独配对，默认签发只读码。在主机控制台键入以下指令再回车：

| 指令 | 行为 |
| --- | --- |
| `read` | 签发只读码，能查看授权会话及新增会话的终端和对话 |
| `agent` | 需 `--control`，允许新建、回复、确认选项、打断、关闭、恢复 |
| `terminal` | 还需 `--terminal`，额外允许显式接管 Agent 原始终端 |
| `list` / `revoke 2` | 列出已配对设备 / 撤销对应编号 |

配对码 2 分钟内一次有效，最多尝试 5 次，新码替换旧码。短会话令牌只留在当前浏览器会话，最长 8 小时，服务重启失效；如需自动恢复，见上方「固定入口与记住设备」。不要共享配对码、含配对码的屏幕或已配对的浏览器。**Agent 操作可能修改文件、产生费用；终端控制应视作完整本机用户权限，Session 范围不是操作系统沙箱。** 只允许可信设备，并遵守组织访问策略。旧版 HTTP 只读实例不能直接用于此功能。

- 新建支持 Claude、Copilot、Codex；新命名会话使用独立的持久 Herdr Server。首次登录、信任目录和 CLI 配置在主机完成。CLI 未就绪时先检查已经创建的窗格，不要重复启动。退出查看器不结束 Agent；「关闭窗格」会终止进程。恢复菜单只列出本轮服务中关闭、有可用线程 ID 的目标，按原 Agent 的恢复选项在启动目录重新打开，不能保证恢复内存状态。Codex 启动时要求支持 `--no-daemon`，不改全局配置。
- 回复只走官方 Agent 接口，需要明确的线程与就绪状态。不会将文本作为 Shell 命令或自动重发。输入已提交不等于已收到回复。重复请求按服务进程内操作 ID 拒绝，网络超时先核对原会话。打断发送 Esc，按键是否被处理由 CLI 决定。
- 审批仅识别受限的双选菜单（被阻塞、当前选中第一项、明确允许一次或拒绝），确认时再次对照屏幕；不是通用审批协议。识别不了的界面请回主机操作，或显式解锁已获授权的终端。不要仅凭 Agent 的自然语言描述批准操作。
- 终端用 Herdr `agent attach`、原生 PTY 和 xterm.js，不强制抢占，不接入普通 Shell。HerdrLink 内同一目标单设备独占，不阻止主机本身输入。切换目标、失焦、断线、撤销或 2 分钟无输入即锁回；不自动重放输入。粘贴需确认，多行粘贴可能执行命令。
- Windows 真机和各供应商实际模型交互需要独立验收。不要用候选版替换生产工作流。回退时先关闭候选服务，再运行之前的稳定安装器。

## 已发布版本的一行安装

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

维护者：同一 GitHub Release 必须包含 `install.ps1`、`install.sh` 和对应版本的 npm 包。每次重新执行 `npm pack` 后需核对并同步两个脚本中的版本及摘要。`HERDRLINK_ARCHIVE` 可指向本地包；依赖仍需从 npm 或缓存安装。

## Windows DevBox 旧版 0.5.0 离线安装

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

在同一台机器打开 `http://127.0.0.1:4317/`。在运行 Herdr 的用户下启动；不需要指定会话或 socket。按 Ctrl+C 停止查看器，不会关闭 Herdr。

`npm run doctor` 是可选的只读检查，报告 Node / Herdr 版本、活动会话数、Claude 和 Copilot 集成状态与已上报标识的窗格数。不会安装 Hook、读取对话或显示会话 ID。集成已就绪不代表旧窗格补报了标识；此类窗格在列表中标注「仅终端」。上报成功也不保证本机有对应的对话文件。

- 自动发现正在运行的默认和命名会话，按 Herdr 报告的状态分组。普通终端也可查看；未识别的状态不会被当作任务完成。
- 按工作区、会话名、Agent、标签或 Pane ID 筛选；不搜索对话正文。切换窗格和对话 / 终端视图时分别记住滚动位置，在底部时继续跟随。位置只保存在当前页面内存中，页面刷新、目标消失或连接中断后清除。
- 选择终端后才读取最近 120 行纯文本，约每 1.5 秒刷新；未选择时约每 3 秒刷新列表。隐藏页面时暂停。向上滚动可暂停跟随底部。
- 终端保留原始换行和列对齐，超宽内容可在终端区域左右滚动；对话正文仍按可用宽度换行。
- 以会话名、Pane ID、终端 ID 和 Herdr 上报的 Agent 会话标识区分目标，读取前后核对快照。终端消失、标识改变或连接中断时退出专注模式，手机返回列表，不自动切换目标或重发。如果 Herdr 没有上报线程切换，查看器不能独立识别。
- 只在 IPv4 回环地址监听，没有登录系统。本机其他进程和用户也可能读取终端内容，只适用于可信的单用户环境。不要转发端口或接入隧道。手机布局仅供本机浏览器窄屏预览。

上述限制适用于默认 `npm start` 或 `herdrlink`，不是显式授权的 `serve` 模式。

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

RC7 修复了部分固定隧道下 iPhone 扫码后黑屏或停在「正在查找会话」的问题。已在一台 iPhone 上验证固定入口登录、主屏幕配对、测试提醒和主机重启后免扫码恢复 Agent 权限及提醒设置。重启后不打开应用时的锁屏送达、通知点击定位和真机撤销仍需单独验证。

`python3 test/remember.py` 使用 OpenSSL、Playwright Chromium / WebKit、临时 HOME、回环 HTTPS 和模拟的 Dev Tunnel、Herdr 与推送订阅。覆盖正常转发和 Host、Origin 同时改写为回环地址，验证冷启动、进程重启、只读降级、提醒恢复及双向撤销。不创建真实隧道，也不向真实设备发送通知。

`python3 test/choice.py` 使用临时目录、合成 Claude 记录与 CLI 替身在 Chromium 和 WebKit 验证手机点选、取消和只读限制；不触发模型调用。

`npm test` 运行 Node 自带测试。可选浏览器回归测试 `python3 test/reader.py` 需要 Python Playwright 和 Chromium，使用独立的 14317 端口和模拟响应，不调用真实 Agent。

macOS 上运行 `python3 test/paired.py` 和 `python3 test/paired.py webkit` 需要 `cc`、Herdr、Python Playwright 和相应浏览器。使用临时 HOME、14329 端口和回显程序检查设备配对、拒绝只读写入、创建、回复、终端接管、关闭、恢复请求与撤销，不验证供应商实际回复或审批。

在单独的干净副本中先构建前端，再用 `npm ci --omit=optional --ignore-scripts` 安装无增强依赖的环境。依次运行 `python3 test/paired.py chromium --core`、`python3 test/paired.py webkit --core` 和 `python3 test/remember.py`，验证轮询、终端启动拒绝、设备恢复和撤销。
