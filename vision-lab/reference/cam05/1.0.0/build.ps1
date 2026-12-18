param([string]$Compiler = 'gcc')
$ErrorActionPreference = 'Stop'
$cc = (Get-Command $Compiler -CommandType Application -ErrorAction Stop).Source
$savedPath = $env:Path
Push-Location (Join-Path $PSScriptRoot 'native')
try {
    $env:Path = (Split-Path $cc) + ';' + $savedPath
    foreach ($kernel in 'contact_kernel','strips','track_kernel') {
        & $cc -O3 -ffp-contract=off -shared -static-libgcc "$kernel.c" -o "$kernel.dll"
        if ($LASTEXITCODE) { throw "Could not compile $kernel with $cc" }
    }
} finally {
    Pop-Location
    $env:Path = $savedPath
}
