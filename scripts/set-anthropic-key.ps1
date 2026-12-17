# Sets the ANTHROPIC_API_KEY secret on the Project Tools Supabase project from the
# clipboard (copy the key from your password manager first). The key never appears
# on screen or in chat. Used by the wiki-note-file and email-triage edge functions.
$ErrorActionPreference = 'Stop'
$key = (Get-Clipboard -Raw)
if ($null -eq $key) { $key = '' }
$key = $key.Trim()
if (-not $key.StartsWith('sk-ant-')) {
    Write-Host 'The clipboard does not hold a Claude API key (it should start with sk-ant-). Copy it and run this again.'
    exit 1
}
$repo = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $env:TEMP ('anthropic-key-' + [guid]::NewGuid().ToString() + '.env')
try {
    Set-Content -Path $envFile -Value ('ANTHROPIC_API_KEY=' + $key) -Encoding ascii -NoNewline
    Push-Location $repo
    npx supabase secrets set --project-ref zeuceafbaufpuwpczcth --env-file $envFile
    if ($LASTEXITCODE -ne 0) { throw 'supabase secrets set failed' }
    Write-Host 'ANTHROPIC_API_KEY updated. You can clear your clipboard now.'
}
finally {
    Pop-Location -ErrorAction SilentlyContinue
    Remove-Item -Path $envFile -Force -ErrorAction SilentlyContinue
}
