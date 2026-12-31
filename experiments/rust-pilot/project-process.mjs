// Shared by isolated fixture checks and the performance sampler.
// Use the already identified application and server, never a name-only lookup.
export const verifyOwner=String.raw`
function Get-VerifiedOwner($service,$app,$remote,$observed=$null){
    if(!$service -or !$app -or !$service.CreationDate -or !$app.CreationDate){
        throw 'Cannot identify application and service'
    }
    $owner=$service
    if($remote){
        if($null -eq $observed){
            $owner=Get-CimInstance Win32_Process -Filter ("ProcessId="+[int]$app.ParentProcessId)
        }else{
            $found=@($observed|Where-Object ProcessId -eq $app.ParentProcessId)
            if($found.Count -ne 1){throw 'Missing or ambiguous project session'}
            $owner=$found[0]
        }
        if(!$owner -or !$owner.CreationDate -or $owner.ParentProcessId -ne $service.ProcessId -or
           $owner.ExecutablePath -ne $service.ExecutablePath -or
           $owner.CommandLine -cne ('"'+$service.ExecutablePath+'" --project-session') -or
           $owner.CreationDate -lt $service.CreationDate){
            throw 'Unexpected project session process'
        }
    }
    if($app.ParentProcessId -ne $owner.ProcessId -or $app.CreationDate -lt $owner.CreationDate){
        throw 'Unexpected application owner'
    }
    return $owner
}
function Get-VerifiedControlWorker($owner,$app,$exe,$observed=$null){
    if($null -eq $observed){
        $observed=Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$owner.ProcessId)
    }
    $kids=@($observed|Where-Object {$_.ParentProcessId -eq $owner.ProcessId -and
        $_.ExecutablePath -eq $exe -and $_.CommandLine -ceq ('"'+$exe+'" --project-uia')})
    if($kids.Count -ne 1 -or !$kids[0].CreationDate -or $kids[0].CreationDate -lt $app.CreationDate){throw 'Unexpected UIA process'}
    $proc=Get-Process -Id $kids[0].ProcessId
    try {
        $null=$proc.Handle
        if($proc.HasExited -or $proc.Path -ne $exe -or
           ($proc.StartTime-$kids[0].CreationDate).Duration().TotalMilliseconds -gt 2){throw 'UIA identity changed'}
        return $proc
    } catch { $proc.Dispose();throw }
}
function Read-ControlWorker($proc){
    [pscustomobject]@{pid=$proc.Id;threads=$proc.Threads.Count;handles=$proc.HandleCount;
        commitMiB=$proc.PrivateMemorySize64/1MB;cpuMs=$proc.TotalProcessorTime.TotalMilliseconds}
}
`;
