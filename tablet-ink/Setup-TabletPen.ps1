$ErrorActionPreference = 'Stop'

function Get-AndroidPlatformTools {
    $folder = Join-Path $env:LOCALAPPDATA 'Recordly\tablet-tools'
    $managedAdb = Join-Path $folder 'platform-tools\adb.exe'
    $paths = @($env:RECORDLY_ADB_PATH)
    foreach ($sdk in @($env:ANDROID_SDK_ROOT, $env:ANDROID_HOME, (Join-Path $env:LOCALAPPDATA 'Android\Sdk'))) {
        if ($sdk) { $paths += Join-Path $sdk 'platform-tools\adb.exe' }
    }
    $paths += $managedAdb
    $existing = $paths | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
    if ($existing) { return $existing }

    Write-Host 'Downloading Android platform-tools from Google.'
    $tempDir = Join-Path ([IO.Path]::GetTempPath()) ('Recordly-AndroidTools-' + [guid]::NewGuid().ToString('N'))
    [void](New-Item -ItemType Directory -Path $tempDir)
    try {
        $archive = Join-Path $tempDir 'platform-tools.zip'
        Invoke-WebRequest -UseBasicParsing -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $archive
        Expand-Archive -LiteralPath $archive -DestinationPath $tempDir
        $extracted = Join-Path $tempDir 'platform-tools'
        if (!(Test-Path -LiteralPath (Join-Path $extracted 'adb.exe') -PathType Leaf)) {
            throw 'The platform-tools download did not contain adb.exe.'
        }
        $target = Join-Path $folder 'platform-tools'
        [void](New-Item -ItemType Directory -Force -Path $target)
        Copy-Item -Path (Join-Path $extracted '*') -Destination $target -Recurse -Force
        return $managedAdb
    } finally {
        $resolved = (Resolve-Path -LiteralPath $tempDir).Path
        if ([string]::Equals($resolved, $tempDir, [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}

function Install-TabletPenVideoTools([string]$Resources) {
    $target = Join-Path $env:LOCALAPPDATA 'Recordly\tablet-tools\ffmpeg'
    $candidates = @(
        (Join-Path $Resources 'app.asar.unpacked\node_modules\ffmpeg-static\ffmpeg.exe'),
        (Join-Path $target 'bin\ffmpeg.exe'),
        (Get-Command ffmpeg.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
    )
    foreach ($binary in $candidates) {
        if ($binary -and (Test-Path -LiteralPath $binary) -and (& $binary -hide_banner -filters | Select-String '^\s*[TSC.]+\s+ass\s')) { return }
    }
    Write-Host 'Downloading the FFmpeg Windows build used to save pen strokes.'
    $tempDir = Join-Path ([IO.Path]::GetTempPath()) ('Recordly-VideoTools-' + [guid]::NewGuid().ToString('N'))
    [void](New-Item -ItemType Directory -Path $tempDir)
    try {
        $archive = Join-Path $tempDir 'ffmpeg.zip'
        Invoke-WebRequest -UseBasicParsing -Uri 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $archive
        Expand-Archive -LiteralPath $archive -DestinationPath $tempDir
        $extract = Get-ChildItem -LiteralPath $tempDir -Directory | Where-Object {
            Test-Path -LiteralPath (Join-Path $_.FullName 'bin\ffmpeg.exe')
        } | Select-Object -First 1
        if (!$extract) { throw 'The video tools download did not contain ffmpeg.exe.' }
        $candidate = Join-Path $extract.FullName 'bin\ffmpeg.exe'
        if (!(& $candidate -hide_banner -filters | Select-String '^\s*[TSC.]+\s+ass\s')) {
            throw 'The downloaded FFmpeg build does not support recording ink.'
        }
        [void](New-Item -ItemType Directory -Force -Path $target)
        Copy-Item -Path (Join-Path $extract.FullName '*') -Destination $target -Recurse -Force
    } finally {
        $resolved = (Resolve-Path -LiteralPath $tempDir).Path
        if ([string]::Equals($resolved, $tempDir, [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}

try {
    $recordly = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'Recordly.exe'
    $apk = Join-Path $PSScriptRoot 'Recordly Tablet Pen.apk'
    $watcher = Join-Path $PSScriptRoot 'Watch-TabletUsb.ps1'
    foreach ($required in @($recordly, $apk, $watcher)) {
        if (!(Test-Path -LiteralPath $required -PathType Leaf)) { throw 'Run this setup from the installed Recordly Start menu shortcut.' }
    }

    $adb = Get-AndroidPlatformTools
    $serial = & $adb -d get-serialno
    if ($LASTEXITCODE -or !$serial) {
        throw 'Connect one unlocked tablet by USB. Enable USB debugging, allow this PC on the tablet, then open this setup again.'
    }
    if ($serial -notmatch '^[a-zA-Z0-9_.-]+$') { throw 'Android reported an unexpected USB device identifier.' }
    Install-TabletPenVideoTools (Split-Path -Parent $PSScriptRoot)
    & $adb -s $serial install -r $apk
    if ($LASTEXITCODE) { throw 'Android could not install the Recordly Tablet Pen update. Check the message above.' }

    $powershell = Join-Path $PSHOME 'powershell.exe'
    $arguments = '-NoProfile -ExecutionPolicy Bypass -NonInteractive -WindowStyle Hidden -File "{0}" -Serial {1} -RecordlyExe "{2}" -Adb "{3}"' -f $watcher, $serial, $recordly, $adb
    $startup = [Environment]::GetFolderPath('Startup')
    $shortcutPath = Join-Path $startup 'Recordly Tablet Pen Auto-launch.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $powershell
    $shortcut.Arguments = $arguments
    $shortcut.WorkingDirectory = $PSScriptRoot
    $shortcut.WindowStyle = 7
    $shortcut.Save()

    $oldShortcut = Join-Path $startup 'Recordly Tablet Pen USB.lnk'
    if (Test-Path -LiteralPath $oldShortcut) {
        $old = $shell.CreateShortcut($oldShortcut)
        if ($old.Arguments -match '(?i)Watch-TabletUsb\.ps1"?\s') { Remove-Item -LiteralPath $oldShortcut }
    }
    $sessionId = (Get-Process -Id $PID).SessionId
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe' AND SessionId=$sessionId" |
        Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match '(?i)-File\s+"[^"\r\n]+[\\/]Watch-TabletUsb\.ps1"' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId }
    Start-Process -FilePath $powershell -ArgumentList $arguments -WindowStyle Hidden

    if (!(Get-Service -Name spacedeskService -ErrorAction SilentlyContinue)) {
        Write-Host 'Install the spacedesk Windows DRIVER from https://www.spacedesk.net/ on this PC.'
    }
    $viewer = & $adb -s $serial shell pm path ph.spacedesk.beta
    if (!$viewer) { Write-Host 'Install spacedesk Viewer from Google Play on the tablet.' }
    $addresses = Get-NetIPConfiguration | Where-Object IPv4DefaultGateway |
        ForEach-Object { $_.IPv4Address.IPAddress } | Sort-Object -Unique
    if ($addresses) { Write-Host ('This PC''s local network address: ' + ($addresses -join ', ')) }
    Write-Host 'On the tablet, set spacedesk Connection to automatically connect to this PC''s local IP address.'
    Write-Host 'Open Recordly Tablet Pen once to grant its overlay permission if Android asks.'
    Write-Host 'Windows will now start the paired tablet setup when it connects by USB.'
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
}
