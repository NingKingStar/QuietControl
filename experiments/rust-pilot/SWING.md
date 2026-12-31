# Java Swing 隔离测试

此测试仅供开发者使用。便携版用户无需安装 JDK。测试在专用目录内编译离线 Swing 样例，不改动其他程序。两种窗口都要求非输入桌面、QuietControl 桌面名和完整的作业 UI 限制值 223。

## 复测

从 [Adoptium 官方发布](https://github.com/adoptium/temurin25-binaries/releases/tag/jdk-25.0.5.1%2B2) 下载 Windows x64 的 `OpenJDK25U-jdk_x64_windows_hotspot_25.0.5.1_2.zip`。测试所用 ZIP 的 SHA256 为 `849D380AB0A64D9098E7D3A2DE28BEB73841C3B255C8284F019CCD8748C5EB5B`。核对后解压到仓库的 `bin/rust-lab/swing-tools/`，也可将已验证的 JDK 根目录作为第二个参数。需使用完整 JDK，包含 javac、jar 和 jpackage。

从仓库根目录运行以下命令，将第一个参数指向已包含 AWT 保护的 Rust 构建，文件必须在 `bin/rust-lab` 下。

```powershell
node .\experiments\rust-pilot\check-swing.mjs .\bin\rust-lab\stable-build\release\quiet-rust.exe
```

[OpenJDK 的 Windows 启动器](https://github.com/openjdk/jdk25u/blob/master/src/jdk.jpackage/windows/native/applauncher/WinLauncher.cpp) 默认可能再次启动自身并建立嵌套作业。测试只在本轮生成的样例启动器配置中指定 `win.norestart=true`，保证窗口属于测试脚本核验的原始进程。默认二次启动的应用不在本次验收范围内。

## 结果判定

在预览版 1 上，JFrame 样例可列窗和取图。Windows UI 自动化仅暴露了标题栏相关项目。按截图定位到左侧按钮后，原始点击返回了分发成功，但样例的 JFrame 收到的位置超出了内容区，JButton 没有写入回执，按钮颜色也没有变化。这有误点风险。

回归要求主窗口和对话框在没有可用控件时给出 `observeOnly`。每次尝试手势前核对进程路径、PID、窗口、就绪和隔离状态，以及当前 PNG 里的左侧按钮、背景间隔和右侧按钮颜色。点击和拖动必须在发送前明确拒绝，样例中的窗口、面板和按钮不能记录按压、释放、点击或拖动事件，按钮也不能产生活动回执。两项拒绝后再次检查像素并停止任务。

2026-12-29 在 Windows 11 x64 上验证了 SHA256 为 `8F2F5409F80F98C771131323EDD61ADB022817E37C905005830CAC61EFF76209` 的候选桌面服务。测试早期出现过读取未写完的样例就绪文件，改为原子发布后连续三轮通过。共六个窗口、十八次客户区截图、十二次发送前拒绝。三轮共 656 次有效采样，没有不可用采样，未观察到前台、焦点、指针位置或剪贴板序号变化。

这只验证安全观察和拒绝行为。尚未验证 Java Access Bridge、JavaFX、具备 UI 自动化操作的第三方 Java 程序或任意 Swing 窗口的点击能力。
