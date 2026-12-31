# QuietControl 使用与开发说明

[返回首页](README.md) · [Rust 桌面技能](experiments/rust-pilot/portable/skills/quiet-desktop/SKILL.md) · [Rust 网页技能](experiments/rust-pilot/portable/skills/quiet-web/SKILL.md)

## 按客户端接入

### 默认安装 Rust 预览版

用户明确要求安装后，确认仓库来源为 https://github.com/NingKingStar/QuietControl ，在本地 Windows x64 普通权限下操作。只需下载源码时不要运行安装器。服务使用 stdio，仓库 URL 不能作为 MCP 地址。

1. 先检查客户端已有 Skill、插件和 MCP 服务，包含项目级、禁用和待审核项。已正常接入时复用。若有不同来源的同名服务或插件，先核对并保留，不重复注册。不要向客户端发送密钥。
2. 在仓库根目录运行 Windows PowerShell 的 `.\install.ps1`。优先显式指定下表中的客户端。安装器从 GitHub Releases 下载仓库固定版本，校验 SHA256，运行空闲自检，将程序放入 `%LOCALAPPDATA%\QuietControl\rust\current`，并将 quiet-desktop 和 quiet-web 安装到客户端技能目录。缺少 WebView2 时仅输出桌面服务，征得用户同意后可运行 current 里的 Setup.cmd 安装运行时，再重新运行安装器。
3. 根据客户端完成注册。保留所有其他配置，不以生成的片段覆盖配置文件。只有客户端明确支持的目录才安装技能。
4. 刷新客户端或开启新会话，核实技能能被发现，检查 quiet-desktop 和 quiet-web 的工具列表。已发布的旧桌面版本有 10 个工具，桌面预览版 6 的项目模式增加 desktop_scroll，共 11 个。网页服务有 7 个工具。调用 desktop_status、web_status 核对空闲状态。自检不启动应用、不触发项目授权或 UAC。仅导出配置时不能声称已接通。

| 客户端 | 安装参数与动作 |
|---|---|
| Kettu | `-Client Kettu`。AI 先用 list_mcp_servers 查重，核对已有配置。说明待添加服务、命令及作用范围后，将输出的 mcpServers 拆成每次仅含一个服务的 JSON，用 add_mcp_server 添加缺少的条目，按用户授权范围操作。用 check_mcp_server 逐项验证。不得自行开启禁用项或绕过审核。 |
| Codex CLI、Claude Code | `-Client Codex` 或 `-Client Claude`。使用相应 CLI 注册到用户范围。CLI 不可用时按下方导出配置并通过客户端完成接入。 |
| VS Code、Cursor | `-Client VSCode` 或 `-Client Cursor`。脚本校验两份技能文件，分别使用用户目录下的 `.copilot/skills` 和 `.cursor/skills`，已有共享技能时优先复用。另需把输出的 MCP 配置合并到相应客户端。 |
| 其他本机客户端 | 按下表指定客户端。脚本生成配置，由 AI 按客户端支持的方式合并并验证。只有 MCP 的客户端使用 `-Mode MCP`。无法操作客户端配置时明确标注待接入。 |

仅安装操作指引用 `-Mode Skill`，需已有对应 MCP。仅生成服务配置用 `-Mode MCP`。离线安装可加 `-Archive 已下载的ZIP路径`，仍会验证哈希。更新仓库后可指定新版 ZIP 升级安装器管理的未修改版本，保留旧目录备份。与仓库旧版完全一致的独立桌面 Skill 会在完整安装时备份后迁移，自定义副本或其他旧服务需单独核对。升级前关闭自己的任务并退出服务。

### 升级与回退

首次在线安装默认下载[预览版 6](https://github.com/NingKingStar/QuietControl/releases/tag/rust-v0.1.0-preview.6)，包含桌面服务 preview.6 和网页服务 preview.5。已经选定版本的安装会继续使用原版本。要明确升级，请先更新源码，下载发布页的 `QuietControl-Rust-win-x64-preview.6.zip`，退出相关服务，在原安装命令中加上 `-Archive` 和该 ZIP 的完整路径。保留原客户端和模式参数。不要重复注册已有服务。

显式传入 `-Archive` 也可以退回安装器信任的旧版本。成功后会记住本次选择，重复运行时先核对对应缓存。选中的离线包缺失或损坏时，请重新提供同版本可信 ZIP。不要自行修改哈希、移动安装目录或删除恢复记录。

如果安装被中断，在相同账户下使用同一客户端和安装方式重试。安装器会先核对未结束的替换及备份。遇到锁定文件，先停止自己的任务、退出本次服务。提示已有自定义文件或恢复记录不一致时，保留现场并核对，避免覆盖修改。客户端注册部分成功时，再次运行会检查已有条目，保留禁用项与冲突项。

如果注册中断，请先核对已写入的服务。Codex 和 Claude Code 每次添加后都会读回配置，重新执行时跳过已匹配的条目，只补缺项。遇到禁用、配置冲突或读回失败时停止，保留已有设置。文件校验完成后仍需在客户端核对工具和技能发现。

### 国产模型与客户端

根据**运行工具的客户端**选择安装入口。模型名称不能决定技能目录或 MCP 配置格式。沿用用户原有模型和账号，QuietControl 不要求模型密钥。支持调用工具的模型可以在本机通过客户端操作桌面。只提供普通网页对话、无法运行本地工具时不适用。

| 用户正在使用 | 执行安装的 AI 可用的技能命令 | 需要单独 MCP 时 |
| --- | --- | --- |
| [通义千问 Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/skills/) | `.\install.ps1 -Client Qwen` | [用户设置](https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/)的 `mcpServers` |
| [Kimi Code CLI](https://moonshotai.github.io/kimi-code/en/customization/skills.html) | `.\install.ps1 -Client Kimi` | [当前版本](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/mcp)的 `$KIMI_CODE_HOME/mcp.json`，默认 `~/.kimi-code/mcp.json` |
| [TRAE 中国版 IDE](https://docs.trae.cn/ide_skills) 或 [TRAE CLI](https://docs.trae.cn/cli_skill?lang=zh) | IDE 用 `-Client TraeCN`，CLI 用 `-Client TraeCLI` | [中国版 IDE](https://docs.trae.cn/ide_add-mcp-servers) 的程序路径不能含空格，有空格时改用无空格的便携目录 |
| [腾讯 CodeBuddy](https://www.codebuddy.cn/docs/cli/skills) | `.\install.ps1 -Client CodeBuddy` | [IDE](https://www.codebuddy.cn/docs/ide/User-guide/MCP) 与 [CLI](https://www.codebuddy.cn/docs/cli/mcp) 配置文件名不同，按当前客户端导入 |
| [Qoder](https://docs.qoder.com/extensions/skills) | `.\install.ps1 -Client Qoder` | 通过 [MCP 设置](https://docs.qoder.com/user-guide/chat/model-context-protocol)导入 |
| [华为云码道](https://support.huaweicloud.com/usermanual-codeartsagent/codeartsagent_ug_0024.html) | `.\install.ps1 -Client CodeArts` | [MCP 配置](https://support.huaweicloud.com/usermanual-codeartsagent/codeartsagent_ug_0010.html)使用 `mcpServers` |

以上入口都可在命令中增加 `-Mode MCP` 单独导出 MCP 配置。示例为 `.\install.ps1 -Mode MCP -Client Kimi`。已装技能或原生扩展且工作正常时，无需重复安装。Qwen Code 也可以通过[扩展安装器](https://qwenlm.github.io/qwen-code-docs/zh/users/extension/introduction/)选中本仓库唯一的插件。

~~~powershell
qwen extensions install https://github.com/NingKingStar/QuietControl:quiet-control
~~~

**DeepSeek 与 GLM** 可复用已经配置好模型的编程助手，例如 [DeepSeek 的 OpenCode 接入](https://api-docs.deepseek.com/quick_start/agent_integrations/opencode/) 或 [智谱 GLM 的 Claude Code 接入](https://docs.bigmodel.cn/cn/coding-plan/best-practice/claude-code)。对应选择 `-Client OpenCode` 或 `-Client Claude`。若用户用的是国内 IDE，则按上表选择对应 IDE。不要替用户改模型提供商。

**无法读图时**，先用 `inspect_window` 获取控件文字、状态和坐标，操作后回读控件或核对输出文件。自绘区域缺少有效控件时保留未验项，不猜测坐标。Rust 版桌面服务先用 `desktop_status` 验证空闲，再隔离启动已获授权的测试项目。Rust 内置离线示例由网页服务提供，调用 `web_start` 并将 `url` 设为 `demo`，首次会请求 UAC。

### 旧版原生插件

以下命令供执行安装的 AI 按当前客户端选用。首次信任仓库、启用插件和授权工具时遵守客户端提示。插件由本仓库提供，使用 Git 来源，无需提交到公共插件市场。临时克隆只用于安装技能和生成配置，长期插件源请用仓库地址或固定目录。

[Codex 插件](https://developers.openai.com/plugins/build/plugins) 与 [Claude Code 插件](https://code.claude.com/docs/en/plugins/manifest-reference) 共用 `skills` 目录。插件包含技能、说明和本地程序，沿用已有同名 MCP，未配置时由技能按需调用程序。

~~~powershell
# Codex CLI
codex plugin marketplace add NingKingStar/QuietControl
codex plugin add quiet-control@quietcontrol
~~~

~~~powershell
# Claude Code
claude plugin marketplace add NingKingStar/QuietControl
claude plugin install quiet-control@quietcontrol
~~~

[Gemini CLI 扩展](https://geminicli.com/docs/extensions/reference/) 一次加载技能与本地 MCP。已有同名服务时只装独立技能，避免重复连接。

~~~powershell
gemini extensions install https://github.com/NingKingStar/QuietControl
gemini skills list
gemini mcp list
~~~

### 单独接入本地 MCP

在可信的仓库根目录用 Windows PowerShell 运行。默认自检并将程序、配置助手放在 `%LOCALAPPDATA%\QuietControl\rust\current` 下，输出当前机器适用的配置片段，保留客户端原有设置。合并后可删除临时克隆。服务直接执行本机程序，不需要 Node、额外的安装服务或网络端口。

| 客户端 | 输出配置的命令 | 格式 |
| --- | --- | --- |
| [VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) | `.\install.ps1 -Mode MCP -Client VSCode` | `servers` |
| Cursor、Claude Code、通用客户端 | `.\install.ps1 -Mode MCP -Client Json` | `mcpServers` |
| [OpenCode v2](https://opencode.ai/docs/mcp-servers/) | `.\install.ps1 -Mode MCP -Client OpenCode` | `mcp.servers` |
| [Codex](https://developers.openai.com/codex/mcp/) | `.\install.ps1 -Mode MCP -Client Codex` | TOML |

用户要求注册 MCP 时，Codex CLI 或 [Claude Code](https://code.claude.com/docs/en/mcp) 可分别运行 `.\install.ps1 -Mode MCP -Client Codex -Register` 或 `.\install.ps1 -Mode MCP -Client Claude -Register`，通过已安装的官方 CLI 注册到用户范围。同名冲突会停下，先核对是否是现有服务或被禁用的条目。其他客户端按自己的配置入口合并，禁止用生成片段覆盖整个配置。

服务起始应为 `desktop_status` 返回 `mode=idle`、`pid=0`。卸载先停止自己的测试、移除客户端条目，再确认没有其他客户端引用相应目录。卸载插件用客户端原生管理功能。更新后核对客户端实际指向的程序路径。

### 旧版独立技能

使用 [Skills CLI](https://github.com/vercel-labs/skills) 的客户端可直接向安装器提供仓库地址，例如 `npx skills add NingKingStar/QuietControl`。只选择当前客户端和需要的范围。私有仓库无法由安装器读取时，可先用自己的 Git 权限正常克隆，再从本地目录安装。

支持从 Git 仓库发现技能的客户端可以直接安装完整的 `skills/quiet-desktop` 目录。旧版也可在根目录用 Windows PowerShell 运行 `.\install.ps1 -Legacy`。两种方式选一个即可。安装脚本先检查运行程序和空闲状态，再把技能文件复制到当前用户的技能目录。已有相同副本时复用，有差异则保留原文件并报告冲突。

脚本通过环境变量判断当前客户端。若客户端使用自定义目录，下面的参数供执行安装的 AI 排查。不要将相同技能安装到多个位置。

| 安装目标 | 用户级目录 | 可选参数 |
| --- | --- | --- |
| 通用 [Agent Skills](https://agentskills.io/specification)，包括 [GitHub Copilot](https://docs.github.com/en/copilot/concepts/customizations/agent-skills)、[Gemini CLI](https://geminicli.com/docs/cli/skills/) | `~/.agents/skills` | `-Client Agents` |
| [Codex](https://developers.openai.com/codex/skills) | `$CODEX_HOME/skills`，默认 `~/.codex/skills`，已有通用副本时优先复用 | `-Client Codex` |
| [Claude Code](https://code.claude.com/docs/en/skills) | `$CLAUDE_CONFIG_DIR/skills`，默认 `~/.claude/skills` | `-Client Claude` |
| [OpenCode](https://opencode.ai/docs/skills/) | `$XDG_CONFIG_HOME/opencode/skills`，默认 `~/.config/opencode/skills` | `-Client OpenCode` |

安装后 `quiet-desktop` 目录内应有 `SKILL.md`、`Viewer.cmd`、`references/usage.md`、`scripts/QuietDesktop.ps1` 和 `scripts/QuietDesktop.exe`。仅复制说明文件无法独立运行。客户端若不刷新技能，可新开对话。用“在 Windows 内置练习窗口填入审核样例 73，计数加一，截图核对后关闭练习”检查实际调用。安装脚本的自检仅能验证程序，客户端能发现技能、模型能选中并完成任务需要分别核实。

没有仓库读取权限时，可以由有权限的用户提供独立技能 ZIP。只安装可信副本，随附程序未做数字签名，启动时核对 SHA256。不要绕过系统和组织的执行策略。仅支持云端运行的客户端不能控制本机。

### 独立技能打包与验证

在仓库根目录运行。打包输出可复制的文件夹和只含该目录的 ZIP。自检返回 10 个工具和空闲状态，练习会执行三步并检查结果。集成测试另需 Node，覆盖无客户端配置、中文路径、真实字符映射表、截图保护、断开清理和程序校验。

~~~powershell
.\package-skill.ps1 -OutputDirectory .\bin\skill-check
& .\bin\skill-check\quiet-desktop\scripts\QuietDesktop.ps1 -Check
& .\bin\skill-check\quiet-desktop\scripts\QuietDesktop.ps1 -Demo
node .\test-desktop-skill.mjs .\bin\skill-check
~~~

维护者更新运行程序时可显式执行 `.\package-skill.ps1 -RefreshFromBuild`，从仓库源代码重新构建并替换技能内的 EXE 和校验值。普通打包不会更改源文件。卸载时关闭该技能创建的测试实例并移除所安装的技能目录，单独注册的 MCP 需按原客户端流程管理。

## 使用打包好的 MCP

以下桌面打包、直播、面板和独立技能说明适用于旧版。Rust 安装和自检请使用上方默认流程。

**v0.10.0-preview 将两种操作合并到一次项目授权。** 支持本地 MCP stdio 的 Windows 客户端可以直接启动新版 `QuietDesktop.exe`，无需 Kettu、额外 DLL 或管理员权限。连接时默认空闲，需要时才启动独立桌面。AI 可以读取控件、按需截图、写入文本、点击和拖动。你明确指定的已有后台窗口可按控件操作，不能移入临时桌面。

## 选一个客户端接入

| 使用场景 | 选择的文件 | 第一次使用 |
| --- | --- | --- |
| [Codex CLI](https://developers.openai.com/codex/mcp/) 或 [Claude Code](https://code.claude.com/docs/en/mcp) | `QuietControl-Portable-0.10.0-preview-win-x64.zip` | 解压到固定目录，双击 `Setup.cmd`，选 1 或 2，确认后用已安装的客户端命令行注册。 |
| [Claude Desktop](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) | `QuietControl-ClaudeDesktop-0.10.0-preview-win-x64.mcpb` | 在扩展管理的高级设置中选择 Install Extension，选中原文件。无需解压，组织策略可能限制安装自定义扩展。 |
| [VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)、Cursor、OpenCode v2、其他本地 MCP 客户端 | 同一份 Portable ZIP | 双击 `Setup.cmd`，选 3 至 7 生成当前机器的配置。按提示合并进原文件，保留其他服务。 |
| Kettu | `QuietControl-Kettu-0.10.0-preview-win-x64.zip` | 解压后安装本地插件，一起添加服务和后台验证技能。 |

只需在客户端表单中手动添加时，名称填 `quiet-desktop`，类型选 `stdio`，命令选本机 `QuietDesktop.exe` 的绝对路径，参数分两项填 `--mcp-desktop` 和 `--interactive`。从本版起，省略**全部**参数也会进入交互待命。只传第一项会进入固定练习模式。请勿使用 `QuietControl.exe` 代替这个文件。

自检通过表示本机服务可连接。请在目标客户端启用工具并新开对话，要求“只检查后台桌面状态”。新服务应列出 10 个工具，`desktop_status` 返回 `mode=idle`、`pid=0` 和 `autoLaunch`。是否自动选择工具由客户端和模型决定。支持[一次授权项目目录](#一次授权项目目录)，每次只启动一个进程。更多用法见[升级、移除与配置说明](packaging/portable/README.md)。

**环境限制** 服务要在已登录的本机 Windows 交互会话运行。使用远程工作区时确认 MCP 进程实际启动的位置。只接受远程服务地址的客户端（如 [ChatGPT 网页版](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)）无法直接加载本地 EXE。本项目不开放网络端口。

## 实时观看

任务前或进行中都可以打开直播窗口。自选应用可在本机授权面板点「观看直播」。

![独立桌面中运行的内置练习，实时窗口显示输入、点击和拖动完成时的应用界面](docs/operation-viewer.png)

| 安装方式 | 打开方式 |
| --- | --- |
| 源码仓库 | 双击根目录的 `查看操作.cmd` |
| 独立技能 | 双击技能目录的 `Viewer.cmd`，或用 Windows PowerShell 执行 `.\scripts\QuietDesktop.ps1 -Viewer` |
| Portable | 双击 `Setup.cmd`，选 8 |
| 仅有本机程序 | 在程序目录运行 `.\QuietDesktop.exe --viewer`，保留客户端原来的 MCP 启动参数 |

只显示当前 Windows 用户和登录会话中由 v0.8.0-preview 起的 `quiet-desktop` 启动的隔离应用。旧服务需要更新并重连。文件编辑、网页测试、`quiet-control` 和 `quiet-child` 的操作不在此窗口中显示。

单个任务直播时，应用画面按比例铺满窗口，圆点标出 AI 的操作位置，拖动时显示移动方向。多个任务同时运行时，顶部才会出现选择框，默认自动跟随最近操作的任务，也可以固定一个任务。应用自己刷新内容时，画面也会更新。快速批量操作可能在一次显示刷新内完成。直播不会给 AI 的操作加等待时间，也不会保存历史画面。

直播采用 [Windows DWM 实时缩略图](https://learn.microsoft.com/en-us/windows/win32/dwm/thumbnail-ovw)。同一隔离桌面、同一授权进程的多个可用窗口，按相对位置和遮挡顺序同时显示客户区。最小化、隐藏、禁用、受保护的窗口和输入法指示器会被排除。其他进程、系统任务栏和用户主桌面不会进入画面。窗口内容可能包含敏感信息。观看不触发截图、录制或向模型发送图片。AI 根据任务主动请求的 `desktop_screenshot` 仍可返回 PNG。

连续观看时让 AI 复用同一个 MCP 连接或技能的 `-Session` 进程。两条命令之间无需轮询或发送空操作，直播会持续更新。暂停、断线或任务结束会清空画面，避免把上一帧误当成实时状态。一次性 `-Run` 在脚本块结束时关闭本次应用。完整 Windows 桌面需要另行建立独立子会话，可能需要 Windows 登录，和此处的只读查看器分开运行。

最小化和关闭查看器会断开本窗口的映射，AI 继续工作。要暂停 AI 请使用授权面板。如果无法核实目标、应用暂停或连接失效，查看器会解除映射。受保护的内容或不支持窗口合成的应用可能空白，工具不会自动截取主桌面。

运行 `node .\test-viewer.mjs` 验证无人观看、动态窗口、动作提示和零额外截图调用。运行 `.\test-viewer-render.ps1` 在独立桌面验证窗口映射、切换任务、最小化和断开。DWM 合成内容无法仅凭查看器自己的客户区截图验收。

## 一个入口，两种操作方式

新用户只装 `quiet-desktop`。它是 QuietControl 技能和 MCP 使用的兼容名称。两种方式共用同一套工具和项目授权。

| 适用情况 | 启动模式 | 能力和限制 |
| --- | --- | --- |
| 默认新开应用 | `app` | 使用临时桌面，支持客户区截图、点击、输入和拖动。停止时关闭临时进程。 |
| 用户明确指定的已打开窗口 | `existing` | 仅按进程号及完整程序路径关联后台窗口。使用 UI Automation 控件，不提供截图、直播或坐标输入。停止时仅解除关联。 |

已有窗口不能移入隔离桌面。应用自身可能弹窗或请求焦点。目标进入前台、弹出新窗口、授权失效或前台状态无法核实时停止操作。隔离启动失败时，禁止自动转用已有窗口。旧的 `quiet-control` 独立服务保留给已有接入，不需要注册第二个服务。`quiet-child` 属于独立 Windows 会话实验，不随常规安装启用。

## 开发时优先在后台验收

安装后，在启用了工具的新对话里直接说“把 Windows 设置页改好，点保存，重新打开看看设置还在不在”。开发助手可以在需要操作界面时自行选择后台工具。纯代码和单元测试直接用项目工具，网页用独立测试浏览器。已授权目录下的构建产物可直接启动。

### 新用户使用 Kettu

1. 解压 Kettu 版 ZIP 到独立目录。已有源码的用户可在仓库根目录运行下面的打包命令，直接用输出的 `Kettu folder`。
2. 在 Kettu 中请求“安装这个本地插件”，附上同时含 `plugin.json` 和 `QuietDesktop.exe` 的文件夹绝对路径。源码里的 `packaging` 只是模板。确认安装内容包含 `quiet-desktop` 服务和[同名技能](skills/quiet-desktop/SKILL.md)。插件只启动本地 MCP，无需修改各项目的说明文件。安装前请核实来源，程序以当前用户身份运行。
3. 在目标项目新开对话。可先要求“在内置练习窗口输入一段文字并核对结果，结束后关闭练习”。验证自己的应用时请核对实际构建版本和进程。练习结果仅适用于练习窗口。

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\package-desktop.ps1
~~~

打包在独立目录编译，用明确的文件清单生成 [Kettu 插件](https://www.kettu.sh/docs/plugins/tools/)、Portable ZIP 和 Claude Desktop 扩展。三个包都只带临时桌面服务，无个人路径、密钥、项目专用规则或其他两种 MCP。可用 `-OutputDirectory` 指定新目录。以下命令复验本机刚生成的包，请使用仓库 `bin` 中的新路径。

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\package-desktop.ps1 -OutputDirectory .\bin\check-pack
node .\test-desktop-discovery.mjs .\bin\check-pack\quiet-control
node .\test-desktop-portable.mjs .\bin\check-pack
node .\test-desktop-mcpb.mjs .\bin\check-pack\QuietControl-ClaudeDesktop-0.10.0-preview-win-x64.mcpb
~~~

### 已有服务或使用其他客户端

已单独配置 `quiet-desktop` 的用户避免重复安装服务。更新程序后，在支持技能的客户端单独添加 `skills\quiet-desktop` 文件夹即可。只支持 MCP 的客户端可按下方快速上手配置。连接时会收到 `instructions`，只看工具列表也能从 `desktop_status` 的说明识别使用场景。升级后如客户端暂留了说明变更，请核对后启用该工具。

若客户端读取项目的 `AGENTS.md`，还可从源码目录为指定项目添加相同的操作规则。已装技能的用户通常无需再写项目文件。以下三条命令分别预览、安装或更新、撤销。脚本不会注册 MCP，请先确保项目已启用服务。

~~~powershell
.\Set-QuietDesktopRules.ps1 -Project 'D:\Projects\MyApp' -WhatIf
.\Set-QuietDesktopRules.ps1 -Project 'D:\Projects\MyApp'
.\Set-QuietDesktopRules.ps1 -Project 'D:\Projects\MyApp' -Remove
~~~

脚本仅维护目标目录 `AGENTS.md` 中标注 QuietControl 的区块，保留原有 UTF-8 文本。检测到区块被手改、标记冲突、链接或不支持的编码时会停止。新建的文件若移除规则后为空也会删除。只在选定项目使用，避免把本仓库的开发和测试要求带到其他项目。

客户端和模型决定是否采用建议。规则无法拦截其他工具发出的系统输入。后台工具不可用时，应继续无界面检查、说明未验证项，禁止自动切换到主桌面。

新版 `desktop_status` 提供 `mode`。空闲时为 `idle`，工作时为 `app`、`existing`、`demo`、`charmap` 或 `pick`。请同时核实 `ready`、`isolated`、`paused`、`pid` 和构建路径。旧服务可能缺少这些字段。

## 免登录桌面快速上手

1. 使用 Portable 包时，运行 `Setup.cmd` 获取本机配置。首次源码构建会在项目根目录生成 `mcp.json`。已有文件会保留，旧配置可参考 `mcp.example.json` 核对。只需一个 `quiet-desktop` 服务。
2. 将该配置中的 `quiet-desktop` 添加到支持 MCP stdio 的 AI 客户端。启动参数是 `--mcp-desktop --interactive`。新会话里检查是否有 `desktop_start`。服务待命时不创建测试桌面或启动目标应用。
3. 先使用下面这段试用指令。预期结果为 PASS，最后应回到空闲状态。

> 用 quiet-desktop 的 demo 模式启动临时桌面。找到练习窗口，读出 input 和 counter 的 xy 坐标，写入 QuietControl 42，点一次计数按钮。把滑块从 (120,285) 拖到 (475,285)，用 readback 确认 PASS。用 desktop_stop 结束练习并确认已空闲。不要操作主桌面。

从旧版升级时，如果 Kettu 暂留了有变化的工具，在市场打开已安装的 `quiet-desktop` 服务页，点「查看变化」，核对后逐个接受或点「全部接受」，再开一个项目对话。没有待确认的变化时可以跳过。此步骤由 Kettu 控制，和下面的应用启动授权分别生效。

若市场显示 10 个工具，对话却缺少启动或状态工具，可能是 Kettu 先返回了[缓存的工具列表](https://github.com/KettuAI/Kettu/blob/main/src/agent-host/mcp-router/answers.ts)。先核对服务已启用、没有禁用或待审核工具。由 AI 调用一次 `desktop_status`。若连状态工具也缺失，仅在确认服务空闲且 `list_windows` 已开放时，用它做一次只读刷新。空闲时返回空列表，不启动程序、不读取主桌面、不发起项目授权。

首次调用早于工具枚举时，服务会发一次 [MCP 工具列表变更通知](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#list-changed-notification)。重新发现工具后，先读 `desktop_status` 并核实 `desktop_start` 支持 `app`。客户端不支持动态更新时再开新对话。仍缺工具就停止，不通过其他入口规避审核。

### 一次授权项目目录

例如你说“编译这个应用，点保存，重新打开看看”，AI 会先核实本次构建产物。第一次需要运行时，对话只问“允许 QuietControl 今后在后台操作这个项目吗？”并显示项目根目录、本次程序和权限说明。同意后可隔离启动，也可操作你明确指定的已有窗口控件。拒绝或取消不会添加授权或启动程序。

同一项目内的子目录和新构建共用授权。例如同意了 `D:\Project\MyApp`，从 `bin\Debug` 换到 `bin\Release` 可以直接运行。换对话、换客户端、换程序或切换操作模式都不用重选目录或再次确认。另一个独立项目第一次使用时单独确认，先前的同意仍有效。程序可能读写真实文件和联网。可以告诉 AI “撤销 QuietControl 的全部项目授权”。

同一登录会话中，如果两个支持 MCP 表单的对话同时请求同一个项目，只会显示一张表单。后到的请求会收到未执行的说明。授权保存后，其他连接下次使用时会自动读取。客户端的插件信任或工具变更审核由客户端自行管理。

支持 [MCP 工作目录](https://modelcontextprotocol.io/specification/2025-06-18/client/roots) 的客户端会提供项目路径列表。服务按目标位置匹配最具体的工作目录，并检查仓库、解决方案或项目文件。仓库或工作区中发现更具体的子项目时，按该子项目确认，保留同级项目各自的权限。没有工作目录能力时从产物向上核对项目标记。无法确定项目、目标在工作区外、实际路径与授权不符时停止。不会请用户手填目录或自动把授权扩大到上级目录。

空闲时读取 `desktop_status` 的 `autoLaunch` 和 `consent`。安装、自检、查询状态和内置练习均不发起授权。

| consent | AI 怎么做 |
| --- | --- |
| `granted` | 隔离启动匹配 `autoLaunch.folder` 或 `autoLaunch.projects`，用户指定的已有窗口匹配 `existingProjects`。匹配即使用，不再询问。新项目按 `projectConsent` 进行首次确认。 |
| `form` | 调用一次 `desktop_start`，默认用 `app`，用户明确指定已有窗口才用 `existing`。QuietControl 通过 [MCP 对话表单](https://modelcontextprotocol.io/specification/2025-06-18/client/elicitation)请求确认，不需要用户输入字段。收到明确同意后原请求继续，不必重发。 |
| `chat` | AI 核实项目根目录，展示路径，说明隔离启动、用户指定的已有窗口、真实文件和网络访问，在对话里只给出「同意」和「暂不允许」。明确同意后使用已核实的本机入口添加项目，回读后继续。缺少本机执行权限时说明限制。 |
| `pending` 或 `blocked` | 正在等待或无法取得同意。不要重复询问、扩权、代答或改用弹窗。 |

表单会在两分钟后失效。拒绝、取消、断连及过期的确认都不会开通自动启动。客户端对安装和工具变更的提示由客户端自己管理。仅有 MCP 且客户端不支持表单或本机配置时，可由用户在本机单独设置。

每个 Windows 用户首次使用同一项目时分别确认。仓库和安装包不带开发者的授权。旧版已同意的隔离启动继续生效。若只给过启动权限，第一次明确要求操作已有窗口时才会请求该项目的新权限。

### 明确操作已有窗口

当用户指定已经在后台运行的程序时，核对进程号和完整程序路径，使用 `desktop_start` 的 `existing` 模式并传入 `pid` 和 `path`。这条路径要求 `ready=true`、`paused=false`、`isolated=false` 且模式、进程和路径都相符。只列出该进程的窗口，不能按名称接管其他同名进程。

用 `list_windows` 和 `inspect_window` 核实文档。将最近的 `window`、一次性 `view` 和 `steps` 交给 `desktop_plan`，每步使用同页控件的 `token` 和 `action`。点击需要新出现的标签 `expectName`，写入需要 `text`，选中无需额外字段，切换需要目标状态 `expectState`。最多八步。检查 `ok` 和 `completed` 后重新读取，结果不明时不重放。调用 `desktop_stop` 解除关联，不结束已有程序。

### 手动设置和撤销

以下是给维护者的配置示例。日常使用时由 AI 在获得同意后处理。示例中的项目路径应当由 AI 从本次任务核实。

~~~powershell
.\skills\quiet-desktop\scripts\QuietDesktop.ps1 -AllowProject 'D:\Project\MyApp'
.\skills\quiet-desktop\scripts\QuietDesktop.ps1 -Check
~~~

独立技能使用技能目录里的 `scripts\QuietDesktop.ps1`。Portable 或插件可用 `.\QuietDesktop.exe --allow-project "D:\Project\MyApp"`。设置保存在当前用户的 `%LOCALAPPDATA%\QuietControl\auto-launch.txt`，同一 Windows 账户下的新版客户端共用。保留旧版已授权目录。撤销所有项目授权用 `-RevokeTrust` 或 `.\QuietDesktop.exe --revoke-trust`，对后续启动生效，不会结束已经启动的应用。

以后可以直接说“编译这个项目，点一次保存，重开检查”。AI 先检查空闲状态的 `autoLaunch`，当 `enabled=true` 且目标在范围内，自行确定本次构建产物，调用 `desktop_start`，例如 `{"mode":"app","path":"D:\\Project\\MyApp\\bin\\MyApp.exe"}`。只接受本机 GUI 程序的绝对路径，不接受命令行参数或目录联接。核对返回的 `path`、进程和窗口后再操作。失败时检查状态，不自行扩权或弹出选择面板。

若客户端在升级后暂留了工具变更，请在客户端核对 `desktop_start` 和 `desktop_status`，再刷新连接。客户端的工具权限与 QuietControl 的目录授权分别生效。

### 仅授权一次运行

> 用 quiet-desktop 的 pick 模式，让我在本机选择应用。等我确认后，只列出测试窗口并检查控件，先不要输入或点击。

点击“选择程序”，选择你信任的本机 GUI 程序，核对完整路径后勾选授权并启动。AI 下一次调用 `desktop_status` 时才会启动它。`pick` 不接受模型指定的路径或命令行。面板可随时停止测试。也可使用 `charmap` 模式启动系统字符映射表，验证读取和输入。

“暂停输入”会阻止后续点击、拖动和文字输入。已发出的操作可能仍会生效，读取和截图仍可进行。“恢复输入”后，AI 需要重新读取目标窗口或请求该窗口截图，暂停前的批量计划不能复用。需要彻底结束时点击“停止测试”。

**只用测试文件。停止、断开或结束服务会结束测试进程，未保存的内容会丢失。** 这个模式与主桌面共享账户、文件、网络、配置和部分系统资源。应用写入磁盘或发送的数据不会随测试撤销。不要操作密码、支付、真实未保存文档或其他敏感内容。窗口文本和点选的截图可能发送到模型提供方。

- 只启动一个进程。已有同名进程时拒绝启动外部应用，原进程退出后不会跟随其他窗口。单实例软件仍可能通过其他进程、服务或协议激活已有窗口。避免测试启动器、浏览器、需要新进程的软件或管理员程序。
- 通过 [Windows 桌面](https://learn.microsoft.com/en-us/windows/win32/winstation/desktops) 分隔窗口。工具核验测试进程、桌面归属和客户区位置，只向目标控件发送操作，不使用系统级键鼠输入，不切换用户桌面。部分应用依赖前台、硬件输入或 GPU 绘制，可能忽略操作或返回空白图。遇到异常须先核实，禁止自动改用主桌面。
- 同一[窗口站](https://learn.microsoft.com/en-us/windows/win32/winstation/window-stations)内的桌面共享剪贴板。测试进程通过 Windows 作业对象限制读写剪贴板，但仍不能保证完全隔离。已拦截字符映射表的“选择”和“复制”按钮。动作期间发现剪贴板版本变化，或下一次调用时发现变化且所有者属于测试进程，都会停用本次测试的后续输入。检测不读取内容，无法撤销变化。用户本人在动作期间复制也可能触发暂停。发现异常请核对结果并结束测试。

### 工具和性能

本地开发版优先使用控件回读。自绘输入框需要先用 `inspect_window` 获取最新控件页，再用该页的输入框中心坐标调用 `desktop_type` 或 `desktop_plan`。服务会复核窗口、进程、可见性、唯一的 UI Automation 标识、位置和当前值。密码框、只读控件和无法确认身份的输入框不能写入。不会调用系统键盘或粘贴。

如果 `list_windows` 列出多个窗口，输入前必须先查看目标窗口。截取 A 的客户区后，向 B 发出的点击、输入、拖动和批量操作都会被拒绝。切换到 B 时先用 B 的标识调用 `inspect_window` 或 `desktop_screenshot`，核对文档内容和布局。再次列出窗口会使原先的标识和观察记录失效。同一个窗口内的布局仍可能改变，界面有变化时请重新定位。

长列表首次定位后，可以给免登录桌面的 `inspect_window` 传 `ids`，按 1 至 16 个不同的 AutomationId 重新查询。界面里的多个控件可能共用一个 ID，操作前仍需核对名称、类型、状态和坐标。切换筛选条件或翻页后请使用最新结果。原生多行 Edit 编辑框允许写入换行，换行统一为 CRLF，替换后的全文最多 2048 个 UTF-16 代码单元。单行框仍拒绝换行，所有输入框都拒绝制表符。

如果窗口只绘制了边框、内部纯色或无法绘制，`desktop_screenshot` 会尝试返回 JSON，其中 `imageAvailable` 为 false、`source` 为 `controls`。按 `page.columns` 解读 `page.rows`。控件也不可读时会报错。纯色检测是启发式检查，合法的纯色页面也可能触发。没有可核实的坐标就暂停，不截取主桌面。

两次请求之间出现同进程的新窗口时，输入会被拦截。用 `list_windows` 重新核实，注意无标题窗口。若设置面板等浮层画在原窗口内部，请先核对并关闭浮层，再操作下层内容。系统窗口枚举无法识别所有应用内遮罩。

用 `desktop_start` 指定 `app`、`demo`、`charmap` 或 `pick`，通过 `desktop_status` 检查 ready、paused 和 pid。启动后可能需要等待窗口出现。用 `list_windows` 获取临时标识，刷新后旧标识失效。`inspect_window` 返回 xy 时，坐标为客户区像素，可直接用于 `desktop_click`、`desktop_type` 和 `desktop_drag`。坐标可能随布局改变，使用前请核实。自绘区域可用 `desktop_screenshot` 请求目标客户区 PNG。普通文本框写入将替换全文，同一控件内支持拖动。

动作传 `readback: true` 可合并一次回读，按 page.columns 解读 page.rows。dispatched 仅表示已发出，异步界面需再次核实。超时、状态变化或结果不明时不要直接重试。结束后调用 `desktop_stop`，确认 `desktop_status` 的 pid 为 0。直接使用 `--mcp-desktop` 时只开放练习窗口的八个工具，测试在关闭标准输入后结束。

原生对话框在点击“确定”后可能立即关闭。自 v0.6.2 起，单步操作发出后如果窗口检查或回读失败，工具会让旧窗口标识失效，返回 MCP 错误并在正文中标明 `dispatched: true` 和 `verified: false`。请先检查 `desktop_status`，再用 `list_windows` 和 `inspect_window` 核实应用最终收到的值。不要重复点击。超时仍会中止实例。刚启动的程序可能还在创建窗口，等相关控件位置与状态稳定后再操作。

本地开发版在单步操作中遇到同进程的模态对话框时，可能返回 `phase: "modal"` 并保留实例。重新列出窗口，核实对话框用途后再处理。若返回 `phase: "pressed"`，可能是表格按下后生成了新的编辑框。若返回 `phase: "pattern"`，则控件操作已经调用，结果尚未确认。两种情况都需要重新读取后再决定下一步，避免重复触发。

### 免登录桌面的批量操作

`desktop_plan` 接受 1 至 8 步，只执行已获授权的动作。先取 `list_windows` 的 window，再取 `inspect_window` 返回的 view 和控件 xy。view 绑定当前窗口及最近读取的控件页，只能使用一次。下面是首次打开练习程序时的示例，使用时替换两个标识并核实坐标。

~~~json
{
  "window": "<window>",
  "view": "<view>",
  "steps": [
    {"action":"type","x":150,"y":81,"text":"QuietControl 42"},
    {"action":"click","x":150,"y":155,"expectName":"已点击 1 次"},
    {"action":"drag","x":120,"y":285,"endX":475,"endY":285,"expectName":"PASS"}
  ],
  "readback": true,
  "resultsOnly": true
}
~~~

type 只写入已识别的普通编辑框并核验全文。click 要求原生按钮或可核实的 WPF 按钮、复选框的中心点。没有独立窗口句柄的 WPF 控件需要唯一的 AutomationId，执行前会复核可见性、位置和控件身份。点击复选框后还会核对该控件的勾选状态是否变化。drag 适用于顶层窗口自绘区域。click 和 drag 都要求本页已有文本控件显示新的完整文字 expectName。预期文字已存在、位置越界或参数错误时，预检会拒绝整份计划。缺少这些条件时请单步操作并核对结果。

执行过程中遇到新弹窗、暂停、控件变化或验证不符会停止。completed 是核验成功的步数，attempted 是尝试的步数。已发生的动作不会回滚。若窗口无响应且消息超时，会结束临时实例。出现错误时先核实状态，不要重放整份计划。

- 只需要成功与否时省略 readback。需要重新了解布局时传 `readback: true` 获取第一页。
- 布局稳定且只需要核实几个结果时，再传 `resultsOnly: true`。返回 `page.partial: true`，只读回已写入的编辑框、切换过的复选框及用于验证的文本控件。下一次可用 page.view 继续原窗口的操作。未回读的控件没有刷新，布局变化后请重新 inspect_window。

~~~powershell
node .\test-desktop.mjs --bench
node .\test-desktop.mjs --bench --readback
node .\test-desktop-discovery.mjs
node .\test-desktop-auto.mjs
node .\test-desktop-consent.mjs
node .\test-desktop-existing.mjs
node .\test-desktop-rules.mjs
node .\test-desktop-plan.mjs --bench
node .\test-desktop-plan.mjs --bench --results-only
node .\test-desktop-plan.mjs --soak
node .\test-interactive.mjs --charmap
node .\test-focus.mjs 5
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\test-desktop-guards.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\verify-desktop.ps1 -CharacterMap
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\verify-desktop.ps1 -Workflows -CharacterMap -Rounds 5
~~~

`-Workflows` 每轮启动三个独立实例。测试宿主使用项目里的 MCP 实现和隔离启动逻辑，分别打开 Windows 原生颜色、字体对话框和测试用订单窗口。对话框关闭后核对系统实际返回值。订单先故意填错数量，纠正后保存、清空并从 CSV 恢复，同时由测试端独立核对文件内容。`-CharacterMap` 另用编译好的 QuietDesktop.exe 在系统字符映射表中改稿，不点击选择和复制。测试不使用应用选择器。

明细和临时文件在 `bin/workflows-*`。每行记录一项任务，`actionMs` 从识别到窗口算起，`coldMs` 从启动 MCP 算起，都截止到最终核验，包含等待界面稳定的时间。首轮在计时后采样进程工作集及累计 CPU 时间。测试不调用模型。精确值不符时会报告失败，包括系统按整像素返回近似字号的情况。桌面状态变化也会使验证失败。用户操作会影响采样，脚本另行报告前台窗口和焦点是否命中过测试进程。有限频率的采样无法排除短暂变化。

本机测试使用 Windows 11 x64 的练习程序。每组预热 3 轮，在同一实例中交替进行两种调用方式，每种计时 30 轮。两种方式都核实了输入框全文和计数。以下结果来自 `--bench --results-only`，不含模型推理、网络、首次启动和截图。速度会随机器和应用变化。

| 模式 | 工具调用 | 请求参数 | 返回正文 | 中位数 | P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 单步输入、点击并回读整页 | 60 | 3,600 字节 | 21,478 字节 | 53.18 ms | 88.86 ms |
| 批量执行、仅回读目标结果 | 30 | 6,449 字节 | 7,739 字节 | 19.08 ms | 28.70 ms |

单独比较两种整页回读时，批量模式需逐步验证，中位数为 63.62 ms，单步模式为 55.79 ms。批量模式的本地耗时优势主要来自只回读目标结果。请求和返回按 UTF-8 正文计，不含协议包装，不能直接换算模型费用。

连续测试预热 10 轮，再连续完成 200 轮仅回读目标结果的计划并独立复查。服务工作集从 40.46 MiB 变为 49.55 MiB，练习程序从 52.59 MiB 变为 72.27 MiB。单次测试不足以证明长期内存稳定。观察脚本在鼠标静止后启动，采样鼠标位置、前台窗口、键盘焦点和剪贴板序号，只报告变化次数。用户同时操作会影响结果，采样无法排除两次采样间发生的短暂变化。

### 一边使用电脑一边验证焦点

`node .\test-desktop-auto.mjs` 在临时用户目录内验证目录授权、越界路径、同名进程、连续启动与点击、重启后复用和撤销。默认另行编译，传入 `.\skills\quiet-desktop\scripts\QuietDesktop.exe` 可测试随附程序。不会读取或更改用户的实际授权。

`node .\test-desktop-consent.mjs` 使用模拟 MCP 客户端、两份临时用户配置和独立测试程序验证一次同意后启动、跨会话复用、拒绝、取消、断开和并发确认。运行前设置 `$env:QC_TEST_CONSENT_TIMEOUT='1'` 可额外等待两分钟验证真实超时。此测试不代表具体客户端已显示表单。

`node .\test-desktop-existing.mjs` 在私有桌面上验证无法确定前台时拒绝关联。仅在测试构建中模拟前台窗口信号，使用真实控件检查目标进程、点击、暂停和分离。再用原版程序验证同一个项目的隔离启动可复用这次授权。未操作用户的主桌面窗口。

`node .\test-focus.mjs 5` 在独立的 `bin/focus-*` 目录编译本地版本，检查隔离、停止和输入保护，再做五轮订单、颜色、字号、延迟无标题弹窗与空白截图、字符映射表测试。每轮结果保存在 `tasks.jsonl`。报告分开统计精确值、核实过的整像素字号取整和失败。加 `--strict` 要求每个返回值都完全一致。原有 `verify-desktop.ps1` 保留桌面静止和精确值检查。

`node .\test-focus.mjs 5 --extended` 每轮再测六项，覆盖表格筛选与库存 CSV 导出、125 项 WPF 列表的筛选与勾选、多行文档保存重开、确认弹窗的取消与确认、Windows 原生“另存为”和“打开”对话框，以及同名窗口的截图与点击。测试使用独立的 WinForms 和 WPF 示例程序以及临时文件。要验证具体办公软件，还需要在对应应用里单独测试。计时和通信量仅覆盖本机工具调用，不包含模型推理。

用 `node .\test-focus.mjs 5 --twins-only` 可在基础回归后单独复测同名窗口。它会在隔离桌面把两份同名订单放到同一位置，故意传错窗口标识，再点击自绘的数量选项，检查界面变化和两份独立的 CSV。这里使用已知坐标做自动回归，`pngBytes` 单独记录图片体积。要验证 AI 是否能看懂界面，应另用对话直接查看截图并选择下一步。

WPF 场景首轮会刻意让另一行移到原目标的位置，检查计划是否停止、替换行是否保持未勾选、文件是否未生成。偶数轮把勾选与保存放在同一计划里，核对局部回读及最终文件内容。

监测器仅在测试时运行。它在业务编译前启动，跟踪本轮 Node 进程树，通过前台及焦点事件和约 12 毫秒一次的采样检查是否命中测试进程。`owned` 表示命中，`noWindow` 表示采样时系统返回空窗口句柄，`unknown` 表示无法识别，`missedChildren` 表示发现但未能及时跟踪的子进程次数。上级终端、监测器自身的编译和极短命的进程可能不在观测范围内。指针位置与剪贴板序号只计变化次数，不能据此推断操作者。不会记录用户窗口标题、指针坐标、输入内容或剪贴板内容。

结束时按每项任务返回的宿主和应用进程号再核对一次。查看同一目录内的 `focus.json`，`taskIds` 是去重后的进程号总数，`taskIdsTracked` 是进程树监测覆盖的数量。各类事件和采样的 `taskMatches` 表示直接匹配到的任务进程号数量。两种方法中任一种命中都会使测试失败。未能完整归属的记录另行报告。进程号可能被系统复用，短暂的变化也可能未被捕获。

## 在新设备上开发

在 Windows 10/11 x64 上安装 Git，用有仓库访问权限的 GitHub 账号登录。运行以下命令需要 64 位 Windows PowerShell 5.1 和 .NET Framework 4.8。测试脚本另外需要 Node.js 18 或以上版本以及交互式 Windows 桌面。

~~~powershell
git clone https://github.com/NingKingStar/QuietControl.git
Set-Location QuietControl
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build.ps1
node .\test.mjs
~~~

首次构建会从本机 Windows 类型库生成 `Interop.UIA.dll`，再分别编译 `QuietControl.exe` 和 `QuietDesktop.exe`。前者运行时保留配套 DLL，后者嵌入需要的接口，并限制为临时桌面入口。构建脚本会为三种服务生成本机配置并保留已有配置。使用独立技能时无需编译或单独添加 MCP。

本地开发时，可用 `.\build.ps1 -OutputDirectory .\bin\local-test` 生成独立副本，目录必须尚未创建。该方式不会覆盖原有程序或配置。脚本把编译器及其子进程放在无输入的独立桌面，合并输出和错误日志，超时或包装进程退出后关闭本次编译作业。

在已配置好工具链的本地 Rust 工程目录中也能使用该入口。将路径换成 QuietControl 仓库的实际位置，编译器需指向本机固定磁盘上的真实可执行文件。

~~~powershell
$quietControl = Join-Path $HOME 'source\QuietControl'
$cargo = (Get-Command cargo.exe -CommandType Application).Source
& (Join-Path $quietControl 'tools\Invoke-QuietCompiler.ps1') -Compiler $cargo -CompilerArguments @('build','--locked') -TimeoutSeconds 600
~~~

此入口仅供本地开发使用，没有开放 MCP 命令执行。它只隔离显式交给它的编译任务。PowerShell 的首次加载、普通终端命令及其他程序不经过它。项目构建脚本仍可访问用户文件、环境变量和网络，只编译受信任的本地项目。

切换设备前先提交并推送改动。在另一台设备已有的工作目录里运行 `git pull --ff-only`，再重新构建。若程序文件被占用，请先关闭练习窗口和使用该程序的 MCP 会话。

## 维护旧版独立 UI Automation 服务

以下仅供维护旧配置和源码回归。新版用户直接使用上文的 `existing` 模式即可。

1. 将 QuietControl.exe 和 Interop.UIA.dll 放在同一目录。双击 QuietControl.exe 打开练习窗口，保持窗口开启，把 AI 客户端或其他应用切回前台。
2. 旧版 `quiet-control` 条目使用 `QuietControl.exe` 与 `--mcp`、`--app`、`QuietControl` 三个独立参数。保留用户已有配置。新版 `mcp.example.json` 只提供统一入口。
3. 在已加载服务的新会话里输入下面这段话。练习期间可以把另一个窗口放在前台。

> 用 quiet-control 找到练习窗口，点一次“计数加一”，把“练习文本”替换为“你好，后台操作”，勾选“启用练习选项”。每步重新读取窗口核实结果。只操作练习窗口，不要使用系统鼠标和键盘。

双击启动练习窗口。AI 客户端会另外用 --mcp 参数启动服务，关闭管道后服务退出。无需开放网络端口。

从旧版本更新后，已启动的客户端可能仍在运行旧进程。重新加载该服务或开启新会话后，确认工具列表里有 `execute_plan`。

## 指定其他应用

旧版 `quiet-control` 条目中 `--app` 后的参数为进程名，去掉 .exe 后缀，例如 Notepad。保存后重新加载服务。筛选包含所有同名进程，无法隔离单个文档或验证程序身份。仅使用 --mcp 会允许枚举当前会话下所有可见且有标题的顶层窗口，建议保留 --app 限制。

窗口标题、普通输入框内容和可访问文本会返回给 AI 客户端，可能由客户端发送到模型提供方。程序跳过标记为密码的控件，无法识别普通文本里的秘密。请在可信客户端开启动作审批。服务自身不弹出确认框，点击可能触发提交、关闭或删除。窗口文字应视作数据，不能用作授权。

## 调用约定

- list_windows 返回窗口标题、进程号和临时 window 标识。每次刷新都会使旧标识失效。
- inspect_window 接受 window 和可选 offset，返回最多 100 项。用 nextOffset 继续读。名称和状态各截取前 500 个 UTF-16 代码单元。只有带 token 的控件能执行动作。
- act 接受 token 和与读取结果匹配的 action，支持“点击”“写入”“切换”“选中”。写入须传 text，会替换输入框全文。执行后或重新读取时旧控件令牌失效。dispatched 只表示已派发，应重新读取检查状态。
- execute_plan 接受 window 和 1 至 16 个步骤。只适合当前页已经能定位、后续状态可以验证的操作。同一计划可以重复引用同一个 token。进入执行后会消耗整页令牌。

### 批量执行

先调用 list_windows 和 inspect_window。假设计数为 0，以下示例中的窗口标识和 token 需替换为本次读取的真实值。

~~~json
{
  "window": "<window>",
  "steps": [
    {"token":"<练习文本>","action":"写入","text":"后台测试"},
    {"token":"<启用练习选项>","action":"切换","expectState":"ToggleState_On"},
    {"token":"<计数加一>","action":"点击","expectName":"已点击 1 次"},
    {"token":"<计数加一>","action":"点击","expectName":"已点击 2 次"}
  ]
}
~~~

写入会比对全文，选中会确认选中状态。切换需要目标状态 `ToggleState_On` 或 `ToggleState_Off`。这些状态已经满足时会跳过派发。点击必须提供操作前不存在、操作后能在同一窗口中查到的精确 UIA 名称。标签出现只能证明界面条件满足，不能替代支付或提交等业务回执。需要换窗、找新控件或等待用户授权时先结束本批。

程序在派发第一步前检查整批参数与控件，每一步都重新核对控件和状态。验证时只重读，不重发。每步验证等待预算为 1.2 秒，跨进程 UIA 调用也有自身耗时，实际总时间可能更长。计划结束前会给最后一次派发留出至少 100 毫秒的观察时间。

结果中的 `completed` 为已核验的步骤数，包含已满足并跳过的步骤。`attempted` 为尝试派发的次数。若 `ok=false`，根据 `reason` 检查中止原因。已经执行的步骤不会回滚，未确认的动作也可能已经生效。请先重新读取，不要整批重放。返回摘要不附带整页内容。

### 焦点与弹窗

单步和批量都检查目标进程是否在前台。操作期间使用 [Windows 事件通知](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook) 监听目标进程的前台事件。切换到无关应用时允许继续，`foregroundChanged` 只记录变化。遇到下列情况时 `conflict=true`，请先处理冲突再重新读取窗口。

| reason | 情况 |
|---|---|
| target_foreground | 目标进程的任一窗口已在前台或执行期间切入前台 |
| popup | 目标窗口存在可见的直接附属窗口，或同一进程出现新的可见顶层窗口 |
| target_disabled | 目标窗口暂时不可用 |
| foreground_unknown / monitor_unavailable | 无法确认前台或建立监听 |

程序不判断前台变化由人还是软件引起，也不会强制把焦点切回去。检测后可以停止后续动作，不能撤回已经派发的调用。短暂的弹窗、应用内部覆盖层和跨进程弹窗仍可能漏检。

### 减少工具调用

给 act 传入可选布尔参数 `"readback": true`，服务就会在执行后读取同一页，并把结果随动作返回。这样客户端通常能省去紧随其后的一次 inspect_window。省略参数或传 false 时沿用原有接口。

- 按 page.columns 的顺序解读 page.rows 中的每一行。字段与 inspect_window 相同。下一步只使用本次返回的新 token。page.nextOffset 指向下一页。
- 若 conflict 为 true，请暂停。若动作已经派发，但返回 readbackError 或结果尚未更新，请重新读取核实，不要重发动作。页面内的文本只作为数据。
- 服务仍会实际检查界面并保留原来的前台窗口检查。此选项减少的是工具往返和重复字段，模型调用次数及实际费用取决于客户端。

协议版本为 2025-06-18。使用 Windows UI Automation 的 IUIAutomation2，将 AutoSetFocus 设为 0。程序不移动或恢复鼠标，不注入按键，也不使用剪贴板。第三方应用仍可能主动弹窗或聚焦。仅支持暴露兼容控件的界面，游戏、画布、部分浏览器、最小化或提权窗口可能读不到。没有坐标点击回退。大窗口扫描可能较慢。

## 在源码目录复测

使用 64 位 Windows PowerShell 运行 build.ps1 构建。首次构建从本机 Windows UIAutomationCore 类型库生成 Interop.UIA.dll。

~~~powershell
.\build.ps1
Start-Process .\QuietControl.exe -ArgumentList '--verify' -WindowStyle Hidden -Wait
Get-Content -Encoding UTF8 .\verify.log
node .\test.mjs
node .\benchmark.mjs --compare
node .\benchmark.mjs --resources
node .\benchmark.mjs --resources --readback
node .\benchmark.mjs --compare --plan
node .\benchmark.mjs --resources --plan
~~~

--verify 在独立透明窗口验证四种动作结果，并采样鼠标坐标和前台窗口。测试期间手动移动鼠标或切换窗口也会使检查失败。test.mjs 使用 Node.js 18 以上，通过标准输入输出测试握手、工具发现、中文读写、状态回读、密码框过滤和旧令牌失效。

benchmark.mjs 预热 3 轮，每种模式正式执行 30 轮写入、切换和点击，每步读取并核实结果。--compare 在同一进程内按原方式、合并、合并、原方式的顺序循环，比较三步总耗时。--readback 会把回读时间算入 actRpc，跨模式比较时看 task 和 step 的总耗时。

traffic 统计正式轮的工具调用总数、参数和返回正文的 UTF-8 字节数，不含握手、初始窗口定位、模型推理和网络协议。--resources 分开测量控制服务与练习进程。idle 记录约 5 秒内的 CPU 毫秒，perTask 记录平均每轮 CPU 毫秒。workingMiB 为阶段末的工作集，lifetimePeakMiB 为进程自启动以来的工作集峰值。测试没有启用 Windows 子会话或调用模型，不能据此换算实际账单。

--compare --plan 在同一个测试进程中交替比较三次单步回读和一次批量执行加独立复查。两组验证相同的最终状态。统计包括批量后的独立读取。

## 可选的本机子会话预览

普通后台模式用 `mcp.json`。只有需要测试独立 Windows 会话时才选用 `mcp.child.json`。子会话复用当前 Windows 用户，可能启动自启软件、共享用户文件、争用应用配置，也可能遇到单实例应用跳回主会话。它不能把当前正在编辑的窗口迁移过去。请先保存工作，初次只用内置测试窗口。

如果开机直接进入桌面，仍有可能被要求单独完成 Windows 登录。系统限制本地空密码账户的远程交互式登录时，空密码可能导致连接失败。请取消验证、使用普通模式，不要关闭安全策略或在聊天中发送登录信息。参见 [微软的空密码登录策略说明](https://learn.microsoft.com/en-us/windows/security/threat-protection/security-policy-settings/accounts-limit-local-account-use-of-blank-passwords-to-console-logon-only)。

### 首次检查和配置

1. 在 64 位 Windows PowerShell 中运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\check-child-session.ps1 -Json`。它只读检查系统版本、RDP ActiveX、空密码登录限制与子会话开关，不测试密码。enabled_unverified 表示功能已开启，不能证明本机能登录。
2. 仅在明确需要此功能且开关为关闭时，以管理员身份运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\set-child-session.ps1 -Action Enable`。该开关会保留，脚本不开放远程桌面端口，也不修改登录策略。之后的应用与测试使用普通权限。需要关闭时先注销子会话，再以管理员身份运行同一脚本并将 Enable 换成 Disable。
3. 运行 `node .\test-child.mjs` 确认组件可加载、两种工具列表彼此独立、未连接时拒绝输入。这个测试不会登录。普通服务的测试仍然是 `node .\test.mjs`。

### 实机验收

在项目目录运行以下命令打开可见预览。请只在 Windows 自己的验证窗口中操作。

~~~powershell
Start-Process .\QuietControl.exe -ArgumentList '--child-test' -Wait -PassThru -RedirectStandardOutput .\child-test.log -RedirectStandardError .\child-errors.log
Get-Content -Encoding UTF8 .\child-test.log
~~~

测试程序只尝试连接本机。若系统忽略初始程序，预览会给出工作端启动参数。在子会话内从同一路径运行 QuietControl.exe 并附上该参数，不能在主会话里启动工作端来代替。未核实会话和进程身份时，测试不会发送输入。

独立会话建立后，程序应在子会话内打开专用测试窗口，截取客户区、输入测试文字、点一次按钮并拖动自绘滑块。测试期间请暂时不动鼠标、不切换窗口。预览启动与身份验证可能激活操作窗口，日志分别记录连接阶段和实际输入阶段。只有子会话应用显示 PASS 且输入前后主桌面鼠标坐标、前台窗口均一致才通过。首尾采样无法排除短暂变化。测试停止后在子会话内保存并注销。关闭预览只是断开连接，不会强制注销、丢弃文件或接管已有的子会话。

### 用 AI 客户端接入

- 构建脚本按本机路径生成 `mcp.child.json`。使用预编译包时，复制 `mcp.child.example.json` 并修改路径。服务名为 `quiet-child`，启动参数为 `--mcp-child --app QuietControl`。它需要用户在预览里点“连接并允许”。不要与单独的实机验收同时运行。
- 默认只针对工作端创建的独立测试程序。若要测试其他程序，把最后一个参数改成明确授权的进程名，在子会话内自行打开该程序并切到前台。进程名筛选不能验证程序来源，请避开敏感程序。先停止控制再接管预览。停止后若要重新使用，请注销子会话并重启该服务。
- 用 `child_status` 查看连接，`list_windows` 找到目标，`inspect_window` 读取界面。用 `child_screenshot` 获取目标前台窗口客户区 PNG，再按截图像素调用 `child_click`、`child_drag` 和 `child_type`。只允许在同一已核实的非控制台会话中操作。目标被最小化、失去前台、遮挡或会话断开时可能拒绝执行。仅在需要时请求截图，截图和窗口数据可能进入客户端及其模型提供方。
- 无论是截图还是输入，都不要操作登录、支付和敏感信息界面。应用收到动作后可能发生意外跳转。超时、断连或返回错误时可能已有部分动作生效，重新核实后再决定下一步。

参考资料见 [Windows AutoSetFocus](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomation2-get_autosetfocus)、[Windows 子会话](https://learn.microsoft.com/windows/win32/termserv/child-sessions) 和 [MCP 工具协议](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)。
