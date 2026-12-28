#Requires -Version 7.0
<#
.SYNOPSIS
  Initialize Mora local cache directories and user-level environment variables off the C: drive.
#>

$ErrorActionPreference = 'Stop'

$dirs = @(
  'F:\mora-cache\pnpm-store',
  'F:\mora-cache\pnpm-cache',
  'F:\mora-cache\npm-cache',
  'F:\mora-cache\turbo-cache',
  'F:\mora-cache\expo',
  'F:\mora-cache\vite-cache',
  'F:\mora-cache\uv-cache',
  'F:\mora-cache\pip-cache',
  'F:\mora-cache\cargo-home',
  'F:\mora-cache\cargo-target',
  'D:\MoraData\audio\packs',
  'D:\MoraData\tts-cache',
  'D:\MoraData\logs',
  'D:\MoraData\state'
)

foreach ($dir in $dirs) {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
}

$envMap = @{
  'npm_config_cache' = 'F:\mora-cache\npm-cache'
  'TURBO_CACHE_DIR'  = 'F:\mora-cache\turbo-cache'
  'EXPO_CACHE_DIR'   = 'F:\mora-cache\expo'
  'VITE_CACHE_DIR'   = 'F:\mora-cache\vite-cache'
  'CARGO_HOME'       = 'F:\mora-cache\cargo-home'
  'CARGO_TARGET_DIR' = 'F:\mora-cache\cargo-target'
  'UV_CACHE_DIR'     = 'F:\mora-cache\uv-cache'
  'PIP_CACHE_DIR'    = 'F:\mora-cache\pip-cache'
  'MORA_DATA_DIR'    = 'D:\MoraData'
}

foreach ($kv in $envMap.GetEnumerator()) {
  [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, 'User')
  Set-Item -Path "Env:$($kv.Key)" -Value $kv.Value
}

Write-Host '[mora] Zero-C-drive cache directories and User env vars configured.' -ForegroundColor Green
