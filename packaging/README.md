# QuietControl 后台界面验证

在授权面板点击「观看直播」，也可以随时在本目录运行 `.\QuietDesktop.exe --viewer`。直播由 Windows 直接显示目标窗口，画面可能包含敏感信息。无需为观看截图，不保存录像。最小化或关闭窗口会停止观看，AI 继续工作。

适用于 Windows 10/11 x64 和 .NET Framework 4.8。包含本地 `quiet-desktop` 服务和同名技能。已单独添加该服务的用户只需使用技能，避免打开两个实例。

安装后在已启用工具的新对话中说“检查刚编译的 Windows 应用，验证保存按钮并截图”。AI 默认隔离启动一个测试进程。只有你明确指定已打开的后台窗口时，才会关联该窗口并操作控件。两种操作共用一个服务。

同一 Windows 账户对同一个项目只需在对话里同意一次，同时允许隔离启动和操作你指定的已有窗口。无需选目录。支持表单的客户端直接确认，其他客户端由能执行本机设置的助手询问。重开对话、切换客户端、重新编译或换用项目子目录里的程序都复用授权。可要求 AI 撤销项目授权。旧版仅允许启动的授权保留原范围。

服务以当前用户身份运行。窗口内容和隔离实例截图可能传给使用的模型。程序仍能写入真实文件、使用网络。停止会结束隔离进程，对已有窗口只解除关联。只使用可信程序和测试资料。不要输入凭据。

One local Windows MCP server handles both isolated launches and control of existing background windows you explicitly identify. Approve the detected project once in chat. The same Windows account reuses this approval across clients, subfolders and future builds. Programs may access real files and the network. Window contents and isolated screenshots may reach your model provider. Stopping ends the isolated process and discards unsaved changes. Existing windows are only detached.
