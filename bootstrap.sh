#!/usr/bin/env sh
# jardopi bootstrap (fresh machine, once): npm install, link the CLI onto
# PATH, then run `jardopi install`. Everything after this is `jardopi <cmd>`.
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
BIN_DIR="${JARDOPI_BIN_DIR:-$HOME/.local/bin}"

command -v npm >/dev/null 2>&1 || { echo "bootstrap: npm not found" >&2; exit 1; }

echo "==> npm install"
npm --prefix "$ROOT" install

echo "==> linking jardopi -> $BIN_DIR/jardopi"
mkdir -p "$BIN_DIR"
ln -sfn "$ROOT/bin/jardopi" "$BIN_DIR/jardopi"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "note: add $BIN_DIR to PATH" ;;
esac

echo "==> jardopi install"
"$ROOT/bin/jardopi" install "$@"
