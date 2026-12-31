#requires -Version 5.1
# The first-use kit only. Call from Check.ps1 -DesktopTest, without elevation.
function Invoke-PrivateSurface {
    $source=Join-Path $PSScriptRoot 'Surface.exe'
    if((Get-FileHash -LiteralPath $source).Hash -cne $surfacePin){throw 'Unexpected test surface.'}
    $project=Join-Path $work ('guards-'+[guid]::NewGuid().ToString('N')+'\project')
    [void][IO.Directory]::CreateDirectory($project)
    $target=Join-Path $project ('QC-'+[guid]::NewGuid().ToString('N')+'.exe')
    $setting=Join-Path $local 'QuietControl\auto-launch.txt'
    $grant="v3:projects"+[char]10+"P:$project"
    $events=Join-Path $project 'events.txt'
    Assert-CheckFolder
    Assert-CheckTree $work
    [IO.File]::Copy($source,$target,$false)
    [IO.File]::WriteAllText((Join-Path $project 'surface.mode'),'check',$utf8)
    if((Get-FileHash -LiteralPath $target).Hash -cne $surfacePin){throw 'Wrong fixture copy.'}
    if(Test-Path -LiteralPath $setting){throw 'Expected a blank temporary account.'}
    $service=Join-Path $live 'quiet-rust.exe'
    $opts=[Diagnostics.ProcessStartInfo]::new()
    Set-DisposableEnvironment $opts
    $opts.FileName=$service
    $opts.Arguments='--mcp-desktop --interactive --project'
    $opts.RedirectStandardInput=$true
    $server=[Diagnostics.Process]::new()
    $server.StartInfo=$opts
    $state=@{id=0}
    $started=$false
    $app=$null
    $worker=$null

    function Write-PrivateRequest([hashtable]$req) {
        $line=$req | ConvertTo-Json -Depth 9 -Compress
        $buffer=$utf8.GetBytes($line+[char]10)
        $server.StandardInput.BaseStream.Write($buffer,0,$buffer.Length)
        $server.StandardInput.BaseStream.Flush()
    }
    function Invoke-PrivateRequest([string]$method,[hashtable]$body){
        $state.id++
        Write-PrivateRequest @{jsonrpc='2.0';id=$state.id;method=$method;params=$body}
        $pending=$server.StandardOutput.ReadLineAsync()
        if(!$pending.Wait(20000) -or !$pending.Result){throw "Desktop check interrupted during $method. No input retry."}
        $reply=$pending.Result|ConvertFrom-Json
        if($reply.method -or $reply.error -or $reply.id -ne $state.id -or $null -eq $reply.result){
            throw "Unexpected desktop response to $method."
        }
        return $reply.result
    }
    function Invoke-PrivateTool([string]$tool,[hashtable]$values=@{}){
        $res=Invoke-PrivateRequest 'tools/call' @{name=$tool;arguments=$values}
        if($res.isError -or $res.content.Count -ne 1){throw "Desktop check halted at $tool. No input retry."}
        $part=$res.content[0]
        if($tool -eq 'desktop_screenshot'){
            if($part.type -ne 'image' -or $part.mimeType -ne 'image/png'){throw 'No verified client image.'}
            return $part.data
        }
        if($part.type -ne 'text'){throw "Unexpected response type for $tool."}
        $part.text | ConvertFrom-Json
    }
    function Assert-PrivateIdle {
        $status=Invoke-PrivateTool 'desktop_status'
        if($status.mode -ne 'idle' -or $status.pid -ne 0 -or $status.ready -or $status.paused -or $status.isolated){
            throw 'Expected an idle service.'
        }
        return $status
    }
    function Assert-PrivateTask($status){
        if(!$status.ready -or !$status.isolated -or $status.paused -or $status.mode -ne 'app' -or
            $status.pid -le 0 -or $status.pid -ne $appId -or $status.path -cne $target -or $status.workspace -cne $workspace){
            throw 'Isolated test instance changed.'
        }
    }
    function Read-PrivateParent([int]$number,[string]$expected){
        $entry=[System.Management.ManagementObject]::new("Win32_Process.Handle='$number'")
        try{
            $entry.Get()
            if($entry.ExecutablePath -ine $expected -or $entry.ProcessId -ne $number){throw 'Unexpected process path.'}
            return [int]$entry.ParentProcessId
        }finally{$entry.Dispose()}
    }
    function Confirm-PrivatePixels([string]$data){
        Add-Type -AssemblyName System.Drawing
        $stream=[IO.MemoryStream]::new([Convert]::FromBase64String($data),$false)
        try{
            $image=[Drawing.Bitmap]::new($stream)
            try{
                if($image.Width -ne 384 -or $image.Height -ne 192 -or
                   ($image.GetPixel(64,80).ToArgb() -band 0xffffff) -ne 0x1865c7 -or
                   ($image.GetPixel(320,80).ToArgb() -band 0xffffff) -ne 0xd94d37){
                    throw 'Unexpected color marker in the client image.'
                }
                for($j=0;$j -lt 32;$j++){
                    $value=if((($appId -shr $j) -band 1) -eq 0){16}else{240}
                    $pixel=$image.GetPixel(($j*12+6),160)
                    if($pixel.A -ne 255 -or $pixel.R -ne $value -or $pixel.G -ne $value -or $pixel.B -ne $value){
                        throw 'Image does not belong to this task.'
                    }
                }
            }finally{$image.Dispose()}
        }finally{$stream.Dispose()}
    }
    function Confirm-PrivateReceipt {
        $lines=[IO.File]::ReadAllLines($events,$utf8)
        if($lines.Length -ne 2 -or $lines[0] -cne "$appId down" -or $lines[1] -cne "$appId commit"){
            throw 'A single click receipt was not confirmed.'
        }
    }
    try {
        $started=$server.Start()
        $errors=$server.StandardError.ReadToEndAsync()
        $info=Invoke-PrivateRequest 'initialize' @{protocolVersion='2025-06-18';clientInfo=@{name='first-use';version='1'};capabilities=@{}}
        if($info.serverInfo.name -cne 'quiet-desktop' -or $info.serverInfo.version -cne '0.1.0-preview.4'){
            throw 'Unexpected desktop service.'
        }
        Write-PrivateRequest @{jsonrpc='2.0';method='notifications/initialized'}
        $tools=Invoke-PrivateRequest 'tools/list' @{}
        if(($tools.tools | Where-Object { $_.name -ne 'desktop_scroll' } | Measure-Object).Count -ne 10 -or $tools.tools.Count -gt 11 -or (Assert-PrivateIdle).autoLaunch.enabled){throw 'Unexpected service or existing grants.'}
        # The grant is test data. Never use, import, persist or change a real grant.
        $file=[IO.File]::Open($setting,'CreateNew','Write','None')
        try{$bytes=$utf8.GetBytes($grant);$file.Write($bytes,0,$bytes.Length)}finally{$file.Dispose()}
        $policy=Assert-PrivateIdle
        if(!$policy.autoLaunch.enabled -or $policy.autoLaunch.scope -cne 'folder' -or
           $policy.autoLaunch.folder -cne $project -or $policy.autoLaunch.projects.Count -ne 1 -or
           $policy.existingProjects.Count -ne 1 -or $policy.existingProjects[0] -cne $project){
            throw 'Expected only the temporary fixture project.'
        }
        $session=Invoke-PrivateTool 'desktop_start' @{mode='app';path=$target}
        $appId=[int]$session.pid
        $workspace=$session.workspace
        if(!$workspace){throw 'No workspace.'}
        Assert-PrivateTask $session
        $app=[Diagnostics.Process]::GetProcessById($appId)
        $null=$app.Handle
        $workerId=Read-PrivateParent $appId $target
        $worker=[Diagnostics.Process]::GetProcessById($workerId)
        $null=$worker.Handle
        if((Read-PrivateParent $workerId $service) -ne $server.Id -or $app.HasExited -or $worker.HasExited -or
           $app.StartTime -lt $worker.StartTime -or $worker.StartTime -lt $server.StartTime){
            throw 'Unexpected application ownership.'
        }
        $window=$null
        for($j=0;$j -lt 45;$j++){
            Assert-PrivateTask (Invoke-PrivateTool 'desktop_status')
            $windows=@(Invoke-PrivateTool 'list_windows')
            if($windows.Count -gt 0){
                if($windows.Count -ne 1 -or $windows[0].pid -ne $appId -or $windows[0].title -cne "QC Guard $appId" -or
                   !$windows[0].enabled){throw 'Unexpected window.'}
                $window=$windows[0].window
                break
            }
            Start-Sleep -Milliseconds 100
        }
        if(!$window){throw 'No project window.'}
        $view=Invoke-PrivateTool 'inspect_window' @{window=$window;refreshKnown=$false}
        if($view.interaction.next -cne 'inspectImage'){throw 'Unexpected fixture controls.'}
        Assert-PrivateTask (Invoke-PrivateTool 'desktop_status')
        Confirm-PrivatePixels (Invoke-PrivateTool 'desktop_screenshot' @{window=$window})
        Assert-PrivateTask (Invoke-PrivateTool 'desktop_status')
        if($app.HasExited -or $worker.HasExited -or (Test-Path -LiteralPath $events) -or
           (Get-FileHash -LiteralPath $target).Hash -cne $surfacePin){throw 'Fixture changed before dispatch.'}
        $click=Invoke-PrivateTool 'desktop_click' @{window=$window;x=64;y=80}
        if(!$click.dispatched){throw 'Click unconfirmed. No input retry.'}
        Confirm-PrivateReceipt
        Assert-PrivateTask (Invoke-PrivateTool 'desktop_status')
        if(!(Invoke-PrivateTool 'desktop_stop').stopped){throw 'Stop did not finish.'}
        $null=Assert-PrivateIdle
        if(!$app.WaitForExit(8000) -or !$worker.WaitForExit(8000)){throw 'Private process remained.'}
        Confirm-PrivateReceipt
        $server.StandardInput.Close()
        if(!$server.WaitForExit(10000) -or !$errors.Wait(2000) -or $server.ExitCode){throw 'Service exit did not finish.'}
        Assert-CheckFolder
        Assert-CheckTree $work
        if([IO.File]::ReadAllText($setting) -cne $grant){throw 'Temporary grant changed.'}
        Remove-Item -LiteralPath $setting -Force
    }finally{
        if($started -and !$server.HasExited){
            try{$server.StandardInput.Close()}catch{}
            if(!$server.WaitForExit(8000)){$server.Kill();[void]$server.WaitForExit(5000)}
        }
        if($app){$app.Dispose()}
        if($worker){$worker.Dispose()}
        $server.Dispose()
    }
}
