# Rust 轻量模式的桌面应用兼容性

[单次授权的窗口站复用实验](station-capture/README.md) 已用 WebView2、原生窗口和 Chrome for Testing 连续验证。仅用于本地实验，不改变正式控制器的授权范围。Chrome 验证了独立配置下的离线渲染和按需截图，未验证任意网页交互或 Electron 应用。

## 窗口识别与 WebView2 对照

2026-12-28 的后续实验构建 `4140AB329106` 在项目模式的完整 `inspect_window` 结果中增加可选的 `interaction`。按窗口重新判断，避免同一个程序的表单、弹窗和画布共用一个判断结果。分页、过滤、仅复查已知控件或需要重新列窗时不作完整判断。

| interaction.next | 如何使用 |
| --- | --- |
| controls | 当前页有可操作坐标，优先用控件并核对回读。不能据此推断每个控件都可用 |
| inspectImage | 当前未发现可操作坐标。先核对客户区截图。如果只有控件页，停止依赖画面定位的操作 |
| observeOnly | Tk 或 Chromium 类窗口未发现可操作坐标。只能建议观察，不尝试盲点或模拟系统输入 |

`familyHint` 是从窗口类名得到的提示，可能是 qt、tk、wpf、winforms、chromium 或 unknown。它不表示已验证应用身份，也不授予启动、调试、截图或输入权限。控件身份和隔离检查仍由原有控制器执行。

该构建通过 22 项常规 Rust 测试和 1 项独立进程测试。十类业务流程复跑一轮全部通过。Qt 表单实测返回 qt 和 controls，Tk 画布实测返回 tk 和 observeOnly。Chromium 类名分支只有单元测试，尚未用第三方浏览器应用验证。

[WebView2 的启动对照和自动选择](station-capture/README.md#webview2-启动限制对照与自动选择) 只接入独立的固定离线样例。项目控制器不自动提权，不会因为窗口类似 Chromium 就去除 UI 限制。普通第三方应用仍需分别验证。

## 首轮框架回归

2026-12-28 在 Windows 11 x64 上复测，控制器为本地实验构建 `D24BD9F8A239`（SHA-256 前缀）。正式安装、用户授权和已连接的服务保持原样。先保证用户可以继续操作自己的桌面，再考虑资源开销。测试只在需要看布局或验证自绘区域时取目标窗口客户区图像，无需播放实时画面。

## 实际覆盖

| 测试对象 | 本轮结果 | 适用边界 |
| --- | --- | --- |
| WinForms、WPF、系统对话框等现有用例 | 两轮，每轮 10 项通过 | 订单、同名窗口、分页选择、表格、备忘、保护检查、颜色、字体、模态确认、文件保存和重开。每项在新目录运行 |
| Qt 6 Widgets 订单样例 | 三轮通过 | 两个共用 AutomationId 的中文输入框分别写入并回读，复选、单选、列表选择、单次提交均有独立回执。重名、停用同名、原位替换被拦截，密码未出现在控件输出中 |
| Qt 自绘区域 | 三轮通过 | 从客户区 PNG 核对左右色块和间隔，只点击一次。应用回执和左侧变色均符合预期，右侧不变 |
| Tk 8.6.15 Canvas | 三轮可取图，坐标输入受限 | 旧版报告消息已发出，但应用没有点击回执。新版验证点击和拖动均在发送前拒绝，图像不变，未写回执。此项只验证拒绝行为 |
| 已有窗口与多应用 | 独立回归通过 | 使用受控窗口验证脱离、过期输入、弹窗、排除无关实例、停止与重启。未操作用户的现有软件 |

上述用例衡量框架和交互方式，不能换算成市面应用覆盖率。Office、Electron、实际浏览器及各类 GPU 自绘软件需分别验收。标准轻量模式尚未通过 WebView2 的通用网页操作，参见[独立窗口站对照及其限制](DUAL.md#离线-webview2-验证)。

## 判定依据

- 仅在隔离任务中，为无独立窗口句柄且共用非空 AutomationId 的控件增加精确名称匹配。发送前在实时控件树中核对唯一性、UIA 元素身份、归属和状态，停用或不在当前页的同名项也会阻止操作。已有窗口的策略未放宽。对同时支持选择和激活的列表项优先选择。
- Windows 文件打开框可能同时出现编号 1 的列表项目和拆分按钮。工作流测试仅在打开步骤接受普通按钮或已知中英文拆分按钮角色，并要求唯一。最终核对磁盘文件和重新打开的正文。
- [Tk 的 Windows 指针实现](https://raw.githubusercontent.com/tcltk/tk/core-8-6-branch/win/tkWinPointer.c) 通过 GetKeyState 读取实际按键状态。仅发送窗口消息无法可靠模拟这条路径。Rust 在 TkTopLevel 下对 TkChild 和 TkTopLevel 的原始坐标手势提前返回，保留读取和截图。没有改用系统输入或重发消息。
- Rust 单元测试通过 21 项，需独立进程的测试由 Check-Project 单独通过。两轮工作流、三轮 Qt、三轮 Tk、duel-guards 和 Check-Project 的 31 份最终观察记录合计 7,721 次采样，未见测试进程成为前台或焦点，剪贴板变化为 0。指针位置变化 1,430 次，记录没有区分来源。采样不能证明所有瞬间都无干扰。

## 复测

在仓库根目录使用 Windows PowerShell x64，准备好项目 Rust 工具链、Node 和含 Tk 的 Python 3.13。Qt 和 PyInstaller 只用于构造测试应用，控制器运行不需要 Python。本机测试用 Python 3.13.15。首次准备时在项目的忽略目录内创建虚拟环境，已有同版本环境可跳过安装。

```powershell
$p = 'experiments\rust-pilot'
$q = 'bin\rust-lab\qt-tools'
python -m venv $q
& "$q\Scripts\python.exe" -m pip install --only-binary=:all: PySide6-Essentials==6.12.1 pyinstaller==6.22.3
if ($LASTEXITCODE) { throw 'Fixture dependencies' }
foreach ($name in 'qt-form','tk-canvas') {
    & "$q\Scripts\python.exe" -m PyInstaller --noconfirm --onedir --windowed --noupx --distpath "$q\dist" --workpath "$q\work" --specpath $q "$p\$name.py"
    if ($LASTEXITCODE) { throw $name }
}
$stage = & "$p\Build-Dual.ps1" | Select-Object -Last 1
foreach ($round in 1,2) {
    node "$p\duel-workflows.mjs" $stage rust "--round=$round"
    if ($LASTEXITCODE) { throw 'Workflows' }
}
foreach ($round in 1,2,3) {
    foreach ($case in 'qt','canvas') {
        node "$p\check-$case.mjs" "$stage\quiet-rust.exe"
        if ($LASTEXITCODE) { throw $case }
    }
}
node "$p\duel-guards.mjs" $stage rust
if ($LASTEXITCODE) { throw 'Guards' }
powershell.exe -NoProfile -NonInteractive -File "$p\Check-Project.ps1" -Stage $stage
if ($LASTEXITCODE) { throw 'Project checks' }
```

本机使用仓库本地工具链时，先按 [DUAL.md](DUAL.md) 配置构建路径，并为 Check-Project 增加 `-Toolchain Local`。每次启动使用私有测试目录，报告、回执和运行库副本保存在 `bin/rust-lab` 下。不要直接打开样例程序。
