# ==============================================================================
# [GOLFOS KIOSK] Windows Unmanned Kiosk One-Click Cache Clear & Restart (update_kiosk.ps1 v2.1)
# - Pure ASCII comments to prevent Windows PowerShell 5.1 CP949 parser corruption
# - Target: C:\GolfOS\bin\update_kiosk.ps1
# ==============================================================================

param(
    [string]$ServerIp = "192.168.45.154"
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

if ($ServerIp -notmatch '^[A-Za-z0-9._:-]+$') {
    Write-Error "Invalid ServerIp format"
    exit 2
}

$startTime = Get-Date
$kioskUrl = "http://${ServerIp}:8000/kiosk"

# 0. Persist target ServerIp URL for run_kiosk_app.bat & boot recovery
$binDir = "C:\GolfOS\bin"
if (-not (Test-Path $binDir)) {
    New-Item -ItemType Directory -Path $binDir -Force -ErrorAction SilentlyContinue | Out-Null
}
Set-Content -Path (Join-Path $binDir "kiosk_server_url.txt") -Value $kioskUrl -Encoding ASCII -NoNewline -ErrorAction SilentlyContinue

# 1. Terminate existing Kiosk Electron and Edge processes
Stop-Process -Name electron, msedge -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1

# 2. Clear Chromium / Electron caches (Electron root profile, Edge canonical profile, and legacy kiosk_edge_profile)
$electronProfile = "C:\GolfOS\kiosk_electron_profile"
$edgeKioskProfile = "C:\GolfOS\kiosk_profile"
$legacyEdgeProfile = "C:\GolfOS\kiosk_edge_profile"

$cacheSubDirs = @(
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "Default\Cache",
    "Default\Code Cache",
    "Default\GPUCache",
    "Default\Service Worker\CacheStorage",
    "Default\Service Worker\ScriptCache"
)

foreach ($baseDir in @($electronProfile, $edgeKioskProfile, $legacyEdgeProfile)) {
    if (Test-Path $baseDir) {
        foreach ($sub in $cacheSubDirs) {
            $target = Join-Path $baseDir $sub
            if (Test-Path $target) {
                Remove-Item -Path $target -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

# 3. Refresh Desktop & Startup Shortcuts (Electron Native Shell first, Batch Launcher fallback)
$desktop = [Environment]::GetFolderPath('Desktop')
$startup = [Environment]::GetFolderPath('Startup')
$electronExe = "C:\GolfOS\runtime\electron\electron.exe"
$mainCjs = "C:\GolfOS\electron\main.cjs"
$syncScript = "C:\GolfOS\bin\sync_win_runtime.ps1"
$syncVbs = "C:\GolfOS\bin\launch_kiosk_sync.vbs"
$runnerBat = "C:\GolfOS\bin\run_kiosk_app.bat"
$kioskIco = "C:\GolfOS\bin\golfos-kiosk-icon.ico"
$binIco = "C:\GolfOS\bin\golfos-icon.ico"
$iconToUse = if (Test-Path $kioskIco) { "$kioskIco,0" } elseif (Test-Path $binIco) { "$binIco,0" } else { "" }

# 3-0. Generate silent boot-sync VBS launcher when sync_win_runtime.ps1 is present
$useBootSyncLauncher = $false
if (Test-Path $syncScript) {
    $vbsLine = "Set WshShell = CreateObject(""WScript.Shell"")`r`nWshShell.Run ""powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\GolfOS\bin\sync_win_runtime.ps1 -Role KIOSK -Mode Boot -Launch -ServerUrl $kioskUrl"", 0, False`r`n"
    [System.IO.File]::WriteAllText($syncVbs, $vbsLine, [System.Text.Encoding]::ASCII)
    $useBootSyncLauncher = $true
}

try {
    $wsh = New-Object -ComObject WScript.Shell
    foreach ($folder in @($desktop, $startup)) {
        if ($folder -and (Test-Path $folder)) {
            # Remove legacy underscore shortcut to prevent duplicate boot windows
            $legacyLnk = Join-Path $folder "GOLFOS_Kiosk.lnk"
            if (Test-Path $legacyLnk) {
                Remove-Item -Path $legacyLnk -Force -ErrorAction SilentlyContinue
            }

            $kioskLnk = $wsh.CreateShortcut((Join-Path $folder "GOLFOS KIOSK.lnk"))
            if ($useBootSyncLauncher) {
                $kioskLnk.TargetPath = "wscript.exe"
                $kioskLnk.Arguments = "//B //Nologo `"$syncVbs`""
                $kioskLnk.WorkingDirectory = "C:\GolfOS\bin"
            } elseif ((Test-Path $electronExe) -and (Test-Path $mainCjs)) {
                $kioskLnk.TargetPath = $electronExe
                $kioskLnk.Arguments = "`"$mainCjs`" $kioskUrl --kiosk"
                $kioskLnk.WorkingDirectory = "C:\GolfOS"
            } elseif (Test-Path $runnerBat) {
                $kioskLnk.TargetPath = "cmd.exe"
                $kioskLnk.Arguments = "/c `"`"$runnerBat`" $kioskUrl`""
                $kioskLnk.WorkingDirectory = "C:\GolfOS\bin"
                $kioskLnk.WindowStyle = 7
            }
            if ($iconToUse) { $kioskLnk.IconLocation = $iconToUse }
            $kioskLnk.Description = "GOLFOS Unmanned Kiosk"
            $kioskLnk.Save()
        }
    }
} catch {}

# 3a. Unify legacy run_kiosk.bat and Scheduled Tasks (GolfOS_Kiosk_UI / RunKioskNow) to canonical run_kiosk_app.bat
$legacyRunnerBat = "C:\GolfOS\bin\run_kiosk.bat"
if (Test-Path $runnerBat) {
    $shimContent = "@echo off`r`ncall `"$runnerBat`" $kioskUrl`r`n"
    Set-Content -Path $legacyRunnerBat -Value $shimContent -Encoding ASCII -Force -ErrorAction SilentlyContinue
}
foreach ($legacyTask in @("GolfOS_Kiosk_UI", "RunKioskNow", "LaunchKioskNow")) {
    Unregister-ScheduledTask -TaskName $legacyTask -Confirm:$false -ErrorAction SilentlyContinue
}

# 3b. Enforce NHN KCP SecureVCAT silent tray mode (POS_SelfYN=N) so standalone payment window never covers Kiosk
$kcpIniPath = "C:\NHNKCPSecureVCAT\Config\NHNKCPSecureVCAT.ini"
$kcpExePath = "C:\NHNKCPSecureVCAT\NHNKCPSecureVCAT.exe"
$legacyCfgPy = "C:\GolfOS\bin\configure_kiosk_vcat.py"
try {
    if (Test-Path $legacyCfgPy) {
        $pyRaw = [System.IO.File]::ReadAllText($legacyCfgPy, [System.Text.Encoding]::UTF8)
        if ($pyRaw -match "POS_SelfYN=Y") {
            $pyFixed = $pyRaw -replace "POS_SelfYN=Y", "POS_SelfYN=N"
            [System.IO.File]::WriteAllText($legacyCfgPy, $pyFixed, [System.Text.Encoding]::UTF8)
        }
    }
    if (Test-Path $kcpIniPath) {
        $cp949 = [System.Text.Encoding]::GetEncoding(949)
        $iniRaw = [System.IO.File]::ReadAllText($kcpIniPath, $cp949)
        $iniFixed = $iniRaw
        $iniFixed = [regex]::Replace($iniFixed, "(?m)^POS_SelfYN\s*=\s*Y", "POS_SelfYN=N")
        $iniFixed = [regex]::Replace($iniFixed, "(?m)^Sign_YN\s*=\s*N", "Sign_YN=Y")
        $iniFixed = [regex]::Replace($iniFixed, "(?m)^Sign_SelfYN\s*=\s*N", "Sign_SelfYN=Y")
        $iniFixed = [regex]::Replace($iniFixed, "(?m)^Sign_Port\s*=\s*\S+", "Sign_Port=")
        $kcpIniChanged = ($iniFixed -ne $iniRaw)
        if ($kcpIniChanged) {
            [System.IO.File]::WriteAllText($kcpIniPath, $iniFixed, $cp949)
            Stop-Process -Name "NHNKCPSecureVCATMonit","NHNKCPSecureVCAT" -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 500
        }
        $kcpRunning = Get-Process -Name "NHNKCPSecureVCAT" -ErrorAction SilentlyContinue
        if ($kcpIniChanged -or (-not $kcpRunning)) {
            $kcpTask = Get-ScheduledTask -TaskName "GolfOS_KCP_VCAT" -ErrorAction SilentlyContinue
            if ($kcpTask) {
                if ($kcpTask.Settings.ExecutionTimeLimit -ne "PT0S") {
                    $ks = $kcpTask.Settings; $ks.ExecutionTimeLimit = "PT0S"; $ks.RestartCount = 3; $ks.RestartInterval = "PT1M"
                    Set-ScheduledTask -TaskName "GolfOS_KCP_VCAT" -Settings $ks -ErrorAction SilentlyContinue | Out-Null
                }
                Start-ScheduledTask -TaskName "GolfOS_KCP_VCAT" -ErrorAction SilentlyContinue
            } else {
                schtasks /run /tn "GolfOS_KCP_VCAT" 2>$null | Out-Null
            }
            for ($k = 0; $k -lt 6; $k++) {
                Start-Sleep -Milliseconds 500
                $kcpRunning = Get-Process -Name "NHNKCPSecureVCAT" -ErrorAction SilentlyContinue
                if ($kcpRunning) { break }
            }
            $sshSessionId = 0
            try { $sshSessionId = (Get-Process -Id $PID -ErrorAction SilentlyContinue).SessionId } catch { $sshSessionId = 0 }
            if ((-not $kcpRunning) -and (Test-Path $kcpExePath) -and ($sshSessionId -ne 0)) {
                Start-Process -FilePath $kcpExePath -WorkingDirectory "C:\NHNKCPSecureVCAT" -ErrorAction SilentlyContinue
            }
        }
    }
} catch {}

# 3c. Terminate unnecessary Windows 11 consumer bloatware on Kiosk Mini-PC
$bloatProcesses = @("copilotapp", "Copilot", "copilotapphost", "PhoneExperienceHost", "Widgets", "WidgetService", "OneDrive")
foreach ($bp in $bloatProcesses) {
    Stop-Process -Name $bp -Force -ErrorAction SilentlyContinue
}

# 4. Restart GolfOS Unified Hardware/VCAT Bridge (vcat_bridge.py on :8090 / :18080)
$bridgeScript = "C:\GolfOS\bin\vcat_bridge.py"
$bridgeOnline = $false
if (Test-Path $bridgeScript) {
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'vcat_bridge\.py' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Stop-Process -Name "ble_watcher" -Force -ErrorAction SilentlyContinue
    cmd /c "taskkill /F /IM ble_watcher.exe /T >nul 2>&1"
    Start-Sleep -Milliseconds 400

    $bridgeTask = Get-ScheduledTask -TaskName "GolfOS_VCAT_Bridge" -ErrorAction SilentlyContinue
    if ($bridgeTask) {
        if ($bridgeTask.Settings.ExecutionTimeLimit -ne "PT0S") {
            $bs = $bridgeTask.Settings; $bs.ExecutionTimeLimit = "PT0S"; $bs.RestartCount = 3; $bs.RestartInterval = "PT1M"
            Set-ScheduledTask -TaskName "GolfOS_VCAT_Bridge" -Settings $bs -ErrorAction SilentlyContinue | Out-Null
        }
        Start-ScheduledTask -TaskName "GolfOS_VCAT_Bridge" -ErrorAction SilentlyContinue
    } else {
        schtasks /run /tn "GolfOS_VCAT_Bridge" 2>$null | Out-Null
    }

    for ($b = 0; $b -lt 3; $b++) {
        Start-Sleep -Milliseconds 500
        try {
            $resp = Invoke-RestMethod -Uri "http://127.0.0.1:18080/health" -TimeoutSec 1 -ErrorAction Stop
            if ($resp.status -in @("ONLINE", "DEGRADED")) { $bridgeOnline = $true; break }
        } catch {}
    }

    if (-not $bridgeOnline) {
        $pyCandidates = @(
            "C:\GolfOS\runtime\python\pythonw.exe",
            "C:\GolfOS\venv\Scripts\pythonw.exe",
            "C:\Python312\pythonw.exe",
            "C:\Python311\pythonw.exe",
            "C:\Python310\pythonw.exe",
            "C:\Program Files\Python312\pythonw.exe",
            "C:\Program Files\Python311\pythonw.exe",
            "C:\Program Files\Python310\pythonw.exe",
            "C:\Users\$env:USERNAME\AppData\Local\Programs\Python\Python312\pythonw.exe",
            "C:\Users\$env:USERNAME\AppData\Local\Programs\Python\Python311\pythonw.exe",
            "pythonw.exe",
            "python.exe"
        )
        foreach ($pyCandidate in $pyCandidates) {
            $cmdInfo = Get-Command $pyCandidate -ErrorAction SilentlyContinue
            if ($cmdInfo -and ($cmdInfo.Source -notmatch 'WindowsApps')) {
                Start-Process -FilePath $cmdInfo.Source -ArgumentList "`"$bridgeScript`"" -WorkingDirectory "C:\GolfOS\bin" -WindowStyle Hidden -ErrorAction SilentlyContinue
                break
            }
        }
        for ($b = 0; $b -lt 6; $b++) {
            Start-Sleep -Milliseconds 500
            try {
                $resp = Invoke-RestMethod -Uri "http://127.0.0.1:18080/health" -TimeoutSec 1 -ErrorAction Stop
                if ($resp.status -in @("ONLINE", "DEGRADED")) { $bridgeOnline = $true; break }
            } catch {}
        }
    }
}

# 4.5. Idempotently inject/upgrade StageOnly runtime pull hook into remote_watchdog.ps1 and register SYSTEM BootSync
$wdScriptPath = "C:\GolfOS\bin\remote_watchdog.ps1"
if (Test-Path $wdScriptPath) {
    try {
        $wdRaw = [System.IO.File]::ReadAllText($wdScriptPath, [System.Text.Encoding]::UTF8)
        if ($wdRaw -notmatch 'sync_win_runtime\.ps1') {
            $hookSnippet = "`r`nif (Test-Path 'C:\GolfOS\bin\sync_win_runtime.ps1') {`r`n    try { & 'C:\GolfOS\bin\sync_win_runtime.ps1' -Role KIOSK -Mode StageOnly | Out-Null } catch {}`r`n}`r`n"
            [System.IO.File]::WriteAllText($wdScriptPath, ($wdRaw.TrimEnd() + $hookSnippet), (New-Object System.Text.UTF8Encoding($true)))
        } elseif ($wdRaw -notmatch 'sync_win_runtime\.ps1[^\r\n]*-Role\s+KIOSK') {
            $wdUpgraded = [regex]::Replace($wdRaw, "sync_win_runtime\.ps1'\s+-Mode\s+StageOnly", "sync_win_runtime.ps1' -Role KIOSK -Mode StageOnly")
            if ($wdUpgraded -ne $wdRaw) {
                [System.IO.File]::WriteAllText($wdScriptPath, $wdUpgraded, (New-Object System.Text.UTF8Encoding($true)))
            }
        }
    } catch {}
}

if (Test-Path "C:\GolfOS\bin\sync_win_runtime.ps1") {
    try {
        $bsAct = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"C:\GolfOS\bin\sync_win_runtime.ps1`" -Role KIOSK -Mode Boot -TimeoutSec 5" -WorkingDirectory "C:\GolfOS\bin"
        $bsPrn = New-ScheduledTaskPrincipal -UserId "NT AUTHORITY\SYSTEM" -LogonType ServiceAccount -RunLevel Highest
        $bsTrg = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn))
        $bsSet = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
        Register-ScheduledTask -TaskName "GOLFOS_WinRuntime_BootSync" -Action $bsAct -Trigger $bsTrg -Principal $bsPrn -Settings $bsSet -Force -ErrorAction Stop | Out-Null
    } catch {}
}

# 5. Ensure LaunchGolfosKiosk Scheduled Task exists (interactive desktop session) and trigger it
$interactiveUser = $null
try {
    $explorerProc = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($explorerProc) {
        $ownerInfo = Invoke-CimMethod -InputObject $explorerProc -MethodName GetOwner -ErrorAction SilentlyContinue
        if ($ownerInfo -and $ownerInfo.User) {
            $interactiveUser = $ownerInfo.User
        }
    }
} catch {}
if (-not $interactiveUser) {
    $interactiveUser = $env:USERNAME
}

$launchExe = $null
$launchArgs = ""
$launchWorkDir = "C:\GolfOS"
$directLaunchExe = $null
$directLaunchArgs = ""
$directLaunchWorkDir = "C:\GolfOS"
if ((Test-Path $electronExe) -and (Test-Path $mainCjs)) {
    $directLaunchExe = $electronExe
    $directLaunchArgs = "`"$mainCjs`" $kioskUrl --kiosk"
    $directLaunchWorkDir = "C:\GolfOS"
} elseif (Test-Path $runnerBat) {
    $directLaunchExe = "cmd.exe"
    $directLaunchArgs = "/c `"`"$runnerBat`" $kioskUrl`""
    $directLaunchWorkDir = "C:\GolfOS\bin"
} else {
    $edgeCandidates = @(
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
    )
    foreach ($ec in $edgeCandidates) {
        if (Test-Path $ec) {
            $directLaunchExe = $ec
            $directLaunchArgs = "--app=$kioskUrl --user-data-dir=`"$edgeKioskProfile`" --kiosk --no-first-run --no-default-browser-check --kiosk-printing --high-dpi-support=1 --force-device-scale-factor=1"
            break
        }
    }
}

if ($useBootSyncLauncher) {
    $launchExe = "wscript.exe"
    $launchArgs = "//B //Nologo `"$syncVbs`""
    $launchWorkDir = "C:\GolfOS\bin"
} else {
    $launchExe = $directLaunchExe
    $launchArgs = $directLaunchArgs
    $launchWorkDir = $directLaunchWorkDir
}

if ($launchExe) {
    try {
        $action = New-ScheduledTaskAction -Execute $launchExe -Argument $launchArgs -WorkingDirectory $launchWorkDir
        $principal = New-ScheduledTaskPrincipal -UserId $interactiveUser -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
        Register-ScheduledTask -TaskName "LaunchGolfosKiosk" -Action $action -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
    } catch {
        schtasks /create /tn "LaunchGolfosKiosk" /tr "`"$launchExe`" $launchArgs" /sc ONCE /st 00:00 /it /f 2>$null | Out-Null
        $fallbackTask = Get-ScheduledTask -TaskName "LaunchGolfosKiosk" -ErrorAction SilentlyContinue
        if ($fallbackTask) {
            $fs = $fallbackTask.Settings; $fs.ExecutionTimeLimit = "PT0S"
            Set-ScheduledTask -TaskName "LaunchGolfosKiosk" -Settings $fs -ErrorAction SilentlyContinue | Out-Null
        }
    }
}

# Skip redundant immediate boot sync right after SCP push
Set-Content -Path (Join-Path $binDir ".skip_next_boot_sync") -Value (Get-Date).ToString("o") -Encoding ASCII -Force -ErrorAction SilentlyContinue

$taskObj = Get-ScheduledTask -TaskName "LaunchGolfosKiosk" -ErrorAction SilentlyContinue
if ($taskObj) {
    Start-ScheduledTask -TaskName "LaunchGolfosKiosk" -ErrorAction SilentlyContinue
} else {
    schtasks /run /tn "LaunchGolfosKiosk" 2>$null | Out-Null
}

# 6. Poll 12s for Scheduled Task launch; fallback to direct Start-Process ONLY in interactive desktop session (SessionId != 0)
$kioskProc = $null
for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Seconds 1
    $kioskProc = Get-Process -Name electron, msedge -ErrorAction SilentlyContinue | Where-Object { $_.Responding }
    if ($kioskProc) { break }
}

$currentSessionId = 0
try {
    $currentSessionId = (Get-Process -Id $PID -ErrorAction SilentlyContinue).SessionId
} catch {
    $currentSessionId = 0
}

if ((-not $kioskProc) -and $directLaunchExe -and ($currentSessionId -ne 0)) {
    Start-Process -FilePath $directLaunchExe -ArgumentList $directLaunchArgs -WorkingDirectory $directLaunchWorkDir -ErrorAction SilentlyContinue
    for ($i = 0; $i -lt 5; $i++) {
        Start-Sleep -Seconds 1
        $kioskProc = Get-Process -Name electron, msedge -ErrorAction SilentlyContinue | Where-Object { $_.Responding }
        if ($kioskProc) { break }
    }
}

$elapsed = [math]::Round(((Get-Date) - $startTime).TotalSeconds, 1)

if ($kioskProc) {
    $first = @($kioskProc)[0]
    $json = [PSCustomObject]@{
        status = "SUCCESS"
        elapsed_sec = $elapsed
        device_type = "KIOSK"
        process_name = $first.ProcessName
        pid = $first.Id
        responding = $first.Responding
        bridge_online = $bridgeOnline
        server_ip = $ServerIp
    } | ConvertTo-Json -Compress
    Write-Output $json
} else {
    $json = [PSCustomObject]@{
        status = "FAIL"
        elapsed_sec = $elapsed
        device_type = "KIOSK"
        bridge_online = $bridgeOnline
        message = "Kiosk process (electron/msedge) did not start within 12s."
        server_ip = $ServerIp
    } | ConvertTo-Json -Compress
    Write-Output $json
    exit 1
}
