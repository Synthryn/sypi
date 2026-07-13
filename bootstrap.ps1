# jardopi bootstrap (Windows): npm install, shim the CLI onto PATH, install.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BinDir = if ($env:JARDOPI_BIN_DIR) { $env:JARDOPI_BIN_DIR } else { Join-Path $env:USERPROFILE ".local\bin" }

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "bootstrap: npm not found" }

Write-Host "==> npm install"
npm --prefix $Root install

Write-Host "==> shim jardopi -> $BinDir\jardopi.cmd"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$Tsx = Join-Path $Root "node_modules\.bin\tsx.cmd"
$Main = Join-Path $Root "src\cli\main.ts"
Set-Content -Path (Join-Path $BinDir "jardopi.cmd") -Value "@`"$Tsx`" `"$Main`" %*"
if (-not (($env:Path -split ";") -contains $BinDir)) { Write-Host "note: add $BinDir to PATH" }

Write-Host "==> jardopi install"
& $Tsx $Main install @args
