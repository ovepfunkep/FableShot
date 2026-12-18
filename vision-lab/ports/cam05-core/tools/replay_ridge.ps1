#requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ArchiveRoot,
    [Parameter(Mandatory)][string]$Replay,
    [Parameter(Mandatory)][string]$OutDir,
    [string]$CompareReplay,
    [string]$ReferencePython,
    [switch]$RequireRealSix
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/ridge_trace.ps1"
$reader = Join-Path $PSScriptRoot 'replay_mobile.ps1'
$known = @{}
foreach ($item in (Get-Content -LiteralPath "$PSScriptRoot/ridge_real_01.json" -Raw | ConvertFrom-Json)) {
    $known.Add($item.bgrSha256, $item)
}

function Assert-LocalItem($Item) {
    if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint -or $Item.FullName.StartsWith('\\')) {
        throw 'Use an extracted local directory without links.'
    }
}

function Get-MobileInputs($Root) {
    # Never resolve paths supplied in JSON. Match existing directory entries instead.
    $cases = Get-Item -LiteralPath (Join-Path $Root.FullName 'cases')
    Assert-LocalItem $cases
    foreach ($caseDir in (Get-ChildItem -LiteralPath $cases.FullName -Directory | Sort-Object Name)) {
        Assert-LocalItem $caseDir
        $json = Get-Item -LiteralPath (Join-Path $caseDir.FullName 'case.json')
        Assert-LocalItem $json
        if ($json.Length -gt 6MB) { throw 'Oversized case.json.' }
        $case = Get-Content -LiteralPath $json.FullName -Raw -Encoding utf8 | ConvertFrom-Json
        $folders = Get-ChildItem -LiteralPath $caseDir.FullName -Directory
        foreach ($attempt in $case.attempts) {
            $folder = @($folders | Where-Object Name -CEQ $attempt.sessionId)
            if ($folder.Count -ne 1) { throw 'Missing or ambiguous session folder.' }
            Assert-LocalItem $folder[0]
            $files = @(Get-ChildItem -LiteralPath $folder[0].FullName -File -Filter 'capture-*.png')
            if ($files.Count -ne 1) { throw 'Expected one exported CAM-05 PNG per attempt.' }
            Assert-LocalItem $files[0]
            $paths = @{ Png=$files[0].FullName; Metadata=$json.FullName }
            $info = & $reader @paths -InspectOnly
            $o = $attempt.observations[0]
            $im = $o.image
            if ($RequireRealSix -and (!$known.ContainsKey($info.bgrSha256) -or !$info.verifiedAgainstDevice -or
                $im.width -ne 1280 -or $im.height -ne 960 -or $im.orientation -ne 90 -or
                $im.crop.x -ne 128 -or $im.crop.y -ne 0 -or $info.width -ne 704 -or $info.height -ne 1280)) {
                throw 'Unexpected frame, unverified device hash or wrong geometry for REAL-01.'
            }
            [pscustomobject]@{ paths=$paths; hash=$info.bgrSha256; observation=$o }
        }
    }
}

function Compare-RidgeStages($A,$B) {
    foreach ($key in 'status','reason','eligible','matrix','uncertainty','directedAxes','mode','seeds','tracks','caps','final') {
        $left = ConvertTo-Json -InputObject $A[$key] -Depth 15 -Compress
        $right = ConvertTo-Json -InputObject $B[$key] -Depth 15 -Compress
        if ($left -cne $right) { return $key }
    }
    'same'
}

$root = Get-Item -LiteralPath $ArchiveRoot
Assert-LocalItem $root
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir)
if ((Test-Path -LiteralPath $out) -or $out.StartsWith('\\') -or
    $out.StartsWith($root.FullName.TrimEnd('\')+'\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a new local report directory outside the archive.'
}
$builds = [ordered]@{ baseline=$Replay }
if ($CompareReplay) { $builds.comparison = $CompareReplay }
$digests = @{}
foreach ($key in $builds.Keys) {
    $digests[$key] = (Get-FileHash -LiteralPath $builds[$key] -Algorithm SHA256).Hash.ToLowerInvariant()
}

$frames = @(Get-MobileInputs $root)
if (!$frames.Count -or ($RequireRealSix -and $frames.Count -ne 6)) { throw 'Unexpected number of frames.' }
if (@($frames.hash | Sort-Object -Unique).Count -ne $frames.Count) { throw 'Duplicate decoded BGR.' }
New-Item -ItemType Directory -Path $out | Out-Null
$summary = foreach ($frame in $frames) {
    $o = $frame.observation
    $hash = $frame.hash
    $note = $known[$hash]
    $matchesNote = Test-RidgeObservation $note $o
    $device = @(Get-RidgeDeviceRows $o)
    $prefix = Join-Path $out $hash
    $runs = [ordered]@{}
    $diff = $null
    foreach ($key in $builds.Keys) {
        $paths = $frame.paths
        $result = & $reader @paths -Replay $builds[$key] -ContactTrace
        if ($result.bgrSha256 -cne $hash) { throw 'Frame changed during replay.' }
        $run = Get-RidgeReport $result $device
        $runs[$key] = $run
        if ($run.mode -ceq 'ridge') {
            if ($ReferencePython) {
                $packet = @{ bgrSha256=$hash; run=$run } | ConvertTo-Json -Depth 20 -Compress
                $check = $packet | & $ReferencePython -B "$PSScriptRoot/check_ridge.py" $paths.Png
                if ($LASTEXITCODE) { throw 'Reference reconcile failed.' }
                $run.reference = $check | ConvertFrom-Json
            }
            Write-RidgeOverlay "$prefix.$key.svg" $result.width $result.height $run $device
        }
    }
    if ($CompareReplay) { $diff = Compare-RidgeStages $runs.baseline $runs.comparison }
    [ordered]@{
        schema='cam05-ridge-trace/1'; bgrSha256=$hash; verifiedAgainstDevice=$result.verifiedAgainstDevice
        width=$result.width; height=$result.height; coordinates='upright-crop-pixel-centres'
        ownerObservation=$note; deviceMatchesNote=$matchesNote; deviceRows=$device
        replaySha256=$digests; runs=$runs; firstDifference=$diff
    } | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath "$prefix.json" -Encoding utf8
    foreach ($key in $runs.Keys) {
        $run = $runs[$key]
        [pscustomobject][ordered]@{
            capture=$note.capture; bgrSha256=$hash; build=$key; expectedByOwner=$note.expected
            deviceMatchesNote=$matchesNote; deviceStatus=$o.cam05.status; deviceMode=$o.cam05.mode
            deviceEligible=$o.cam05.scoringEligible
            deviceCandidates=$o.candidates.Count; deviceUnassigned=$o.cam05.unassigned.Count
            deviceVisible=@($o.candidates | Where-Object { $_.cam05.state -ceq 'visible' }).Count
            deviceMs=$o.timingsMs.total; lumaSharpness=$o.cam05.resolution.lumaSharpness
            status=$run.status; mode=$run.mode; eligible=$run.eligible; sameOutcome=$run.sameOutcome
            ridgePath=$run.path; directed=$run.directedAxes; seeds=$run.seeds.Count; tracks=$run.tracks.Count; caps=$run.caps.Count
            nativeCandidates=$run.candidates; visible=$run.states.visible; unassigned=$run.states.visible_unassigned
            bundle=$run.states.bundle; uncertain=$run.states.uncertain; crossing=$run.states.crossing
            replayMs=$run.timingsMs.total; firstDifference=$diff; referenceMatch=$run.reference.matchesFinalGeometry
        }
    }
}
$summary | Sort-Object capture,bgrSha256,build | Export-Csv -LiteralPath (Join-Path $out 'summary.csv')
