# SyPi installer for Windows PowerShell, the counterpart of install.sh: puts @synthryn/sypi into
# a user prefix with npm. No administrator rights, nothing else.
#
# SyPi has no native Windows release yet, so installing stops before it changes anything.
#
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Channel latest|next] [-Version X.Y.Z] [-Uninstall]
#
# SYPI_PREFIX sets the install prefix (default: %USERPROFILE%\.local; npm puts sypi.cmd in it).
# The Node.js versions SyPi runs on are the package's "engines" field; npm enforces it below.
[CmdletBinding(PositionalBinding = $false)]
param(
  [string]$Channel = 'latest',
  [string]$Version = '',
  [switch]$Uninstall
)

function Install-SyPi {
  param([string]$Channel, [string]$Version, [bool]$Uninstall)

  $ErrorActionPreference = 'Stop'
  $package = '@synthryn/sypi'
  # Set with the first SyPi release that runs on Windows (its SyTUI has a Windows binary).
  $windowsReleased = $false

  # `throw` rather than `exit`, which would close the shell of a person who ran this with `iex`.
  function Stop-Install([string]$why) { throw "sypi install: $why" }

  if ($Channel -cnotin 'latest', 'next') { Stop-Install "unknown channel '$Channel': use latest or next" }
  # An npm spec can also be a URL or a path; only a version number may reach it.
  $Version = $Version -creplace '^v', ''
  if ($Version -and $Version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*\z') {
    Stop-Install "'$Version' is not a version"
  }

  $prefix = $env:SYPI_PREFIX
  if (-not $prefix) {
    if (-not $env:USERPROFILE) { Stop-Install 'USERPROFILE is not set' }
    $prefix = "$env:USERPROFILE\.local"
  }
  # A relative prefix would print a PATH line that works from one folder only.
  if ($prefix -notmatch '^([A-Za-z]:[\\/]|\\\\)') {
    Stop-Install "SYPI_PREFIX must be an absolute path, not '$prefix'"
  }

  if (-not $Uninstall) {
    if ($env:OS -ne 'Windows_NT') { Stop-Install 'this installer is for Windows; use install.sh on macOS and Linux' }
    # A 32-bit shell on a 64-bit system names the real processor in the second variable.
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($arch -notin 'AMD64', 'ARM64') { Stop-Install "unsupported processor '$arch': SyPi runs on x64 and arm64" }
    if (-not $windowsReleased) {
      Stop-Install 'SyPi cannot run natively on Windows yet: the terminal library it is built on (SyTUI) has no Windows release. Nothing was changed. Use WSL2: open your Linux distribution and run install.sh there.'
    }
  }

  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Stop-Install 'Node.js is not installed. Install it from https://nodejs.org and run this again.'
  }
  # npm.cmd by name: the npm.ps1 beside it does not run under a restricted execution policy.
  if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Stop-Install 'npm is not installed. It ships with Node.js from https://nodejs.org.'
  }

  # A native program's stderr is not a PowerShell failure; its exit code is checked instead.
  $ErrorActionPreference = 'Continue'

  if ($Uninstall) {
    & npm.cmd uninstall --global --prefix $prefix $package
    if ($LASTEXITCODE -ne 0) { Stop-Install 'npm could not remove SyPi (see its error above)' }
    $settings = if ($env:SYPI_HOME) { $env:SYPI_HOME } else { "$env:USERPROFILE\.sypi" }
    Write-Host "SyPi is removed. Settings and sessions in $settings are kept."
    return
  }

  $wanted = if ($Version) { $Version } else { $Channel }
  $spec = "$package@$wanted"
  Write-Host "Installing $spec into $prefix"
  $badEngine = $false
  & npm.cmd install --global --prefix $prefix --engine-strict --no-audit --no-fund $spec 2>&1 |
    ForEach-Object {
      if ("$_" -match 'EBADENGINE') { $badEngine = $true }
      Write-Host "$_"
    }
  if ($LASTEXITCODE -ne 0) {
    if ($badEngine) { Stop-Install "nothing was installed: this Node.js, $(node --version), is not supported by $spec" }
    Stop-Install "nothing was installed: npm could not install $spec (see its error above)"
  }

  # npm leaves an optional package out without failing, and SyTUI's native library is one.
  # No double quotes in this script: Windows PowerShell drops them from a native argument.
  $nativeCheck = @'
const { createRequire } = require('node:module');
const { readdirSync } = require('node:fs');
const { dirname, join } = require('node:path');
const app = createRequire(process.argv[1] + '/package.json');
const manifest = app.resolve('@synthryn/sytui/package.json');
const target = `${process.platform}-${process.arch}`;
const name = Object.keys(require(manifest).optionalDependencies).find((id) => id.includes(target));
if (!name) throw new Error(`SyTUI has no native library for ${target}`);
const root = dirname(createRequire(manifest).resolve(`${name}/package.json`));
const found = readdirSync(root, { recursive: true }).filter((file) => file.endsWith('.node'));
if (found.length === 0) throw new Error(`no native library in ${root}`);
for (const file of found) require(join(root, file));
'@
  & node -e $nativeCheck "$prefix\node_modules\$package"
  if ($LASTEXITCODE -ne 0) {
    Stop-Install "SyPi is installed but cannot start: its native library does not load (see the error above). Run this installer again, without npm's omit=optional setting."
  }

  $installed = & "$prefix\sypi.cmd" --version
  Write-Host "Installed SyPi $installed"
  if (($env:Path -split ';') -contains $prefix) {
    Write-Host 'Run: sypi'
  } else {
    Write-Host "$prefix is not on your PATH. Add it for your account with:"
    Write-Host "  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';$prefix', 'User')"
  }
}

# Everything runs from here, so a download cut short does nothing.
Install-SyPi -Channel $Channel -Version $Version -Uninstall $Uninstall.IsPresent
