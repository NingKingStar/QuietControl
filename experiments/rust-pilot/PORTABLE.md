# Rust 便携预览版验收

用户说明见 portable/README.md。分发文件位于 bin/QuietControl-Rust-win-x64-preview.zip。

## 本地构建

使用已准备好的 bin/rust-lab 工具链、LLVM、两个锁文件对应的离线 Cargo 缓存和 Python 3.11+。在 bin/rust-lab/dist-build 放入下列构建输入，package-portable.py 会校验其 SHA256。

- [wv.nupkg](https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg)
- [MicrosoftEdgeWebview2Setup.exe](https://go.microsoft.com/fwlink/p/?LinkId=2124703) 是浮动链接，微软更新后需重新核验签名和哈希。
- [webview2-rs.LICENSE](https://raw.githubusercontent.com/wravery/webview2-rs/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE)

在本目录运行 python package-portable.py。压缩包内没有开发环境、测试站、用户授权或浏览器配置。Setup.ps1 -Client Check 做本地自检。包内哈希用于检测损坏，不能证明发布者身份。

## 2026-12-28 本机验收

Windows 11 x64，WebView2 159.0.4402.78。发布包补充了两套 Skill 和说明，执行文件与验收包逐字节一致。ZIP SHA256 为 98FE60D0F72EFDF5B7F410B0BF8BD4B7C1575C5123DEB490BAC20DC2154F75A2。

- 从含空格与中文的目录解压，Check、Json、Toml 成功。在副本中模拟运行时注册表项缺失，仅输出桌面配置。修改副本渲染器后校验阻止启动。
- node check-portable.mjs <解压目录> <独立测试目录下的FocusProbe.exe> 默认只检查冷启动。显式追加 --production-approval 会请求一次 UAC，需用户当次授权。正式入口未传站名，独立环境变量与空配置下跑了两轮 demo。校验中文输入、点击回读、过期视图拒绝、PNG 像素、主动停止和断开清理。枚举到一个新站，退出后 station-probe --closed 确认站已消失。
- 本轮正常采样 189 次，另有 56 次不可用。可观测范围内测试进程没有获得前台或焦点，剪贴板变化为零。期间有鼠标位置变化，无法据此判定来源。
- check-qt.mjs、check-canvas.mjs 使用包内桌面程序通过。Qt 表单与自绘控件按回执验证，Tk 画布可截图并拒绝不安全操作。两轮均未观察到前台、焦点或剪贴板变化。
- 尚未实测 Windows 10、另一实际账户、无运行时机器的安装过程、真实业务网站或任意第三方应用。
