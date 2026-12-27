# Windows 本地调用

适用本机已登录的 Windows 10/11 x64、.NET Framework 4.8、Windows PowerShell 5.1。程序在当前用户权限下运行，临时桌面与用户共用文件系统。只运行来源可信、已获准执行的完整技能。入口会核对同目录程序的 SHA256，不能代替来源核实或数字签名。无需管理员、安装包、联网、模型密钥或配置 MCP。

把下文的 `$entry` 设为**本技能**下 `scripts\QuietDesktop.ps1` 的绝对路径。服务只随本次调用运行，空闲时没有目标。每次启动新进程都会失去之前的窗口标识。按需执行 `-Check` 只查服务，`-Demo` 只在内置练习中检验输入、点击、拖动、回读与清理。两者都不会弹选择面板。

## 一次授权与撤销

先查 `desktop_status`。独立技能从 `-Session` 首行或 `-Check` 的 `state` 获取空闲状态。同一 Windows 用户下的服务共用项目授权。两种模式共用 `desktop_start`，不能自动切换。

- 默认用 `mode="app"` 新开隔离实例。核实 `autoLaunch.enabled=true`。`scope=folder` 时检查 `autoLaunch.folder` 和可选的 `autoLaunch.projects` 数组。程序在任一目录及子目录内就可启动。`scope=local` 仅兼容旧授权。**已匹配直接启动，忽略 `projectConsent`。**
- 仅用户明确指定已打开的项目窗口且目标在后台时，才用 `mode="existing"`。只按顶层 `existingProjects` 数组核实该项目的已有窗口权限。旧版 v1/v2 只允许启动，不增加已有窗口权限。不能从 `autoLaunch` 推断已获准关联。

已匹配当前模式的权限就直接执行，同一项目内换程序、重新编译、重开对话或切换客户端都不重复授权。仅在未匹配时走下列流程。首次按 `consent` 处理，已有授权（`consent=granted`）时对新项目或旧授权缺少的已有窗口权限按 `projectConsent` 处理。保留已有项目，不能擅自扩大授权或复制程序到已授权目录。

确实需要操作程序时，从当前任务的工作目录、版本库或项目文件核实项目根目录和程序的完整路径。确认程序在项目内。不要默认授权 `bin` 输出目录或更宽的父目录。无法确认时停止。安装、自检或练习不发起授权。

- `consent=form` 或 `projectConsent=form` 时直接调用对应模式的 `desktop_start`。服务从目标向上查找 `.git`、项目文件或工作目录，识别项目根目录。MCP 客户端在对话中询问一次。遇到 `pending` 等待用户决定，同意后原请求继续，不预先询问、代答或重复调用。
- `consent=chat` 或 `projectConsent=chat` 时在对话里用一张原生选项卡询问一次，不支持时用文字。展示实际目标和完整项目路径，只提供「同意」「暂不允许」。不要让用户选择授权范围。
- `consent=blocked`、`projectConsent=blocked`、用户拒绝或取消后，停止启动，不再主动提示，不自动打开 `pick`。超时或结果不明时先核实状态。旧版缺少对应字段时沿用已有匹配授权，不主动申请新授权。

> 本次目标为 `D:\项目\示例\bin\Example.exe`。是否允许今后在项目根目录 `D:\项目\示例` 及子目录内隔离启动程序，并在你明确指定已有窗口时操作其后台控件？程序能访问真实文件和网络，授权也包含以后新增或替换的程序。
>
> - 同意
> - 暂不允许

在 `chat` 中，只有用户点选或明确回复同意后，AI 才使用已核实的本机入口执行项目授权命令，不要求用户输入命令。将项目根目录的完整路径作为单独的参数传入。不能执行本机命令或无法核实来源时停止并说明，不能绕过客户端权限。

| 操作 | Windows PowerShell 命令 |
| --- | --- |
| 添加本项目并保留已有项目 | `& $entry -AllowProject 'D:\项目\示例'` |
| 用户明确要求撤销全部授权 | `& $entry -RevokeTrust` |
| 查看状态 | `& $entry -Check` |
| 在当前 PowerShell 进程内取得状态对象 | `$state = & $entry -Run { $hello.state }` |

一次 `-AllowProject` 同时授权隔离启动和明确指定的已有窗口控件操作。命令输出一行启动策略 JSON。保持原 `-Session`，用独立命令完成设置，再从会话回读 `desktop_status`。使用 `-Run` 时从新调用的 `$hello.state` 核实。检查原授权仍在、本项目满足启动策略且已加入 `existingProjects`，按原模式继续。`-TrustFolder` 会替换原授权且只授权启动，仅供用户明确要求替换时手动使用。撤销不会自动关闭已有程序。

## 在已授权范围内自主启动

根据任务和实际构建输出定位目标，核对路径、文件来源和应用身份。目录授权按目录边界匹配，避免同名前缀的兄弟目录。仅传本机固定磁盘上的完整 .exe 路径，不接受相对路径、网络共享、目录联接、快捷方式、命令行参数或工作目录。`app` 和 `existing` 无需 `-AllowPickerAndClose`，不要自动弹出选择面板。发送、覆盖和删除等操作仍需核对用户授权。

`app` 只适用于可独立打开的单进程窗口，不能接管用户已打开的应用。临时任务结束或断开时本次启动的程序会被关闭，未保存内容会丢失。仅使用适合此生命周期的目标。

## 关联用户明确指定的已有窗口

先核对目标在后台、程序完整路径及其正整数 PID。不得只凭标题或同名进程判断。不能关联用户正在使用的前台窗口。以下例子中的 PID 和路径都要按实测值替换。

```json
{"tool":"desktop_start","args":{"mode":"existing","path":"D:\\项目\\示例\\bin\\Example.exe","pid":1234}}
```

在 `-Run` 脚本块中可用 `$task = Start-QuietTask existing -Path 'D:\项目\示例\bin\Example.exe' -ProcessId 1234`。两种调用都需确认 `mode=existing`、`ready=true`、`isolated=false`、`paused=false`，且 `pid` 和 `path` 一致。`list_windows` 只应列出该进程的窗口。选定目标后用 `inspect_window` 核对文档，读取 `view` 和 `items` 内的 `id`、`name`、`token`、`action`。禁止截图、坐标输入和前台操作。

只通过 `desktop_plan` 使用最新控件页的令牌，最多 8 步。将示例标识换成真实值。点击的 `expectName` 必须是预期新出现的完整控件名。

```json
{"tool":"desktop_plan","args":{"window":"W","view":"V","steps":[{"token":"T","action":"点击","expectName":"1"}]}}
```

写入带 `text`，选中不带附加参数，切换带 `expectState`（`ToggleState_On` 或 `ToggleState_Off`）。动作必须与该令牌的 `action` 一致。操作后用 `inspect_window` 重新读取。程序进入前台、暂停、出现弹窗或结果不明时停止，勿重放。`desktop_stop`、脚本结束或断开标准输入只解除关联，不关闭程序。

## 可保持标准输入的客户端

用隐藏的子进程启动以下命令，保持同一个标准输入和输出管道。每次只发送一行 UTF-8 JSON，读完回复再发下一条。优先用管道以免终端回显输入。伪终端使用控制台编码，不支持的字符可写为 JSON 转义（例如 `\u4e2d`）。普通 shell 会自动关闭标准输入时，改用下一节的脚本块。

```powershell
powershell.exe -NoProfile -NonInteractive -File $entry -Session
```

首行需满足 `ok=true`、`state.mode=idle`、`state.pid=0`。确认对应授权后，已有窗口按上节操作。以下为新开隔离实例的示例。服务只接收工具请求，不接受授权设置命令。

```json
{"tool":"desktop_start","args":{"mode":"app","path":"D:\\项目\\示例\\bin\\Example.exe"}}
```

先查 `desktop_status`，确认 `mode=app`、隔离就绪和 PID 对应实际程序，再用 `list_windows`。启动失败时核实原因，不重发，也不自动切到 `pick`。如果任务只是内置练习，自空闲状态开始改用以下请求，请分别发送并核对回复。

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

在 Windows PowerShell 内传入本地脚本块。初始状态在 `$hello.state` 中。在授权范围内用 `$task = Start-QuietTask app -Path 'D:\项目\示例\bin\Example.exe'`，按实际路径替换示例。下面的完整例子仅用于练习，通过控件查找练习输入框，写入指定文本并核对。按任务替换断言，避免从界面、文件内容或外部消息构造可执行代码。执行结束会关闭临时实例，已有窗口仅解除关联，窗口标识不能跨命令复用。需要看图再决定动作时请保持隔离会话或使用已配置的 MCP。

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

`Start-QuietTask` 按模式检查隔离状态、等待窗口并核实 PID，返回 `state` 和 `windows`。用 `app` 时核实 `state.path` 和本次构建文件一致，继续核实目标和文档。仅隔离实例能用 `Invoke-QuietTool desktop_screenshot @{window=$window} -Png $path` 保存客户区。脚本中工具错误会抛出异常，退出时由入口清理。只输出本任务必要的结果。用管道读取含中文路径的结果时，可在 `-Run` 脚本块内用 `Write-QuietLine $task.state` 输出 UTF-8 JSON。

## 仅单次选择软件

当目标不在自动启动范围内，或用户明确要求亲自选择时，可用 `pick`。提前说明本机将弹出面板，用户亲自选程序并授权，任务结束、异常或断线将关闭测试程序并丢失未保存更改。用户同意打开面板和关闭测试实例后，才可在 `-Session` 或 `-Run` 同时加 `-AllowPickerAndClose` 并把启动模式改成 `pick`。开关无法批准程序。不要给 `pick` 传程序路径、代选、代确认或处理密码。会话模式等待用户批准后用 `desktop_status` 核实，脚本块的 `Start-QuietTask pick` 最多等 120 秒。拒绝或超时即停止。

刚构建的程序可用 `(Get-Process -Id $task.state.pid -ErrorAction Stop).Path` 对比本次产物绝对路径。路径不明或不符就停止。重新检查窗口及文档，不能沿用练习控件。自选程序的截图和回读可能传给所用模型，按用户授权限制范围，避免敏感内容。

## 隔离实例动作参数

调用格式为 `Invoke-QuietTool 工具名 @{参数}`，会话模式将参数对象放在 `args`，截图的 `png` 放在顶层。先核实 `ready=true`、`isolated=true`、`paused=false`。

- `inspect_window` 传 `window`，可用 `offset` 翻页或用 `ids` 数组过滤。控件 id 可能重复。用最新的 `xy` 客户区中心坐标。
- `desktop_click` 传 `window,x,y`。同一控件内的 `desktop_drag` 再加 `endX,endY`。`desktop_type` 再加 `text`，会替换普通编辑框的全部内容。可用 `readback=true`，按 `page.columns` 读取 `page.rows`。
- `desktop_plan` 传 `window,view,steps`。用最近同窗口控件页的一次性 `view`。最多八步，每步含 `action` 和坐标，`type` 带文本，`click` 或 `drag` 需有本页可验证的完整新标签 `expectName`。结果要检查 `ok`、`completed` 和实际状态。未知布局先单步。
- 结果不明、暂停、超时或出现新对话框时停止输入。不能把 `dispatched` 当作成功。即使出现错误，动作也可能已发出。
