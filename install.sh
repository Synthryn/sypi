#!/bin/sh
# Install the sypi CLI from a published release.
#
#   curl -fsSL https://raw.githubusercontent.com/jardo5/sypi/master/install.sh | sh
#
# Writes exactly one file, named sypi, into the install directory - nothing
# else on the machine is touched, no shell profile is edited, and no privilege
# is asked for. Uninstalling is deleting that one file.
#
# SYPI_VERSION       release tag to install (default: the latest release)
# SYPI_INSTALL_DIR   where the binary lands (default: $HOME/.local/bin)
# SYPI_RELEASE_BASE  where releases are served from, for a mirror or a test (requires SYPI_VERSION)
set -eu

REPO="jardo5/sypi"
INSTALL_DIR="${SYPI_INSTALL_DIR:-$HOME/.local/bin}"
RELEASE_BASE="${SYPI_RELEASE_BASE:-https://github.com/${REPO}/releases/download}"

die() {
	echo "install: $1" >&2
	exit 1
}

need() {
	command -v "$1" >/dev/null 2>&1 || die "$1 is required - install it and run this again"
}

# One of the two is enough; both are absent only on a very bare system.
if command -v curl >/dev/null 2>&1; then
	fetch() { curl -fsSL "$1" -o "$2"; }
	fetch_stdout() { curl -fsSL "$1"; }
elif command -v wget >/dev/null 2>&1; then
	fetch() { wget -qO "$2" "$1"; }
	fetch_stdout() { wget -qO- "$1"; }
else
	die "curl or wget is required - install one and run this again"
fi

# Node's platform/arch vocabulary, because that is what the binaries are named
# after and what the running product reports about itself.
target() {
	os=$(uname -s)
	machine=$(uname -m)
	case "$os" in
	Darwin) platform=darwin ;;
	Linux) platform=linux ;;
	*) die "$os is not a supported platform - build from source instead" ;;
	esac
	case "$machine" in
	arm64 | aarch64) architecture=arm64 ;;
	x86_64 | amd64) architecture=x64 ;;
	*) die "$machine is not a supported architecture - build from source instead" ;;
	esac
	echo "${platform}-${architecture}"
}

latest_version() {
	fetch_stdout "https://api.github.com/repos/${REPO}/releases/latest" |
		sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' |
		head -n 1
}

# Prefer the coreutils tool, fall back to the BSD one macOS ships.
verify_checksum() {
	archive=$1
	sums=$2
	name=$3
	expected=$(awk -v n="$name" '$2 == n || $2 == "*" n { print $1 }' "$sums" | head -n 1)
	[ -n "$expected" ] || die "$name is not listed in checksums.txt - the release is incomplete"
	if command -v sha256sum >/dev/null 2>&1; then
		actual=$(sha256sum "$archive" | cut -d' ' -f1)
	elif command -v shasum >/dev/null 2>&1; then
		actual=$(shasum -a 256 "$archive" | cut -d' ' -f1)
	else
		die "sha256sum or shasum is required - install one and run this again"
	fi
	[ "$actual" = "$expected" ] || die "$name failed its checksum - do not run it, and report the release"
}

main() {
	need uname
	need cp
	need mkdir
	need mktemp
	need mv

	asset="sypi-$(target)"
	if [ -n "${SYPI_RELEASE_BASE:-}" ] && [ -z "${SYPI_VERSION:-}" ]; then
		die "SYPI_VERSION is required when SYPI_RELEASE_BASE is set"
	fi
	version="${SYPI_VERSION:-$(latest_version)}"
	[ -n "$version" ] || die "no published release was found - set SYPI_VERSION to install a specific tag"

	base="${RELEASE_BASE}/${version}"
	work=$(mktemp -d "${TMPDIR:-/tmp}/sypi-install.XXXXXX")
	stage=""
	cleanup() {
		rm -rf "$work"
		[ -z "$stage" ] || rm -f "$stage"
	}
	trap cleanup EXIT INT TERM

	echo "install: fetching sypi $version for $(target)"
	fetch "${base}/${asset}" "${work}/${asset}" || die "could not download ${base}/${asset} - check the release and the tag"
	fetch "${base}/checksums.txt" "${work}/checksums.txt" || die "could not download the checksums - refusing to install unverified bytes"
	verify_checksum "${work}/${asset}" "${work}/checksums.txt" "$asset"

	mkdir -p "$INSTALL_DIR"
	[ ! -d "${INSTALL_DIR}/sypi" ] || die "${INSTALL_DIR}/sypi is a directory - move it before installing"
	stage=$(mktemp "${INSTALL_DIR}/.sypi.XXXXXX")
	cp "${work}/${asset}" "$stage"
	chmod 755 "$stage"
	candidate_output=$("$stage" --version 2>/dev/null) || die "the downloaded binary did not run - the previous install was left unchanged"
	reported=$(printf '%s\n' "$candidate_output" | sed -n '1p')
	[ -n "$reported" ] || die "the downloaded binary did not report a version - the previous install was left unchanged"
	expected=${version#v}
	[ "$reported" = "$expected" ] || die "the release is $version but the binary reports $reported - the previous install was left unchanged"

	# Both paths share a directory, so this replacement is atomic.
	mv -f "$stage" "${INSTALL_DIR}/sypi"

	echo "install: installed sypi $reported to ${INSTALL_DIR}/sypi"
	case ":${PATH}:" in
	*":${INSTALL_DIR}:"*) ;;
	*) echo "install: ${INSTALL_DIR} is not on PATH - add it to your shell profile to run sypi by name" ;;
	esac
}

main "$@"
