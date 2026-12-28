# QuietControl

让 AI 在后台操作 Windows 软件，自己截图、填表、点击、拖动和核对结果，尽量不打断你使用鼠标和键盘。

**Rust 便携预览版（Windows x64）** · [下载 ZIP](https://github.com/NingKingStar/QuietControl/releases/tag/rust-v0.1.0-preview.1) · [首次使用](experiments/rust-pilot/portable/README.md) · [验收记录与限制](experiments/rust-pilot/PORTABLE.md)

完整解压后以普通权限运行 `Setup.cmd`，按提示将所需服务添加到 MCP 客户端。网页功能使用独立 WebView2，首次启动网页任务时需要确认 UAC。

## 把这句话发给 AI

> 帮我安装 https://github.com/NingKingStar/QuietControl

以后直接交代任务即可。比如“帮我打开这个程序，改一下设置，点保存，再检查有没有生效”。需要操作窗口时，AI 可以主动使用 QuietControl。

使用国产模型也可以。通义千问和 Kimi 可通过各自的编程客户端接入。DeepSeek、智谱 GLM 等可通过支持它们的本地助手使用。安装方式由 AI 根据[当前客户端](GUIDE.md#国产模型与客户端)选择，无需更换模型或把密钥交给 QuietControl。

**安装一个 QuietControl，每个项目在对话里同意一次。** 技能和 MCP 都沿用 `quiet-desktop` 这个名称。首次使用会显示项目目录和目标程序。同意后 AI 继续原任务。以后换程序、重新编译或重开对话都能复用授权。每个 Windows 用户的授权单独保存，覆盖本项目及子目录内未来新增的程序。[授权与撤销](GUIDE.md#一次授权项目目录)

默认在隔离桌面启动单进程应用，适合截图、点击和调试。只有你明确指定已经打开的项目窗口时，AI 才会按进程号和程序路径关联该窗口，读取和操作标准控件。这个模式无法截图，目标进入前台时暂停。应用自身仍可能弹窗或请求焦点。两种方式共用一次项目授权，无需另装旧的 `quiet-control` 服务。

支持本机 Windows 10/11 x64 上的技能、客户端插件和 MCP stdio。需要仓库读取权限。模型自行决定何时调用。对话授权需要支持表单的 MCP 客户端，或能执行本机设置的 AI 助手。客户端自身的工具审核仍由用户确认。程序可以读写真实文件和联网。结束或断线会关闭隔离实例，未保存更改会丢失。已有窗口只解除关联。

## 实时观看 AI 操作

双击 **[查看操作.cmd](查看操作.cmd)**，或在自选应用授权面板点「观看直播」。安装独立技能后也可以双击技能目录里的 `Viewer.cmd`。任务进行到一半也能打开，窗口会直接显示 AI 正在操作的应用。可以自动跟随，也可以选定一个任务。

直播通过 Windows 窗口管理器直接显示目标窗口，标出点击和拖动位置。无需为观看截图，不录制、不回放。最小化或关闭直播窗口，AI 继续工作。需要 0.8.0-preview 起的 `quiet-desktop` 服务。[其他入口与适用范围](GUIDE.md#实时观看)

## 给执行安装的 AI

用户要求安装时，先核对来源和现有安装。按[客户端安装说明](GUIDE.md#按客户端接入)选一种方式。默认安装完整的 [quiet-desktop](skills/quiet-desktop/SKILL.md) 技能，也可以用客户端原生插件。只支持本地 MCP 时用 [安装脚本](install.ps1) 的 `-Mode MCP`。确认客户端能发现技能或连接服务，必要时刷新或新开会话。仅拉取或阅读代码时不要修改用户配置。

[安装排查、兼容性和开发说明](GUIDE.md)

## 在其他设备继续开发

按[跨设备测试步骤](experiments/rust-pilot/TESTING.md)复测 Rust 和 C# 直连控制器、多应用直播和项目授权。可先离线核对[本轮测试记录](experiments/rust-pilot/records/2026-12-27/README.md)。实验构建独立于已发布的 Skill。
