# QuietControl

让 AI 在后台操作 Windows 软件，自己截图、填表、点击、拖动和核对结果，尽量不打断你使用鼠标和键盘。

## 把这句话发给 AI

> 帮我安装 https://github.com/NingKingStar/QuietControl

使用能执行本机命令的 Windows x64 AI 客户端。AI 按[接入说明](GUIDE.md#按客户端接入)安装 Rust 预览版、导入技能并配置服务。Codex CLI 和 Claude Code 可直接注册，Kettu 由 AI 通过客户端的 MCP 管理工具添加。客户端可能需要你确认权限或新开会话。仅说“拉取项目”时只下载源码。

安装后可先说“用 QuietControl 打开离线示例 demo，填写备注并截图，最后关闭任务”。网页默认使用独立 WebView2，也可指定本机 Chrome 或 Edge，首次网页任务会弹出 UAC。缺少运行时时先提供桌面功能。桌面首次操作需要项目授权。程序可读写真实文件和联网。

[下载 Windows x64 预览版 6](https://github.com/NingKingStar/QuietControl/releases/tag/rust-v0.1.0-preview.6) · [离线包使用说明](experiments/rust-pilot/portable/README.md) · [整体修改与测试方案](experiments/rust-pilot/OPTIMIZATION-PLAN.md) · [候选包复测步骤](experiments/rust-pilot/TEST-PLAN.md) · [验收记录与限制](experiments/rust-pilot/PORTABLE.md)

## 给执行安装的 AI

核实来源、当前客户端和已有安装，按[客户端安装说明](GUIDE.md#按客户端接入)执行。安装后确认技能发现和服务连接。仅拉取或阅读代码时不要修改用户配置。Rust 默认提供按需截图。首次在线安装使用预览版 6。已有安装请按[升级说明](GUIDE.md#升级与回退)核对版本。请以安装包内的说明和技能为准。

## 旧版桌面服务的实时观看

双击 **[查看操作.cmd](查看操作.cmd)**，或在自选应用授权面板点「观看直播」。安装独立技能后也可以双击技能目录里的 `Viewer.cmd`。任务进行到一半也能打开，窗口会直接显示 AI 正在操作的应用。可以自动跟随，也可以选定一个任务。

直播通过 Windows 窗口管理器直接显示目标窗口，标出点击和拖动位置。无需为观看截图，不录制、不回放。最小化或关闭直播窗口，AI 继续工作。需要 0.8.0-preview 起的 `quiet-desktop` 服务。[其他入口与适用范围](GUIDE.md#实时观看)

## 在其他设备继续开发

按[跨设备测试步骤](experiments/rust-pilot/TESTING.md)复测 Rust 和 C# 直连控制器、多应用直播和项目授权。可先离线核对[本轮测试记录](experiments/rust-pilot/records/2026-12-27/README.md)。实验构建独立于已发布的 Skill。
