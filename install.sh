#!/bin/sh
# Install the sypi CLI from a published release.
#
#   curl -fsSL https://synthryn.com/sypi/install | sh
#
# Writes exactly one file named sypi into the install directory. It does not
# touch other machine files, edit a shell profile, or request privilege.
# Uninstall by deleting that file.
#
# SYPI_VERSION       release tag to install (default: the latest release)
# SYPI_INSTALL_DIR   where the binary lands (default: $HOME/.local/bin)
# SYPI_RELEASE_BASE  where releases are served from, for a mirror or a test (requires SYPI_VERSION)
# SYPI_NO_ANIMATION  disable the terminal spinner when set
set -eu

REPO="Synthryn/sypi"
INSTALL_DIR="${SYPI_INSTALL_DIR:-$HOME/.local/bin}"
RELEASE_BASE="${SYPI_RELEASE_BASE:-https://github.com/${REPO}/releases/download}"
is_terminal=0
use_animation=0
style_reset=""
style_bold=""
style_muted=""
style_accent=""
style_success=""
brand_violet=""
brand_orange=""
brand_ground=""
brand_lift=""
spinner_pid=""

if [ -t 1 ] && [ "${TERM:-dumb}" != "dumb" ]; then
	is_terminal=1
	[ "${SYPI_NO_ANIMATION+x}" = "x" ] || use_animation=1
	if [ "${NO_COLOR+x}" != "x" ]; then
		style_reset=$(printf '\033[0m')
		style_bold=$(printf '\033[1m')
		style_muted=$(printf '\033[2m')
		style_accent=$(printf '\033[36m')
		style_success=$(printf '\033[32m')
		case "${COLORTERM:-}" in
		truecolor | 24bit)
			brand_violet=$(printf '\033[38;2;74;68;153m')
			brand_orange=$(printf '\033[38;2;232;98;61m')
			brand_ground=$(printf '\033[38;2;27;24;64m')
			brand_lift=$(printf '\033[38;2;135;131;201m')
			;;
		*)
			case "${TERM:-}" in
			*256color*)
				brand_violet=$(printf '\033[38;5;60m')
				brand_orange=$(printf '\033[38;5;167m')
				brand_ground=$(printf '\033[38;5;17m')
				brand_lift=$(printf '\033[38;5;104m')
				;;
			*)
				brand_violet=$(printf '\033[35m')
				brand_orange=$(printf '\033[91m')
				brand_ground=$(printf '\033[34m')
				brand_lift=$(printf '\033[95m')
				;;
			esac
			;;
		esac
	fi
fi

die() {
	printf 'sypi install: %s\n' "$1" >&2
	exit 1
}

need() {
	command -v "$1" >/dev/null 2>&1 || die "$1 is required - install it and run this again"
}

# One of the two is enough; both are absent only on a very bare system.
if command -v curl >/dev/null 2>&1; then
	fetch() { curl -fsSL "$1" -o "$2"; }
elif command -v wget >/dev/null 2>&1; then
	fetch() { wget -qO "$2" "$1"; }
else
	die "curl or wget is required - install one and run this again"
fi

print_logo() {
	[ "$is_terminal" -eq 1 ] || return 0
	printf '\n'
	if [ -z "$brand_violet" ]; then
		printf '             ▄▄\n'
		printf '           ▄%%%%++▄\n'
		printf '         ▄%%%%%%%%++++▄\n'
		printf '      ▄▄%%%%%%%%%%%%++++++▄▄\n'
		printf '    ▄%%%%%%%%%%%%%%%%%%+++++++++▄\n'
		printf '    ###%%%%%%%%%%%%%%+++++++%%%%%%\n'
		printf '   ##########%%+%%%%%%%%%%%%%%%%%%%%\n'
		printf '   #########..##%%%%%%%%%%%%%%%%%%\n'
		printf '  #######.....#####%%%%%%%%%%%%%%\n'
		printf '  ####........########%%%%%%%%\n'
		printf ' ##...........###########%%%%\n'
		printf '  ▀...........###########▀\n'
		printf '     ▀........########▀\n'
		printf '        ▀.....#####▀\n'
		printf '          ▀▀..##▀▀\n'
		printf '             ▀▀\n'
	else
		printf '             %s▄%s%s▄%s\n' \
			"$brand_violet" "$style_reset" "$brand_orange" "$style_reset"
		printf '           %s▄██%s%s██▄%s\n' \
			"$brand_violet" "$style_reset" "$brand_orange" "$style_reset"
		printf '         %s▄████%s%s████▄%s\n' \
			"$brand_violet" "$style_reset" "$brand_orange" "$style_reset"
		printf '      %s▄▄██████%s%s██████▄▄%s\n' \
			"$brand_violet" "$style_reset" "$brand_orange" "$style_reset"
		printf '    %s▄█████████%s%s█████████▄%s\n' \
			"$brand_violet" "$style_reset" "$brand_orange" "$style_reset"
		printf '    %s███%s%s███████%s%s███████%s%s███%s\n' \
			"$brand_ground" "$style_reset" "$brand_violet" "$style_reset" \
			"$brand_orange" "$style_reset" "$brand_violet" "$style_reset"
		printf '   %s██████████%s%s█%s%s█%s%s██████████%s\n' \
			"$brand_ground" "$style_reset" "$brand_violet" "$style_reset" \
			"$brand_orange" "$style_reset" "$brand_violet" "$style_reset"
		printf '   %s█████████%s%s██%s%s██%s%s█████████%s\n' \
			"$brand_ground" "$style_reset" "$brand_lift" "$style_reset" \
			"$brand_ground" "$style_reset" "$brand_violet" "$style_reset"
		printf '  %s███████%s%s█████%s%s█████%s%s███████%s\n' \
			"$brand_ground" "$style_reset" "$brand_lift" "$style_reset" \
			"$brand_ground" "$style_reset" "$brand_violet" "$style_reset"
		printf '  %s████%s%s████████%s%s████████%s%s████%s\n' \
			"$brand_ground" "$style_reset" "$brand_lift" "$style_reset" \
			"$brand_ground" "$style_reset" "$brand_violet" "$style_reset"
		printf ' %s██%s%s███████████%s%s███████████%s%s██%s\n' \
			"$brand_ground" "$style_reset" "$brand_lift" "$style_reset" \
			"$brand_ground" "$style_reset" "$brand_violet" "$style_reset"
		printf '  %s▀███████████%s%s███████████▀%s\n' \
			"$brand_lift" "$style_reset" "$brand_ground" "$style_reset"
		printf '     %s▀████████%s%s████████▀%s\n' \
			"$brand_lift" "$style_reset" "$brand_ground" "$style_reset"
		printf '        %s▀█████%s%s█████▀%s\n' \
			"$brand_lift" "$style_reset" "$brand_ground" "$style_reset"
		printf '          %s▀▀██%s%s██▀▀%s\n' \
			"$brand_lift" "$style_reset" "$brand_ground" "$style_reset"
		printf '             %s▀%s%s▀%s\n' \
			"$brand_lift" "$style_reset" "$brand_ground" "$style_reset"
	fi
	printf '\n       %s%sSyPi%s %sinstaller%s\n\n' \
		"$style_bold" "$brand_orange" "$style_reset" "$style_muted" "$style_reset"
}

spinner() {
	spinner_label=$1
	sleep 0.2
	spinner_index=0
	while :; do
		case "$spinner_index" in
		0) spinner_frame='-' ;;
		1) spinner_frame="\\" ;;
		2) spinner_frame='|' ;;
		*) spinner_frame='/' ;;
		esac
		printf '\r\033[2K  %s[%s]%s install: %s' \
			"$style_accent" "$spinner_frame" "$style_reset" "$spinner_label"
		spinner_index=$(((spinner_index + 1) % 4))
		sleep 0.1
	done
}

run_step() {
	step_active=$1
	step_complete=$2
	shift 2
	if [ "$is_terminal" -eq 0 ]; then
		printf 'sypi install: %s\n' "$step_active"
		"$@"
		return
	fi

	step_marker='..'
	if [ "$use_animation" -eq 1 ]; then
		step_marker='-'
	fi
	printf '  %s[%s]%s install: %s' \
		"$style_accent" "$step_marker" "$style_reset" "$step_active"
	if [ "$use_animation" -eq 1 ]; then
		spinner "$step_active" &
		spinner_pid=$!
	fi
	if "$@"; then
		step_status=0
	else
		step_status=$?
	fi
	if [ -n "$spinner_pid" ]; then
		kill "$spinner_pid" >/dev/null 2>&1 || :
		wait "$spinner_pid" 2>/dev/null || :
		spinner_pid=""
	fi
	if [ "$step_status" -eq 0 ]; then
		printf '\r\033[2K  %s[ok]%s install: %s\n' \
			"$style_success" "$style_reset" "$step_complete"
	else
		printf '\r\033[2K  [x] install: %s failed\n' "$step_active"
	fi
	return "$step_status"
}

print_plan() {
	[ "$is_terminal" -eq 1 ] || return 0
	printf '  %srelease%s  %s\n' "$style_muted" "$style_reset" "$1"
	printf '  %starget%s   %s\n' "$style_muted" "$style_reset" "$2"
	printf '  %spath%s     %s/sypi\n\n' "$style_muted" "$style_reset" "$INSTALL_DIR"
}

print_success() {
	if [ "$is_terminal" -eq 0 ]; then
		printf 'sypi install: installed sypi %s to %s/sypi\n' "$1" "$INSTALL_DIR"
	else
		printf '\n  %s[ok]%s install: installed sypi %s\n' \
			"$style_success" "$style_reset" "$1"
		printf '       path: %s/sypi\n' "$INSTALL_DIR"
	fi
	case ":${PATH}:" in
	*":${INSTALL_DIR}:"*)
		[ "$is_terminal" -eq 0 ] || printf '       next: run sypi\n'
		;;
	*)
		if [ "$is_terminal" -eq 0 ]; then
			printf 'sypi install: %s is not on PATH - add it to your shell profile to run sypi by name\n' \
				"$INSTALL_DIR"
		else
			printf '  [!] install: %s is not on PATH\n' "$INSTALL_DIR"
			printf '       next: add it to your shell profile, then run sypi\n'
		fi
		;;
	esac
}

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
	sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" |
		head -n 1
}

download_release() {
	fetch "$1" "$2" || return 20
	fetch "$3" "$4" || return 21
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

	target_name=$(target)
	asset="sypi-${target_name}"
	if [ -n "${SYPI_RELEASE_BASE:-}" ] && [ -z "${SYPI_VERSION:-}" ]; then
		die "SYPI_VERSION is required when SYPI_RELEASE_BASE is set"
	fi

	work=$(mktemp -d "${TMPDIR:-/tmp}/sypi-install.XXXXXX")
	stage=""
	cleanup() {
		if [ -n "$spinner_pid" ]; then
			kill "$spinner_pid" >/dev/null 2>&1 || :
			wait "$spinner_pid" 2>/dev/null || :
			spinner_pid=""
		fi
		rm -rf "$work"
		[ -z "$stage" ] || rm -f "$stage"
	}
	trap cleanup EXIT INT TERM

	print_logo
	if [ -n "${SYPI_VERSION:-}" ]; then
		version=$SYPI_VERSION
	else
		latest_url="https://api.github.com/repos/${REPO}/releases/latest"
		run_step "finding the latest release" "found the latest release" \
			fetch "$latest_url" "${work}/latest.json" || \
			die "could not find the latest release - set SYPI_VERSION to install a specific tag"
		version=$(latest_version "${work}/latest.json")
	fi
	[ -n "$version" ] || die "no published release was found - set SYPI_VERSION to install a specific tag"

	base="${RELEASE_BASE}/${version}"
	print_plan "$version" "$target_name"
	if run_step "downloading sypi $version" "downloaded sypi $version" \
		download_release \
		"${base}/${asset}" "${work}/${asset}" \
		"${base}/checksums.txt" "${work}/checksums.txt"; then
		:
	else
		download_status=$?
		case "$download_status" in
		20) die "could not download ${base}/${asset} - check the release and the tag" ;;
		*) die "could not download the checksums - refusing to install unverified bytes" ;;
		esac
	fi
	verify_checksum "${work}/${asset}" "${work}/checksums.txt" "$asset"
	[ "$is_terminal" -eq 0 ] || printf '  %s[ok]%s install: checksum verified\n' \
		"$style_success" "$style_reset"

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
	[ "$is_terminal" -eq 0 ] || printf '  %s[ok]%s install: binary verified\n' \
		"$style_success" "$style_reset"

	# Both paths share a directory, so this replacement is atomic.
	mv -f "$stage" "${INSTALL_DIR}/sypi"

	print_success "$reported"
}

main "$@"
