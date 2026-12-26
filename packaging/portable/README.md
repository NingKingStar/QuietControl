# QuietControl 通用包

适用于 Windows 10/11 x64、本地运行的 MCP stdio 客户端和 .NET Framework 4.8。只使用可信来源的安装包。解压整个目录到固定位置，注册后不要移动。手动配置只需 `QuietDesktop.exe`，新版已内置所需的 UI 自动化接口。

## 快速接入

双击 `Setup.cmd`。助手会启动并关闭一个新的本地服务，检查版本、工具列表和空闲状态。自检不访问其他客户端的配置，不启动测试应用。客户端的连接状态和授权需在接入后另行确认。

要看操作过程，请在任务开始前选 8。也可以在程序目录运行 `.\QuietDesktop.exe --viewer`。查看器按步骤显示目标窗口画面，最多保留 16 张画面和 160 条动作。画面可能包含敏感内容。回放不会重做操作，关闭最后一个查看器后释放画面。

| 客户端 | 选择与操作 |
| --- | --- |
| Codex CLI | 选 1，确认后用已安装的命令行注册到当前用户。已有同名配置会停止，保留原设置。 |
| Claude Code | 选 2，确认后用已安装的命令行注册到用户范围。同名用户条目由客户端拒绝。 |
| VS Code | 选 3。运行 `MCP: Open User Configuration`，合并显示的 `servers` 条目。 |
| Cursor | 选 4。把 `mcpServers` 条目合并到项目的 `.cursor/mcp.json` 或用户 MCP 设置。 |
| 其他支持 JSON 的客户端 | 选 5，按客户端要求合并 `mcpServers`。 |
| Codex 手动配置 | 选 6，将表项加入 `config.toml`，若已有同名表则仅更新路径和参数。 |
| [OpenCode v2](https://opencode.ai/docs/mcp-servers/) | 选 7，将本地服务加入 `opencode.jsonc` 的 `mcp.servers`，保留其他服务。 |

不要用示例覆盖原文件。若客户端使用表单，服务名称填 `quiet-desktop`，传输选 `stdio`，程序选解压后的 `QuietDesktop.exe` 绝对路径，参数依次为 `--mcp-desktop`、`--interactive`。本版直接省略全部参数也会后台待命。只传第一个参数会进入固定练习模式。

## 检查连接

重启服务，在启用工具的新对话里说“检查后台桌面是否空闲，不要启动程序”。新服务应返回 `mode=idle`、`pid=0`。若连接的是已有实例，请保留现场。还可要求“在内置练习窗口输入示例文字，核实结果后结束练习”。仅能手动调用时，可选安装 `skills/quiet-desktop` 或用 `Set-QuietDesktopRules.ps1 -Project '项目目录'` 写入项目规则。加 `-Remove` 撤销规则。

自选程序须由用户在本机面板选择并确认。当前仅支持单进程，不能搬移现有窗口。隔离应用仍可以修改真实文件或联网，窗口内容与截图可能进入模型。只用测试资料，不输入密码或支付信息。停止会结束相应程序，未保存的更改会丢失。

## 更新和移除

先保存测试数据，关闭由自己启动的测试，断开客户端。原路径升级可在备份后替换程序，再运行自检。需要换路径时请更新已有服务。移除用 `codex mcp remove quiet-desktop`、`claude mcp remove --scope user quiet-desktop` 或仅删除手动添加的配置条目。确认其他客户端不再引用后再删除解压目录。
