param(
  [Parameter(Mandatory)]
  [string] $Version
)

$ErrorActionPreference = 'Stop'
$exe = Join-Path $env:LOCALAPPDATA 'Programs\Cue\Cue.exe'
$profileDir = Join-Path $env:APPDATA 'Stream Polls'
$startupLog = Join-Path $profileDir 'logs\startup.log'
$legacyRegistry = Join-Path $profileDir 'versions\versions.json'
$stateUrl = 'http://127.0.0.1:4317/api/state'

function Install-Cue($Installer, $Arguments) {
  $process = Start-Process -FilePath $Installer -ArgumentList $Arguments -PassThru
  # Wait for the installer itself. The updated Cue process may still be running.
  if (-not $process.WaitForExit(120000)) { throw "Cue installer timed out ($Installer)" }
  if ($process.ExitCode -ne 0) { throw "Cue installer exited with $($process.ExitCode) ($Installer)" }
  if (-not (Test-Path -LiteralPath $exe)) { throw "Cue.exe was not installed at $exe" }
}

function Stop-SmokeCue {
  $processes = @(Get-Process Cue -ErrorAction SilentlyContinue)
  if ($processes) {
    $processes | Stop-Process -ErrorAction SilentlyContinue
    $processes | Wait-Process -Timeout 15 -ErrorAction Stop
  }
}

function Wait-ForCueState {
  $deadline = (Get-Date).AddSeconds(60)
  do {
    try { return Invoke-RestMethod -Uri $stateUrl -TimeoutSec 2 }
    catch { Start-Sleep -Seconds 1 }
  } until ((Get-Date) -ge $deadline)
  throw 'The previously released Cue did not start its local server.'
}

function Wait-ForUpdatedPanel([switch] $FromInstaller) {
  $deadline = (Get-Date).AddSeconds(60)
  $log = ''
  $header = "(?m)^=== .* Cue $([regex]::Escape($Version)) win32-x64 pid (\d+) exe [^\r\n]+ args "
  if ($FromInstaller) { $header += ".*--updated(?:\s|$)" }
  do {
    if (Test-Path -LiteralPath $startupLog) { $log = Get-Content -LiteralPath $startupLog -Raw }
    if ($log -match 'startup failed:') { throw $log }
    if ($log -match $header) {
      $cue = Get-Process -Id ([int] $Matches[1]) -ErrorAction SilentlyContinue
      if ($cue -and $cue.Path -eq $exe -and $log -match 'main window ready' -and $log -match 'panel healthy') {
        return
      }
    }
    Start-Sleep -Seconds 1
  } until ((Get-Date) -ge $deadline)
  throw "Could not launch Cue $Version.`n$log"
}

$releasesJson = gh release list --repo $env:GITHUB_REPOSITORY --exclude-drafts --exclude-pre-releases --limit 30 --json tagName
if ($LASTEXITCODE -ne 0) { throw 'Could not list previous stable Cue releases.' }
$previousTag = ($releasesJson | ConvertFrom-Json | Where-Object { $_.tagName -match '^v\d+\.\d+\.\d+$' -and $_.tagName -ne "v$Version" } | Select-Object -First 1).tagName
if (-not $previousTag) { throw 'No previously published stable Cue release was found.' }
$previousInstaller = "Cue-Setup-$($previousTag.Substring(1)).exe"
$downloadDir = Join-Path $env:RUNNER_TEMP 'cue-smoke-previous'
gh release download $previousTag --repo $env:GITHUB_REPOSITORY --pattern $previousInstaller --dir $downloadDir --clobber
if ($LASTEXITCODE -ne 0) { throw "Could not download $previousInstaller." }

try {
  Write-Host "Installing previous release $previousTag"
  Install-Cue (Join-Path $downloadDir $previousInstaller) '/S'
  Start-Process -FilePath $exe
  $previousState = Wait-ForCueState
  $savedPreset = "Upgrade smoke $([guid]::NewGuid())"
  $body = @{ type = 'preset-create'; name = $savedPreset; draft = $previousState.draft } | ConvertTo-Json -Depth 20 -Compress
  $saved = Invoke-RestMethod -Uri 'http://127.0.0.1:4317/api/command' -Method Post `
    -Headers @{ 'X-Poll-Client' = 'panel' } -ContentType 'application/json' -Body $body -TimeoutSec 5
  if ($saved.state.presets.name -notcontains $savedPreset) { throw 'Could not save a preset in the old Cue.' }
  Stop-SmokeCue

  # Leave a registered beta version newer than any current stable build.
  $legacyBeta = '99.0.0-beta.1'
  $staleSlot = Join-Path $profileDir "versions\slots\$legacyBeta-win32-x64"
  $slotResources = Join-Path $staleSlot 'resources'
  New-Item -ItemType Directory -Path $slotResources -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $staleSlot 'Cue.exe') -Value 'obsolete beta executable'
  Set-Content -LiteralPath (Join-Path $slotResources 'app.asar') -Value 'obsolete beta package'
  @{ schema = 1; version = $legacyBeta; platform = 'win32'; arch = 'x64'; appId = 'ru.projectchat.app' } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $slotResources 'cue-runtime.json')
  $slot = @{ kind = 'bundle'; channel = 'beta'; version = $legacyBeta }
  @{ schema = 1; active = $slot; installed = @{ beta = $slot }; pending = $null } |
    ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $legacyRegistry
  $oldRegistryHash = (Get-FileHash -LiteralPath $legacyRegistry).Hash
  '{"runInBackground":true,"updateChannel":"beta"}' |
    Set-Content -LiteralPath (Join-Path $profileDir 'desktop-preferences.json')
  $betaData = Join-Path $profileDir 'app-data-beta'
  New-Item -ItemType Directory -Path $betaData -Force | Out-Null
  $betaDataMarker = Join-Path $betaData 'test-profile-marker.txt'
  Set-Content -LiteralPath $betaDataMarker -Value 'legacy beta data'

  if (Test-Path -LiteralPath $startupLog) { Remove-Item -LiteralPath $startupLog }
  Write-Host "Updating the existing installation to Cue $Version"
  Install-Cue "release/Cue-Setup-$Version.exe" @('/S', '--updated', '--force-run')
  Wait-ForUpdatedPanel -FromInstaller
  Stop-SmokeCue
  Remove-Item -LiteralPath $startupLog
  Write-Host 'Starting Cue normally with a retired beta still cached'
  Start-Process -FilePath $exe
  Wait-ForUpdatedPanel
  if ((Get-FileHash -LiteralPath $legacyRegistry).Hash -ne $oldRegistryHash) { throw 'Cue modified the unused legacy version registry.' }
  if ((Get-Content -LiteralPath $betaDataMarker) -ne 'legacy beta data') { throw 'Cue altered the saved beta data.' }
  $updatedState = Invoke-RestMethod -Uri $stateUrl -TimeoutSec 5
  if ($updatedState.presets.name -notcontains $savedPreset) { throw 'The saved preset was missing after the upgrade.' }
} finally {
  Stop-SmokeCue
}
