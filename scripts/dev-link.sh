#!/usr/bin/env sh
# Symlink one extension (and core) into ~/.pi/agent/ for live development.
# Usage: scripts/dev-link.sh jardopi-hashline
set -e
EXT="$1"
if [ -z "$EXT" ]; then
  echo "usage: $0 <extension-name>" >&2
  exit 1
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
if [ ! -d "$ROOT/extensions/$EXT" ]; then
  echo "no such extension: $ROOT/extensions/$EXT" >&2
  exit 1
fi
mkdir -p "$AGENT_DIR/extensions" "$AGENT_DIR/jardopi"
ln -sfn "$ROOT/core" "$AGENT_DIR/jardopi/core"
ln -sfn "$ROOT/extensions/$EXT" "$AGENT_DIR/extensions/$EXT"
echo "linked: $EXT -> $AGENT_DIR/extensions/$EXT (core -> $AGENT_DIR/jardopi/core)"
