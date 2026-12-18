#requires -Version 7.2
# Windows. Supply a single exported PNG in its original session folder and its case.json.
[CmdletBinding(DefaultParameterSetName='Replay')]
param(
    [Parameter(Mandatory)][string]$Png,
    [Parameter(Mandatory)][string]$Metadata,
    [Parameter(Mandatory, ParameterSetName='Replay')][string]$Replay,
    [Parameter(ParameterSetName='Replay')][switch]$Stages,
    [Parameter(ParameterSetName='Replay')][switch]$ContactTrace,
    [Parameter(Mandatory, ParameterSetName='Inspect')][switch]$InspectOnly
)
$ErrorActionPreference = 'Stop'
if ($Stages -and $ContactTrace) { throw 'Choose either persistent registration stages or transient contact trace.' }
if (!$IsWindows) { throw 'This decoder requires System.Drawing on Windows.' }
Add-Type -AssemblyName System.Drawing
$file = Get-Item -LiteralPath $Png
$json = Get-Item -LiteralPath $Metadata
if ($file.Length -gt 5MB -or $json.Length -gt 6MB) { throw 'Diagnostic file exceeds export limits.' }
$case = Get-Content -LiteralPath $json.FullName -Raw -Encoding utf8 | ConvertFrom-Json
if ($case.target.profileId -cne 'wa-indoor-outer-v1' -or $case.target.diameterMm -ne 400 -or
    $case.target.shaftDiameterMm -ne 6) { throw 'ABI 1 requires a 400 mm face and 6 mm shaft.' }
$attempts = @($case.attempts | Where-Object { $_.sessionId -ceq $file.Directory.Name })
if ($attempts.Count -ne 1) { throw 'Expected the original session folder from the export.' }
$attempt = $attempts[0]
if ($attempt.observations.Count -ne 1 -or $attempt.frames.Count -ne 1 -or $attempt.missingFrames -ne 0) {
    throw "Incomplete CAM-05 attempt ($($attempt.frameError))."
}
$o = $attempt.observations[0]
$cam = $o.cam05
$frame = $attempt.frames[0]
if ($o.engineVersion -cne 'cam05-reference/1.0.0' -or $cam.test -ne $false -or
    $o.sessionId -cne $attempt.sessionId -or $o.frameId -cne "capture-$($cam.requestId)" -or
    $frame.frameId -cne $o.frameId -or $file.Name -cne "$($o.frameId).png" -or
    $frame.pngBytes -ne $file.Length -or ($null -ne $cam.pngBytes -and $cam.pngBytes -ne $file.Length)) {
    throw 'Wrong backend, request or PNG length.'
}
$crop = $o.image.crop
$w = [int]$crop.width
$h = [int]$crop.height
# Bound the raster before decoding. The PNG is already upright and cropped.
$bytes = [IO.File]::ReadAllBytes($file.FullName)
if ($bytes.Length -lt 57 -or [Convert]::ToHexString($bytes,0,16) -cne '89504E470D0A1A0A0000000D49484452' -or
    [Convert]::ToHexString($bytes,16,8) -cne ('{0:X8}{1:X8}' -f $w,$h) -or
    [Convert]::ToHexString($bytes,$bytes.Length-12,12) -cne '0000000049454E44AE426082' -or
    $bytes[24] -ne 8 -or $bytes[25] -notin 2,6 -or $w -lt 32 -or $h -lt 32 -or
    $w -gt 8192 -or $h -gt 8192 -or $w*$h -gt 1280*960) { throw 'Invalid PNG or crop mismatch.' }
$stride = 3*$w
$bgr = [byte[]]::new($stride*$h)
$stream = [IO.MemoryStream]::new($bytes, $false)
try {
    $bitmap = [Drawing.Image]::FromStream($stream, $false, $true)
    try {
        $rect = [Drawing.Rectangle]::new(0,0,$w,$h)
        $data = $bitmap.LockBits($rect, [Drawing.Imaging.ImageLockMode]::ReadOnly, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
        try {
            # GDI+ 24bppRgb memory is B,G,R with DWORD-aligned scanlines.
            for ($y=0; $y -lt $h; $y++) {
                [Runtime.InteropServices.Marshal]::Copy([IntPtr]::Add($data.Scan0, $y*$data.Stride), $bgr, $y*$stride, $stride)
            }
        } finally { $bitmap.UnlockBits($data) }
    } finally { $bitmap.Dispose() }
} finally { $stream.Dispose() }
$hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bgr)).ToLowerInvariant()
if ($null -ne $cam.bgrSha256 -and $hash -cne $cam.bgrSha256) { throw 'BGR SHA-256 mismatch.' }
$result = [ordered]@{
    engine = $o.engineVersion; width = $w; height = $h; orientation = $o.image.orientation
    bgrSha256 = $hash; verifiedAgainstDevice = $null -ne $cam.bgrSha256
    device = @{ status=$cam.status; reason=$cam.reason; mode=$cam.mode; quality=$o.calibration.quality
        candidates=$o.candidates.Count + $cam.unassigned.Count; timingsMs=$o.timingsMs }
}
if (!$InspectOnly) {
    $exe = (Get-Item -LiteralPath $Replay).FullName
    $raw = [IO.Path]::GetTempFileName()
    $traceDir = $null
    try {
        [IO.File]::WriteAllBytes($raw, $bgr)
        $arguments = @('frame', $w, $h, $stride, $raw)
        if ($Stages) {
            $result.stages = Join-Path ([IO.Path]::GetTempPath()) ('cam05-' + [guid]::NewGuid())
            $arguments += @('--stages', $result.stages)
        } elseif ($ContactTrace) {
            $traceDir = $raw + '.trace'
            $arguments += @('--contact-stages', $traceDir)
        }
        $reply = & $exe @arguments
        if ($LASTEXITCODE) { throw "cam05_replay exited with $LASTEXITCODE" }
        $native = $reply | ConvertFrom-Json
        if ($native.abi -ne 1 -or $native.engine -cne $o.engineVersion -or $native.image.width -ne $w -or
            $native.image.height -ne $h -or $native.status -notin 'ok','unregistered') {
            throw "Unexpected native reply ($($native.status), $($native.reason))."
        }
        $result.replay = $native
        if ($ContactTrace) {
            # Retain geometry only. Work rasters and paper maps stay in TEMP.
            $result.trace = @{}
            foreach ($line in [IO.File]::ReadLines((Join-Path $traceDir 'directed.jsonl'))) {
                if ($line -notmatch '^\{"stage":"(directed_axes|paired_axes|tracks|inspect|reconcile)"') { continue }
                $event = ConvertFrom-Json -InputObject $line
                if ($event.call -ne 1 -or $event.value -isnot [array]) { throw 'Invalid contact trace.' }
                $result.trace.Add($event.stage, $event.value)
            }
        }
        $result.sameOutcome = $native.status -ceq $cam.status -and $native.reason -ceq $cam.reason -and
            $native.mode -ceq $cam.mode -and $native.candidates.Count -eq $result.device.candidates
    } finally {
        Remove-Item -LiteralPath $raw -ErrorAction Stop
        if ($traceDir -and (Test-Path -LiteralPath $traceDir -PathType Container)) {
            # Only the flat directory adjacent to our unique temporary file.
            $dir = Get-Item -LiteralPath $traceDir
            if ($dir.Parent.FullName -ne [IO.Path]::GetDirectoryName($raw) -or
                $dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe trace directory.' }
            Get-ChildItem -LiteralPath $dir.FullName -File | Remove-Item
            [IO.Directory]::Delete($dir.FullName)
        }
    }
}
[pscustomobject]$result
