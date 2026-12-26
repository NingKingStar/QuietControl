# QuietControl 后台界面验证

在授权面板点击「观看直播」，也可以随时在本目录运行 `.\QuietDesktop.exe --viewer`。直播由 Windows 直接显示目标窗口，画面可能包含敏感信息。无需为观看截图，不保存录像。最小化或关闭窗口会停止观看，AI 继续工作。

适用于 Windows 10/11 x64 和 .NET Framework 4.8。包含本地 `quiet-desktop` 服务和同名技能。已单独添加该服务的用户只需使用技能，避免打开两个实例。

安装后在已启用工具的新对话中说“检查刚编译的 Windows 应用，验证保存按钮并截图”。AI 可自行选择后台工具。测试自选软件时，AI 会先征得同意，再打开选择面板。请核对程序路径并亲自授权。只支持一个测试进程，不能搬移你已打开的窗口。

服务以当前用户身份运行。窗口内容和截图可能传给使用的模型。测试程序仍能写入真实文件、使用网络，停止测试会结束该进程。只使用可信程序和测试资料。不要输入凭据。

The plugin pairs a local Windows MCP server with a skill for background UI testing. Approve the target application yourself. The test process runs as you and may access real files and the network. Window contents and screenshots may reach your model provider. Stopping it discards unsaved changes.
