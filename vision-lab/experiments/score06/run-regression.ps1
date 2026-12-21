param([switch]$NoOpen, [switch]$ReportOnly, [switch]$Full)

$ErrorActionPreference = 'Stop'
$outputDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\.cam05-local\diary-score06'))
$config = Join-Path $outputDir 'tools.txt'
$report = Join-Path $outputDir 'index.html'
$originalPath = $env:PATH

try {
    $tools = $env:FABLESHOT_SCORE06_TOOLS
    if ([string]::IsNullOrWhiteSpace($tools) -and (Test-Path -LiteralPath $config -PathType Leaf)) {
        $tools = [IO.File]::ReadAllText($config).Trim()
    }
    if ([string]::IsNullOrWhiteSpace($tools)) {
        throw "Укажите полный путь к набору инструментов Score06 в FABLESHOT_SCORE06_TOOLS или в файле $config"
    }
    $python = Join-Path $tools 'reference-python\Scripts\python.exe'
    $opencv = Join-Path $tools 'win-opencv\opencv\build\x64\vc16\bin'
    foreach ($file in @($python, (Join-Path $opencv 'opencv_world4120.dll'))) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "В наборе инструментов Score06 отсутствует файл $file"
        }
    }

    $env:PATH = "$opencv;$originalPath"
    Push-Location -LiteralPath $PSScriptRoot
    try {
        if (-not $ReportOnly -or -not (Test-Path -LiteralPath $report -PathType Leaf)) {
            Write-Host 'Score06 · Сверяю результаты с дневником…'
            $options = @()
            if ($Full) { $options += '--full' }
            & $python -B -X utf8 regression.py @options
            if ($LASTEXITCODE -ne 0) {
                throw "Проверка Score06 завершилась с кодом $LASTEXITCODE. Подробности выше."
            }
        }
    } finally {
        Pop-Location
    }

    if (-not (Test-Path -LiteralPath $report -PathType Leaf)) {
        throw "Отчёт Score06 не найден в $report"
    }
    Write-Host $report
    if (-not $NoOpen) {
        Start-Process -FilePath $python -WorkingDirectory $PSScriptRoot -WindowStyle Hidden `
            -ArgumentList @('-B', '-X', 'utf8', 'review_server.py', '--open')
    }
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    $env:PATH = $originalPath
}
