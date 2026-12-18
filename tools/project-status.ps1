# Local snapshot only. Do not fetch, refresh the index or print individual file names.
$ErrorActionPreference = 'Stop'
function Read-ProjectGit {
    & git --no-optional-locks -C "$PSScriptRoot/.." -c core.quotepath=false @args
    if ($LASTEXITCODE -ne 0) { throw "Git failed: $args" }
}

$snapshot = Get-Content -LiteralPath "$PSScriptRoot/../STATUS.md" -Raw -Encoding utf8
if ($snapshot -notmatch '(?m)^База Git: ([0-9a-f]{40})\r?$') { throw 'Invalid STATUS.md Git baseline' }
$base = $Matches[1]
$state = @(Read-ProjectGit status --porcelain=v1 --branch --untracked-files=all)
"Local refs: $($state[0].Substring(3))"
Read-ProjectGit log -1 '--format=HEAD %h %s'
$dirty = @($state | Select-Object -Skip 1)
$newCount = @($dirty | Where-Object { $_.StartsWith('??') }).Count
"Tracked changes: $($dirty.Count - $newCount), untracked: $newCount"
$dirty | Group-Object {
    $path = $_.Substring(3).TrimStart('"')
    if ($path.Contains('/')) { $path.Split('/')[0] } else { '(root)' }
} | Sort-Object Count -Descending | ForEach-Object { "  $($_.Name) $($_.Count)" }

$counts = (Read-ProjectGit rev-list --left-right --count "$base...HEAD") -split '\s+'
if ([int]$counts[0]) { throw 'STATUS.md baseline is not an ancestor of HEAD. Review branch history.' }
"Commits since snapshot: $($counts[1])"
if ([int]$counts[1]) {
    Read-ProjectGit log -5 --oneline "$base..HEAD"
    Read-ProjectGit diff --shortstat $base HEAD
    Read-ProjectGit diff '--dirstat=files,5,cumulative' $base HEAD
}
