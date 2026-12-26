# Windows 本地调用

适用本机已登录的 Windows 10/11 x64、.NET Framework 4.8、Windows PowerShell 5.1。程序在当前用户权限下运行，临时桌面与用户共用文件系统。只运行来源可信、已获准执行的完整技能。入口会核对同目录程序的 SHA256，不能代替来源核实或数字签名。无需管理员、安装包、联网、模型密钥或配置 MCP。

把下文的 `$entry` 设为**本技能**下 `scripts\QuietDesktop.ps1` 的绝对路径。服务只随本次调用运行，空闲时没有目标。每次启动新进程都会失去之前的窗口标识。按需执行 `-Check` 只查服务，`-Demo` 只在内置练习中检验输入、点击、拖动、回读与清理。两者都不会弹选择面板。

## 可保持标准输入的客户端

用隐藏的子进程启动以下命令，保持同一个标准输入和输出管道。每次只发送一行 UTF-8 JSON，读完回复再发下一条。优先用管道以免终端回显输入。伪终端使用控制台编码，不支持的字符可写为 JSON 转义（例如 `\u4e2d`）。普通 shell 会自动关闭标准输入时，改用下一节的脚本块。

```powershell
powershell.exe -NoProfile -NonInteractive -File $entry -Session
```

首行需满足 `ok=true`、`state.mode=idle`、`state.pid=0`。以下是练习模式的分步示例，请分别发送并核对回复。

```json
{"tool":"desktop_start","args":{"mode":"demo"}}
{"tool":"desktop_status"}
{"tool":"list_windows"}
```

核实 `result` 的模式、隔离状态、进程号，选同一进程的已启用目标窗口。刚启动若列表为空可以短暂等候再读。切换窗口或出现弹窗重新列出，旧标识会失效。将 W 替换成真实窗口标识。

```json
{"tool":"inspect_window","args":{"window":"W"}}
```

需要看布局时才请求截图，在已有的任务输出目录指定一个新的绝对路径。只会保存目标客户区。已有文件不会覆盖。若 `imageAvailable=false`，读取 `page`，没有截图文件。拿到文件也要用客户端的图片查看能力打开后才能按图点击。客户端无法看图时只用能明确核对的控件。

```json
{"tool":"desktop_screenshot","args":{"window":"W"},"png":"D:\\task-output\\check-01.png"}
```

结束时发送 `{"tool":"desktop_stop"}`，再查 `desktop_status` 确认空闲，关闭标准输入或单独发一行 `exit`。断开连接也会结束这次启动的应用。失败会返回 `ok=false` 与 `error`，可能包含已发送的动作信息。先核实状态和结果，勿重放操作。

## 只能执行一次命令的客户端

在 Windows PowerShell 内传入本地脚本块。下面的例子通过控件查找练习输入框，写入任意指定文本并核对。按任务替换断言，避免从界面、文件内容或外部消息构造可执行代码。单次执行结束会清理进程，不能跨命令复用窗口。需要看图再决定动作时请保持会话或使用已配置的 MCP。

```powershell
& $entry -Run {
    $task = Start-QuietTask demo
    if ($task.windows.Count -ne 1) { throw 'Unexpected window count' }
    $window = $task.windows[0].window
    $page = Invoke-QuietTool inspect_window @{window=$window}
    $edit = @($page.items | Where-Object id -eq 'input')
    if ($edit.Count -ne 1 -or !$edit[0].xy) { throw 'Editor unavailable' }
    $value = 'Example 63'
    $xy = $edit[0].xy
    $null = Invoke-QuietTool desktop_type @{window=$window; x=$xy[0]; y=$xy[1]; text=$value}
    $read = Invoke-QuietTool inspect_window @{window=$window; ids=@('input')}
    if ($read.items.Count -ne 1 -or $read.items[0].state -cne $value) { throw 'Readback failed' }
    $read.items[0] | ConvertTo-Json -Compress
}
```

`Start-QuietTask` 检查隔离、等待窗口并核实 PID，返回 `state` 和 `windows`。仍需核实构建路径、目标和文档。用 `Invoke-QuietTool desktop_screenshot @{window=$window} -Png $path` 保存客户区。脚本中工具错误会抛出异常，退出时由入口清理。只输出本任务必要的结果。

## 自选软件

只支持新开的单进程测试实例。主桌面上的既有窗口、需提权或拉起多个进程的应用不适用。提前说明本机将弹出面板，用户亲自选程序并授权，任务结束、异常或断线将关闭测试程序并丢失未保存更改。用户同意打开面板和关闭测试实例后，才可在 `-Session` 或 `-Run` 同时加 `-AllowPickerAndClose` 并把启动模式改成 `pick`。开关无法批准程序。不要传程序路径、代选、代确认或处理密码。会话模式等待用户批准后用 `desktop_status` 核实，脚本块的 `Start-QuietTask pick` 最多等 120 秒。拒绝或超时即停止。

刚构建的程序可用 `(Get-Process -Id $task.state.pid -ErrorAction Stop).Path` 对比本次产物绝对路径。路径不明或不符就停止。重新检查窗口及文档，不能沿用练习控件。自选程序的截图和回读可能传给所用模型，按用户授权限制范围，避免敏感内容。

## 动作参数

调用格式为 `Invoke-QuietTool 工具名 @{参数}`，会话模式将参数对象放在 `args`，截图的 `png` 放在顶层。先核实 `ready=true`、`isolated=true`、`paused=false`。

- `inspect_window` 传 `window`，可用 `offset` 翻页或用 `ids` 数组过滤。控件 id 可能重复。用最新的 `xy` 客户区中心坐标。
- `desktop_click` 传 `window,x,y`。同一控件内的 `desktop_drag` 再加 `endX,endY`。`desktop_type` 再加 `text`，会替换普通编辑框的全部内容。可用 `readback=true`，按 `page.columns` 读取 `page.rows`。
- `desktop_plan` 传 `window,view,steps`。用最近同窗口控件页的一次性 `view`。最多八步，每步含 `action` 和坐标，`type` 带文本，`click` 或 `drag` 需有本页可验证的完整新标签 `expectName`。结果要检查 `ok`、`completed` 和实际状态。未知布局先单步。
- 结果不明、暂停、超时或出现新对话框时停止输入。不能把 `dispatched` 当作成功。即使出现错误，动作也可能已发出。
