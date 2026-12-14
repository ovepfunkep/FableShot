param([Parameter(Mandatory)][string]$Tools)
# All output is confined to the ignored, local experiment directory.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$env:PATH="$Tools/win-opencv/opencv/build/x64/vc16/bin;$env:PATH"
$py=Join-Path $Tools 'reference-python/Scripts/python.exe'
$out=Join-Path $PSScriptRoot '../../.cam05-local/deep-score06'
& "$PSScriptRoot/build.ps1" -Tools $Tools -Out $out
& $py -B -X utf8 -m unittest discover -s $PSScriptRoot
foreach($step in 'capture','audit','augment','consensus','paper','stable','stress','exposure','benchmark','scale','perturbations','report') {
    Write-Host $step
    & $py -B -X utf8 "$PSScriptRoot/$step.py"
}
node "$PSScriptRoot/check-view.cjs"
& $py -B -X utf8 "$PSScriptRoot/manifest.py"
