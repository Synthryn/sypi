#!/bin/sh
# SyPi installer: puts @synthryn/sypi into a user prefix with npm. No sudo, nothing else.
#
#   curl -fsSL https://synthryn.com/sypi/install | sh
#   curl -fsSL https://synthryn.com/sypi/install | sh -s -- --channel next
#
# SYPI_PREFIX sets the install prefix (default: $HOME/.local; the command lands in its bin/).
# The Node.js versions SyPi runs on are the package's "engines" field; npm enforces it below.
set -eu

PACKAGE=@synthryn/sypi

# Loads the native library the installed package in argv[1] would use.
NATIVE_CHECK='
const { createRequire } = require("node:module");
const { readdirSync } = require("node:fs");
const { dirname, join } = require("node:path");
const app = createRequire(process.argv[1] + "/package.json");
const sytui = createRequire(app.resolve("@synthryn/sytui/package.json"));
const libc = process.platform === "linux" ? "-gnu" : "";
const name = `@synthryn/sytui-${process.platform}-${process.arch}${libc}/package.json`;
const root = dirname(sytui.resolve(name));
const found = readdirSync(root, { recursive: true }).filter((file) => file.endsWith(".node"));
if (found.length === 0) throw new Error(`no native library in ${root}`);
for (const file of found) require(join(root, file));
'

usage() {
  cat <<'EOF'
usage: install.sh [--channel latest|next] [--version X.Y.Z] [--uninstall]
  --channel next   install the newest nightly instead of the newest release
  --version X      install exactly version X
  --uninstall      remove SyPi (your settings and sessions are kept)
EOF
}

die() {
  printf 'sypi install: %s\n' "$1" >&2
  exit "${2:-1}"
}

check_platform() {
  os=$(uname -s)
  arch=$(uname -m)
  case $os in
    Darwin | Linux) ;;
    MINGW* | MSYS* | CYGWIN*)
      die "unsupported system '$os': SyPi cannot run natively on Windows yet. Use WSL2: open your Linux distribution and run this installer there."
      ;;
    *) die "unsupported system '$os': SyPi runs on macOS and Linux" ;;
  esac
  case $arch in
    x86_64 | amd64 | arm64 | aarch64) ;;
    *) die "unsupported processor '$arch': SyPi runs on x64 and arm64" ;;
  esac
  if [ "$os" = Linux ] && ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
    die "unsupported Linux: SyPi needs glibc (musl systems such as Alpine are not supported)"
  fi
}

require_npm() {
  command -v node >/dev/null 2>&1 ||
    die "Node.js is not installed. Install it from https://nodejs.org and run this again."
  command -v npm >/dev/null 2>&1 ||
    die "npm is not installed. It ships with Node.js from https://nodejs.org."
}

main() {
  channel=latest
  version=
  uninstall=
  while [ $# -gt 0 ]; do
    case $1 in
      --channel)
        [ $# -gt 1 ] || die "--channel needs a value" 2
        channel=$2
        shift
        ;;
      --version)
        [ $# -gt 1 ] || die "--version needs a value" 2
        version=$2
        shift
        ;;
      --uninstall) uninstall=1 ;;
      -h | --help)
        usage
        return 0
        ;;
      *)
        usage >&2
        die "unknown argument '$1'" 2
        ;;
    esac
    shift
  done
  case $channel in
    latest | next) ;;
    *) die "unknown channel '$channel': use latest or next" 2 ;;
  esac
  # An npm spec can also be a URL or a path; only a version number may reach it.
  version=${version#v}
  case $version in
    '') ;;
    [0-9]*.[0-9]*.[0-9]*)
      case $version in
        *[!0-9A-Za-z.+-]*) die "'$version' is not a version" 2 ;;
      esac
      ;;
    *) die "'$version' is not a version" 2 ;;
  esac

  prefix=${SYPI_PREFIX:-${HOME:?HOME is not set}/.local}
  # A relative prefix would print a PATH line that works from one folder only.
  case $prefix in
    /*) ;;
    *) die "SYPI_PREFIX must be an absolute path, not '$prefix'" 2 ;;
  esac
  # Before npm is looked for, so a Windows shell is not first told to install Node.js.
  [ -n "$uninstall" ] || check_platform
  require_npm

  if [ -n "$uninstall" ]; then
    npm uninstall --global --prefix "$prefix" "$PACKAGE"
    echo "SyPi is removed. Settings and sessions in ${SYPI_HOME:-$HOME/.sypi} are kept."
    return 0
  fi

  spec=$PACKAGE@${version:-$channel}
  echo "Installing $spec into $prefix"
  log=$(mktemp) || die "cannot create a temporary file; nothing was installed"
  trap 'rm -f "$log"' EXIT
  status=0
  npm install --global --prefix "$prefix" --engine-strict --no-audit --no-fund "$spec" 2>"$log" ||
    status=$?
  cat "$log" >&2
  if [ "$status" -ne 0 ]; then
    if grep -q EBADENGINE "$log"; then
      die "nothing was installed: this Node.js, $(node --version), is not supported by $spec"
    fi
    die "nothing was installed: npm could not install $spec (see its error above)"
  fi
  # npm leaves an optional package out without failing, and SyTUI's native library is one.
  node -e "$NATIVE_CHECK" "$prefix/lib/node_modules/$PACKAGE" ||
    die "SyPi is installed but cannot start: its native library does not load (see the error above). Run this installer again, without npm's omit=optional setting."

  echo "Installed SyPi $("$prefix/bin/sypi" --version)"
  case :$PATH: in
    *":$prefix/bin:"*) echo "Run: sypi" ;;
    *)
      echo "$prefix/bin is not on your PATH. Add this line to your shell profile:"
      echo "  export PATH=\"$prefix/bin:\$PATH\""
      ;;
  esac
}

# Everything runs from here, so a download cut short does nothing.
main "$@"
