param([switch]$CreateShortcut)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$url = 'http://127.0.0.1:8765/'
$port = 8765

function Test-Lab {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2
        return ($response.StatusCode -eq 200 -and $response.Content -match '<title>FableShot Vision Lab</title>')
    } catch { return $false }
}
function Test-Port {
    $client = New-Object System.Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $port); return $true }
    catch { return $false }
    finally { $client.Dispose() }
}
function Test-Python([string]$exe) {
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { return $false }
    try {
        & $exe -c "import struct,sys; sys.exit(0 if sys.version_info[:2] in ((3,11),(3,12)) and struct.calcsize('P') == 8 else 1)" 2>$null | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch { return $false }
}
function Test-Dependencies([string]$exe) {
    try {
        & $exe -c "import cv2,numpy,PIL; from importlib.metadata import version; import sys; sys.exit(0 if (version('numpy'),version('opencv-python'),version('Pillow')) == ('2.2.6','4.12.0.88','11.3.0') else 1)" 2>$null | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch { return $false }
}

$server = $null
try {
    if ($CreateShortcut) {
        $desktop = [Environment]::GetFolderPath('Desktop')
        if (-not (Test-Path -LiteralPath $desktop -PathType Container)) { throw 'Desktop folder not found.' }
        $target = (Get-Item -LiteralPath (Join-Path $PSHOME 'powershell.exe')).FullName
        # The Shell Link COM API may normalize or lose non-ASCII arguments.
        # Keep the Cyrillic project path inside a UTF-16LE encoded command.
        $launcher = (Get-Item -LiteralPath $PSCommandPath).FullName
        $command = "& '" + $launcher.Replace("'", "''") + "'"
        $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
        $arguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand ' + $encoded
        $shell = New-Object -ComObject WScript.Shell
        $linkPath = Join-Path $desktop 'FableShot Vision Lab.lnk'
        $link = $shell.CreateShortcut($linkPath)
        $link.TargetPath = $target
        $link.Arguments = $arguments
        $link.WorkingDirectory = $root
        $link.Description = 'Start the local FableShot Vision Lab'
        $link.Save()
        $saved = $shell.CreateShortcut($linkPath)
        $actualTarget = [Environment]::ExpandEnvironmentVariables($saved.TargetPath)
        if (-not (Test-Path -LiteralPath $actualTarget -PathType Leaf)) {
            throw "Shortcut executable not found: $actualTarget"
        }
        $actualTarget = (Get-Item -LiteralPath $actualTarget).FullName
        if (-not [string]::Equals($actualTarget, $target, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Shortcut executable differs: expected '$target', saved '$actualTarget'."
        }
        $actualArgs = $saved.Arguments.Trim()
        $prefix = '-NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand '
        if (-not $actualArgs.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Shortcut command prefix was not preserved.'
        }
        $actualEncoded = $actualArgs.Substring($prefix.Length).Trim().Trim([char]34)
        if (-not [string]::Equals($actualEncoded, $encoded, [StringComparison]::Ordinal)) {
            throw 'Shortcut command payload was not preserved.'
        }
        Write-Host "Created: $linkPath"
        exit 0
    }

    if (Test-Lab) { Start-Process $url; exit 0 }
    if (Test-Port) { throw "Port $port is already used by another application." }

    $data = Join-Path $env:LOCALAPPDATA 'FableShot\VisionLab'
    $venv = Join-Path $data 'venv'
    $python = Join-Path $venv 'Scripts\python.exe'
    $legacy = Join-Path $env:LOCALAPPDATA 'FableShot\vision-venv\Scripts\python.exe'
    New-Item -ItemType Directory -Force -Path $data | Out-Null
    if (-not (Test-Python $python)) {
        if (Test-Python $legacy) { $python = $legacy }
        else {
            $base = $null
            $py = Get-Command py.exe -CommandType Application -ErrorAction SilentlyContinue
            if ($py) {
                foreach ($version in @('-3.12','-3.11')) {
                    try {
                        $candidate = & $py.Source $version -c 'import sys; print(sys.executable)' 2>$null
                        if ($LASTEXITCODE -eq 0 -and $candidate -and (Test-Python ([string]$candidate))) {
                            $base = [string]$candidate; break
                        }
                    } catch {}
                }
            }
            if (-not $base) {
                foreach ($command in @(Get-Command python.exe,python3.exe -CommandType Application -ErrorAction SilentlyContinue)) {
                    if ($command.Source -like '*\WindowsApps\*') { continue }
                    if (Test-Python $command.Source) { $base = $command.Source; break }
                }
            }
            if (-not $base) {
                foreach ($version in @('312','311')) {
                    $candidate = Join-Path $env:LOCALAPPDATA "Programs\Python\Python$version\python.exe"
                    if (Test-Python $candidate) { $base = $candidate; break }
                }
            }
            if (-not $base) { throw 'Install 64-bit Python 3.11 or 3.12 and retry.' }
            Write-Host "Creating Vision Lab environment with $base"
            & $base -m venv $venv
            if ($LASTEXITCODE -ne 0 -or -not (Test-Python $python)) { throw 'Could not create Python environment.' }
        }
    }
    if (-not (Test-Dependencies $python)) {
        Write-Host 'Installing Vision Lab dependencies...'
        & $python -m pip install -r (Join-Path $root 'requirements.txt')
        if ($LASTEXITCODE -ne 0 -or -not (Test-Dependencies $python)) { throw 'Vision Lab dependencies are not installed correctly.' }
    }
    if (Test-Lab) { Start-Process $url; exit 0 }
    if (Test-Port) { throw "Port $port is already occupied." }
    Write-Host "Starting Vision Lab at $url"
    $script = Join-Path $root 'cam01.py'
    $serverArgs = '-B "' + $script + '" serve --port ' + $port + ' --scratch "' + $data + '"'
    $server = Start-Process -FilePath $python -ArgumentList $serverArgs -WorkingDirectory $root -NoNewWindow -PassThru
    $ready = $false
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    while ([DateTime]::UtcNow -lt $deadline) {
        $server.Refresh()
        if ($server.HasExited) { throw "Vision Lab stopped with exit code $($server.ExitCode)." }
        if (Test-Lab) { $ready = $true; break }
        Start-Sleep -Milliseconds 400
    }
    if (-not $ready) { throw 'Vision Lab did not respond before startup timeout.' }
    Start-Process $url
    Write-Host 'Keep this window open. Press Ctrl+C to stop the server.'
    $server.WaitForExit()
    if ($server.ExitCode -ne 0) { throw "Vision Lab stopped with exit code $($server.ExitCode)." }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    if (-not $CreateShortcut) { Read-Host 'Press Enter to close' | Out-Null }
    exit 1
} finally {
    if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -ErrorAction SilentlyContinue }
}
