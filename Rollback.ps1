param(
  [switch]$RestoreFromBackup,
  [string]$DataDir = ''
)

$ErrorActionPreference = 'Stop'
$traRoot = $PSScriptRoot
$cliPath = Join-Path $traRoot 'src\cli.mjs'
$resolvedDataDir = if ($DataDir) { $DataDir } elseif ($env:TRA_DATA_DIR) { $env:TRA_DATA_DIR } else { Join-Path $traRoot '.local' }

Write-Host '=== TRA Translator Rollback ===' -ForegroundColor Cyan
if (Test-Path $cliPath) {
  & node $cliPath uninstall-all --data-dir $resolvedDataDir
  & node $cliPath stop --data-dir $resolvedDataDir
}

if ($RestoreFromBackup) {
  $manifestPath = Join-Path $resolvedDataDir 'install-backups.json'
  $restoredAny = $false
  if (Test-Path $manifestPath) {
    try {
      $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($manifest.clients) {
        foreach ($prop in $manifest.clients.PSObject.Properties) {
          $entry = $prop.Value
          if ($entry.snapshotPath -and $entry.targetPath -and (Test-Path -LiteralPath $entry.snapshotPath)) {
            $dstDir = Split-Path -Parent $entry.targetPath
            if ($dstDir -and -not (Test-Path -LiteralPath $dstDir)) { New-Item -ItemType Directory -Path $dstDir -Force | Out-Null }
            Copy-Item -LiteralPath $entry.snapshotPath -Destination $entry.targetPath -Force
            Write-Host "Restored manifest snapshot ($($prop.Name)): $($entry.targetPath)"
            $restoredAny = $true
          }
        }
      }
    } catch {
      Write-Warning "Failed to read backup manifest ${manifestPath}: $($_.Exception.Message)"
    }
  }

  $bakDir = Join-Path $resolvedDataDir 'pre-tra-backups'
  if (-not $restoredAny -and (Test-Path -LiteralPath $bakDir)) {
    $map = @(
      @{ Bak = 'codex-config.toml'; Legacy = @('codex-config.pre-tra.toml.bak', 'codex-baseline.toml'); Dst = "$env:USERPROFILE\.codex\config.toml" },
      @{ Bak = 'grok-config.toml'; Legacy = @('grok-config.pre-tra.toml.bak'); Dst = "$env:USERPROFILE\.grok\config.toml" },
      @{ Bak = 'grok-models_cache.json'; Legacy = @('grok-models_cache.pre-tra.json.bak'); Dst = "$env:USERPROFILE\.grok\models_cache.json" },
      @{ Bak = 'gemini-GEMINI.md'; Legacy = @(); Dst = "$env:USERPROFILE\.gemini\GEMINI.md" },
      @{ Bak = 'gemini-hooks.json'; Legacy = @(); Dst = "$env:USERPROFILE\.gemini\config\hooks.json" },
      @{ Bak = 'claude-settings.json'; Legacy = @('claude-settings.pre-tra.json.bak'); Dst = "$env:USERPROFILE\.claude\settings.json" },
      @{ Bak = 'kimi-config.toml'; Legacy = @('kimi-config.pre-tra.toml.bak'); Dst = "$env:USERPROFILE\.kimi-code\config.toml" },
      @{ Bak = 'opencode.json'; Legacy = @('opencode.pre-tra.json.bak'); Dst = "$env:USERPROFILE\.config\opencode\opencode.json" }
    )
    foreach ($m in $map) {
      $candidates = @((Join-Path $bakDir $m.Bak)) + ($m.Legacy | ForEach-Object { Join-Path $resolvedDataDir $_ })
      $src = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
      if ($src) {
        Copy-Item -LiteralPath $src -Destination $m.Dst -Force
        Write-Host "Restored exact snapshot: $($m.Dst)"
        $restoredAny = $true
      }
    }
  } elseif (-not $restoredAny) {
    Write-Warning "Snapshot backup directory not found: $bakDir"
  }
}

if (Test-Path $cliPath) {
  Write-Host '=== Final Status ===' -ForegroundColor Green
  & node $cliPath status --data-dir $resolvedDataDir
}
