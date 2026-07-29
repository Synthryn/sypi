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
Where releases are served from, for a mirror or a test.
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

# Node's platform/arch vocabulary, because that is what the binaries are named
# after and what the running product reports about itself.
function Get-Target {
    switch ($env:PROCESSOR_ARCHITECTURE) {
        'AMD64' { return 'win32-x64' }
        default { Stop-Install "$env:PROCESSOR_ARCHITECTURE is not a supported architecture - build from source instead" }
    }
}

function Get-LatestVersion {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -UseBasicParsing
    return $release.tag_name
}

$target = Get-Target
$asset = "sypi-$target.exe"
if (-not $Version) { $Version = Get-LatestVersion }
if (-not $Version) { Stop-Install 'no published release was found - pass -Version to install a specific tag' }

$base = "$ReleaseBase/$Version"
$work = New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid()))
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
    # Move last, so an interrupted install never leaves a partial binary in
    # place of a working one.
    Move-Item -Force -Path $archive -Destination $destination

    $reported = (& $destination --version 2>$null | Select-Object -First 1)
    if (-not $reported) { Stop-Install 'the installed binary did not report a version - it may not run on this machine' }
    if ($Version -notlike "*$reported*") {
        Write-Warning "install: the release is $Version but the binary reports $reported"
    }

    Write-Host "install: installed sypi $reported to $destination"
    if (($env:PATH -split ';') -notcontains $InstallDir) {
        Write-Host "install: $InstallDir is not on PATH - add it to your user PATH to run sypi by name"
    }
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
