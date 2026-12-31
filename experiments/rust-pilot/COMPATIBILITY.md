# Rust 轻量模式的桌面应用兼容性

## 网页 MCP 预览版 5

网页服务支持按任务选择系统安装的 Chrome 或 Edge，默认继续使用 WebView2。三种引擎已通过预览版 5 正式 MCP 入口的连续离线表单测试。每次切换都会停止上一个任务并创建新的临时配置。[本轮结果和限制](PORTABLE.md#预览版-5-浏览器候选包)单独记录。此结果仅适用于新建的独立网页实例，未验证任意 HTTPS 站点、已有浏览器会话或第三方 Electron 客户端。

## 2026-12-30 独立窗口站实验

Electron 38.8.6 的独立测试窗口和 Chrome for Testing 158 的无头页面分别通过外部 Rust 管道交互。已核对中文输入、提交一次、读取匹配回执、前后截图及清理。[实验步骤和逐轮结果](station-capture/README.md#electron-与-chromium-离线交互)与下方普通桌面模式分开。此入口仅接受固定离线测试副本，未改变分发版的 Chromium 只读规则。第三方 Electron 产品、系统浏览器及原有会话均未据此判定兼容。

## 预览版 3 的实测范围

正式验收状态统一查看[本机记录](PORTABLE.md)。以下仅说明已用独立副本验证的行为。开发机锁屏时，功能结果与焦点证据分开记录。测试不修改现有客户端配置，也不依据窗口类名认定某个具体产品可用。

| 场景 | 已验证的行为 | 仍需单独验证 |
|---|---|---|
| WinForms 私有项目 | 核对进程与文档，输入中文、完整回读、取图、切换同名任务。追加程序的控件读取用同路径子进程。普通 Computer Use 在前台 Notepad++ 两次保存时，隔离表单完成 86 次写入与完整回读 | 真人同时编辑、不同缩放、多屏 |
| WPF 无自动化 ID 的按钮 | 拒绝同名目标和已被替换的旧控件，唯一有效按钮只得到一次操作回执 | 大型第三方 WPF 项目、多显示器与缩放 |
| 只读窗口 | Tk Canvas、Swing 主窗口和对话框，以及使用 Chromium 类名的自建窗口。分别在读取、取图和批量操作时尝试点击、写入与拖动，核对无事件回执 | 不因能截图而开放输入。Chromium 类名样例不能证明 Electron 可以启动 |
| Qt 独立样例 | 同名输入、复选、单选、列表选择、单次提交，自绘区核对截图变化和独立回执 | 第三方 Qt 软件及自定义输入控件 |
| Notepad++ 便携副本 | 默认渲染下核对控件和标签，纯色编辑区返回控件。独立软件绘制配置能取得三张正文图 | 其他配置、版本及用户正在编辑的文档 |
| 慢绘窗口 | 只取客户区，逐帧校验应用进程与每次变化的标记。拒绝上轮图和截断图 | 任意 GPU、受保护内容、外部窗口的实时预览 |
| 浏览器页面脚本 | 临时配置运行 Chromium、Chrome、Edge，逐项验证分页、异步回滚、遮挡和目标变化。测试流量仅使用拦截的离线页面 | 桌面应用入口直接运行浏览器、任意站点、跨框架和登录流程 |
| 正式网页 MCP | 解压后使用独立 WebView2，一次同意，10 轮内置离线页面。每轮核对中文输入、按钮回执、旧视图拒绝和两张 PNG。断开后核验临时窗口站释放 | UAC 期间存在采样空档。真实受限网站、复杂导航与多框架需要按站点复验 |
| Electron 38.8.6 x64 | 最小离线程序在加载业务脚本之前退出，当前项目模式不能交互 | 不宣称可截图或只读，不转接用户的现有进程 |
| Office、WPS | 暂无满足隔离条件的独立业务副本 | 每个应用和版本分别验证编辑、另存、重开与退出 |

独立桌面保护显示与交互。应用仍可能使用同一用户的磁盘文件、注册表、配置和网络。遇到单实例转发、共享数据冲突、启动器先退出或目标归属无法核实时停止。只读状态不能用坐标输入代替控件操作，任务结果未知时核对已有回执，不重放。尚未对全部软件作兼容性承诺。

### Electron 启动限制

对官方 [Electron 38.8.6](https://releases.electronjs.org/release/v38.8.6) 的独立副本复现启动失败。按该版本发布符号定位，出错位置在 Chromium 沙箱初始化。本包复验时独立进程在身份核查前退出，退出码为 0x80000003。对应版本的 [初始化代码](https://github.com/chromium/chromium/blob/140.0.7339.249/sandbox/policy/sandbox.cc#L42-L67) 和 [Windows 实现](https://github.com/chromium/chromium/blob/140.0.7339.249/sandbox/win/src/window.cc#L104-L117) 需要创建额外桌面。项目中的独立 Rust 对照程序在同一种作业约束下读到 UI 限制 223，创建新桌面返回 Windows 错误 5。微软的[作业 UI 限制说明](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_ui_restrictions) 列明了创建与切换桌面的限制。

这些证据指向沙箱所需桌面与现有隔离策略的冲突，仍不能据此断定所有版本失败的原因。保留两侧的保护。后续先在专用环境验证由应用自身提供的独立测试入口，逐项核对进程归属、专用数据目录、重绘和退出。无法满足条件时停止。网页入口经过单独授权，不能用它推断任意 Electron 应用可用。

## 2026-12-29 预览版 2

Windows 11 x64 上用解压后的 `quiet-rust.exe` 复测。测试只在临时项目中创建离线文档和应用副本，不加载用户的编辑器配置。已有同名进程时完整回归将 Notepad++ 标为未完成，单独运行 check-npp.mjs 会报告占用并停止。各包的覆盖范围见[验收记录](PORTABLE.md)。

| 对象 | 验收结果 | 限制 |
|---|---|---|
| Notepad++ 8.9.9.1 便携 x64，默认绘制 | 两次切换文档，逐次核对选中项和标题。编辑区为纯色时三次均返回控件和明确原因 | 编辑区未渲染时不能推断文档为空。检查范围限于中心命中且边界完整的 Scintilla 客户区 |
| 同一测试副本，软件绘制 | 文档 A、B、A 三次截图中，正文长短与预设文本相符，两个文件均未修改 | 仅在新的测试配置指定软件绘制。服务不修改用户的设置 |
| [Java Swing 主窗口和对话框](SWING.md) | 可取图。原始点击、拖动在发送前拒绝，未产生组件事件 | 只验收观察和保护。无可靠控件时禁止依赖鼠标位置 |
| Qt 6、Tk 8.6 | 订单表单和自绘回执通过，Tk 画布返回实图并拒绝不可靠手势 | 不代表任意第三方桌面应用可操作 |

复测用 [Notepad++ 官方发布包](https://github.com/notepad-plus-plus/notepad-plus-plus/releases/tag/v8.9.9.1) 的 `npp.8.9.9.1.portable.x64.zip`。存为 `bin/rust-lab/npp-tools/npp.zip`，脚本校验发布哈希和程序签名，仅解出主程序、两项配置模板、本地配置及禁用更新标记。启动前关闭自己运行的测试副本。不要结束其他人的进程。

在本目录运行以下命令，`$exe` 指向解压在仓库 `bin/rust-lab` 下的 `quiet-rust.exe`。

```powershell
node check-npp.mjs $exe default
node check-npp.mjs $exe gdi
node check-swing.mjs $exe
node check-soak.mjs $exe 12 workflow 130
```

最后一项在同一服务中多次启动与停止私有样例，检查失效窗口标识、输入回读、客户区图像和进程退出。最后的数字为额外空闲观察秒数。可将 workflow 换成 launch、inspect 或 capture，分别对照启动列窗、读取控件和截图。资源数据只覆盖任务停止后的服务进程。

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

上述用例衡量框架和交互方式，不能换算成市面应用覆盖率。Office、Electron、实际浏览器及各类 GPU 自绘软件需分别验收。桌面项目入口尚未通过 WebView2 宿主程序的通用操作。独立网页 MCP 的范围见本页预览版 3 记录，参见[独立窗口站对照及其限制](DUAL.md#离线-webview2-验证)。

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
