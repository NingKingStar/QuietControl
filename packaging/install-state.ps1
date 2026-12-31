# Durable journal for a local Rust package and its two skills. Destinations
# and backup names are always reconstructed from the current invocation.
$journal="$root\pending-install.json"
$selection="$root\selected-release.sha256"
$hashPattern='^[A-F0-9]{2}(-[A-F0-9]{2}){31}$'
function Assert-PlainPath([string]$Path){
    if($Path -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($Path) -ne $Path){
        throw "Unexpected installation path: $Path"
    }
    for($cursor=$Path;$cursor;$cursor=[IO.Path]::GetDirectoryName($cursor)){
        if(Test-Path -LiteralPath $cursor){
            $attr=[IO.File]::GetAttributes($cursor)
            if($attr -band [IO.FileAttributes]::ReparsePoint){throw "Link preserved: $cursor"}
        }
    }
}
function Read-Marker([string]$Path){
    Assert-PlainPath $Path
    if(![IO.File]::Exists($Path)){
        if([IO.Directory]::Exists($Path)){throw "Unexpected directory at marker: $Path"}
        return $null
    }
    if((Get-Item -LiteralPath $Path -Force).Length -gt 256){throw "Unexpected marker: $Path"}
    return [IO.File]::ReadAllText($Path)
}
function Write-Durable([string]$Path,[string]$Text){
    $bytes=$utf8.GetBytes($Text)
    $stream=[IO.File]::Open($Path,'CreateNew','Write','None')
    try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
function Set-Selection {
    $oldPin=Read-Marker $selection
    if($oldPin -ceq $pin){return}
    $newFile="$work\selection"
    Write-Durable $newFile $pin
    if($null -ne $oldPin){[IO.File]::Replace($newFile,$selection,"$work\prior-selection")}
    else{[IO.File]::Move($newFile,$selection)}
}
function Get-BackupPath($to,$transaction){
    Join-Path (Split-Path (Split-Path $to)) ".qc-backup-$transaction-$(Split-Path $to -Leaf)"
}
function Read-Tree($path){
    Assert-PlainPath $path
    if([IO.Directory]::Exists($path)){return Get-TreeDigest $path}
    if([IO.File]::Exists($path)){throw "Unexpected file: $path"}
    return $null
}
function Add-InstallPlan($from,$to){
    $to=[IO.Path]::GetFullPath($to)
    $stamp="$to.quietcontrol.sha256"
    $hash=Get-TreeDigest $from
    $current=Read-Tree $to
    $marker=Read-Marker $stamp
    if($null -ne $current){
        if($hash -ceq $current){return}
        $legacyDir=[IO.Path]::GetFullPath("$PSScriptRoot\..\skills\quiet-desktop")
        $legacyMatch=($Mode -eq 'Full' -and $from -eq "$src\skills\quiet-desktop" -and
            $null -eq $marker -and (Test-Path -LiteralPath $legacyDir) -and
            $current -ceq (Get-TreeDigest $legacyDir))
        if(!$legacyMatch -and $current -cne $marker){
            throw "Existing or customized installation preserved: $to"
        }
    }elseif($null -ne $marker){throw "Unmatched installation marker preserved: $stamp"}
    $backup=Get-BackupPath $to $id
    [void]$plans.Add(@{from=$from;to=$to;hash=$hash;stamp=$stamp;old=$backup;new="$backup.new";
        previous=$current;marker=$marker})
}
function Save-Pending {
    $items=@(foreach($p in $plans){
        @{destination=$p.to;before=$p.previous;after=$p.hash;priorStamp=$p.marker}
    })
    $state=@{format=1;transaction=$id;client=$Client;release=$pin;items=$items}
    Write-Durable "$work\journal" ($state|ConvertTo-Json -Depth 5 -Compress)
    [IO.File]::Move("$work\journal",$journal)
}

# Validate every old and staged tree before changing any of them. Each move
# can be interrupted independently. Re-running restoration must be idempotent.
function Restore-Pending {
    Assert-PlainPath $journal
    if(![IO.File]::Exists($journal)){
        if([IO.Directory]::Exists($journal)){throw 'Unexpected installation journal directory.'}
        return
    }
    if((Get-Item -LiteralPath $journal -Force).Length -gt 32768){throw 'Invalid installation journal.'}
    $doc=[IO.File]::ReadAllText($journal)|ConvertFrom-Json
    if($doc.format -ne 1 -or $doc.transaction -isnot [string] -or $doc.transaction -cnotmatch '^[0-9a-f]{32}$' -or
        $doc.items -isnot [array] -or $doc.items.Count -notin 1,2,3 -or $doc.release -notin $trustedPins){
        throw 'Invalid installation journal. Preserved for manual review.'
    }
    if($doc.client -ne $Client){throw "Interrupted installation for $($doc.client). Retry with that client first."}
    $destinations=@($live)
    foreach($name in $names){
        $destinations+=[IO.Path]::GetFullPath("$Skills\$name")
        $destinations+=[IO.Path]::GetFullPath("$env:USERPROFILE\.agents\skills\$name")
    }
    $seen=@{}
    $recovery=@()
    $complete=(Read-Marker $selection) -ceq $doc.release
    foreach($item in $doc.items){
        if($item.destination -isnot [string] -or $item.destination -notin $destinations -or
           $seen.ContainsKey($item.destination) -or $item.after -isnot [string] -or $item.after -cnotmatch $hashPattern -or
           $item.before -ceq $item.after -or
           ($null -ne $item.before -and ($item.before -isnot [string] -or $item.before -cnotmatch $hashPattern)) -or
           ($null -ne $item.priorStamp -and ($item.priorStamp -isnot [string] -or $item.priorStamp -cne $item.before))){
            throw 'Unexpected installation record. No recovery performed.'
        }
        $to=$destinations.Where({$_ -eq $item.destination})[0]
        $seen[$to]=$true
        $old=Get-BackupPath $to $doc.transaction
        $new="$old.new"
        $stamp="$to.quietcontrol.sha256"
        $current=Read-Tree $to
        $prior=Read-Tree $old
        $staged=Read-Tree $new
        $marker=Read-Marker $stamp
        $backupStamp=Read-Marker "$old.sha256"
        $hasNew=$current -ceq $item.after
        $hasOld=$null -ne $prior
        $written=$marker -ceq $item.after
        $complete=$complete -and $hasNew -and $written
        # The new tree exists in exactly one of the stage and live paths.
        # A user change to either copy stops the whole recovery.
        if(($hasNew -and $null -ne $staged) -or (!$hasNew -and $staged -cne $item.after) -or
            ($hasOld -and ($prior -cne $item.before -or (!$hasNew -and $null -ne $current))) -or
            (!$hasOld -and (($hasNew -and $null -ne $item.before) -or (!$hasNew -and $current -cne $item.before))) -or
            (!$written -and ($marker -cne $item.priorStamp -or $null -ne $backupStamp)) -or
            ($written -and $backupStamp -cne $item.priorStamp)){
            throw "Recovery stopped. Changed or missing installation data preserved: $to"
        }
        $recovery+=@{to=$to;stamp=$stamp;old=$old;new=$new;written=$written;hasNew=$hasNew;hasOld=$hasOld;
            priorStamp=$item.priorStamp;before=$item.before;after=$item.after}
    }
    if(!$complete){
        foreach($p in $recovery){
            if($p.written){
                if($null -ne $p.priorStamp){[IO.File]::Replace("$($p.old).sha256",$p.stamp,"$($p.new).sha256")}
                else{[IO.File]::Move($p.stamp,"$($p.new).sha256")}
            }
            if($p.hasNew){[IO.Directory]::Move($p.to,$p.new)}
            if($p.hasOld){[IO.Directory]::Move($p.old,$p.to)}
            if((Read-Tree $p.to) -cne $p.before -or (Read-Marker $p.stamp) -cne $p.priorStamp){
                throw 'Restored installation could not be verified.'
            }
        }
    }
    [IO.File]::Delete($journal)
    if(!$complete -and $doc.transaction -ceq $id){
        foreach($p in $recovery){
            # The extraction area is removed at normal exit. Only move the
            # discarded, verified copy there on the same local drive.
            $discard=Join-Path $work (Split-Path $p.new -Leaf)
            if([IO.Path]::GetPathRoot($p.new) -eq [IO.Path]::GetPathRoot($discard) -and
               (Read-Tree $p.new) -ceq $p.after -and !(Test-Path -LiteralPath $discard)){
                [IO.Directory]::Move($p.new,$discard)
            }
        }
    }
}

function Install-Plans {
    # Verify the entire replacement set before touching a live path.
    foreach($plan in $plans){
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($plan.to))
        foreach($f in @($plan.old,$plan.new,"$($plan.old).sha256","$($plan.new).sha256")){
            if(Test-Path -LiteralPath $f){throw "Backup path already occupied: $f"}
        }
        if($plan.previous){
            foreach($file in Get-PlainFiles $plan.to){
                $handle=[IO.File]::Open($file.FullName,'Open','Read','None')
                $handle.Dispose()
            }
        }
    }
    if(!$plans.Count){Set-Selection;return}
    foreach($plan in $plans){
        Copy-Item -LiteralPath $plan.from -Destination $plan.new -Recurse
        if((Read-Tree $plan.new) -cne $plan.hash){throw 'Staging failed.'}
    }
    Save-Pending
    try {
        foreach($plan in $plans){
            if((Read-Tree $plan.to) -cne $plan.previous -or (Read-Marker $plan.stamp) -cne $plan.marker){
                throw 'Installation changed.'
            }
            if($plan.previous){[IO.Directory]::Move($plan.to,$plan.old)}
            [IO.Directory]::Move($plan.new,$plan.to)
        }
        foreach($plan in $plans){
            if((Read-Marker $plan.stamp) -cne $plan.marker){throw 'Installation marker changed.'}
            Write-Durable "$($plan.stamp).$id" $plan.hash
            if($plan.marker){[IO.File]::Replace("$($plan.stamp).$id",$plan.stamp,"$($plan.old).sha256")}
            else{[IO.File]::Move("$($plan.stamp).$id",$plan.stamp)}
        }
        foreach($plan in $plans){
            if((Read-Tree $plan.to) -cne $plan.hash -or (Read-Marker $plan.stamp) -cne $plan.hash){
                throw "Could not verify installation: $($plan.to)"
            }
        }
        Set-Selection
        [IO.File]::Delete($journal)
    } catch {
        $failure=$_
        Restore-Pending
        throw $failure
    }
}
