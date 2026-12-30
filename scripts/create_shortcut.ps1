param(
  [string]$OutPath = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$TargetBat = Join-Path $RepoRoot "Atlas App.bat"
$IconPath = Join-Path $RepoRoot "atlas-layer\01-theme\atlas-app.ico"

if (-not (Test-Path $TargetBat)) {
  throw "Atlas App.bat not found at $TargetBat"
}
if (-not (Test-Path $IconPath)) {
  throw "Atlas icon not found at $IconPath"
}

if (-not $OutPath) {
  $DesktopDir = [Environment]::GetFolderPath("Desktop")
  $OutPath = Join-Path $DesktopDir "Atlas.lnk"
}

$Shell = New-Object -ComObject WScript.Shell
$Shortcut = $Shell.CreateShortcut($OutPath)
$Shortcut.TargetPath = $TargetBat
$Shortcut.WorkingDirectory = $RepoRoot
$Shortcut.IconLocation = "$IconPath,0"
$Shortcut.WindowStyle = 7  # Minimized launcher so only the clean Edge/Chrome App window appears
$Shortcut.Description = "Atlas — Private Local Second Brain (Opens App Window & Auto-Stops on Close)"
$Shortcut.Save()

Write-Host "Created branded Atlas shortcut: $OutPath"
