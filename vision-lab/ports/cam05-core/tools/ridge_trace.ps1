# Geometry in native traces uses pixel centres. Android exports sensor edge coordinates.
function ConvertTo-RidgePixel($Image, $Point) {
    $x = [double]$Point.x
    $y = [double]$Point.y
    $u,$v = switch ($Image.orientation) {
        0   { $x,$y }
        90  { ($Image.height-$y),$x }
        180 { ($Image.width-$x),($Image.height-$y) }
        270 { $y,($Image.width-$x) }
        default { throw 'Unsupported orientation.' }
    }
    ($u-$Image.crop.x-0.5),($v-$Image.crop.y-0.5)
}

function Get-RidgeDistance($A, $B) {
    $dx = $A[0]-$B[0]
    $dy = $A[1]-$B[1]
    [Math]::Sqrt($dx*$dx+$dy*$dy)
}

# Re-evaluate only the geometric gates in reconcileRidge. A passing pair still
# competes on strip contrast + 8*rank. The native output decides the outcome.
function Get-RidgePairs($Track, $Caps) {
    $raw = $Track[1]
    $border = $Track[2]
    $limit = 0.55*(Get-RidgeDistance $border $raw)
    for ($i=0; $i -lt $Caps.Count; $i++) {
        $cap = $Caps[$i]
        $span = Get-RidgeDistance $border $cap[1]
        $shift = Get-RidgeDistance $raw $cap[1]
        $axisDot = $capDot = $null
        $reject = @(
            if ($span -le 0) { 'zero_span' }
            else {
                $ux = ($border[0]-$cap[1][0])*(1.0/$span)
                $uy = ($border[1]-$cap[1][1])*(1.0/$span)
                $axisDot = $Track[4][0]*$ux+$Track[4][1]*$uy
                $capDot = $cap[2][0]*$ux+$cap[2][1]*$uy
                if ($axisDot -lt 0.989) { 'track_direction' }
                if ($capDot -lt 0.975) { 'cap_direction' }
                if ($shift -gt $limit) { 'endpoint_distance' }
            }
        )
        [pscustomobject]@{ cap=$i; axisDot=$axisDot; capDot=$capDot; shiftPx=$shift; limitPx=$limit; reject=$reject }
    }
}

function Get-RidgeAssociations($Trace) {
    # resolveRidgeOverlaps sorts by final y and may move a crossing. Never zip
    # tracks with reconcile by array position or guess between shared borders.
    $tracks = $Trace.tracks
    for ($i=0; $i -lt $tracks.Count; $i++) {
        $track = $tracks[$i]
        $pairs = @(Get-RidgePairs $track $Trace.inspect)
        $shared = @(
            for ($j=0; $j -lt $tracks.Count; $j++) {
                if ($j -eq $i) { continue }
                $d = Get-RidgeDistance $track[1] $tracks[$j][1]
                $tol = 2*[Math]::Max([double]$track[3], [double]$tracks[$j][3])
                if ($d -lt $tol) { @{ track=$j; distancePx=$d; thresholdPx=$tol } }
            }
        )
        $matches = @($Trace.reconcile | Where-Object { (Get-RidgeDistance $_.border $track[2]) -eq 0 })
        $final = $shift = $capIndex = $null
        if (!$matches.Count) { throw 'Missing track border in reconcile.' }
        if ($matches.Count -eq 1) {
            $final = $matches[0]
            $shift = Get-RidgeDistance $track[1] $final.end
            if ($final.state -in 'visible','visible_unassigned') {
                foreach ($pair in $pairs) {
                    if ((Get-RidgeDistance $Trace.inspect[$pair.cap][1] $final.end) -eq 0) {
                        $capIndex = $pair.cap
                    }
                }
            }
        }
        [pscustomobject]@{ track=$i; sharedInitial=$shared; pairs=$pairs; ambiguousBorder=($matches.Count -gt 1)
            final=$final; shiftPx=$shift; visibleCap=$capIndex }
    }
}

function Get-RidgeDeviceRows($Observation) {
    foreach ($row in $Observation.candidates) {
        $end = ConvertTo-RidgePixel $Observation.image $row.axis[1]
        [pscustomobject]@{ id=[string]$row.id; state=$row.cam05.state; end=$end }
    }
    foreach ($row in $Observation.cam05.unassigned) {
        $end = ConvertTo-RidgePixel $Observation.image $row.point
        [pscustomobject]@{ id=[string]$row.id; state='visible_unassigned'; end=$end }
    }
}

function Test-RidgeObservation($Note, $Observation) {
    if (!$Note) { return $null }
    $points = $Observation.cam05.unassigned
    $visible = @($Observation.candidates | Where-Object { $_.cam05.state -ceq 'visible' })
    if ($Observation.candidates.Count -ne $Note.candidates -or $visible.Count -ne $Note.visible -or
        $points.Count -ne $Note.unassignedSensor.Count) { return $false }
    foreach ($xy in $Note.unassignedSensor) {
        $hits = @($points | Where-Object { $_.point.x -eq $xy[0] -and $_.point.y -eq $xy[1] })
        if ($hits.Count -ne 1) { return $false }
    }
    return $true
}

function Get-RidgeReport($Result, $DeviceRows) {
    $reply = $Result.replay
    $trace = $Result.trace
    $report = [ordered]@{
        status=$reply.status; reason=$reply.reason; mode=$reply.mode; eligible=$reply.calibration.scoringEligible
        matrix=$reply.calibration.H; uncertainty=$reply.calibration.uncertaintyR
        timingsMs=$reply.timingsMs; sameOutcome=$Result.sameOutcome
        candidates=$reply.candidates.Count; directedAxes=$trace.directed_axes.Count
    }
    if ($reply.mode -cne 'ridge') { return $report }
    foreach ($stage in 'directed_axes','paired_axes','tracks','inspect','reconcile') {
        if (!$trace.ContainsKey($stage)) { throw "Missing native stage $stage." }
    }
    if ($trace.directed_axes.Count -or $trace.tracks.Count -ne $trace.reconcile.Count -or
        $trace.reconcile.Count -ne $reply.candidates.Count) { throw 'Inconsistent ridge stage counts.' }

    $report.seeds = $trace.paired_axes
    $report.tracks = $trace.tracks
    $report.caps = $trace.inspect
    $report.states = [ordered]@{ visible=0; visible_unassigned=0; crossing=0; bundle=0; uncertain=0 }
    $report.final = @(
        for ($i=0; $i -lt $reply.candidates.Count; $i++) {
            $candidate = $reply.candidates[$i]
            $row = $trace.reconcile[$i]
            if ($row.state -cne $candidate.contactState -or !$report.states.Contains($row.state) -or
                (Get-RidgeDistance $candidate.axisPx[0] $row.border) -ne 0 -or
                (Get-RidgeDistance $candidate.axisPx[1] $row.end) -ne 0) { throw 'Trace and ABI disagree.' }
            # Allowlist geometry only, including for occlusion locations.
            $trace.reconcile[$i] = [pscustomobject]@{ border=$row.border; end=$row.end; state=$row.state }
            $report.states[$row.state]++
            $trace.reconcile[$i]
        }
    )
    $report.associations = @(Get-RidgeAssociations $trace)
    $report.path = if (!$report.seeds.Count) { 'no_seed' }
        elseif (!$report.tracks.Count) { 'no_track' }
        elseif (!$report.caps.Count) { 'no_cap' }
        elseif ($report.states.visible) { 'visible' }
        elseif ($report.states.visible_unassigned) { 'unassigned_without_visible' }
        else { 'no_visible' }
    $report.deviceComparison = @(
        foreach ($row in $DeviceRows) {
            $native = @($reply.candidates | Where-Object { [string]$_.id -ceq $row.id })
            $delta = $state = $null
            if ($native.Count -eq 1) {
                $state = $native[0].contactState
                $delta = Get-RidgeDistance $row.end $native[0].axisPx[1]
            }
            @{ id=$row.id; deviceState=$row.state; nativeState=$state; endpointDeltaPx=$delta }
        }
    )
    $report
}

# Standalone transparent layer. No image, external URI, filename or score.
function Write-RidgeOverlay($Path, $Width, $Height, $Report, $DeviceRows) {
    function Format-Pixel([double]$Value) {
        ($Value+0.5).ToString('0.###', [Globalization.CultureInfo]::InvariantCulture)
    }
    function Write-Segment($A,$B) {
        '<line x1="{0}" y1="{1}" x2="{2}" y2="{3}"/>' -f (Format-Pixel $A[0]),(Format-Pixel $A[1]),(Format-Pixel $B[0]),(Format-Pixel $B[1])
    }
    function Write-Marker($P,$Radius,$Label) {
        $x = Format-Pixel $P[0]
        $y = Format-Pixel $P[1]
        '<circle cx="{0}" cy="{1}" r="{2}"/>' -f $x,$y,$Radius
        if ($Label) { '<text x="{0}" y="{1}" dx="6" dy="-6" stroke="none" fill="currentColor">{2}</text>' -f $x,$y,$Label }
    }
    $colors = @{ visible='#00e985'; visible_unassigned='#ffae00'; bundle='#ed51dc'; uncertain='#aaa'; crossing='#ff4660' }
    @(
        '<svg xmlns="http://www.w3.org/2000/svg" width="{0}" height="{1}" viewBox="0 0 {0} {1}" fill="none" stroke-width="1.5" font-size="12">' -f $Width,$Height
        '<g id="seeds" stroke="#9966ff" stroke-dasharray="6 4">'
        foreach ($seed in $Report.seeds) { Write-Segment $seed.shaft_ends[0].original_px $seed.shaft_ends[1].original_px }
        '</g><g id="tracks" color="#00cfff" stroke="currentColor" stroke-dasharray="3 3">'
        for ($i=0; $i -lt $Report.tracks.Count; $i++) {
            $track = $Report.tracks[$i]
            Write-Segment $track[2] $track[1]
            Write-Marker $track[1] 4 "T$i"
        }
        '</g><g id="caps" color="#ffa0cf" stroke="currentColor">'
        for ($i=0; $i -lt $Report.caps.Count; $i++) { Write-Marker $Report.caps[$i][1] 2 "C$i" }
        '</g><g id="final">'
        foreach ($row in $Report.final) {
            '<g stroke="{0}">' -f $colors[$row.state]
            Write-Segment $row.border $row.end
            Write-Marker $row.end 6
            '</g>'
        }
        '</g><g id="device" stroke="white">'
        foreach ($row in $DeviceRows) { Write-Marker $row.end 8 }
        '</g></svg>'
    ) | Set-Content -LiteralPath $Path -Encoding utf8
}
