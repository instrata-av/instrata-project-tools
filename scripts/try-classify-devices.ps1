# Runs scripts/try-classify-devices.mts with Claude turned on, reading the
# Claude API key from the clipboard (copy it from your password manager first).
# The key is set for this one run only and never appears on screen or in chat.
#
#   .\scripts\try-classify-devices.ps1 <payload.json> [more.json…] [--out classes.csv]
#
# Products, models, descriptions and room names from the payloads are sent to
# the Claude API. Nothing is written to Supabase or D-Tools.
$ErrorActionPreference = 'Stop'
$key = (Get-Clipboard -Raw)
if ($null -eq $key) { $key = '' }
$key = $key.Trim()
if (-not $key.StartsWith('sk-ant-')) {
    Write-Host 'The clipboard does not hold a Claude API key (it should start with sk-ant-). Copy it and run this again.'
    exit 1
}
$repo = Split-Path -Parent $PSScriptRoot
try {
    $env:ANTHROPIC_API_KEY = $key
    Push-Location $repo
    node scripts/try-classify-devices.mts --ai @args
    $code = $LASTEXITCODE
}
finally {
    Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
    Pop-Location -ErrorAction SilentlyContinue
}
Write-Host 'Done. You can clear your clipboard now.'
exit $code
