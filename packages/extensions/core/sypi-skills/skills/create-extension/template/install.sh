#!/bin/sh
# Install this sypi extension through the host, without npm.
#
# Usage:
#   ./install.sh              install the package directory this script lives in
#   ./install.sh <source>     install a different source (path, npm:, git:, https://)
#
# Requires the sypi command on PATH. Set SYPI to a different command name
# when yours differs, for example: SYPI=sypi-dev ./install.sh
set -eu

# Resolve the directory this script lives in, whatever the caller's cwd is.
pkg_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

# An explicit argument wins; otherwise install this copy of the package.
src=${1:-"$pkg_dir"}

sypi=${SYPI:-sypi}

if ! command -v "$sypi" >/dev/null 2>&1; then
	echo "install: $sypi is not on PATH - install the sypi cli or set SYPI to its command name" >&2
	exit 1
fi

exec "$sypi" resource install "$src" --accept-requirements
