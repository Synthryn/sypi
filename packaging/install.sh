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
  npm install --global --prefix "$prefix" --engine-strict --no-audit --no-fund "$spec" ||
    die "npm could not install $spec (an EBADENGINE error above means this Node.js, $(node --version), is not supported)"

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
