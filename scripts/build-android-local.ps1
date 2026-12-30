#Requires -Version 7.0
<#
.SYNOPSIS
  Local Android APK build & release helper for Mora (zero C-drive writes, D:\dependency SDK/Gradle SSD cache).

.EXAMPLE
  # Fast incremental Release APK (arm64-v8a)
  pwsh -NoProfile -File .\scripts\build-android-local.ps1

.EXAMPLE
  # Full clean prebuild (after upgrading native deps) + install to connected device
  pwsh -NoProfile -File .\scripts\build-android-local.ps1 -Clean -Install

.EXAMPLE
  # Update version from app.json (incremental prebuild, keeps .cxx) and upload to GitHub Release
  pwsh -NoProfile -File .\scripts\build-android-local.ps1 -Prebuild -UploadReleaseTag v0.1.0-alpha.1
#>

[CmdletBinding()]
param(
  [ValidateSet('release', 'debug')]
  [string]$Variant = 'release',

  [string]$Architectures = 'arm64-v8a',

  [switch]$Clean,

  [switch]$Prebuild,

  [switch]$SkipQualityGates,

  [switch]$Install,

  [string]$UploadReleaseTag = '',

  [ValidateRange(1, 16)]
  [int]$MaxWorkers = 6,

  [switch]$StopDaemon,

  [string]$SdkRoot = 'D:\dependency\android-sdk',

  [string]$AndroidUserHome = 'D:\dependency\android-user',

  [string]$GradleUserHome = 'D:\dependency\gradle',

  [string]$JavaHome = 'E:\dependency\jdk21',

  [string]$TempDir = 'D:\dependency\temp',

  [string]$ArtifactDir = '',

  [string]$CredentialsFile = 'F:\mora-cache\signing\mora-release-credentials.txt'
)

$ErrorActionPreference = 'Stop'
$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $ArtifactDir) {
  $ArtifactDir = Join-Path $repoRoot 'local_releases'
}
$mobileDir = Join-Path $repoRoot 'apps\mobile'
$androidDir = Join-Path $mobileDir 'android'
$appDir = Join-Path $androidDir 'app'
$appJsonPath = Join-Path $mobileDir 'app.json'
$tempKeystorePath = $null

function Write-Step([string]$Message) {
  $elapsed = $stopwatch.Elapsed.ToString('mm\:ss')
  Write-Host "[mora-android $elapsed] $Message" -ForegroundColor Cyan
}

function Ensure-Dir([string]$Path) {
  if (-not (Test-Path $Path)) {
    New-Item -ItemType Directory -Force -Path $Path | Out-Null
  }
}

function Read-ReleaseCredentials([string]$Path) {
  if (-not (Test-Path $Path)) {
    throw "Release credentials file not found: $Path"
  }
  $map = @{}
  foreach ($rawLine in (Get-Content -Path $Path -Encoding UTF8)) {
    $line = $rawLine.Trim()
    if (-not $line -or $line.StartsWith('#')) { continue }
    if ($line -match '^([^=:]+?)\s*[=:]\s*(.+)$') {
      $key = ($matches[1].Trim().ToLowerInvariant() -replace '\s+', ' ')
      $val = $matches[2].Trim()
      if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
        $val = $val.Substring(1, $val.Length - 2)
      }
      $map[$key] = $val
    }
  }

  $file = $map['file']
  $alias = $map['alias']
  $storePass = $map['password']
  $keyPass = if ($map['key pass']) { $map['key pass'] } else { $storePass }
  $sha256 = $map['sha256 fingerprint']

  if (-not $file -or -not $alias -or -not $storePass) {
    throw "Credentials file is missing required keys (File / Alias / Password)."
  }
  if (-not (Test-Path $file)) {
    throw "Release keystore file not found: $file"
  }

  return [pscustomobject]@{
    File              = $file
    Alias             = $alias
    StorePassword     = $storePass
    KeyPassword       = $keyPass
    Sha256Fingerprint = $sha256
  }
}

function Resolve-PnpmCmd {
  $cmd = Get-Command pnpm -ErrorAction SilentlyContinue
  if ($cmd) {
    return @($cmd.Source)
  }
  $corepack = Get-Command corepack -ErrorAction SilentlyContinue
  if ($corepack) {
    return @($corepack.Source, 'pnpm')
  }
  throw "Neither 'pnpm' nor 'corepack' was found on PATH."
}

function Invoke-Pnpm([string[]]$PnpmBase, [string[]]$ArgsList) {
  if ($PnpmBase.Count -eq 1) {
    & $PnpmBase[0] @ArgsList
  } else {
    & $PnpmBase[0] $PnpmBase[1] @ArgsList
  }
  if ($LASTEXITCODE -ne 0) {
    throw "pnpm command failed ($LASTEXITCODE): pnpm $($ArgsList -join ' ')"
  }
}

function Ensure-SigningConfigInBuildGradle([string]$BuildGradlePath) {
  $text = Get-Content -Path $BuildGradlePath -Raw -Encoding UTF8
  if ($text -match 'mora-release-local\.p12') {
    return
  }

  $releaseBlock = @"

        release {
            def ksFile = file("mora-release-local.p12")
            if (ksFile.exists()) {
                storeFile ksFile
                storeType "PKCS12"
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
"@

  $updated = [regex]::Replace($text, 'signingConfigs\s*\{', "signingConfigs {$releaseBlock", 1)
  $updated = [regex]::Replace(
    $updated,
    '(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?signingConfig\s+)signingConfigs\.debug',
    '$1signingConfigs.release',
    1
  )

  if ($updated -notmatch 'signingConfigs\.release') {
    throw "Failed to wire signingConfigs.release into $BuildGradlePath"
  }

  Set-Content -Path $BuildGradlePath -Value $updated -Encoding UTF8 -NoNewline
}

function Assert-SdkReady {
  foreach ($rel in @(
    'platform-tools\adb.exe',
    'platforms\android-36',
    'build-tools\36.0.0',
    'ndk\27.1.12297006',
    'cmake\3.22.1'
  )) {
    $full = Join-Path $SdkRoot $rel
    if (-not (Test-Path $full)) {
      throw "Missing Android SDK component: $full`nRun sdkmanager to install it before building."
    }
  }
}

# 1) Configure zero-C-drive environment for this session
Ensure-Dir $AndroidUserHome
Ensure-Dir $GradleUserHome
Ensure-Dir $TempDir
Ensure-Dir $ArtifactDir

$env:JAVA_HOME = $JavaHome
$env:ANDROID_HOME = $SdkRoot
$env:ANDROID_SDK_ROOT = $SdkRoot
$env:ANDROID_USER_HOME = $AndroidUserHome
$env:GRADLE_USER_HOME = $GradleUserHome
$env:COREPACK_HOME = 'F:\mora-cache\corepack'
$env:EXPO_CACHE_DIR = 'F:\mora-cache\expo'
$env:npm_config_cache = 'F:\mora-cache\npm-cache'
$env:TURBO_CACHE_DIR = 'F:\mora-cache\turbo-cache'
$env:TEMP = $TempDir
$env:TMP = $TempDir
$env:CMAKE_BUILD_PARALLEL_LEVEL = "$MaxWorkers"
$env:ORG_GRADLE_PROJECT_reactNativeArchitectures = $Architectures
$env:PATH = "$JavaHome\bin;$SdkRoot\platform-tools;$env:PATH"

if (-not (Test-Path (Join-Path $JavaHome 'bin\java.exe'))) {
  throw "JDK 21 not found at $JavaHome"
}
Assert-SdkReady

$pnpmBase = Resolve-PnpmCmd
$appMeta = Get-Content -Path $appJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
$appVersion = $appMeta.expo.version
$versionCode = $appMeta.expo.android.versionCode

Write-Step "Starting local Android build: variant=$Variant, arch=$Architectures, version=$appVersion ($versionCode), maxWorkers=$MaxWorkers, clean=$($Clean.IsPresent)"

# 2) Optional quality gates
if (-not $SkipQualityGates) {
  Write-Step 'Running quality gates (lint, typecheck, test)...'
  Push-Location $repoRoot
  try {
    Invoke-Pnpm $pnpmBase @('lint')
    Invoke-Pnpm $pnpmBase @('typecheck')
    Invoke-Pnpm $pnpmBase @('test')
  } finally {
    Pop-Location
  }
}

# 3) Expo Prebuild (incremental by default; only wipe android/ with -Clean)
$needPrebuild = $Clean.IsPresent -or $Prebuild.IsPresent -or (-not (Test-Path (Join-Path $androidDir 'gradlew.bat')))
if ($needPrebuild) {
  $prebuildArgs = @('exec', 'expo', 'prebuild', '--platform', 'android', '--no-install')
  if ($Clean.IsPresent) {
    $prebuildArgs += '--clean'
    Write-Step 'Running Expo Prebuild (--clean, rebuilding android/ from scratch)...'
  } else {
    Write-Step 'Running Expo Prebuild (incremental, keeping build/.cxx caches)...'
  }
  Push-Location $mobileDir
  try {
    $env:CI = '1'
    Invoke-Pnpm $pnpmBase $prebuildArgs
  } finally {
    Remove-Item Env:CI -ErrorAction SilentlyContinue
    Pop-Location
  }
} else {
  Write-Step 'Skipping Expo Prebuild (android/ exists; pass -Prebuild or -Clean to regenerate).'
}

# Always keep local.properties pointing at D:\dependency\android-sdk
$sdkEscaped = $SdkRoot -replace '\\', '\\'
Set-Content -Path (Join-Path $androidDir 'local.properties') -Value "sdk.dir=$sdkEscaped`n" -Encoding UTF8

# 4) Release signing + Gradle build (temporary keystore always removed in finally)
$builtApk = $null
$expectedSha256 = $null

try {
  if ($Variant -eq 'release') {
    Write-Step 'Wiring local release keystore (credentials loaded into process env only)...'
    $creds = Read-ReleaseCredentials -Path $CredentialsFile
    $expectedSha256 = $creds.Sha256Fingerprint
    $tempKeystorePath = Join-Path $appDir 'mora-release-local.p12'
    Copy-Item -Path $creds.File -Destination $tempKeystorePath -Force
    $env:ANDROID_KEYSTORE_PASSWORD = $creds.StorePassword
    $env:ANDROID_KEY_ALIAS = $creds.Alias
    $env:ANDROID_KEY_PASSWORD = $creds.KeyPassword
    Ensure-SigningConfigInBuildGradle -BuildGradlePath (Join-Path $appDir 'build.gradle')
  }

  $gradleTask = if ($Variant -eq 'release') { 'assembleRelease' } else { 'assembleDebug' }
  $gradleArgs = @(
    $gradleTask,
    '--build-cache',
    '--parallel',
    "--max-workers=$MaxWorkers",
    '-Dorg.gradle.jvmargs=-Xmx4g -XX:MaxMetaspaceSize=1g -Dfile.encoding=UTF-8',
    '-Dkotlin.daemon.jvmargs=-Xmx2g'
  )

  Write-Step "Running gradlew $gradleTask ..."
  Push-Location $androidDir
  try {
    & .\gradlew.bat @gradleArgs
    if ($LASTEXITCODE -ne 0) {
      throw "Gradle build failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }

  $apkCandidate = if ($Variant -eq 'release') {
    Join-Path $appDir 'build\outputs\apk\release\app-release.apk'
  } else {
    Join-Path $appDir 'build\outputs\apk\debug\app-debug.apk'
  }
  if (-not (Test-Path $apkCandidate)) {
    throw "Expected APK not found: $apkCandidate"
  }
  $builtApk = $apkCandidate

  # Verify release APK signature fingerprint matches credentials record (apksigner supports v1/v2/v3/v4)
  if ($Variant -eq 'release') {
    $apksigner = Join-Path $SdkRoot 'build-tools\36.0.0\apksigner.bat'
    $certOut = & $apksigner verify --print-certs $builtApk 2>&1
    if ($LASTEXITCODE -ne 0) {
      throw "apksigner verification failed for $builtApk`n$($certOut -join "`n")"
    }
    $shaLine = ($certOut | Select-String -Pattern 'SHA-256 digest:\s*([0-9A-Fa-f:]+)' | Select-Object -First 1)
    $actualHex = if ($shaLine) { ($shaLine.Matches[0].Groups[1].Value -replace '[^0-9A-Fa-f]', '').ToLowerInvariant() } else { '' }
    $actualFormatted = if ($actualHex.Length -eq 64) { ($actualHex -replace '(.{2})(?=.)', '$1:').ToUpperInvariant() } else { $actualHex }
    Write-Step "APK signing SHA-256: $actualFormatted"
    if ($expectedSha256) {
      $expectedHex = ($expectedSha256 -replace '[^0-9A-Fa-f]', '').ToLowerInvariant()
      if ($actualHex -ne $expectedHex) {
        throw "APK SHA-256 mismatch! Expected: $expectedSha256, Actual: $actualFormatted"
      }
      Write-Step 'Signature fingerprint matches mora-release-credentials.txt.'
    }
  }
} finally {
  if ($tempKeystorePath -and (Test-Path $tempKeystorePath)) {
    Remove-Item -Path $tempKeystorePath -Force -ErrorAction SilentlyContinue
  }
  Remove-Item Env:ANDROID_KEYSTORE_PASSWORD, Env:ANDROID_KEY_ALIAS, Env:ANDROID_KEY_PASSWORD -ErrorAction SilentlyContinue
  if ($StopDaemon.IsPresent -and (Test-Path (Join-Path $androidDir 'gradlew.bat'))) {
    Push-Location $androidDir
    try { & .\gradlew.bat --stop | Out-Null } finally { Pop-Location }
  }
}

# 5) Copy artifact to output dir (default: <repo>/local_releases)
$archSlug = ($Architectures -replace '[^a-zA-Z0-9_-]', '-')
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$destName = "mora-v$appVersion-b$versionCode-$Variant-$archSlug-$stamp.apk"
$destPath = Join-Path $ArtifactDir $destName
Copy-Item -Path $builtApk -Destination $destPath -Force
$sizeMb = [math]::Round((Get-Item $destPath).Length / 1MB, 2)
Write-Step "Done! APK saved to: $destPath ($sizeMb MB)"

# 6) Optional adb install
if ($Install.IsPresent) {
  Write-Step 'Installing APK via adb install -r ...'
  & (Join-Path $SdkRoot 'platform-tools\adb.exe') install -r $destPath
  if ($LASTEXITCODE -ne 0) {
    throw "adb install failed with exit code $LASTEXITCODE"
  }
}

# 7) Optional GitHub Release upload
if ($UploadReleaseTag) {
  Write-Step "Uploading APK to GitHub Release '$UploadReleaseTag'..."
  Push-Location $repoRoot
  try {
    & gh release upload $UploadReleaseTag $destPath --clobber
    if ($LASTEXITCODE -ne 0) {
      throw "gh release upload failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
}

$stopwatch.Stop()
Write-Host "[mora-android] Total elapsed: $($stopwatch.Elapsed.ToString('mm\:ss'))" -ForegroundColor Green
