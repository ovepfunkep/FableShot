#requires -Version 7.3
# Exercise real PNG/hash validation and the reporting path with a trace fixture.
# Optional -Replay also exercises the actual native contact tracer on an empty face.
param([string]$Replay, [string]$ReferencePython)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/../tools/ridge_trace.ps1"
$batch = Join-Path $PSScriptRoot '../tools/replay_ridge.ps1'
function Assert-RidgeTest($Pass, $Message) {
    if (!$Pass) { throw $Message }
}
function Assert-BatchRefusal($Options, $Pattern) {
    try { & $batch @Options }
    catch { if ($_.Exception.Message -match $Pattern) { return }; throw }
    throw "Expected refusal matching $Pattern"
}
$pixel = ConvertTo-RidgePixel @{height=960;orientation=90;crop=@{x=128;y=0}} @{x=625.5;y=535.5}
Assert-RidgeTest (($pixel -join ',') -eq '296,625') 'Sensor edge to crop centre'
$notes = Get-Content -LiteralPath "$PSScriptRoot/../tools/ridge_real_01.json" -Raw | ConvertFrom-Json
Assert-RidgeTest ($notes.Count -eq 6 -and @($notes.bgrSha256 | Sort-Object -Unique).Count -eq 6 -and
    !($notes.bgrSha256 -cnotmatch '^[a-f0-9]{64}$')) 'REAL-01 fingerprints'
$obs = @{candidates=@();cam05=@{unassigned=@(@{point=@{x=640.5;y=559.5}},@{point=@{x=625.5;y=535.5}})}}
Assert-RidgeTest (Test-RidgeObservation $notes[0] $obs) 'Unordered device points'
$obs.cam05.unassigned[0].point.x++
Assert-RidgeTest (!(Test-RidgeObservation $notes[0] $obs)) 'Device coordinate drift'
$empty = @{replay=@{candidates=@();mode='ridge'};trace=@{directed_axes=@();paired_axes=@();tracks=@();inspect=@();reconcile=@()}}
Assert-RidgeTest ((Get-RidgeReport $empty @()).path -eq 'no_seed') 'Zero seeds'
$empty.trace.paired_axes = @(@{})
Assert-RidgeTest ((Get-RidgeReport $empty @()).path -eq 'no_track') 'Seed without tracks'
$pairs = @(Get-RidgePairs @(1,@(0,0),@(100,0),4,@(1,0)) @(
    @(1,@(100,0),@(1,0)), @(1,@(56,0),@(1,0)), @(1,@(1,0),@(0,1)),
    @(1,@(0,20),@(1,0)), @(1,@(55,0),@(1,0))
))
Assert-RidgeTest (($pairs.reject -join ',') -eq 'zero_span,endpoint_distance,cap_direction,track_direction' -and
    !$pairs[4].reject.Count) 'Reconcile geometric gates'

Add-Type -AssemblyName System.Drawing
$root = Join-Path ([IO.Path]::GetTempPath()) ('cam05-ridge-' + [guid]::NewGuid())
$archive = Join-Path $root 'input files'
$session = Join-Path $archive 'cases/test/session'
$png = Join-Path $session 'capture-7.png'
$json = Join-Path $archive 'cases/test/case.json'
$fixture = Join-Path $root 'fixture.ps1'
$out = Join-Path $root 'report'
New-Item -ItemType Directory -Path $session | Out-Null
try {
    $bmp = [Drawing.Bitmap]::new(704,1280)
    $g = [Drawing.Graphics]::FromImage($bmp)
    try {
        $g.Clear([Drawing.Color]::White)
        $colors = @(0xffffff,0x000000,0x2087d2,0xd4322d,0xe1d21e)
        for ($i=0; $i -lt 5; $i++) {
            $r = 300-60*$i
            $brush = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(-16777216 -bor $colors[$i]))
            try { $g.FillEllipse($brush,(352-$r),(640-$r),(2*$r),(2*$r)) }
            finally { $brush.Dispose() }
        }
        $g.Flush()
        $bmp.Save($png,[Drawing.Imaging.ImageFormat]::Png)
    } finally { $g.Dispose(); $bmp.Dispose() }
    $cam = @{ status='ok'; reason=$null; mode='ridge'; test=$false; requestId='7'; unassigned=@(
        @{id='1';point=@{x=40.5;y=780.5}},@{id='2';point=@{x=50.5;y=791.5}}
    ) }
    $o = @{ sessionId='session'; frameId='capture-7'; engineVersion='cam05-reference/1.0.0'; cam05=$cam
        image=@{width=1280;height=960;orientation=90;crop=@{x=128;y=0;width=704;height=1280}}
        candidates=@(); timingsMs=@{total=10}; calibration=@{quality='usable'} }
    $case = @{target=@{profileId='wa-indoor-outer-v1';diameterMm=400;shaftDiameterMm=6}
        attempts=@(@{sessionId='session';observations=@($o);missingFrames=0
            frames=@(@{frameId='capture-7';pngBytes=(Get-Item -LiteralPath $png).Length})})}
    $case | ConvertTo-Json -Depth 15 | Set-Content -LiteralPath $json
    $decoded = & "$PSScriptRoot/../tools/replay_mobile.ps1" -Png $png -Metadata $json -InspectOnly
    $cam.bgrSha256 = $decoded.bgrSha256
    $case | ConvertTo-Json -Depth 15 | Set-Content -LiteralPath $json

    # Final order reversed relative to the tracks, as in resolveRidgeOverlaps.
    @'
if ($args[5] -ne '--contact-stages' -or (Get-Item -LiteralPath $args[4]).Length -ne 704*1280*3) { throw 'Wrong CLI' }
$dir = $args[6]
New-Item -ItemType Directory -Path $dir | Out-Null
$dir | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'trace-path')
'temporary' | Set-Content -LiteralPath (Join-Path $dir 'work-0001.bgr')
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'fail')) { throw 'trace failed' }
@(
'{"stage":"directed_axes","call":1,"value":[]}'
'{"stage":"paired_axes","call":1,"value":[{"shaft_ends":[{"original_px":[160,50]},{"original_px":[50,50]}]}]}'
'{"stage":"tracks","call":1,"value":[[60,[50,50],[160,50],4,[1,0]],[50,[51,50],[51,140],4,[0,1]]]}'
'{"stage":"inspect","call":1,"value":[[90,[40,50],[1,0],4,[160,50]],[85,[51,40],[0,1],4,[51,140]]]}'
'{"stage":"reconcile","call":1,"value":[{"border":[51,140],"end":[51,40],"state":"visible_unassigned","estimated_score":8},{"border":[160,50],"end":[40,50],"state":"visible_unassigned"}]}'
) | Set-Content -LiteralPath (Join-Path $dir 'directed.jsonl')
$global:LASTEXITCODE=0
'{"abi":1,"engine":"cam05-reference/1.0.0","status":"ok","reason":null,"mode":"ridge","image":{"width":704,"height":1280},"calibration":{"scoringEligible":true,"H":[0.005,0,-0.45,0,0.005,-0.45,0,0,1],"uncertaintyR":0.01},"candidates":[{"id":1,"contactState":"visible_unassigned","axisPx":[[51,140],[51,40]]},{"id":2,"contactState":"visible_unassigned","axisPx":[[160,50],[40,50]]}]}'
'@ | Set-Content -LiteralPath $fixture
    $options = @{ ArchiveRoot=$archive; Replay=$fixture; OutDir=$out; CompareReplay=$fixture }
    if ($ReferencePython) { $options.ReferencePython = $ReferencePython }
    Assert-BatchRefusal ($options + @{RequireRealSix=$true}) 'unexpected frame'
    & $batch @options
    Assert-BatchRefusal $options 'new local'
    $summary = @(Import-Csv -LiteralPath (Join-Path $out 'summary.csv'))
    Assert-RidgeTest ($summary.Count -eq 2 -and $summary[0].visible -eq '0' -and
        $summary[0].ridgePath -eq 'unassigned_without_visible' -and
        $summary[0].unassigned -eq '2' -and $summary[0].firstDifference -eq 'same') 'Batch counts'
    $prefix = Join-Path $out $decoded.bgrSha256
    $text = Get-Content -LiteralPath "$prefix.json" -Raw
    $report = ($text | ConvertFrom-Json).runs.baseline
    if ($ReferencePython) {
        Assert-RidgeTest ($report.reference.matchesFinalGeometry -and
            ($report.reference.choices.beforeOverlap -join ',') -eq '0,1') 'Reference comparison'
    }
    Assert-RidgeTest ($report.associations[0].visibleCap -eq 0 -and $report.associations[0].shiftPx -eq 10 -and
        $report.associations[0].sharedInitial[0].track -eq 1 -and $report.deviceComparison[0].endpointDeltaPx -eq 0) 'Shared raw end and reordered output'
    $svg = [xml](Get-Content -LiteralPath "$prefix.baseline.svg" -Raw)
    Assert-RidgeTest ($svg.svg.width -eq 704 -and $svg.OuterXml.Contains('51.5') -and
        $svg.OuterXml -notmatch 'href|<image' -and $text -notmatch 'score|trace-path|capture-7') 'Geometry only'
    Assert-RidgeTest (!(Test-Path -LiteralPath (Get-Content -LiteralPath "$root/trace-path"))) 'Temporary maps leaked'
    $different = Join-Path $root 'different.ps1'
    (Get-Content -LiteralPath $fixture -Raw).Replace('[90,[40,50]', '[89,[40,50]') | Set-Content -LiteralPath $different
    $options.CompareReplay = $different
    $options.OutDir = Join-Path $root 'comparison'
    & $batch @options
    $changed = Import-Csv -LiteralPath (Join-Path $options.OutDir 'summary.csv')
    Assert-RidgeTest ($changed[0].firstDifference -eq 'caps') 'Same final geometry, changed contact rank'
    $dupe = Join-Path $archive 'cases/duplicate'
    Copy-Item -LiteralPath (Join-Path $archive 'cases/test') -Destination $dupe -Recurse
    $options.OutDir = Join-Path $root 'duplicates'
    Assert-BatchRefusal $options 'Duplicate decoded BGR'
    Remove-Item -LiteralPath "$dupe/session/capture-7.png"
    Assert-BatchRefusal $options 'one exported'
    Remove-Item -LiteralPath "$dupe/session","$dupe/case.json",$dupe
    New-Item -ItemType File -Path "$root/fail" | Out-Null
    $options.OutDir = Join-Path $root 'failure'
    Assert-BatchRefusal $options 'trace failed'
    Assert-RidgeTest (!(Test-Path -LiteralPath (Get-Content -LiteralPath "$root/trace-path"))) 'Failed trace leaked'
    Write-Output 'Ridge geometry, batch and cleanup fixture passed.'
    if ($Replay) {
        $real = Join-Path $root 'native'
        & $batch -ArchiveRoot $archive -Replay $Replay -OutDir $real
        $r = Import-Csv -LiteralPath "$real/summary.csv"
        Assert-RidgeTest ($r.mode -eq 'ridge' -and $r.tracks -eq '0' -and $r.caps -eq '0') 'Empty native ridge'
        Write-Output 'Native empty face passed.'
    }
} finally {
    $dir = Get-Item -LiteralPath $root
    if ($dir.Parent.FullName -eq [IO.Path]::GetTempPath().TrimEnd('\') -and $dir.Name -like 'cam05-ridge-*') {
        Remove-Item -LiteralPath $dir.FullName -Recurse -Force
    }
}
