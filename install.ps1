<#
.SYNOPSIS
Install the sypi CLI from a published release.

.DESCRIPTION
irm https://raw.githubusercontent.com/jardo5/sypi/master/install.ps1 | iex

Writes exactly one file, named sypi.exe, into the install directory - nothing
else on the machine is touched and no elevation is asked for. Uninstalling is
deleting that one file.

.PARAMETER Version
Release tag to install. Defaults to the latest release.

.PARAMETER InstallDir
Where the binary lands. Defaults to %LOCALAPPDATA%\Programs\sypi.

.PARAMETER ReleaseBase
Where releases are served from, for a mirror or a test. Requires -Version.
#>
[CmdletBinding()]
param(
    [string]$Version = $env:SYPI_VERSION,
    [string]$InstallDir = $(if ($env:SYPI_INSTALL_DIR) { $env:SYPI_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\sypi' }),
    [string]$ReleaseBase = $(if ($env:SYPI_RELEASE_BASE) { $env:SYPI_RELEASE_BASE } else { 'https://github.com/jardo5/sypi/releases/download' })
)

$ErrorActionPreference = 'Stop'
$repo = 'jardo5/sypi'

function Stop-Install([string]$message) {
    Write-Error "install: $message"
    exit 1
}

# The release has one Windows target. A 32-bit PowerShell process on a 64-bit
# Windows installation reports x86 in PROCESSOR_ARCHITECTURE, so use the OS
# capability instead of the current shell architecture.
function Get-Target {
    if (-not [Environment]::Is64BitOperatingSystem) {
        Stop-Install '32-bit Windows is not supported - build from source instead'
    }
    return 'win32-x64'
}

function Get-LatestVersion {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -UseBasicParsing
    return $release.tag_name
}

$target = Get-Target
$asset = "sypi-$target.exe"
if (($PSBoundParameters.ContainsKey('ReleaseBase') -or $env:SYPI_RELEASE_BASE) -and -not $Version) {
    Stop-Install 'Version is required when ReleaseBase is set'
}
if (-not $Version) { $Version = Get-LatestVersion }
if (-not $Version) { Stop-Install 'no published release was found - pass -Version to install a specific tag' }

$base = "$ReleaseBase/$Version"
$work = New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid()))
$stage = $null
try {
    Write-Host "install: fetching sypi $Version for $target"
    $archive = Join-Path $work $asset
    $sums = Join-Path $work 'checksums.txt'
    try {
        Invoke-WebRequest -Uri "$base/$asset" -OutFile $archive -UseBasicParsing
    } catch {
        Stop-Install "could not download $base/$asset - check the release and the tag"
    }
    try {
        Invoke-WebRequest -Uri "$base/checksums.txt" -OutFile $sums -UseBasicParsing
    } catch {
        Stop-Install 'could not download the checksums - refusing to install unverified bytes'
    }

    $expected = $null
    foreach ($line in Get-Content $sums) {
        $parts = $line -split '\s+'
        if ($parts.Length -ge 2 -and ($parts[1] -eq $asset -or $parts[1] -eq "*$asset")) {
            $expected = $parts[0]
            break
        }
    }
    if (-not $expected) { Stop-Install "$asset is not listed in checksums.txt - the release is incomplete" }

    $actual = (Get-FileHash -Path $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected.ToLowerInvariant()) {
        Stop-Install "$asset failed its checksum - do not run it, and report the release"
    }

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    $destination = Join-Path $InstallDir 'sypi.exe'
    if (Test-Path -LiteralPath $destination -PathType Container) {
        Stop-Install "$destination is a directory - move it before installing"
    }
    $stage = Join-Path $InstallDir ".sypi.$([System.Guid]::NewGuid().ToString('N')).exe"
    Copy-Item -Path $archive -Destination $stage

    try {
        $reported = (& $stage --version 2>$null | Select-Object -First 1)
        if ($LASTEXITCODE -ne 0) {
            Stop-Install 'the downloaded binary did not run - the previous install was left unchanged'
        }
    } catch {
        Stop-Install 'the downloaded binary did not run - the previous install was left unchanged'
    }
    if (-not $reported) {
        Stop-Install 'the downloaded binary did not report a version - the previous install was left unchanged'
    }
    $reported = ([string]$reported).Trim()
    $expectedVersion = $Version -replace '^v', ''
    if ($reported -cne $expectedVersion) {
        Stop-Install "the release is $Version but the binary reports $reported - the previous install was left unchanged"
    }

    # Both paths share a directory, so the existing-file replacement is atomic.
    if ([System.IO.File]::Exists($destination)) {
        [System.IO.File]::Replace($stage, $destination, $null)
    } else {
        [System.IO.File]::Move($stage, $destination)
    }

    Write-Host "install: installed sypi $reported to $destination"
    if (($env:PATH -split ';') -notcontains $InstallDir) {
        Write-Host "install: $InstallDir is not on PATH - add it to your user PATH to run sypi by name"
    }
} finally {
    if ($stage) {
        Remove-Item -Force $stage -ErrorAction SilentlyContinue
    }
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
