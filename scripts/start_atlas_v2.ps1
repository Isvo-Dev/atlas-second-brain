<#
.SYNOPSIS
    Cross-platform Atlas v2 (MIT AnythingLLM + ICM Vault Sidecar) Windows loopback launcher.

.DESCRIPTION
    Starts local-only Atlas v2 services bound strictly to 127.0.0.1:
      1. Isolated cloud-disabled Ollama (OLLAMA_NO_CLOUD=1) on 127.0.0.1:<OllamaPort>
      2. Atlas ICM Vault & Ingestion Sidecar on 127.0.0.1:<SidecarPort>
      3. AnythingLLM Collector on 127.0.0.1:<CollectorPort>
      4. AnythingLLM Server + Atlas UI on http://127.0.0.1:<ServerPort>
      5. Optional Atlas 24/7 MCP Bridge on 127.0.0.1:<McpPort> (with -WithMcp)

    Supports -AirMode (OLLAMA_MAX_LOADED_MODELS=1, OLLAMA_KEEP_ALIVE=2m),
    -Stop (stops tracked Atlas v2 processes), -Status, -DryRun, and -Wait.
    Windows PowerShell 5.1 compatible. Never reads or logs secrets.
#>
[CmdletBinding()]
param(
    [switch]$AirMode,
    [switch]$WithMcp,

    [ValidateSet("local", "cloud")]
    [string]$McpMode = "local",

    [switch]$SkipOllama,
    [switch]$Stop,
    [switch]$Status,
    [switch]$DryRun,
    [switch]$Wait,

    [string]$VaultDir = "",

    # How long to wait until every program answers. The first start on a computer is slow.
    [ValidateRange(1, 600)]
    [int]$WaitSeconds = 90,

    [ValidateRange(1, 65535)]
    [int]$ServerPort = 3001,

    [ValidateRange(1, 65535)]
    [int]$CollectorPort = 8888,

    [ValidateRange(1, 65535)]
    [int]$SidecarPort = 8795,

    [ValidateRange(1, 65535)]
    [int]$OllamaPort = 11435,

    [ValidateRange(1, 65535)]
    [int]$McpPort = 8796
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$LoopbackHost = "127.0.0.1"
$OllamaHost = "${LoopbackHost}:${OllamaPort}"
$OllamaUrl = "http://${OllamaHost}"
$SidecarUrl = "http://${LoopbackHost}:${SidecarPort}"
$CollectorUrl = "http://${LoopbackHost}:${CollectorPort}"
$ServerUrl = "http://${LoopbackHost}:${ServerPort}"
$McpUrl = "http://${LoopbackHost}:${McpPort}"
$OllamaOrigins = "http://127.0.0.1:*,http://localhost:*"

$DefaultVaultDir = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot ".local\atlas-vault"))
$OllamaModelsDir = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot ".local\diagnostics\models"))
# The sidecar writes and unpacks backups only here and in storage\atlas-restore.
$BackupDir = if ($env:ATLAS_BACKUP_DIR) { [System.IO.Path]::GetFullPath($env:ATLAS_BACKUP_DIR) } else { [System.IO.Path]::GetFullPath((Join-Path $RepoRoot ".local\backups")) }
$LogsDir = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot ".local\logs"))
$StateFile = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot ".local\atlas-v2-launcher-state.json"))
$ServerDir = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot "anything-llm\server"))
$CollectorDir = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot "anything-llm\collector"))
$StorageDir = [System.IO.Path]::GetFullPath((Join-Path $ServerDir "storage"))
$SidecarScript = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot "atlas-layer\03-icm-vault-sidecar\server.py"))
$McpScript = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot "atlas-layer\05-mcp-bridge\mcp_server.py"))

if ([string]::IsNullOrWhiteSpace($VaultDir)) {
    $ResolvedVaultDir = $DefaultVaultDir
} else {
    $trimmed = $VaultDir.Trim()
    if ([System.IO.Path]::IsPathRooted($trimmed)) {
        $ResolvedVaultDir = [System.IO.Path]::GetFullPath($trimmed)
    } else {
        $ResolvedVaultDir = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot $trimmed))
    }
}

function Write-Utf8NoBom {
    param([string]$Path, [string]$Content)
    $parent = Split-Path -Parent $Path
    if (-not [string]::IsNullOrWhiteSpace($parent)) {
        [System.IO.Directory]::CreateDirectory($parent) | Out-Null
    }
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Content, $enc)
}

function Format-ProcessArg {
    param([string]$Value)
    if ($Value -match '[\s"]') {
        $escaped = $Value -replace '(\\*)"', '$1$1\"'
        $escaped = $escaped -replace '(\\+)$', '$1$1'
        return '"' + $escaped + '"'
    }
    return $Value
}

function Test-LoopbackHttpOk {
    param([string]$Uri, [int]$TimeoutSec = 2)
    try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri $Uri -Method Get -TimeoutSec $TimeoutSec -ErrorAction Stop
        return ($resp.StatusCode -eq 200)
    } catch {
        return $false
    }
}

# Whether the program at this address still runs. Test-LoopbackHttpOk cannot tell a busy program from a stopped one.
function Test-StillThere {
    param([string]$Uri)
    $port = ([uri]$Uri).Port
    # Another program can have the same port at an address where Atlas never is.
    $here = @("127.0.0.1", "0.0.0.0", "::", "::1")
    $isHeld = {
        $network = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
        @($network.GetActiveTcpListeners() | Where-Object { $_.Port -eq $port -and $here -contains "$($_.Address)" }).Count -gt 0
    }
    # Nobody listens. Asking a closed port would take a second.
    if (-not (& $isHeld)) { return $false }
    try {
        $answer = Invoke-WebRequest -UseBasicParsing -Uri $Uri -Method Get -TimeoutSec 1 -ErrorAction Stop
        return ($answer.StatusCode -eq 200)
    } catch {
        # An answer of another kind comes from a program that is not Atlas. No answer: it is busy, or it ended just now.
        if ($null -ne (Get-PropOrDefault -Object $_.Exception -Name "Response")) { return $false }
        return (& $isHeld)
    }
}

function Get-PropOrDefault {
    param($Object, [string]$Name, $Default = $null)
    if ($null -eq $Object) { return $Default }
    if ($Object.PSObject.Properties.Match($Name).Count -gt 0) { return $Object.$Name }
    return $Default
}

function Test-TrackedProcessAlive {
    param($ProcessId, [string]$ExpectedPattern)
    if ($null -eq $ProcessId) { return $false }
    try {
        $idInt = [int]$ProcessId
        if ($idInt -le 0) { return $false }
        $proc = Get-Process -Id $idInt -ErrorAction Stop
        return ($proc.ProcessName -match $ExpectedPattern)
    } catch {
        return $false
    }
}

# For the person who double-clicked: one plain sentence, and exit code 2 so that the .bat file adds nothing.
function Stop-WithPlainText {
    param([string]$Text)
    [Console]::Out.WriteLine("  [!] $Text")
    exit 2
}

# Windows has a python.exe that only opens the shop, and a removed Python leaves a dead one in .local, so try it.
function Resolve-Python {
    param([string[]]$FallbackPaths)
    $found = @($FallbackPaths) + @(Get-Command "python" -All -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
    foreach ($candidate in $found) {
        if ([string]::IsNullOrWhiteSpace($candidate) -or -not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        try {
            $answer = & { $ErrorActionPreference = "SilentlyContinue"; & $candidate -c "import sys; print(sys.version_info >= (3, 11))" 2>$null }
            if ("$answer".Trim() -eq "True") { return $candidate }
        } catch { }
    }
    Stop-WithPlainText "Python does not work or was not found. Start Setup Atlas again. It says which Python to install and where to get it."
}

function Resolve-ExecutablePath {
    param([string]$CommandName, [string]$PlainName, [string[]]$FallbackPaths = @())
    foreach ($candidate in $FallbackPaths) {
        if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            return $candidate
        }
    }
    $cmd = Get-Command $CommandName -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $cmd -and -not [string]::IsNullOrWhiteSpace($cmd.Source)) {
        return $cmd.Source
    }
    Stop-WithPlainText "$PlainName was not found. Start Setup Atlas again. It says where to get it."
}

function Start-WithScopedEnv {
    param(
        [string]$FilePath,
        [string[]]$ArgumentList,
        [string]$WorkingDirectory,
        [hashtable]$EnvVars,
        [string]$StdoutLog,
        [string]$StderrLog
    )
    $saved = @{}
    foreach ($k in $EnvVars.Keys) {
        $saved[$k] = [System.Environment]::GetEnvironmentVariable($k, "Process")
        [System.Environment]::SetEnvironmentVariable($k, [string]$EnvVars[$k], "Process")
    }
    try {
        $formatted = @($ArgumentList | ForEach-Object { Format-ProcessArg $_ })
        $proc = Start-Process `
            -FilePath $FilePath `
            -ArgumentList $formatted `
            -WorkingDirectory $WorkingDirectory `
            -WindowStyle Hidden `
            -RedirectStandardOutput $StdoutLog `
            -RedirectStandardError $StderrLog `
            -PassThru
        return $proc.Id
    } finally {
        foreach ($k in $saved.Keys) {
            [System.Environment]::SetEnvironmentVariable($k, $saved[$k], "Process")
        }
    }
}

# For the person who double-clicked: one plain sentence, and exit code 2 so that the .bat file adds nothing.
function Stop-WithPlainText {
    param([string]$Text)
    [Console]::Out.WriteLine("  [!] $Text")
    exit 2
}

function Read-LauncherState {
    if (-not (Test-Path -LiteralPath $StateFile -PathType Leaf)) { return $null }
    try {
        return (Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8) | ConvertFrom-Json
    } catch {
        return $null
    }
}

# What the last start of this folder wrote down about one of its programs, as long as that program still runs.
# Windows gives a number to a new program later, so one that began after the record is not it.
function Get-RecordedProgram {
    param([string]$Name)
    $entry = Get-PropOrDefault -Object (Get-PropOrDefault -Object $ExistingState -Name "processes") -Name $Name
    $recordedPid = Get-PropOrDefault -Object $entry -Name "pid"
    if (-not (Test-TrackedProcessAlive -ProcessId $recordedPid -ExpectedPattern (Get-PropOrDefault -Object $entry -Name "expected_process" -Default "^$"))) { return $null }
    $writtenAt = Get-PropOrDefault -Object $ExistingState -Name "started_at_utc"
    if ($null -ne $writtenAt) {
        try {
            $began = (Get-Process -Id ([int]$recordedPid) -ErrorAction Stop).StartTime.ToUniversalTime()
            $written = [datetime]::Parse([string]$writtenAt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]"AssumeUniversal, AdjustToUniversal")
            if ($began -gt $written.AddSeconds(5)) { return $null }
        } catch {
            return $null
        }
    }
    return [pscustomobject]@{ Id = [int]$recordedPid; IsDated = ($null -ne $writtenAt) }
}

# The programs that listen on a port of this computer.
function Get-PortHolders {
    param([int]$Port)
    $here = @("127.0.0.1", "0.0.0.0", "::")
    # Quick, but without the process. Most ports are free, and the next step takes seconds on a busy computer.
    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if (@($listeners | Where-Object { $_.Port -eq $Port -and $here -contains "$($_.Address)" }).Count -eq 0) { return }
    # The word for "listening" depends on the language of Windows. A listener has no port on the other side.
    $ids = @(& "$env:SystemRoot\System32\netstat.exe" -ano |
        Where-Object { $_ -match '^\s*TCP\s+\[?([^\s\]]+)\]?:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$' -and [int]$Matches[2] -eq $Port -and $here -contains $Matches[1] } |
        ForEach-Object { [int]($_ -split '\s+' | Where-Object { $_ } | Select-Object -Last 1) } | Sort-Object -Unique)
    foreach ($id in $ids) {
        $found = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
        [pscustomobject]@{
            Id      = $id
            Parent  = [int](Get-PropOrDefault -Object $found -Name "ParentProcessId" -Default 0)
            Name    = [string](Get-PropOrDefault -Object $found -Name "Name" -Default "a program of Windows")
            Command = ([string](Get-PropOrDefault -Object $found -Name "CommandLine" -Default "")).Replace("/", "\")
        }
    }
}

function Test-SamePath {
    param([string]$One, [string]$Other)
    try {
        return ([System.IO.Path]::GetFullPath($One).TrimEnd("\") -ieq [System.IO.Path]::GetFullPath($Other).TrimEnd("\"))
    } catch {
        return $false
    }
}

# True when this program of Atlas already runs here. False when its port is free. Anything else on the port ends the start:
# an Atlas of another folder or vault and a foreign program are named, and never used, stopped or started beside.
function Test-AlreadyHere {
    param([string]$Name, [int]$Port, [string]$Script)
    $recorded = Get-RecordedProgram -Name $Name
    $holders = @(Get-PortHolders -Port $Port)
    foreach ($holder in $holders) {
        $isRecorded = $null -ne $recorded -and (@($holder.Id, $holder.Parent) -contains $recorded.Id)
        $isHere = $isRecorded -or $holder.Command.IndexOf($Script, [StringComparison]::OrdinalIgnoreCase) -ge 0
        if (-not $isHere) {
            $tail = $Script.Substring($RepoRoot.Length)
            if ($holder.Command -match ('(?i)([a-z]:\\[^"]*?)' + [regex]::Escape($tail))) {
                Stop-WithPlainText "Atlas already runs from another folder: $($Matches[1]). It was left alone. Stop that Atlas first, then start this one."
            }
            Stop-WithPlainText "Port $Port is used by another program: $($holder.Name) (process $($holder.Id)). Atlas did not start. Close that program, then start Atlas again."
        }
        if ($holder.Command -match '(?i)--vault-root\s+(?:"([^"]+)"|(\S+))') {
            $itsVault = if ($Matches.ContainsKey(1)) { $Matches[1] } else { $Matches[2] }
        } else {
            $itsVault = Get-PropOrDefault -Object $ExistingState -Name "vault_dir" -Default $ResolvedVaultDir
        }
        if (-not (Test-SamePath -One $itsVault -Other $ResolvedVaultDir)) {
            Stop-WithPlainText "Atlas already runs with another vault: $itsVault. It was left alone. Stop Atlas first, then start it with this vault."
        }
    }
    if ($holders.Count -gt 0) { return $true }
    # Started a moment ago, and not listening yet.
    return ($null -ne $recorded -and $recorded.IsDated -and (Get-PropOrDefault -Object (Get-PropOrDefault -Object $ExistingState -Name "ports") -Name $Name) -eq $Port)
}

$ExistingState = Read-LauncherState

# ---------------------------------------------------------------------------
# -Stop mode: cleanly stop tracked Atlas v2 services
# ---------------------------------------------------------------------------
if ($Stop.IsPresent) {
    $told = [ordered]@{}
    $procsObj = Get-PropOrDefault -Object $ExistingState -Name "processes" -Default $null
    $order = @("mcp", "server", "collector", "sidecar", "ollama")
    foreach ($svcName in $order) {
        $entry = Get-PropOrDefault -Object $procsObj -Name $svcName -Default $null
        $pidVal = Get-PropOrDefault -Object $entry -Name "pid" -Default $null
        $startedByUs = Get-PropOrDefault -Object $entry -Name "started_by_launcher" -Default $false
        $pattern = Get-PropOrDefault -Object $entry -Name "expected_process" -Default ".*"
        if ($startedByUs -and (Test-TrackedProcessAlive -ProcessId $pidVal -ExpectedPattern $pattern)) {
            try {
                Stop-Process -Id ([int]$pidVal) -Force -ErrorAction Stop
                Wait-Process -Id ([int]$pidVal) -Timeout 10 -ErrorAction SilentlyContinue
            } catch {
                Write-Warning "Could not stop ${svcName} (pid=${pidVal}): $($_.Exception.Message)"
            }
            $told[$svcName] = @{ ProcessId = $pidVal; ExpectedPattern = $pattern }
        }
    }
    # A program can answer, or be there, for some seconds after it was stopped, so look again before saying that it still runs.
    # Only what still runs is asked again.
    $addresses = [ordered]@{
        server    = "${ServerUrl}/api/ping"
        collector = "${CollectorUrl}/accepts"
        sidecar   = "${SidecarUrl}/health"
        ollama    = "${OllamaUrl}/api/tags"
        mcp       = "${McpUrl}/health"
    }
    $running = @($addresses.Keys)
    $judgeAt = (Get-Date).AddSeconds(8)
    do {
        Start-Sleep -Milliseconds 400
        # Every program that is named below was asked once more after the eight seconds.
        $isLastLook = (Get-Date) -ge $judgeAt
        $running = @($running | Where-Object { Test-StillThere -Uri $addresses[$_] })
        # Ollama can be shared with other programs, so it may stay without being a fault.
        $online = @($running | Where-Object { $_ -ne "ollama" })
        $notStopped = @($told.Keys | Where-Object { $process = $told[$_]; Test-TrackedProcessAlive @process })
    } while (($online.Count -gt 0 -or $notStopped.Count -gt 0) -and -not $isLastLook)
    $stopped = @($told.Keys | Where-Object { $notStopped -notcontains $_ } | ForEach-Object { "${_}(pid=$($told[$_].ProcessId))" })
    # The record is the only way to stop these programs later, so it stays while one of them runs.
    if ($notStopped.Count -eq 0 -and (Test-Path -LiteralPath $StateFile -PathType Leaf)) {
        Remove-Item -LiteralPath $StateFile -Force -ErrorAction SilentlyContinue
    }
    $summary = [ordered]@{ action = "stop"; stopped = $stopped }
    foreach ($svcName in $addresses.Keys) { $summary["${svcName}_online"] = $running -contains $svcName }
    $stillRunning = @(@("server", "collector", "sidecar", "mcp") | Where-Object { ($online -contains $_) -or ($notStopped -contains $_) })
    $summary["still_running"] = $stillRunning
    $summary | ConvertTo-Json -Depth 4
    if ($stillRunning.Count -gt 0) { exit 1 }
    exit 0
}

# ---------------------------------------------------------------------------
# -Status mode: report live health without starting anything
# ---------------------------------------------------------------------------
if ($Status.IsPresent) {
    $statusObj = [ordered]@{
        server    = [ordered]@{ url = $ServerUrl; online = Test-LoopbackHttpOk -Uri "${ServerUrl}/api/ping" -TimeoutSec 2 }
        collector = [ordered]@{ url = $CollectorUrl; online = Test-LoopbackHttpOk -Uri "${CollectorUrl}/accepts" -TimeoutSec 2 }
        sidecar   = [ordered]@{ url = $SidecarUrl; online = Test-LoopbackHttpOk -Uri "${SidecarUrl}/health" -TimeoutSec 2 }
        ollama    = [ordered]@{ url = $OllamaUrl; online = Test-LoopbackHttpOk -Uri "${OllamaUrl}/api/tags" -TimeoutSec 2 }
        mcp       = [ordered]@{ url = $McpUrl; online = Test-LoopbackHttpOk -Uri "${McpUrl}/health" -TimeoutSec 2 }
    }
    $statusObj | ConvertTo-Json -Depth 4
    exit 0
}

# ---------------------------------------------------------------------------
# -DryRun mode: print structured launch plan without spawning processes
# ---------------------------------------------------------------------------
$OllamaEnvMap = [ordered]@{
    OLLAMA_HOST     = $OllamaHost
    OLLAMA_MODELS   = $OllamaModelsDir
    OLLAMA_NO_CLOUD = "1"
    OLLAMA_ORIGINS  = $OllamaOrigins
}
if ($AirMode.IsPresent) {
    $OllamaEnvMap["OLLAMA_MAX_LOADED_MODELS"] = "1"
    $OllamaEnvMap["OLLAMA_KEEP_ALIVE"] = "2m"
}

if ($DryRun.IsPresent) {
    $plan = [ordered]@{
        dry_run        = $true
        air_mode       = $AirMode.IsPresent
        loopback_host  = $LoopbackHost
        vault_dir      = ".local/atlas-vault"
        urls           = [ordered]@{
            server    = $ServerUrl
            collector = $CollectorUrl
            sidecar   = $SidecarUrl
            ollama    = $OllamaUrl
            mcp       = if ($WithMcp.IsPresent) { $McpUrl } else { $null }
        }
        ollama_env     = [ordered]@{
            OLLAMA_HOST              = $OllamaHost
            OLLAMA_NO_CLOUD          = "1"
            OLLAMA_ORIGINS           = $OllamaOrigins
            OLLAMA_MAX_LOADED_MODELS = if ($AirMode.IsPresent) { "1" } else { "default" }
            OLLAMA_KEEP_ALIVE        = if ($AirMode.IsPresent) { "2m" } else { "5m" }
        }
        mcp_enabled    = $WithMcp.IsPresent
        mcp_mode       = $McpMode
        skip_ollama    = $SkipOllama.IsPresent
        telemetry      = "DISABLE_TELEMETRY=true"
    }
    $plan | ConvertTo-Json -Depth 5
    exit 0
}

# ---------------------------------------------------------------------------
# Live startup
# ---------------------------------------------------------------------------
# A restore that was interrupted can leave the database moved aside. The server repairs that when it starts, and it can only do so
# when it is started. So with the plan of a restore in its place, a missing database does not mean "not set up".
$database = Join-Path $StorageDir "anythingllm.db"
$restorePlan = Join-Path $StorageDir "atlas-restore\plan.json"
$setUp = @((Join-Path $ServerDir "node_modules"), (Join-Path $CollectorDir "node_modules"))
if (-not (Test-Path -LiteralPath $restorePlan -PathType Leaf)) { $setUp += $database }
if (@($setUp | Where-Object { -not (Test-Path -LiteralPath $_) }).Count -gt 0 -and -not (Test-LoopbackHttpOk -Uri "${ServerUrl}/api/ping" -TimeoutSec 2)) {
    Stop-WithPlainText "Atlas is not set up yet. Run Setup Atlas first, and wait until it says that Atlas is installed."
}
[System.IO.Directory]::CreateDirectory((Join-Path $RepoRoot ".local")) | Out-Null

# One start at a time. A second double-click waits here, and then finds what the first one started.
$StartLock = $null
$lockUntil = (Get-Date).AddSeconds($WaitSeconds + 30)
while ($null -eq $StartLock) {
    try {
        $StartLock = [System.IO.File]::Open((Join-Path $RepoRoot ".local\atlas-v2-start.lock"), "OpenOrCreate", "ReadWrite", "None")
    } catch [System.IO.IOException] {
        if ((Get-Date) -gt $lockUntil) { Stop-WithPlainText "Atlas is already being started. Wait a minute, then look whether it is open." }
        Start-Sleep -Milliseconds 500
    }
}
$ExistingState = Read-LauncherState

# Look at every port before anything starts, so that a refusal leaves nothing behind.
$CollectorScript = Join-Path $CollectorDir "index.js"
$ServerScript = Join-Path $ServerDir "index.js"
$RecordedPorts = Get-PropOrDefault -Object $ExistingState -Name "ports"
foreach ($known in @(@("server", $ServerPort, $ServerScript), @("collector", $CollectorPort, $CollectorScript), @("sidecar", $SidecarPort, $SidecarScript), @("mcp", $McpPort, $McpScript))) {
    $itsPort = Get-PropOrDefault -Object $RecordedPorts -Name $known[0]
    if ($null -eq $itsPort -or [int]$itsPort -eq $known[1]) { continue }
    $recorded = Get-RecordedProgram -Name $known[0]
    if ($null -ne $recorded -and @(Get-PortHolders -Port ([int]$itsPort) | Where-Object { @($_.Id, $_.Parent) -contains $recorded.Id }).Count -gt 0) {
        Stop-WithPlainText "Atlas already runs from this folder on port $itsPort. It was left alone. Stop Atlas first, then start it on other ports."
    }
}
$ServerHere = Test-AlreadyHere -Name "server" -Port $ServerPort -Script $ServerScript
$CollectorHere = Test-AlreadyHere -Name "collector" -Port $CollectorPort -Script $CollectorScript
$SidecarHere = Test-AlreadyHere -Name "sidecar" -Port $SidecarPort -Script $SidecarScript
$McpHere = $WithMcp.IsPresent -and (Test-AlreadyHere -Name "mcp" -Port $McpPort -Script $McpScript)
$OllamaHere = $false
if (-not $SkipOllama.IsPresent) {
    # Ollama can be shared with other programs, so one that answers is used, whoever started it.
    $OllamaHere = Test-LoopbackHttpOk -Uri "${OllamaUrl}/api/tags" -TimeoutSec 2
    foreach ($holder in @(if (-not $OllamaHere) { Get-PortHolders -Port $OllamaPort })) {
        if ($holder.Name -notmatch '^ollama') {
            Stop-WithPlainText "Port $OllamaPort is used by another program: $($holder.Name) (process $($holder.Id)). Atlas did not start. Close that program, then start Atlas again."
        }
        $OllamaHere = $true
    }
}

[System.IO.Directory]::CreateDirectory($LogsDir) | Out-Null
[System.IO.Directory]::CreateDirectory($ResolvedVaultDir) | Out-Null
[System.IO.Directory]::CreateDirectory($OllamaModelsDir) | Out-Null

$SidecarVenvPython = Join-Path $RepoRoot ".local\sidecar-venv\Scripts\python.exe"
$PythonFallbacks = @($SidecarVenvPython)
if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $PythonFallbacks += (Join-Path $env:LOCALAPPDATA "Programs\Python\Python311\python.exe")
}
$PythonExe = Resolve-Python -FallbackPaths $PythonFallbacks

$NodeFallbacks = @()
if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
    $NodeFallbacks += (Join-Path $env:USERPROFILE "nodejs\node.exe")
}
$NodeFallbacks += "C:\Program Files\nodejs\node.exe"
$NodeExe = Resolve-ExecutablePath -CommandName "node" -PlainName "Node.js" -FallbackPaths $NodeFallbacks

$OllamaFallbacks = @()
if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $OllamaFallbacks += (Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe")
}

$ExistingProcs = Get-PropOrDefault -Object $ExistingState -Name "processes" -Default $null

# 1. Isolated Ollama (127.0.0.1:11435)
$OllamaPid = $null
$OllamaStarted = $false
$OllamaStatus = "skipped"
if (-not $SkipOllama.IsPresent) {
    if ($OllamaHere) {
        $OllamaStatus = "already_running"
        $prev = Get-PropOrDefault -Object $ExistingProcs -Name "ollama" -Default $null
        $prevPid = Get-PropOrDefault -Object $prev -Name "pid" -Default $null
        if (Test-TrackedProcessAlive -ProcessId $prevPid -ExpectedPattern '^ollama') {
            $OllamaPid = [int]$prevPid
            $OllamaStarted = [bool](Get-PropOrDefault -Object $prev -Name "started_by_launcher" -Default $false)
        }
    } else {
        $OllamaExe = Resolve-ExecutablePath -CommandName "ollama" -PlainName "Ollama" -FallbackPaths $OllamaFallbacks
        $OllamaPid = Start-WithScopedEnv `
            -FilePath $OllamaExe `
            -ArgumentList @("serve") `
            -WorkingDirectory $RepoRoot `
            -EnvVars $OllamaEnvMap `
            -StdoutLog (Join-Path $LogsDir "ollama-${OllamaPort}.stdout.log") `
            -StderrLog (Join-Path $LogsDir "ollama-${OllamaPort}.stderr.log")
        $OllamaStarted = $true
        $OllamaStatus = "started"
    }
}

# 2. Atlas ICM Vault Sidecar (127.0.0.1:8795)
$SidecarPid = $null
$SidecarStarted = $false
$SidecarStatus = "starting"
if ($SidecarHere) {
    $SidecarStatus = "already_running"
    $prev = Get-PropOrDefault -Object $ExistingProcs -Name "sidecar" -Default $null
    $prevPid = Get-PropOrDefault -Object $prev -Name "pid" -Default $null
    if (Test-TrackedProcessAlive -ProcessId $prevPid -ExpectedPattern '^python') {
        $SidecarPid = [int]$prevPid
        $SidecarStarted = [bool](Get-PropOrDefault -Object $prev -Name "started_by_launcher" -Default $false)
    }
} else {
    $SidecarPid = Start-WithScopedEnv `
        -FilePath $PythonExe `
        -ArgumentList @(
            "-B", $SidecarScript,
            "--host", $LoopbackHost,
            "--port", "$SidecarPort",
            "--vault-root", $ResolvedVaultDir,
            "--backup-root", $BackupDir,
            "--restore-root", (Join-Path $StorageDir "atlas-restore"),
            "--ollama-url", $OllamaUrl
        ) `
        -WorkingDirectory $RepoRoot `
        -EnvVars @{
            PYTHONUNBUFFERED = "1"
            INDRA_CACHE_DIR  = (Join-Path $RepoRoot ".local\indra-models")
        } `
        -StdoutLog (Join-Path $LogsDir "sidecar-${SidecarPort}.stdout.log") `
        -StderrLog (Join-Path $LogsDir "sidecar-${SidecarPort}.stderr.log")
    $SidecarStarted = $true
    $SidecarStatus = "started"
}

# 3. AnythingLLM Collector (127.0.0.1:8888)
$CollectorPid = $null
$CollectorStarted = $false
$CollectorStatus = "starting"
if ($CollectorHere) {
    $CollectorStatus = "already_running"
    $prev = Get-PropOrDefault -Object $ExistingProcs -Name "collector" -Default $null
    $prevPid = Get-PropOrDefault -Object $prev -Name "pid" -Default $null
    if (Test-TrackedProcessAlive -ProcessId $prevPid -ExpectedPattern '^node') {
        $CollectorPid = [int]$prevPid
        $CollectorStarted = [bool](Get-PropOrDefault -Object $prev -Name "started_by_launcher" -Default $false)
    }
} else {
    $CollectorPid = Start-WithScopedEnv `
        -FilePath $NodeExe `
        -ArgumentList @($CollectorScript) `
        -WorkingDirectory $CollectorDir `
        -EnvVars @{
            NODE_ENV          = "production"
            COLLECTOR_HOST    = $LoopbackHost
            COLLECTOR_PORT    = "$CollectorPort"
            STORAGE_DIR       = $StorageDir
            DISABLE_TELEMETRY = "true"
        } `
        -StdoutLog (Join-Path $LogsDir "collector-${CollectorPort}.stdout.log") `
        -StderrLog (Join-Path $LogsDir "collector-${CollectorPort}.stderr.log")
    $CollectorStarted = $true
    $CollectorStatus = "started"
}

# 4. AnythingLLM Server + Atlas UI (127.0.0.1:3001)
$ServerPid = $null
$ServerStarted = $false
$ServerStatus = "starting"
if ($ServerHere) {
    $ServerStatus = "already_running"
    $prev = Get-PropOrDefault -Object $ExistingProcs -Name "server" -Default $null
    $prevPid = Get-PropOrDefault -Object $prev -Name "pid" -Default $null
    if (Test-TrackedProcessAlive -ProcessId $prevPid -ExpectedPattern '^node') {
        $ServerPid = [int]$prevPid
        $ServerStarted = [bool](Get-PropOrDefault -Object $prev -Name "started_by_launcher" -Default $false)
    }
} else {
    $ServerPid = Start-WithScopedEnv `
        -FilePath $NodeExe `
        -ArgumentList @($ServerScript) `
        -WorkingDirectory $ServerDir `
        -EnvVars @{
            NODE_ENV          = "production"
            SERVER_HOST       = $LoopbackHost
            SERVER_PORT       = "$ServerPort"
            COLLECTOR_HOST    = $LoopbackHost
            COLLECTOR_PORT    = "$CollectorPort"
            STORAGE_DIR       = $StorageDir
            DISABLE_TELEMETRY = "true"
            OLLAMA_BASE_PATH  = $OllamaUrl
            ATLAS_SIDECAR_URL = $SidecarUrl
            ATLAS_VAULT_ROOT  = $ResolvedVaultDir
            ATLAS_BACKUP_DIR  = $BackupDir
            ATLAS_OLLAMA_URL  = $OllamaUrl
            ATLAS_MCP_URL     = $McpUrl
        } `
        -StdoutLog (Join-Path $LogsDir "server-${ServerPort}.stdout.log") `
        -StderrLog (Join-Path $LogsDir "server-${ServerPort}.stderr.log")
    $ServerStarted = $true
    $ServerStatus = "started"
}

# 5. Optional Atlas MCP Bridge (127.0.0.1:8796)
$McpPid = $null
$McpStarted = $false
$McpStatus = "disabled"
if ($WithMcp.IsPresent) {
    if ($McpHere) {
        $McpStatus = "already_running"
        $prev = Get-PropOrDefault -Object $ExistingProcs -Name "mcp" -Default $null
        $prevPid = Get-PropOrDefault -Object $prev -Name "pid" -Default $null
        if (Test-TrackedProcessAlive -ProcessId $prevPid -ExpectedPattern '^python') {
            $McpPid = [int]$prevPid
            $McpStarted = [bool](Get-PropOrDefault -Object $prev -Name "started_by_launcher" -Default $false)
        }
    } else {
        $McpPid = Start-WithScopedEnv `
            -FilePath $PythonExe `
            -ArgumentList @(
                "-B", $McpScript,
                "--transport", "http",
                "--mode", $McpMode,
                "--host", $LoopbackHost,
                "--port", "$McpPort",
                "--sidecar-url", $SidecarUrl,
                "--anythingllm-url", $ServerUrl
            ) `
            -WorkingDirectory $RepoRoot `
            -EnvVars @{ PYTHONUNBUFFERED = "1" } `
            -StdoutLog (Join-Path $LogsDir "mcp-${McpPort}.stdout.log") `
            -StderrLog (Join-Path $LogsDir "mcp-${McpPort}.stderr.log")
        $McpStarted = $true
        $McpStatus = "started"
    }
}

# Persist secret-free launcher state
$StateDoc = [ordered]@{
    schema_version = 2
    started_at_utc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    air_mode       = $AirMode.IsPresent
    loopback_host  = $LoopbackHost
    vault_dir      = $ResolvedVaultDir
    ports          = [ordered]@{
        server    = $ServerPort
        collector = $CollectorPort
        sidecar   = $SidecarPort
        ollama    = $OllamaPort
        mcp       = $McpPort
    }
    processes      = [ordered]@{
        ollama    = [ordered]@{ pid = $OllamaPid; expected_process = "ollama"; started_by_launcher = $OllamaStarted; status = $OllamaStatus }
        sidecar   = [ordered]@{ pid = $SidecarPid; expected_process = "python"; started_by_launcher = $SidecarStarted; status = $SidecarStatus }
        collector = [ordered]@{ pid = $CollectorPid; expected_process = "node"; started_by_launcher = $CollectorStarted; status = $CollectorStatus }
        server    = [ordered]@{ pid = $ServerPid; expected_process = "node"; started_by_launcher = $ServerStarted; status = $ServerStatus }
        mcp       = [ordered]@{ pid = $McpPid; expected_process = "python"; started_by_launcher = $McpStarted; status = $McpStatus }
    }
}
Write-Utf8NoBom -Path $StateFile -Content (($StateDoc | ConvertTo-Json -Depth 6) + "`n")

# Health wait
$Deadline = (Get-Date).AddSeconds($WaitSeconds)
$OllamaOk = $SkipOllama.IsPresent
$SidecarOk = $false
$CollectorOk = $false
$ServerOk = $false
$McpOk = -not $WithMcp.IsPresent

# The server writes these and ends when it cannot tell how far a restore got, or when its settings file is damaged.
$ServerErrors = Join-Path $LogsDir "server-${ServerPort}.stderr.log"
$RestoreTrouble = $false
$SettingsTrouble = $null

while ((Get-Date) -lt $Deadline) {
    if (-not $OllamaOk) { $OllamaOk = Test-LoopbackHttpOk -Uri "${OllamaUrl}/api/tags" -TimeoutSec 2 }
    if (-not $SidecarOk) { $SidecarOk = Test-LoopbackHttpOk -Uri "${SidecarUrl}/health" -TimeoutSec 2 }
    if (-not $CollectorOk) { $CollectorOk = Test-LoopbackHttpOk -Uri "${CollectorUrl}/accepts" -TimeoutSec 2 }
    if (-not $ServerOk) { $ServerOk = Test-LoopbackHttpOk -Uri "${ServerUrl}/api/ping" -TimeoutSec 2 }
    if (-not $McpOk) { $McpOk = Test-LoopbackHttpOk -Uri "${McpUrl}/health" -TimeoutSec 2 }
    if ($OllamaOk -and $SidecarOk -and $CollectorOk -and $ServerOk -and $McpOk) { break }
    if ($ServerStarted -and -not $ServerOk -and (Test-Path -LiteralPath $ServerErrors)) {
        $RestoreTrouble = [bool](Select-String -LiteralPath $ServerErrors -SimpleMatch "[Atlas] A restore stopped halfway", "[Atlas] Atlas cannot read how far a restore got" -Quiet)
        $SettingsTrouble = Select-String -LiteralPath $ServerErrors -SimpleMatch "[Atlas] Atlas cannot use its settings file" | Select-Object -First 1
        if ($RestoreTrouble -or $SettingsTrouble) { break }
    }
    Start-Sleep -Milliseconds 500
}

Write-Output "Atlas v2 Local Stack Summary"
Write-Output "  Atlas UI     : $ServerUrl (healthy=$ServerOk, status=$ServerStatus, pid=$ServerPid)"
Write-Output "  Collector    : $CollectorUrl (healthy=$CollectorOk, status=$CollectorStatus, pid=$CollectorPid)"
Write-Output "  ICM Sidecar  : $SidecarUrl (healthy=$SidecarOk, status=$SidecarStatus, pid=$SidecarPid)"
Write-Output "  Ollama       : $OllamaUrl (healthy=$OllamaOk, status=$OllamaStatus, pid=$OllamaPid, OLLAMA_NO_CLOUD=1, AirMode=$($AirMode.IsPresent))"
Write-Output "  MCP Bridge   : $McpUrl (healthy=$McpOk, status=$McpStatus, pid=$McpPid)"
if ($ServerStatus -eq "already_running") {
    Write-Output "  NOTE         : Atlas was already running and was kept. To load a new version, stop Atlas first, then start it."
}
Write-Output "  Stop Command : powershell -ExecutionPolicy Bypass -File scripts/start_atlas_v2.ps1 -Stop"

# The server does a prepared restore before it answers. If the plan still waits, an old server kept running or another program held the files.
$RestoreWaits = $false
$PlanFile = Join-Path $StorageDir "atlas-restore\plan.json"
if ($ServerOk -and (Test-Path -LiteralPath $PlanFile)) {
    try { $RestoreWaits = (Get-Content -LiteralPath $PlanFile -Raw -Encoding UTF8 | ConvertFrom-Json).state -eq "ready" } catch { }
}
if ($RestoreWaits) {
    Write-Output ""
    Write-Output "  [!] The restore has not happened yet. Close Atlas completely and start it again. If you have just done that, restart the computer and start Atlas again."
}

if ($RestoreTrouble) {
    Write-Output ""
    Write-Output "  [!] Atlas did not start, because a restore did not finish. Nothing was deleted. Restart the computer and start Atlas again; if this comes back, ask for help."
    $StartLock.Close()
    exit 1
}
if ($SettingsTrouble) {
    # The server says in the same line what to do.
    Write-Output ""
    Write-Output "  [!] $($SettingsTrouble.Line.Replace('[Atlas] ', ''))"
    $StartLock.Close()
    exit 1
}
# Say which program is missing, and why. One of ours that ended does not count as answering: then something else has its port.
$silent = @()
foreach ($one in @(
        @("The page server", "server", $ServerOk, $ServerStatus, $ServerPid, $ServerPort),
        @("The file reader", "collector", $CollectorOk, $CollectorStatus, $CollectorPid, $CollectorPort),
        @("The file service", "sidecar", $SidecarOk, $SidecarStatus, $SidecarPid, $SidecarPort),
        @("Ollama", "ollama", $OllamaOk, $OllamaStatus, $OllamaPid, $OllamaPort),
        @("The bridge for other programs", "mcp", $McpOk, $McpStatus, $McpPid, $McpPort))) {
    $title, $name, $isOk, $began, $itsPid, $itsPort = $one
    $ended = $began -eq "started" -and $null -eq (Get-Process -Id $itsPid -ErrorAction SilentlyContinue)
    if ($isOk -and -not $ended) { continue }
    $silent += $name
    if ($ended) {
        Write-Output "  [!] $title of Atlas ended right after its start. The reason stands at the end of .local\logs\$name-$itsPort.stderr.log."
    } elseif ($began -eq "already_running") {
        $holder = @(Get-PortHolders -Port $itsPort | ForEach-Object { $_.Id }) + @($itsPid) | Where-Object { $null -ne $_ } | Select-Object -First 1
        Write-Output "  [!] $title of Atlas already runs (process $holder), but it does not answer. No second one was started. Stop Atlas, then start it again."
    } else {
        Write-Output "  [!] $title of Atlas started, but it does not answer yet. Wait a minute, then start Atlas again."
    }
}
$StartLock.Close()

if (@($silent | Where-Object { $_ -ne "mcp" }).Count -gt 0) {
    Write-Error "Atlas v2 health check timed out. Inspect logs under .local/logs/."
    exit 1
}

# Atlas runs, but the person must read the sentence above. Code 2 already means that it did not start.
if ($RestoreWaits) { exit 3 }

if ($Wait.IsPresent) {
    $waitPids = @()
    foreach ($p in @($ServerPid, $CollectorPid, $SidecarPid, $McpPid, $OllamaPid)) {
        if ($null -ne $p) { $waitPids += [int]$p }
    }
    if ($waitPids.Count -gt 0) {
        Wait-Process -Id $waitPids -ErrorAction SilentlyContinue
    }
}

exit 0
