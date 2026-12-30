param(
  [string]$AppUrl = "http://127.0.0.1:3001",
  [int]$CollectorPort = 8888,
  [int]$SidecarPort = 8795,
  [int]$OllamaPort = 11435,
  [int]$McpPort = 8796,
  [string]$VaultDir = "",
  [switch]$NoWindow  # for tests: only start Atlas, and print instead of opening windows
)
$ErrorActionPreference = "Stop"

# This window is hidden, so a person sees only what is shown here.
function Stop-WithMessage([string]$Text) {
  if ($NoWindow) { Write-Output $Text }
  else { [void](New-Object -ComObject WScript.Shell).Popup($Text, 0, "Atlas", 48) }
  exit 1
}
$DidNotStart = "Atlas did not start completely. Double-click Stop Atlas, wait a minute and open Atlas App again. If this message comes back, run Setup Atlas."
trap { Stop-WithMessage $DidNotStart }

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

# This window is hidden, so a reason for not starting is shown in a small one.
function Stop-WithReason([string]$Why) {
  if ($NoWindow) { Write-Output $Why } else { [void](New-Object -ComObject WScript.Shell).Popup($Why, 0, "Atlas", 48) }
  exit 1
}

$address = $AppUrl -as [uri]
if (-not $address -or -not $address.IsAbsoluteUri -or $address.Scheme -ne "http" -or @("127.0.0.1", "localhost") -notcontains $address.Host) {
  Stop-WithReason "Atlas starts only on this computer, for example at http://127.0.0.1:3001."
}
$AppUrl = "http://127.0.0.1:$($address.Port)"
$Named = @("CollectorPort", "SidecarPort", "OllamaPort", "McpPort") | Where-Object { $PSBoundParameters.ContainsKey($_) }
# One that is left out would be the port of the usual Atlas.
if (($address.Port -ne 3001 -or $Named) -and (@($Named).Count -lt 4 -or -not $PSBoundParameters.ContainsKey("AppUrl"))) {
  Stop-WithReason "Name every port to start Atlas on other ports: -AppUrl, -CollectorPort, -SidecarPort, -OllamaPort and -McpPort. Atlas did not start."
}

# Starts or stops Atlas, always with every port.
function Invoke-Launcher([string[]]$How) {
  $given = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$(Join-Path $RepoRoot "scripts\start_atlas_v2.ps1")`"") + $How + @(
    "-ServerPort", $address.Port, "-CollectorPort", $CollectorPort, "-SidecarPort", $SidecarPort, "-OllamaPort", $OllamaPort, "-McpPort", $McpPort)
  if ($VaultDir) { $given += @("-VaultDir", "`"$($VaultDir.TrimEnd('\'))`"") }
  # Do not read the output through a pipe: the programs of Atlas hold it open, so this window would wait until Atlas stops.
  $log = [System.IO.Path]::GetTempFileName()
  $launcher = Start-Process powershell -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -ArgumentList $given
  $null = $launcher.Handle  # keeps the exit code
  $launcher.WaitForExit()
  return [pscustomobject]@{ Code = $launcher.ExitCode; Said = @(Get-Content -LiteralPath $log) }
}

$EdgeCandidates = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles}\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
)
$BrowserExe = $EdgeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

# Only the start script can tell whether what runs there is this Atlas, another one or a foreign program.
$start = Invoke-Launcher @("-WithMcp")
# Every code except 0 stops with a sentence. The start says why with [!]; without that the general sentence comes.
if ($start.Code -ne 0) {
  $why = (@($start.Said | Where-Object { $_ -match '\[!\]' }) -join "`n") -replace '(?m)^\s*\[!\]\s*', ''
  if (-not $why) { $why = $DidNotStart }
  Stop-WithReason $why
}

# One that ran before this window goes on after it.
$WasAlreadyRunning = @($start.Said | Where-Object { $_ -match 'already running and was kept' }).Count -gt 0

if ($NoWindow) { Write-Output "started"; exit 0 }
if ($BrowserExe) {
  # Dedicated local profile guarantees the app window runs as its own process so
  # closing the Atlas window cleanly triggers automatic shutdown of local services.
  $ProfileDir = Join-Path $RepoRoot ".local\atlas-app-profile"
  if (-not (Test-Path $ProfileDir)) {
    New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null
  }

  $ArgsList = @(
    "--app=$AppUrl",
    "--user-data-dir=`"$ProfileDir`"",
    "--window-size=1440,900",
    "--no-first-run",
    "--no-default-browser-check"
  )
  $proc = Start-Process -FilePath $BrowserExe -ArgumentList $ArgsList -PassThru
  $proc.WaitForExit()
} else {
  Start-Process $AppUrl
  Write-Host "Atlas opened in your default browser. Press Enter here when you are done to stop Atlas cleanly."
  [void](Read-Host)
}

if (-not $WasAlreadyRunning) {
  $null = Invoke-Launcher @("-Stop")
}
