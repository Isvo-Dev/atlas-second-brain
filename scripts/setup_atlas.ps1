<#
.SYNOPSIS
  Atlas First-Run Hardware Auto-Detect & 3-Way Model Setup Wizard (Windows).
  Detects system RAM + NVIDIA GPU VRAM, recommends the optimal hardware profile
  (air-8gb / balanced-16gb / desktop-gpu), lets the user choose between:
    1) Local Qwen (Private Offline, Recommended)
    2) Local Qwen Abliterated (Unrestricted Local Security / Research)
    3) Sign in with ChatGPT (OpenAI OAuth Gateway / API Key)
  Installs Atlas through install_atlas.mjs (packages, database, models) and writes the settings file that the server reads.
#>
param(
  [ValidateSet("", "local-qwen", "local-qwen-abliterated", "openai-oauth")]
  [string]$Mode = "",
  [switch]$DryRun,
  [switch]$SkipPull,
  [switch]$SkipPackages,
  [switch]$NonInteractive,
  [switch]$SpeechModel  # also fetch the speech model, without asking
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$LocalDir = Join-Path $RepoRoot ".local"
$ConfigPath = Join-Path $RepoRoot "atlas-layer\02-settings\atlas.config.json"

function Get-HardwareDetection {
  $ramGb = 8.0
  try {
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop
    $ramGb = [math]::Round(($cs.TotalPhysicalMemory / 1GB), 1)
  } catch {
    try {
      $cs = Get-WmiObject Win32_ComputerSystem -ErrorAction SilentlyContinue
      if ($cs) { $ramGb = [math]::Round(($cs.TotalPhysicalMemory / 1GB), 1) }
    } catch {}
  }

  $gpuName = $null
  $vramGb = 0.0
  $nvidiaSmi = Get-Command "nvidia-smi" -ErrorAction SilentlyContinue
  if ($nvidiaSmi) {
    try {
      $out = & $nvidiaSmi.Source --query-gpu=name,memory.total --format=csv,noheader,nounits 2>$null
      if ($out) {
        $first = ($out | Select-Object -First 1).ToString().Split(",")
        if ($first.Count -ge 2) {
          $gpuName = $first[0].Trim()
          $vramMib = [double]$first[1].Trim()
          $vramGb = [math]::Round(($vramMib / 1024.0), 1)
        }
      }
    } catch {}
  }

  $tier = "balanced-16gb"
  $localChat = "qwen3:4b-instruct"
  $ablitChat = "huihui_ai/qwen3-abliterated:4b"
  $reason = "Balanced laptop profile (16 GB class): fast 4B Qwen + bge-m3 embeddings."

  if ($vramGb -ge 6.0) {
    $tier = "desktop-gpu"
    $localChat = "qwen3:4b-instruct"
    $ablitChat = "huihui_ai/qwen3-abliterated:4b"
    if ($vramGb -ge 10.0) {
      $localChat = "qwen3:8b"
    }
    $reason = "Dedicated GPU detected ($gpuName, $vramGb GB VRAM): warm VRAM keeps chat + bge-m3 instant."
  } elseif ($ramGb -le 10.0) {
    $tier = "air-8gb"
    $localChat = "qwen3:1.7b"
    $ablitChat = "huihui_ai/qwen3-abliterated:4b"
    $reason = "Low-memory 8 GB class device ($ramGb GB RAM): compact 1.7B Qwen + Air Mode memory ceiling."
  }

  return [PSCustomObject]@{
    RamGb       = $ramGb
    GpuName     = $gpuName
    VramGb      = $vramGb
    Profile     = $tier
    LocalChat   = $localChat
    AblitChat   = $ablitChat
    EmbedModel  = "bge-m3:latest"
    VisionModel = "qwen3-vl:4b"
    Reason      = $reason
  }
}

Write-Host ""
Write-Host "=========================================================" -ForegroundColor Cyan
Write-Host "  ATLAS — First-Run Hardware & Model Setup Wizard (Win)  " -ForegroundColor Cyan
Write-Host "=========================================================" -ForegroundColor Cyan
Write-Host ""

$hw = Get-HardwareDetection
Write-Host "Detected Hardware:" -ForegroundColor White
Write-Host ("  RAM:     {0} GB" -f $hw.RamGb)
if ($hw.GpuName) {
  Write-Host ("  GPU:     {0} ({1} GB VRAM)" -f $hw.GpuName, $hw.VramGb)
} else {
  Write-Host "  GPU:     Integrated / CPU"
}
Write-Host ("  Profile: {0}" -f $hw.Profile) -ForegroundColor Green
Write-Host ("  Reason:  {0}" -f $hw.Reason)
Write-Host ""

if ([string]::IsNullOrWhiteSpace($Mode)) {
  if ($NonInteractive) {
    $Mode = "local-qwen"
  } else {
    Write-Host "Choose your Atlas Model Mode:" -ForegroundColor White
    Write-Host ("  [1] Local Qwen (Recommended · 100% private offline · {0})" -f $hw.LocalChat)
    Write-Host ("  [2] Local Qwen Abliterated ({0})" -f $hw.AblitChat)
    Write-Host "      The safety limits of this model were removed. It can give harmful or wrong answers." -ForegroundColor Yellow
    Write-Host "  [3] Sign in with ChatGPT (OpenAI OAuth Gateway / BYO API Key · gpt-4o-mini)"
    Write-Host ""
    $choice = Read-Host "Enter choice [1-3] (default: 1)"
    switch ($choice.Trim()) {
      "2" { $Mode = "local-qwen-abliterated" }
      "3" { $Mode = "openai-oauth" }
      default { $Mode = "local-qwen" }
    }
  }
}

$activeModel = $hw.LocalChat
$modelsToPull = @($hw.LocalChat, $hw.EmbedModel)
if ($Mode -eq "local-qwen-abliterated") {
  $activeModel = $hw.AblitChat
  $modelsToPull = @($hw.AblitChat, $hw.EmbedModel)
} elseif ($Mode -eq "openai-oauth") {
  $activeModel = "gpt-4o-mini"
  $modelsToPull = @($hw.EmbedModel)
}
if ($Mode -eq "openai-oauth") {
  Write-Host ""
  Write-Host "Choice 3 is for people who already run a ChatGPT gateway or have an OpenAI key." -ForegroundColor Yellow
  Write-Host "After setup nothing answers yet: finish it in Atlas under Settings, Models, and turn on online AI there." -ForegroundColor Yellow
}

Write-Host ""
Write-Host ("Selected Mode:    {0}" -f $Mode) -ForegroundColor Cyan
Write-Host ("Active Model:     {0}" -f $activeModel) -ForegroundColor Cyan
Write-Host ("Hardware Profile: {0}" -f $hw.Profile) -ForegroundColor Cyan
Write-Host ("Local Models:     {0}" -f ($modelsToPull -join ", ")) -ForegroundColor Cyan

if ($DryRun) {
  Write-Host ""
  Write-Host "[DryRun] Skipping Ollama pulls and config file write." -ForegroundColor Yellow
  exit 0
}

$NodeCmd = Get-Command "node" -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Host "[!] Node.js was not found. Install it from https://nodejs.org and start Setup Atlas.bat again." -ForegroundColor Yellow
  exit 1
}
$installArgs = @((Join-Path $PSScriptRoot "install_atlas.mjs"), "--models", ($modelsToPull -join ","))
if ($Mode -ne "openai-oauth") { $installArgs += @("--chat", $activeModel) }
if ($SkipPull) { $installArgs += "--skip-models" }
if ($SkipPackages) { $installArgs += "--skip-packages" }
# The speech model is fetched only after a yes. Without it Atlas cannot listen to podcasts and sound files.
$wantsSpeech = $SpeechModel.IsPresent
# A download that broke off leaves a folder without the finished model, so look for the model itself.
$speechThere = @(Get-ChildItem -LiteralPath (Join-Path $LocalDir "whisper-models") -Recurse -Filter "model.bin" -ErrorAction SilentlyContinue).Count -gt 0
if (-not $wantsSpeech -and -not $NonInteractive -and -not $SkipPackages -and -not $speechThere) {
  Write-Host ""
  Write-Host "Atlas can turn podcasts, sound files and microphone speech into text on this computer."
  Write-Host "For this it needs a small speech model: Whisper tiny, about 75 MB, from Hugging Face (huggingface.co/Systran/faster-whisper-tiny, MIT licence)."
  $speechAnswer = Read-Host "Download the speech model now? [Y/n]"
  $wantsSpeech = $speechAnswer.Trim() -notmatch '^[nN]'
}
if ($wantsSpeech) { $installArgs += "--speech-model" }
& $NodeCmd.Source @installArgs
if ($LASTEXITCODE -ne 0) { exit 1 }

if (-not (Test-Path $LocalDir)) {
  New-Item -ItemType Directory -Path $LocalDir -Force | Out-Null
}

$cfg = @{}
if (Test-Path $ConfigPath) {
  try {
    $raw = Get-Content -Raw -Path $ConfigPath
    $parsed = $raw | ConvertFrom-Json
    foreach ($p in $parsed.PSObject.Properties) {
      $cfg[$p.Name] = $p.Value
    }
  } catch {}
}

$cfg["hardwareProfile"] = $hw.Profile
$cfg["modelMode"] = $Mode
$cfg["activeModel"] = $activeModel

$jsonOut = $cfg | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText($ConfigPath, $jsonOut, (New-Object System.Text.UTF8Encoding($false)))

Write-Host ""
Write-Host ("Saved Atlas setup to {0}" -f $ConfigPath) -ForegroundColor Green
Write-Host "You can now double-click 'Start Atlas.bat' to launch Atlas on http://127.0.0.1:3001" -ForegroundColor Green
Write-Host ""
