# 换一台电脑继续开发 QuietControl

当前默认交付 Rust 便携版，先按[候选包测试方案](TEST-PLAN.md)验收。以下直连试验使用单独的构建目录和临时授权，不安装服务，不更改客户端配置。C# 仅用于旧版对照和测试样例。Rust 可选观看窗口在控制器连接存续时展示隔离应用与合成背景。断开连接会清理会话。

## 先核对上次记录

在新目录拉取。已有干净副本时，在仓库根目录执行 `git pull --ff-only`，跳过克隆。

```powershell
git clone --branch main --single-branch https://github.com/NingKingStar/QuietControl.git
Set-Location .\QuietControl
git rev-parse HEAD
node .\experiments\rust-pilot\verify-records.mjs
```

只看记录用 Node.js 即可，无需 Windows 桌面或 Rust。预期出现 `PASS archive`，包含 53 份数据文件、60 次任务、68 份主对照焦点报告、19,468 次采样。脚本解析归档并检查汇总一致性，不会在本机重跑操作。详见[记录索引](records/2026-12-27/README.md)。

## 在 Windows 上快速复测

使用已登录、未锁屏且启用 DWM 的 x64 Windows 桌面，在仓库根目录用 64 位 Windows PowerShell 5.1 执行。需要 .NET Framework 4.x 的 C# 编译器、WPF、Node.js 和带链接器的 Rust 工具链。记录机使用 Node.js 24.14.0、Rust 1.101.0 和 `x86_64-pc-windows-gnu`。本机工具链缓存没有随仓库发布。首次获取 Cargo 依赖通常需要联网。

```powershell
$pilot = '.\experiments\rust-pilot'
node --version
rustc -vV
cargo --version
Test-Path "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
cargo fetch --locked --manifest-path "$pilot\Cargo.toml"
if ($LASTEXITCODE) { throw 'Cargo fetch failed' }
powershell.exe -NoProfile -NonInteractive -File "$pilot\Run-Dual.ps1" -Toolchain Path -Smoke
if ($LASTEXITCODE) { throw 'Smoke failed' }
```

确认 `Test-Path` 返回 True。脚本创建全新 `bin\rust-lab\run-*`，输出 `Stage:` 指向本次构建。它会运行观察器自检、Rust 单测、多应用同屏、最小化后继续操作和项目授权回归。最后应看到 `PASS` 和该目录中的 `smoke.json`。单测中标记为忽略的已有窗口场景由下方 `Check-Project.ps1` 单独运行。

## 完整对照与观看测试

在同一 PowerShell 中依次执行。为避免混入其他任务的结果，同一副本中一次只运行一组测试。脚本检查新产生的目录，不会直接挑选最新的一份旧报告。

```powershell
$pilot = '.\experiments\rust-pilot'
$lab = '.\bin\rust-lab'
$before = @(Get-ChildItem -LiteralPath $lab -Directory -Filter 'run-*' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
powershell.exe -NoProfile -NonInteractive -File "$pilot\Run-Dual.ps1" -Toolchain Path -MeasureLoad -WorkflowRounds 3
if ($LASTEXITCODE) { throw 'Comparison failed' }
$newRuns = @(Get-ChildItem -LiteralPath $lab -Directory -Filter 'run-*' | Where-Object { $_.FullName -notin $before })
if ($newRuns.Count -ne 1) { throw 'Check the Stage path in the build output' }
$stage = $newRuns[0].FullName
Get-Content -LiteralPath "$stage\comparison.json" -Raw | ConvertFrom-Json | Select-Object -ExpandProperty workflowOutcomes
powershell.exe -NoProfile -NonInteractive -File "$pilot\Check-Project.ps1" -Stage $stage -Toolchain Path -MeasureView -TimeoutTest
if ($LASTEXITCODE) { throw 'Project checks failed' }
node "$pilot\check-workspace.mjs" "$stage\quiet-rust.exe" --long-idle
if ($LASTEXITCODE) { throw 'Idle viewer failed' }
```

第一步比较同一批目标程序上的 C# 与 Rust，记录业务结果、失败原因和 CPU。第二步检查已有窗口保护、虚拟按钮、观看开销和授权超时。最后一步保持约两分钟无控制请求，检查画面是否仍随应用更新。耗时包含真实等待。源码或编译环境改变后要重新生成 Stage。

| 检查项 | 到哪里看 | 如何判断 |
|---|---|---|
| 业务 | `$stage\comparison.json`、`flows-*\workflows.json` | 每种控制器应有 30 条结果，逐项核对失败、字号取整与文件配对 |
| 焦点 | 主报告的 `focus`、各轮 `focus.json` | 先核对进程覆盖和钩子，检查归属、前台与焦点命中。鼠标和剪贴板计数是全局值，用户活动也会改变它们 |
| 直播 | `bin\rust-lab\workspace-*\viewer-*.jsonl`、`timings.json` | 观察双窗口、最小化、恢复、空闲画面变化及程序退出后的图层清理 |
| 开销 | `bin\rust-lab\watchbench-*\summary.json`、`load-*.csv`、`watch-load-*.csv` | 分开比较编译、操作和空闲。传输字节无法直接换算成模型 token |

补测 C# 源码可在根目录运行 `node .\test-focus.mjs 3 --twins-only` 或 `node .\test-focus.mjs 3 --extended`。单测对话框可单独运行 `Run-Dual.ps1 -Toolchain Path -DialogTests`。如已获得本机当前项目授权，才可在完整对照命令上额外加 `-ExistingGrant` 只读复查。跨设备时不复制授权文件。

## 接下来排查什么

1. 先确认当前宿主发现的工具与本次构建一致。脚本通过后，仍需在真实对话验证项目首次同意、重连免重复授权、操作结果和用户前台。不要用已安装版本的表现代替新构建。
2. 继续排查 [WebView2 与实际应用的限制](DUAL.md)。默认隔离条件下离线样例曾无法渲染。临时窗口站的成功依赖应用配合取图，未证明任意 WebView2 窗口都能显示。上述命令不会请求提权，也不会重建该临时环境。
3. 留下本机提交号、工具版本、构建摘要、运行命令和失败明细。原始输出保留在本地 `bin\rust-lab`。分享前去除绝对路径、授权、文档内容和截图。不要覆盖已归档的基线。
