# StudioFlow Standalone Windows Python Runtime Bootstrapper
# Installs an isolated Python virtual environment in %LOCALAPPDATA%\StudioFlow\runtime\venv
# so StudioFlow runs completely independently without a local dev repository.

param(
    [string]$RequirementsPath = (Join-Path $PSScriptRoot "requirements.txt")
)

$ErrorActionPreference = "Stop"

$RuntimeRoot = Join-Path $env:LOCALAPPDATA "StudioFlow\runtime"
$VenvDir = Join-Path $RuntimeRoot "venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"

Write-Host "=========================================="
Write-Host "  StudioFlow Local Audio Engine Setup"
Write-Host "=========================================="
Write-Host "Target runtime : $VenvDir"
Write-Host "Requirements   : $RequirementsPath"
Write-Host ""

$PythonCmd = $null
foreach ($candidate in @("py -3.12", "py -3.11", "py -3.10", "python")) {
    try {
        $parts = $candidate.Split(" ")
        $exe = $parts[0]
        $args = @()
        if ($parts.Length -gt 1) { $args = $parts[1..($parts.Length - 1)] }
        $ver = & $exe @args -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null
        if ($LASTEXITCODE -eq 0 -and $ver) {
            $PythonCmd = @{ Exe = $exe; Args = $args; Version = $ver.Trim() }
            break
        }
    } catch {}
}

if (-not $PythonCmd) {
    Write-Error "Python 3.10+ was not found on PATH. Install Python 3.12 from https://www.python.org/downloads/ and re-run setup."
    exit 1
}

Write-Host "[1/3] Found Python $($PythonCmd.Version) ($($PythonCmd.Exe))"
New-Item -ItemType Directory -Force -Path $RuntimeRoot | Out-Null

if (-not (Test-Path $VenvPython)) {
    Write-Host "[2/3] Creating isolated virtual environment..."
    $venvArgs = @() + $PythonCmd.Args + @("-m", "venv", $VenvDir)
    & $PythonCmd.Exe @venvArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Failed to create Python virtual environment."
        exit 1
    }
}

Write-Host "[3/3] Installing StudioFlow audio & AI packages..."
& $VenvPython -m pip install --upgrade pip
& $VenvPython -m pip install --no-deps -r $RequirementsPath
if ($LASTEXITCODE -ne 0) {
    Write-Warning "Retrying dependency installation with standard resolver..."
    & $VenvPython -m pip install -r $RequirementsPath
}
if ($LASTEXITCODE -ne 0) {
    Write-Error "Failed to install Python dependencies."
    exit 1
}

Write-Host ""
Write-Host "StudioFlow local audio engine is ready!"
exit 0
