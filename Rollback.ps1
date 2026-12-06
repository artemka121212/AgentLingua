param(
  [switch]$RestoreFromBackup
)

$ErrorActionPreference = 'Stop'
$traRoot = $PSScriptRoot
$cliPath = Join-Path $traRoot 'src\cli.mjs'

Write-Host '=== TRA Translator Rollback ===' -ForegroundColor Cyan
if (Test-Path $cliPath) {
  & node $cliPath uninstall-all
  & node $cliPath stop
}

if ($RestoreFromBackup) {
  $bakDir = Join-Path $traRoot '.local\pre-tra-backups'
  if (Test-Path $bakDir) {
    $map = @(
      @{ Bak = 'codex-config.toml'; Dst = "$env:USERPROFILE\.codex\config.toml" },
      @{ Bak = 'grok-config.toml'; Dst = "$env:USERPROFILE\.grok\config.toml" },
      @{ Bak = 'grok-models_cache.json'; Dst = "$env:USERPROFILE\.grok\models_cache.json" },
      @{ Bak = 'gemini-GEMINI.md'; Dst = "$env:USERPROFILE\.gemini\GEMINI.md" },
      @{ Bak = 'gemini-hooks.json'; Dst = "$env:USERPROFILE\.gemini\config\hooks.json" },
      @{ Bak = 'claude-settings.json'; Dst = "$env:USERPROFILE\.claude\settings.json" },
      @{ Bak = 'kimi-config.toml'; Dst = "$env:USERPROFILE\.kimi-code\config.toml" },
      @{ Bak = 'opencode.json'; Dst = "$env:USERPROFILE\.config\opencode\opencode.json" }
    )
    foreach ($m in $map) {
      $src = Join-Path $bakDir $m.Bak
      if (Test-Path $src) {
        Copy-Item -Path $src -Destination $m.Dst -Force
        Write-Host "Restored exact snapshot: $($m.Dst)"
      }
    }
  } else {
    Write-Warning "Snapshot backup directory not found: $bakDir"
  }
}

if (Test-Path $cliPath) {
  Write-Host '=== Final Status ===' -ForegroundColor Green
  & node $cliPath status
}
