# Оновлювач SideDeck: тягне свіжу версію з GitHub у папку розширення.
# Запускається завданням Windows «SideDeck Update» (див. install.cmd). Вручну: update.cmd
$ErrorActionPreference = 'Continue'
$env:GIT_TERMINAL_PROMPT = '0'
$root = Split-Path -Parent $PSScriptRoot
$log = Join-Path $PSScriptRoot 'update.log'
function Log($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Out-File -FilePath $log -Append -Encoding utf8 }

$git = Get-Command git -ErrorAction SilentlyContinue
if (-not $git) { Log 'git не знайдено — встанови Git for Windows'; exit 1 }
Set-Location -LiteralPath $root
if (-not (Test-Path -LiteralPath (Join-Path $root '.git'))) { Log 'папка не є клоном репозиторію'; exit 1 }

$before = (git rev-parse HEAD 2>$null)
$out = (git pull --ff-only --quiet 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { Log "git pull не вдався: $out"; exit 1 }
$after = (git rev-parse HEAD 2>$null)
if ($before -ne $after) {
  $ver = (Get-Content -LiteralPath (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
  Log "оновлено до $ver ($($after.Substring(0,7)))"
}

if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 100KB) {
  $tail = Get-Content -LiteralPath $log -Tail 300 -Encoding UTF8
  $tail | Set-Content -LiteralPath $log -Encoding utf8
}
