[CmdletBinding(DefaultParameterSetName='Shortcut')]
param(
    [Parameter(Mandatory)][string]$Serial,
    [Parameter(Mandatory,ParameterSetName='Shortcut')][string]$RecordlyShortcut,
    [Parameter(Mandatory,ParameterSetName='Installed')][string]$RecordlyExe,
    [string]$Adb = (Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'),
    [switch]$Once
)

$ErrorActionPreference = 'Stop'
$recordlyPath = if ($RecordlyExe) { $RecordlyExe } else { $RecordlyShortcut }
if (!(Test-Path -LiteralPath $Adb) -or !(Test-Path -LiteralPath $recordlyPath)) {
    throw 'Recordly Tablet Pen needs Recordly and Android platform-tools.'
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TabletProjection {
    [DllImport("user32.dll")] public static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
    [DllImport("user32.dll")] public static extern int SetDisplayConfig(uint paths, IntPtr path, uint modes, IntPtr mode, uint flags);
}
'@

function Invoke-TabletAdb {
    $ErrorActionPreference = 'Continue'
    & $Adb -s $Serial @args 2>$null
}

function Get-TabletTransport {
    $state = Invoke-TabletAdb get-state
    if ($state -ne 'device') { return }
    $ErrorActionPreference = 'Continue'
    $row = & $Adb devices -l 2>$null | Where-Object { $_ -match "^$([regex]::Escape($Serial))\s+device\s" } | Select-Object -First 1
    if ($row -match 'transport_id:(\d+)') { return $Matches[1] }
}

function Test-ViewerOpen {
    $top = Invoke-TabletAdb shell dumpsys activity activities | Select-String 'topResumedActivity' | Select-Object -First 1
    return $top -match 'ph\.spacedesk\.beta/[^ ]*\.SAActivityDisplay(?:Usb)?\s'
}

function Get-PenServiceId {
    $service = Invoke-TabletAdb shell dumpsys activity services 'local.tab.chromeink/.InkOverlay' |
        Select-String 'ServiceRecord\{([0-9a-f]+) u\d+ local\.tab\.chromeink/\.InkOverlay' | Select-Object -First 1
    if ($service) { return $service.Matches[0].Groups[1].Value }
}

function Test-DuplicateDisplay {
    [uint32]$paths = 0
    [uint32]$modes = 0
    if ([TabletProjection]::GetDisplayConfigBufferSizes(2, [ref]$paths, [ref]$modes) -ne 0 -or $paths -ne 2) { return $false }
    if ([Windows.Forms.Screen]::AllScreens.Count -eq 1) { return $true }
    # Only change the topology when Windows sees the laptop and tablet pair.
    [void][TabletProjection]::SetDisplayConfig(0, [IntPtr]::Zero, 0, [IntPtr]::Zero, 0x82)
    return $false
}

$mutex = [Threading.Mutex]::new($false, 'Local\RecordlyTabletUsb')
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { return }
    $transport = $null
    $lastLaunch = [datetime]::MinValue
    $armedService = $null
    do {
        $attached = Get-TabletTransport
        if ($attached -ne $transport) {
            $transport = $attached
            $lastLaunch = [datetime]::MinValue
            $armedService = $null
        }
        if ($transport) {
            if (!$armedService -and ($lastLaunch -eq [datetime]::MinValue -or (!$Once -and (Get-Date) - $lastLaunch -ge [timespan]::FromSeconds(25)))) {
                Invoke-TabletAdb shell am start -n 'local.tab.chromeink/.MainActivity' | Out-Null
                $lastLaunch = Get-Date
            }
            $service = Get-PenServiceId
            if ($service -and $service -ne $armedService -and (Test-ViewerOpen) -and (Test-DuplicateDisplay)) {
                if (!(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 18767 -State Listen -ErrorAction SilentlyContinue)) {
                    if ($RecordlyExe) {
                        Start-Process -FilePath $RecordlyExe -ArgumentList '--tablet-pen',"--tablet-serial=$Serial"
                    } else {
                        Start-Process -FilePath $RecordlyShortcut
                    }
                }
                Invoke-TabletAdb shell am broadcast -a 'local.tab.chromeink.ARM_DRAW' -p 'local.tab.chromeink' | Out-Null
                $armedService = $service
                Write-Output 'Recordly Tablet Pen opened the duplicated Windows display.'
                if ($Once) { return }
            }
        }
        if ($Once -and (!$transport -or ((Get-Date) - $lastLaunch -ge [timespan]::FromSeconds(22)))) {
            throw 'The authorized tablet or its automatic spacedesk display connection is unavailable.'
        }
        Start-Sleep -Seconds 2
    } while ($true)
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
