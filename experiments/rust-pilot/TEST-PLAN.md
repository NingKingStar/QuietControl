# QuietControl Rust 候选包测试方案

[整体修改与优化顺序](OPTIMIZATION-PLAN.md) · [验收用例和执行记录](ACCEPTANCE.xlsx) · [已完成的本机验收](PORTABLE.md)

目标系统为 Windows 10 和 11 x64，普通权限。验收顺序为不干扰用户、操作结果正确、资源能回收、常见应用兼容、按需截图和可选监控。结果按系统、账号、包哈希分别保存，不合并不同构建的通过数。

## 预览版 6 兼容性短测

沿用下节的隔离目录和桌面程序。测试命令在本目录执行。新工具以截图中的客户区像素为准。自绘滚动传入 area 和方向，核对同一作业内的授权进程、窗口祖先链、命中位置、尺寸、滚动范围和覆盖选区的 32 像素图块。只有原视图与新采样匹配时才派发。滚动后每行比较 24 个 RGB 采样点，要求唯一方向、位移不超过半个选区且至少 95% 重叠行匹配。没有足够纹理、周期性图案或无法回读时不宣称成功。不要自动重发。图块外的工具栏刷新不会使整个视图失效。

- 用户选定 Notepad++ 且没有同名进程时，用 node check-npp.mjs <quiet-rust.exe> scroll。复用签名验证的便携压缩包，检查实际正文变化和标签切换。
- 用已有 PySide6 和 PyInstaller 测试环境将 qt-scroll.py 构建为独立的 --windowed --onedir 程序。用 node check-qt-scroll.mjs <quiet-rust.exe> <qt-scroll目录> 对照内部滚动条和画面。
- WPS 测试只在用户指定、所有相关进程已退出并同意当前账户临时文件测试后执行。依赖 Windows PowerShell、Python 和 openpyxl。用 rustc --edition 2021 wps-fixture.rs -o <测试启动器.exe> 编译测试启动器，文件名必须为 wps-fixture.exe。桌面程序和启动器均放在 bin/rust-lab 下。用 node check-wps.mjs <quiet-rust.exe> <wps-fixture.exe> writer sheet。脚本限定 WPS 12.1.0.29690 的已核实路径、可执行文件哈希、签名和空启动目录。每次运行需要约 1.5 GB 临时空间。
- 两项 WPS 测试均只通过本轮普通权限的独立程序副本，样本名称带随机目录标识。主窗口须属于预期 PID，标题匹配新文档，且只有一个可用窗口。禁止操作恢复界面、登录或已有文档。对照每次滚动前后的 270 × 320 像素区域，独立核对完整 RGB 行匹配率和回到起点后的精确画面。样本文件哈希应保持不变。退出后核查进程和临时目录，保存必要报告并清理。若桌面活动导致 FOCUS_INCOMPLETE，不能将功能检查算成静止通过。

## Rust 桌面视觉操作

在本目录编译 `cargo build --features portable --bin quiet-rust`。另用 `rustc --edition 2021 visual-fixture.rs -o "<构建目录>\visual-fixture.exe"` 编译独立测试窗口。构建目录需位于仓库的 `bin\rust-lab` 下。使用项目原有的观察程序和临时授权测试目录，不改客户端配置。

运行 `node check-visual.mjs "<构建目录>\quiet-rust.exe" "<构建目录>\visual-fixture.exe" --strict-focus`。静止验收要求期间没有鼠标位置、剪贴板、前台和焦点变化，且每次采样均可归属。去掉最后一个参数可在用户活动时做功能检查，此时仍报告采样缺口，不能用功能通过替代静止验收。

- 先核实任务和主窗口 PID、标题、控件及客户区图像。检查自绘点击变色，拖动需要按下、带左键经过中间区域、在目标区释放，最后检查目标颜色。
- 在标准 EDIT、LISTBOX 上分别向下再向上滚动。对照滚动位置、局部像素变化和回到顶部后的原始像素。系统滚轮行数设置会影响实际位移。
- 只有控件页、方向非法、越界、不支持的表面、额外参数、已消耗的截图均不得发送输入。顶部继续向上只返回边界。通过测试目录信号让 EDIT 自行滚动，独立确认首行改变后，旧截图必须在派发前被拒绝。
- 已有窗口模式的拒绝检查由 `check-borrowed.mjs <独立测试二进制> --controls-only` 覆盖。正常调用参数也必须被拒绝。完成后核对进程退出和空闲状态。

## VS Code 独立副本

1. 先由用户指定应用。用 `cargo test --features portable --bin quiet-web` 跑常规用例。具备 Chrome、Edge 独立测试条件时加 `-- --include-ignored --test-threads=1`。用 `cargo build --features portable --bin quiet-web` 编译实验入口。
2. 在本机独占的临时目录放入构建的 `quiet-web.exe` 和项目的 `FocusProbe.exe`。从已核对签名的本机 VS Code 1.142.0 仅复制 `Code.exe` 与程序目录 `6d62b1d5da` 至该目录下的 `code-copy`。核对 [editor.rs](editor.rs) 固定的主程序哈希，禁止目录链接、便携数据目录、用户配置和扩展。资源目录必须来自可信安装，主程序哈希不覆盖这些资源。副本不随产品分发。
3. 在本目录运行 `node check-editor.mjs "<临时目录>"`。无站名时只检查协议和参数拒绝，不启动应用。实际测试在用户同意后由原创建器建立专用临时窗口站，普通权限运行 `node check-editor.mjs "<临时目录>" "<本次站的32位十六进制编号>"`。脚本不弹 UAC，不自动连接任何现有进程。
4. [脚本](check-editor.mjs) 通过 stdio 调用独立的编辑器工具。输入仅限新临时文本中的一行，最长 40 字符。核对空白、输入、保存、重开和清理，同时检查焦点记录。旧视图、未知参数、变化的文档或无法确认的操作都应停止，禁止重发。结束后核对测试进程已退出、配置和文本已清理，并用 `station-probe.exe --closed <编号>` 确认释放。保留所需记录后清理测试目录。

## 新机器免开发工具检查

普通权限解压完整的 `QuietControl-FirstUse-win-x64-preview.4.zip` 到可信可写的本地短路径。先对照[验收记录](PORTABLE.md)中的检查包 SHA256，另核实内部产品 ZIP 的固定值。检查包不会注册到当前客户端、安装 WebView2、打开网页或申请 UAC。

| 从解压目录选择一个入口 | 如何验收 |
|---|---|
| 双击 Run-Check.cmd | 中文空格临时用户目录，两次运行根安装脚本。核对桌面和网页自检、缓存重复安装、文件逐项哈希、Skill 副本与清理。缺少运行时时允许只生成桌面配置 |
| 双击 Run-Desktop-Test.cmd | 执行前一项，在临时配置中仅为包内的 Rust 样例创建测试授权。核实应用、工作区和服务的父子关系。校验真实客户区、颜色、32 位进程标记、一次点击落盘回执和进程退出 |

每次成功写一份 `first-use-*.json`，保留对应系统和包哈希。桌面测试须同时得到 `privateSurface`、`clientPixelsVerified`、`singleReceiptVerified`、`profileRemoved` 为真。`focusMeasured` 固定为假。单机临时目录结果不覆盖其他账号、客户端发现、正式网页授权或无干扰。无新报告、解压不全或校验失败时停下检查，不要重发可能已送达的输入。生成检查包的开发机在本目录执行 `python package-first-use.py`，使用仓库 `bin/rust-lab` 下已准备的 Rust 工具链和已核实的原始产品 ZIP。

## 预览版 5 网页服务短测

仅在开发目录运行。先执行 `python package-portable.py`，该脚本保留已固定哈希的旧包，另生成预览版 5。解压后将 `$pkg` 设为新包目录，`$probe` 设为本次单独复制的 FocusProbe.exe。第一个命令只运行独立无头浏览器测试，第二个检查包启动和拒绝路径。末条需要本次已经同意一次 UAC，浏览器按参数顺序各执行一次内置离线表单。

~~~powershell
cargo test --locked --offline --features portable --bin quiet-web headless_form_transport -- --ignored --nocapture
node .\check-portable.mjs $pkg $probe
node .\check-portable.mjs $pkg $probe --production-approval 3 chrome,edge,webview2
~~~

空配置也要预建 `%USERPROFILE%\AppData\Local` 和 `%USERPROFILE%\AppData\Roaming`，分别用作 LOCALAPPDATA 和 APPDATA。缺少标准目录时，浏览器可能无法分辨默认配置和独立配置。遇到首次查询超时先核实目录布局，不关闭安全检查。

核对 web_start.engine、web_status.activeEngine、独立进程与回执。验证两次操作后旧视图均失效、两张 PNG 的回执像素变化以及结束后的进程和目录释放。前两项显式停止，最后一项在断开 MCP 后核实进程退出。未授权、缺少系统安装或浏览器策略禁用时单列未完成。测试不会改用已有浏览器。单独的无头测试只能证明管道和表单交互。

## 从固定的预览版 4 候选包复验

以下命令在仓库根目录运行。开发机需有 Node.js 22 或更新版本、Windows PowerShell 5.1、系统 tar 和 .NET Framework 4.x 编译器。它们用于本地测试。普通用户运行解压包无需这些开发工具。用 [PORTABLE.md](PORTABLE.md) 中的离线输入重建时，先人工核实构建产物和安装脚本中的离线哈希。打包程序不会自动信任新文件。

~~~powershell
node .\experiments\rust-pilot\check-release.mjs --full --cycles 80
$LASTEXITCODE
~~~

默认使用 bin 下的 QuietControl-Rust-win-x64-preview.4.zip，连续 40 轮。完整模式列出 18 项，独立的正式网页授权、Electron、指定客户端实测、成对性能和日常短测分别记录。省略 `--full` 只跑基础项目。脚本在 bin/rust-lab/accept-* 建立独立目录并打印位置，保存 results.json、哈希、分项日志和样例路径。它使用测试副本、空配置与临时项目，不注册已安装的 MCP，不更改真实客户端，不调用线上网站，不自动申请 UAC。

**时长与中断**。整包接受 12 到 1000 轮。短测探针按轮数与收尾时间选 300 到 3600 秒，在安全点重叠交接。新探针先启动并核对在场进程，旧探针再退出。每段独立确认启动次数，汇总时扣除跨段存活的同一进程。缺段、进程号复用无法核对、超时、丢失样本和探针异常都不能用下一段抵消。任务与探针同时失败时保留两个错误。

results.json 预先写入 expected 和每一项的 PENDING 状态。只接受 state 为 FINISHED、外部哈希匹配、结果与预期清单逐项一致且 verdict 为 PASS 的整份报告。中断时查看已完成项和同名日志，保留原目录，新一轮重新开始。单项执行完毕后遇到 FOCUS_UNAVAILABLE 只说明本轮缺少交互桌面采样，需分别查看功能断言和进程回收。

整包退出码 0 表示所选自动项目通过，1 表示断言、执行或环境准备失败，2 表示证据不完整或有桌面变化需复核。遇到单项失败时先看同名日志。签名、包校验或启动自检失败时应立即停止使用该副本。缺少样例、同名应用占用、焦点证据不全都不能算通过。正式无干扰验收保持会话解锁，串行运行界面测试。锁屏时等用户自行解锁后再测，脚本不得切换桌面或注入系统输入。

| 项目 | 方法和通过标准 |
|---|---|
| 包与安装 | 核对外部 SHA256、内部二进制哈希、版本和中文空格路径。Check、JSON、TOML 一致。模拟运行时查不到时只生成桌面服务。损坏渲染器副本必须被拒绝。模拟升级、回退中断、锁定文件、标记损坏、替换记录异常、目录联接和受损缓存，拒绝混装。 |
| 冷启动 | 空用户目录、仅系统 PATH，桌面未授权、无遗留窗口，网页处于空闲。拒绝非法目标和异常参数。 |
| 授权与恢复 | 测试项目内授权、拒绝、撤销、过期回复、根目录变化、相邻项目、同名进程。临时 CLI 模拟重复安装、禁用、冲突、部分成功后重试。不得覆盖用户修改。 |
| 进程与故障 | 核对服务、同一程序的工作区子进程和目标应用的 PID、路径、命令行与时间顺序。追加同项目程序应共用同一子进程。撤销后保持暂停。仅在核实身份后结束测试子进程，确认应用退出，结果不明时拒绝重发。显式停止后可再启动。客户端断开时所有后代都要退出。模拟提交已完成但回复延迟和双管道断开，落盘回执只有一次。原启动器退出后即使 exitCode 为 0 也保持暂停。 |
| 不干扰 | 测试树不获得前台或键盘焦点，核实每个任务进程的启动与退出。检查 focus.json 中缺失、未知和采样不可用次数。指针、剪贴板、前台和焦点变化需结合实际用户活动复核，静置试验要求变化为零。探针只采样状态和序号，不读取剪贴板内容，不记录用户输入。 |
| 资源 | 保持同一服务，每轮新建任务、列窗、检查旧标识失效、中文输入回读、检查 PNG、停止、验证退出。在第 4 轮预热后以该轮为基线，后续空闲峰值增长须同时不超过 4 个句柄、4 个线程、4 MiB 私有提交内存。额外检查曲线有无持续增长。 |
| 扩展兼容 | 按 [COMPATIBILITY.md](COMPATIBILITY.md) 和 [SWING.md](SWING.md) 准备 Notepad++、Qt、Tk、Swing 独立样例。WPF 以重复、被替换和唯一无 ID 按钮分别核对拒绝或单次回执。Notepad++ 验证两种绘制模式、文档标题、标签与文件不变。Qt 核对控件及自绘回执。Tk 和 AWT 只观察时必须拒绝未经支持的原始手势。读取、截图和计划输入分别核对。仅有控件页不能记为截图成功。 |
| 异常与图像 | 故意超时、缺样例、中断进程、截断 PNG、旧图和透明图均不能通过。缓慢绘制的窗口核对完整 PID 位图及当次重绘标记。 |

## 源码测试与定位

在已配置 Rust 工具链、独立 CARGO_TARGET_DIR 和离线缓存后执行。已有窗口测试只绑定测试脚本创建的私有窗口。两种测试都在独立进程中运行，默认版本还检查私有观看窗口。开发用对照脚本中的 C# 样例不参与发行。

~~~powershell
Set-Location .\experiments\rust-pilot
cargo test --release --locked --offline --features portable --bin quiet-rust --bin quiet-web
if ($LASTEXITCODE) { throw 'Rust tests failed' }
$rows = cargo test --release --locked --offline --features portable --bin quiet-rust --no-run --message-format=json
if ($LASTEXITCODE) { throw 'Test executable lookup failed' }
$test = $rows | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.target.name -eq 'quiet-rust' -and $_.profile.test -and $_.executable } | Select-Object -ExpandProperty executable -Last 1
if (!$test) { throw 'Missing test executable' }
node --test .\check-infrastructure.test.mjs
if ($LASTEXITCODE) { throw 'Test infrastructure' }
node .\check-borrowed.mjs $test --controls-only
if ($LASTEXITCODE) { throw 'Existing-window controls' }
node .\check-borrowed.mjs $test
if ($LASTEXITCODE) { throw 'Existing-window viewer' }
~~~

在本目录将 `$exe` 设为本次 accept-* 下解压的 quiet-rust.exe 绝对路径。按需运行分项对照，先保留基线再更改实现。空闲采样仅统计常驻服务。评估任务运行时开销需将服务与工作区子进程相加，目标应用单列。timings.json 保留请求耗时和传输字节数，idle-resources.json 保留逐次样本。

~~~powershell
foreach ($mode in 'launch','capture','inspect','workflow') {
    node .\check-soak.mjs $exe 24 $mode
    if ($LASTEXITCODE) { throw $mode }
}
node .\check-soak.mjs $exe 24 workflow 130
if ($LASTEXITCODE) { throw 'Idle recovery' }
~~~

## 分项验证

以下命令在 experiments/rust-pilot 执行。$exe 指向解压的本轮桌面程序，$previous 指向已核对的预览版 2 同名程序，两者均需位于 bin/rust-lab 的独立目录中。使用与本轮构建对应的 $test。每次运行分别保留输出目录，故障时先检查该目录和上次操作回执。

~~~powershell
node .\check-observer.mjs $exe
node .\check-guards.mjs $exe --frames 240
node .\check-readback.mjs $exe 80
node .\check-borrowed.mjs $test --controls-only --repeat 480
node .\compare-rust.mjs $previous $exe
~~~

- 观察器用例故意让探针超时，再验证两个交接点。慢绘回归在每帧核对完整进程标记和动态标记。Rust 编译器只用于搭建测试样例。
- 反复关联使用同一个私有样例，模拟该测试线程收到前台信号。每轮写入、核对、暂停并解除，后续轮拒绝上次的窗口、视图和控件令牌。detach.jsonl 和 resources.json 记录测试进程的句柄与私有提交。这个用例不能证明外部真实应用能绑定。
- 性能对照按旧、新交替，各三组 80 轮。固定输入、样例源码、完整读写结果与截图标记。每组对初读、回读、输入、截图、释放及过期请求分别统计。比较三组 P95 的中位数，核对 paired.json 的 pages 对照结论、targetsMet 与 focusComplete。输出不等价时不比较速度。初读和回读分别要求较同轮旧版下降至少 15%，同时不超过 175 和 129 毫秒。其余关键阶段增长不超过 10%。

`check-readback.mjs` 交替比较同一表单上的两条调用路径。第一条在写入时传入 readback=true，第二条写入后重新核对状态并显式请求完整控件。每次计时结束再做一次独立全读，逐项核对顺序、字段值和目标路径，另验证三次布局改变、旧视图拒绝、截图和保存。只复查已知控件时必须报告 scope=known 与 partial=true。它不能代替完整控件发现，结果也不计入不同版本的全读提速。

### A02 前台同时工作

开发机执行 `node .\check-concurrent.mjs $exe --rehearse`，先用两份独立文件验证脚本。REHEARSAL_ONLY 只证明测试链路运行。人工验收改用 `--manual`，需要测试人员在场，可由开发者转达脚本生成的文件路径和测试编号。操作员自行用独立编辑器打开终端列出的新建空文件 operator.txt，不打开日常文档。按两次提示用 UTF-8 分别保存第一行和新增的第二行测试编号，每次最多 120 秒，不能输入私人内容。后台只操作自己的私有表单。

核对 concurrent.json 中两次保存间都有回读与有效采样，前台文件只有人工编号，后台回执和截图均为当前轮次。核实 focus.json 各项中 owned、taskMatches、unknown 和进程漏跟踪均为零，逐一对照实际操作与其余变化。无法归因、锁屏或异常时记为未完成。脚本不自动打开编辑器、不截取前台、不记录按键。人工路径结束固定返回 OPERATOR_REVIEW_REQUIRED 和退出码 2，只有测试人员确认操作未被打断后才能在工作簿登记通过。

用户明确指定前台 Computer Use 时，可单独验证自动并发。运行 `node .\check-concurrent.mjs $exe --computer-use`。脚本生成空白 operator.txt 后等待最多 10 分钟，不自动打开编辑器。先用独立配置、无插件、无历史会话的专用编辑器副本，只打开该文件。检查进程、窗口、路径、单一标签页、空白内容和 UTF-8。确认后在本次测试目录创建空文件 operator.ready，再由 Computer Use 在该窗口依次输入两个测试编号。输入后检查当前行与窗口，再按 Ctrl+S，两次保存均须有完成信号。每阶段限时 120 秒。不能用脚本写两次文件替代编辑器操作，也不能接管用户正在使用的窗口。

自动并发记录为 COMPUTER_REVIEW_REQUIRED，退出码 2。核实两次保存、独立回执、有效采样、后台截图、任务归属和进程回收后，才能按自动并发范围登记。编辑器启动和关闭另记，本测试不评价真人输入感受。前台操作会改变其他测试的静置条件，交叠时段不能当成静置通过。

### 日常短时运行

同一登录会话按以下顺序执行两组短测，各 10 轮，间隔 6.5 秒。多小时耐久测试已取消，不纳入发版验收。关闭监控窗口，保持计算机正常运行，不能拼接多次测试。不得为执行测试代替用户解锁或变更系统锁屏策略。

~~~powershell
node .\check-endurance.mjs $exe workspace --smoke
node .\check-endurance.mjs $exe restart --smoke
~~~

workspace 保持主应用，每轮追加独立副本、读取控件并核对副本与控件进程退出。restart 每轮重开工作区，核实工作进程和应用释放，结束后再采集 13 次空闲读数。前者统计服务与工作进程合计，后者统计空闲服务。两组均核对启动、回读、截图、焦点、采样覆盖与资源峰值。缺少观测必须记未完成。定位专用的 --smoke-no-peer-read 不能替代 workspace 短测。

预览版 4 的短测使用 `evidenceVersion=3`，需要配套的桌面程序。项目窗口的 `inspect_window` 返回 `clientSize`，依次为客户区的像素宽和高。样例允许每个方向相对设计值 600 × 240 差一个像素。输入前和完整回读时的两份客户区尺寸必须完全相同，PNG 也须逐维一致，禁止用图片尺寸推算期望值。仍须验证 PNG 完整性、透明度与轮次标记。在每轮记录的 `geometry` 中保留三份尺寸。出现不一致时停止，不能自动重复写入。旧记录保持原有校验标准。

从版本 2 开始，每轮把已完成请求的编号、类型、耗时、传输字节数和结果写入 `requests.jsonl`，不写正文。正常结束时须与 `timings.json` 逐项匹配。运行中断后，即使最后的分钟记录已写入，也不能将 RUNNING 当成 FINISHED 或接着追加新的轮次。确认原实例退出、工具和测试文件未变后，再从新目录开始。

每个活动样本分别记录常驻服务、工作区进程和目标应用。复核器按同一次读数核算前两者的合计，并用进程号和启动时刻核对生命周期。核实启动程序时合并查询已确认的进程关系，仍逐层检查路径、创建时间、命令行和父进程。附加应用的启动、独立核验、列窗、控件读取和回收分开计时。只记录当前会话中是否存在系统登录界面进程，作为定位突变的线索。此标记不能代替桌面状态探针，不能用于排除超限点。

两条时间线结束后，将 `$workspaceDir` 和 `$restartDir` 设为对应输出目录。在原测试机执行只读复核，保留各目录中的 audit.exe 用于比对二进制哈希。

~~~powershell
node .\verify-endurance.mjs --smoke $exe $workspaceDir $restartDir
~~~

复核器不启动应用。它对照每轮请求顺序、逐轮字节数、服务启动时刻、探针分段、进程启动数和重启模式最后 13 次静置采样，重算资源峰值。两组不能倒序、重叠或共用一份结果。退出码 0 须同时检查所选模式，2 表示采样不完整或有趋势待核实，1 表示失败或证据不一致。复核器可检出缺项和矛盾，无法重新鉴定未保存的客户区像素，实际像素由执行程序逐帧校验。

复现反例时运行 `node .\check-endurance-logs.mjs $exe $shortWorkspaceDir $shortRestartDir`。两份短测须按顺序通过。脚本只在内存副本中改动记录。初版日志可验证 43 项，版本 2 增至 57 项，版本 3 的两份记录合计 65 项，增加尺寸缺失、输入期间改变、PNG 不匹配和降级标记四类反例。有同构建且时间顺序正确的缺采样重启短测时，可在末尾另传路径，确认该例仍判为 INCOMPLETE，无需特意锁屏。

两份短测都完成所有操作、至少一份判为 INCOMPLETE 且无 FAIL 时，可在两份路径后加 `--audit-incomplete` 单独排查日志校验。此模式保留原判定，反例全部检出时仍返回 2，遇到反例漏检、顺序错误或证据矛盾则返回 1。不可将诊断模式用于放行。

### 真实 CLI 与浏览器分层验证

先核实本机 CLI 文件及版本，再显式传入路径。脚本用新建临时目录、独立配置变量及临时工作目录。默认只做版本、MCP 注册与读回。可选的发现测试通过本地客户端协议核实技能清单和服务连接。所有模式都不登录账户、不向模型发请求。完毕后删除模拟用户目录，保留 client.json。PowerShell 下的执行示例适用于已核实的两个入口。

~~~powershell
node .\check-local-client.mjs Codex (Get-Command codex.ps1).Source --discover
node .\check-local-client.mjs Claude (Get-Command claude.exe).Source --discover
python .\test-web-dom.py --browser chromium --browser chrome --browser msedge
~~~

CLI 必须读取到预期的命令、参数及唯一条目，重复安装不能改变条目和 Skill 文件。Codex 使用本地 app-server 核对 Skill 的实际文件和启用状态，再列出 MCP 工具，分别调用空闲状态。Claude Code 通过命令清单及 mcp_status 核实发现和连接，等待 pending 状态结束。Claude Code 的任务调用与真实授权另验。网页脚本仅在开发机使用 Python、Playwright 和已安装的测试浏览器，未装的浏览器不自动下载。每个独立无头实例只使用临时配置与离线拦截页面。验证发行版共用的页面脚本、分页、旧视图与替换、遮挡、敏感字段、异步回滚、跨来源链接与提交、截图和清理。这个结果不能代替真实 WebView2 入口，也不代表可以控制用户的浏览器。

Codex 的独立表单闭环用 `node .\check-local-client.mjs Codex (Get-Command codex.ps1).Source --fixture`。它先验证两份 Skill 与两个服务的实际发现和空闲状态，再仅在临时配置里为本次编译的样例建立测试授权。沿客户端、服务、工作区、应用逐级核对进程归属，输入、完整回读、验证截图中的本轮标记，切换布局并保存一次。核对文件内容和退出后删除临时用户目录。未授权真实应用或操作现有用户配置。只在测试隔离完成且焦点观测完整时记录 FINISHED。缺失采样返回 INCOMPLETE 与退出码 2。

### Electron 诊断

普通桌面路径继续按下方只读流程验证。需要测试独立窗口站中的中文输入、点击和截图时，使用[独立交互脚本](station-capture/README.md#electron-与-chromium-离线交互)。两者使用不同的隔离条件和程序入口，分别记录。

在 `bin/rust-lab/electron-tools` 放入已核实的 Electron 38.8.6 Windows x64 原始 ZIP，文件名为 `electron-v38.8.6-win32-x64.zip`。执行 `node .\check-electron.mjs $exe`，只运行临时副本的内置页面。脚本固定校验 ZIP，要求渲染进程可归属、两次重绘可核实、只读时无输入事件。启动失败时记录退出码和首个未达到的检查点，禁止放宽作业限制或关闭 Chromium 沙箱。现有限制见[兼容性记录](COMPATIBILITY.md)。

## 发版前独立验收

1. 分别准备 Windows 10、11 x64 干净快照和真实新账户，不预装开发工具、Playwright、项目文件或授权。先用解压包 Setup.cmd 检查空目录启动，再验证重启、离线复用、升级、失败恢复、配置保护与卸载。用真实客户端确认两套 Skill 可被发现、MCP 工具列表和空闲状态正确。仅生成配置不代表客户端已加载。
2. 在缺少 WebView2 的真实环境分别测试跳过和用户确认安装。跳过后应保留桌面功能，安装后重新自检须能生成网页配置。没有授权时不执行安装或注册。
3. 网页实机用本次包、独立探针目录、内置离线页，在取得当轮一次授权后执行 `node check-portable.mjs <解压目录> <独立探针路径> --production-approval 10`。核验每轮 DOM、中文输入、按钮回读、旧视图失效、PNG 像素、进程和配置清理。最后断开并用 station-probe 核实临时窗口站消失。不要使用用户的浏览器配置或代替用户通过 UAC。
   C12 需要另一次单独同意显示 UAC 并由本人点“否”。仅在该授权仍有效时执行 `node check-portable.mjs <解压目录> <新探针路径> --production-denial`。只请求一次，检查 approvalFailed、无浏览器和工作站、停止后仍保留失败状态，再验证独立桌面服务可用。通过注入回调的 Rust 单测另验重复调用是否再次请求。不能在实机上故意再次发起启动来代替单测。
4. 真实业务应用按版本记录启动、隔离、控件、读写回执、截图、退出。优先独立文档和只含测试数据的副本。Office、WPS、Electron、Chrome 等分别验收，不从 Qt、WinForms 或 WebView2 样例推断。遇到转发现有实例、占用、无法隔离、权限不符或非预期弹窗须停下。排除国内聊天软件和网页版。
5. 发布前按[整体方案](OPTIMIZATION-PLAN.md)复核单工作区和反复开关各 10 轮的短测。按需另测私有观看和已有窗口。用相同系统及工作负载核对失败率、P95 和资源曲线。开发机锁屏期间只能诊断功能和资源，解锁后要用同一构建重验无干扰。

有任何未归因干扰、越权、误操作、已确认的泄漏或关键实机场景未验证时，不宣称全部通过。完整交付记录应给出构建哈希、测试环境、通过和未通过的原因及复现命令。
