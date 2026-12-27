# QuietControl 本地 Rust 试验

新设备请从[跨设备测试步骤](TESTING.md)开始，使用 PATH 中的工具链。已有[测试记录和失败案例](records/2026-12-27/README.md)可以直接用 Node 校验。

当前的两套直连控制器对照见 [DUAL.md](DUAL.md)。入口为 `Run-Dual.ps1`，Rust 版独立处理协议、桌面、控件、输入、截图和断连清理。[Check-Project.ps1](Check-Project.ps1) 复测授权、私有观看窗口、最小化期间的输入和已有窗口的保护。真实应用的适配限制见[验证范围](DUAL.md#真实项目的验证范围)。下文还保留前期分项实验的复测说明。

本目录独立于安装脚本和已发布的 Skill。产物只用于本机对照测试。试验没有监听端口，不向已打开的监控窗口发布任务。直连实验默认使用临时授权目录，只有显式传入 `-ExistingGrant` 才会额外只读核验当前仓库的真实授权。其余实验仅使用独立测试通道。

## 测试范围

- `bridge.rs` 通过标准输入输出把精简的 Skill 消息转给现有 C# 服务。启动前比对随构建嵌入的服务文件，首次握手检查空闲和授权状态。只允许启动内置练习，未实现自选程序、已有应用、项目授权和截图。C# 直连组使用同一份服务。
- `core.rs` 和 `CsCore.cs` 独立实现测试用的控制核心。每个进程都自行校验并锁定同一份练习程序，在非输入桌面创建受限作业，只启动 `QuietDesktop.exe --child-surface`。两个核心直接调用 Win32 枚举并核验窗口和控件，发送限时消息进行写入和点击，读取实际文本和计数。它们不连接现有控制服务，不接受程序路径、窗口句柄或自由输入。练习程序本身用 C# 编写，单独计量控制进程时排除它。
- `desktop.rs` 和 `DesktopProbe.cs` 分别用 Rust 和 C# 调用 Win32 创建非输入桌面和常驻背景。测试计数器是同一进程的独立窗口。关闭计数器保留背景，退出进程释放桌面。此处没有启动 Explorer 或第三方软件。
- `PilotViewer.cs` 在另一个非输入桌面中运行项目现有的观看窗口，使用私有 WatchBus 和 DWM 合成。测试适配器定期发送窗口身份和尺寸，空闲期间不发操作指令。只有验证器会用 PrintWindow 检查自己创建的观看窗口客户区，截图不参与直播。计数器由宿主内部按钮事件更新，与桥接器的输入测试相互独立。

## 本地复现

在仓库根目录使用 Windows x64、Windows PowerShell 5.1、Node.js、.NET Framework 4.x 和可用的 Rust x64 工具链。需要可用的 DWM。试验固定到当前随仓发布的 0.10.0-preview 二进制及其校验值。每次构建创建一个新目录，建议串行运行。

```powershell
$pilot = Join-Path $PWD 'experiments\rust-pilot'
$stage = & "$pilot\Build.ps1"
node "$pilot\measure.mjs" $stage
node "$pilot\measure.mjs" $stage --throughput
node "$pilot\report.mjs" "$stage\samples.json" "$stage\throughput.json"
node "$pilot\compare-core.mjs" $stage
node "$pilot\compare-core.mjs" $stage --sustained
node "$pilot\compare.mjs" $stage
node "$pilot\compare-live.mjs" $stage
```

产物放在 `bin/rust-lab/run-*`。默认对照按正反顺序各跑一次，另可用 `--throughput` 轮换三个入口的顺序。单测桌面用 `node "$pilot\measure.mjs" $stage desktop`。短时画面验证可省略 `--soak`，加上后会空闲两分钟，并输出托管堆、回收次数、句柄和进程提交内存。不要并行改写同一目录的报告。

## 指标口径

`compare-core.mjs` 比较两个独立控制进程。每种实现运行四次，轮换先后顺序。每个进程先预热一次，再用 200 毫秒间隔执行 10 组，最后不等待地执行 30 组。每组依次检查控件、写入并点击、再次检查控件。每次独立核对进程关系、输入框值和标签值。用各轮中位数衡量私有工作集、提交内存、启动到界面就绪时间及每组耗时。明细和焦点报告为 `core-samples.json` 和 `focus-core.json`。

`--sustained` 将每轮末尾的连续操作增加到 900 组，观察多次分配内存后的工作集，并减小 Windows 处理器计时粒度造成的误差。结果单独保存在 `core-sustained-samples.json` 和 `focus-core-sustained.json`。CPU 指标是控制进程累计处理器时间，不包含被控应用、DWM 和测试驱动。

这个对照只覆盖固定的 WinForms 练习程序，不支持通用 UI Automation、应用授权、多种控件、截图、拖动和生产用的操作计划。现有完整 C# 服务仍可单独用 `measure.mjs` 的 `direct` 模式测试。不能把完整服务和精简程序的差异全部归因于语言。

`compare.mjs` 专门对比独立桌面进程。两个版本都先完整预跑一次，再交替先后顺序，各测六次。每次启动一个全新进程，首条回复确认桌面和背景可用后采样私有工作集。打开计数器、预热 20 次后，串行发送 1000 次按钮命令。每次等待计数器变更并核对返回值，单次耗时包含驱动、管道和回读。汇总值为各轮数据的中位数，原始数据见 `compare.json`。内存采样与计时分开进行。

`compare-live.mjs` 让两个版本依次连接同一套测试版观看窗口，检查背景、闲置、开窗、点击和关窗五个状态的 PNG 是否完全相同。加 `--soak` 可分别闲置两分钟。焦点探针只观察测试，不向窗口发送系统输入。这里没有比较完整控制引擎，也不能由原生按钮的速度推断跨应用 UI 自动化速度。

每次控制测试做 41 组操作，先查窗口和控件，再输入文字、点击并重新读取输入框和计数器。常规阶段每组后等待 700 毫秒，连续阶段直接跑 30 组。启动时间从启动进程算到空闲握手完毕。每组耗时包括驱动往返及控件回读。

`report.mjs` 统计调用层和服务的私有工作集，排除测试驱动、被控应用和监控。CPU 为相对整机逻辑处理器的占比。直播试验单独统计原型宿主和含验证代码的观看窗口，未统计 DWM、显存或实际应用。焦点观察器仅核对本轮进程树，详见各阶段的 `focus-*.json`。
