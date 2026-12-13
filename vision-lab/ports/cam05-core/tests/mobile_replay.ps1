#requires -Version 7.3
# With -Replay, exercise the host ABI too. Otherwise test just the diagnostic reader.
param([string]$Replay)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$reader = Join-Path $PSScriptRoot '../tools/replay_mobile.ps1'
$root = Join-Path ([IO.Path]::GetTempPath()) ('cam05-test-' + [guid]::NewGuid())
$session = [guid]::NewGuid().ToString()
$directory = Join-Path $root $session
$png = Join-Path $directory 'capture-7.png'
$json = Join-Path $root 'case.json'
$files = @{ Png=$png; Metadata=$json }
$width = 718 # nontrivial GDI row padding
$height = 1280
$cam = @{ requestId='7'; test=$false; mode=$null; status='unregistered'; reason='no_supported_arc_model'; unassigned=@() }
$observation = @{
    sessionId=$session; frameId='capture-7'; engineVersion='cam05-reference/1.0.0'; cam05=$cam
    image=@{ width=1280; height=960; orientation=90; crop=@{ x=120; y=0; width=$width; height=$height }; originalToPaper=$null }
    candidates=@(); timingsMs=@{ total=15; registration=14; axes=0; contacts=0 }
    calibration=@{ quality='unregistered'; uncertaintyRadius=$null }
}
$frame = @{ frameId='capture-7' }
$metadata = @{ target=@{ profileId='wa-indoor-outer-v1'; diameterMm=400; shaftDiameterMm=6 }
    attempts=@(@{ sessionId=$session; observations=@($observation); frames=@($frame); missingFrames=0 }) }
function Write-TestMetadata {
    $metadata | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $json -Encoding utf8
}
function Assert-ReaderRefusal([string]$pattern) {
    Write-TestMetadata
    try { & $reader @files -InspectOnly | Out-Null }
    catch { if ($_.Exception.Message -match $pattern) { return }; throw }
    throw "Reader accepted invalid data ($pattern)"
}
function Write-TestScene([string]$scene) {
    $bitmap = [Drawing.Bitmap]::new($width, $height)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.Clear([Drawing.Color]::White)
        $centers = if ($scene -eq 'multiple') { 320,960 } else { 640 }
        $colors = @(0xffffff,0x000000,0x2087d2,0xd4322d,0xe1d21e)
        if ($scene -eq 'screen') { $colors = @(0xfffdf3,0x212632,0x4879bb,0xb64c51,0xe3bd53) }
        if ($scene -ne 'empty') {
            foreach ($cy in $centers) {
                for ($i=0; $i -lt 5; $i++) {
                    $r = 300-60*$i
                    $brush = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(-16777216 -bor $colors[$i]))
                    $rx = if ($scene -eq 'screen') { [int]($r*.81) } else { $r }
                    $cx = if ($scene -eq 'partial') { -110 } else { 359 }
                    try { $graphics.FillEllipse($brush, ($cx-$rx), ($cy-$r), (2*$rx), (2*$r)) }
                    finally { $brush.Dispose() }
                }
            }
        }
        if ($scene -eq 'screen') {
            $pen = [Drawing.Pen]::new([Drawing.Color]::FromArgb(34,30,30,70))
            try {
                for ($y=0; $y -lt $height; $y+=4) { $graphics.DrawLine($pen,0,$y,$width,($y+13)) }
                for ($y=0; $y -lt $height; $y+=5) { $graphics.DrawLine($pen,0,$y,$width,($y-9)) }
            } finally { $pen.Dispose() }
        }
        $graphics.Flush()
        $bitmap.SetPixel(0,0,[Drawing.Color]::FromArgb(255,17,29,43))
        $bitmap.Save($png,[Drawing.Imaging.ImageFormat]::Png)
    } finally { $graphics.Dispose(); $bitmap.Dispose() }
    $frame.pngBytes = (Get-Item -LiteralPath $png).Length
    Write-TestMetadata
}
New-Item -ItemType Directory -Path $directory | Out-Null
try {
    Write-TestScene empty
    $raw = [byte[]]::new(3*$width*$height)
    [Array]::Fill[byte]($raw,255)
    $raw[0]=43; $raw[1]=29; $raw[2]=17
    $expected = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($raw)).ToLowerInvariant()
    $legacy = & $reader @files -InspectOnly
    if ($legacy.verifiedAgainstDevice -or $legacy.bgrSha256 -cne $expected) { throw 'Legacy BGR mismatch' }
    $cam.bgrSha256 = '0'*64
    Assert-ReaderRefusal 'SHA-256'
    $cam.bgrSha256 = $expected
    $cam.pngBytes = $frame.pngBytes
    Write-TestMetadata
    $checked = & $reader @files -InspectOnly
    if (!$checked.verifiedAgainstDevice -or $checked.device.reason -ne 'no_supported_arc_model') { throw 'Missing refusal evidence' }
    $cam.pngBytes++
    Assert-ReaderRefusal 'length'
    $cam.Remove('pngBytes')
    $cam.Remove('bgrSha256')
    $observation.image.crop.width++
    Assert-ReaderRefusal 'crop mismatch'
    $observation.image.crop.width--
    $cam.test=$true
    Assert-ReaderRefusal 'backend'
    $cam.test=$false
    $metadata.target.shaftDiameterMm=7
    Assert-ReaderRefusal '6 mm'
    $metadata.target.shaftDiameterMm=6
    $hashes = @{}
    foreach ($scene in 'empty','single','multiple','partial','screen') {
        Write-TestScene $scene
        $read = & $reader @files -InspectOnly
        if ($hashes.ContainsKey($read.bgrSha256)) { throw 'Duplicate scene' }
        $hashes[$read.bgrSha256]=$scene
        if ($Replay) {
            $result = & $reader @files -Replay $Replay
            $reply = $result.replay
            if ($reply.status -eq 'unregistered' -and ($reply.candidates.Count -or $reply.calibration.scoringEligible -or
                $null -ne $reply.calibration.H -or !$reply.reason)) { throw 'Scored a rejected calibration' }
            if ($scene -eq 'empty' -and !$result.sameOutcome) { throw 'Empty scene should be unregistered' }
            if ($scene -eq 'single' -and ($reply.status -ne 'ok' -or $reply.candidates.Count)) { throw 'Expected a calibrated empty face' }
            if ($scene -eq 'multiple' -and $reply.reason -ne 'multiple_supported_targets') { throw 'Ambiguous faces accepted' }
            if ($scene -eq 'partial' -and $reply.status -ne 'unregistered') { throw 'Accepted a sliver of a target' }
            Write-Output "$scene $($reply.status) $($reply.reason) $($reply.mode) candidates=$($reply.candidates.Count)"
        }
        Write-Output "$scene $($read.bgrSha256)"
    }
    if (!$Replay) { Write-Output 'Diagnostic reader passed. Native replay was not requested.' }
} finally {
    foreach ($path in $png,$json,$directory,$root) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
    }
}
