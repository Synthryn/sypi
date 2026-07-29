#!/usr/bin/env bash
# run-all.sh - build each harness image and run it as N cold containers under
# identical resource caps, then aggregate. "Cold" = a fresh `--rm` container per
# repeat (empty caches, first app launch). Fairness = every container gets the
# SAME --cpus/--memory and the same base image; the only variable is the CLI.
#
# Usage:
#   export OPENROUTER_API_KEY=sk-or-...
#   ./run-all.sh                       # all buildable harnesses, 5 repeats
#   ./run-all.sh -n 3 opencode codex   # only these, 3 repeats
#   CPUS=4 MEM=8g ./run-all.sh         # change the (shared) resource envelope
set -euo pipefail
cd "$(dirname "$0")"
# sypi and jardopi build from the repo root (see their Dockerfiles); BuildKit is
# required so each Dockerfile.dockerignore is honored and local state stays out
# of the images.
REPO_ROOT="$(cd ../../.. && pwd)"
export DOCKER_BUILDKIT=1

: "${OPENROUTER_API_KEY:?set OPENROUTER_API_KEY (this run spends real DeepSeek credits)}"
REPEATS=5
CPUS="${CPUS:-2}"
MEM="${MEM:-4g}"

DOCTOR=""
while getopts "n:c" opt; do
  case "$opt" in
    n) REPEATS="$OPTARG" ;;
    c) DOCTOR=1 ;;
    *) echo "usage: $0 [-n repeats] [-c] [harness ...]  (-c = doctor preflight)" >&2; exit 2 ;;
  esac
done
shift $((OPTIND - 1))
FILTER=("$@")

# Read the roster via python (no jq dependency). while-read, not mapfile, so
# this works on macOS's stock bash 3.2 (mapfile is bash 4+).
ALL=()
while IFS= read -r _id; do
  [ -n "$_id" ] && ALL+=("$_id")
done < <(python3 -c "import json
for h in json.load(open('harnesses.json'))['harnesses']:
    print(h['id'])")

# Pinned host version lives in harnesses.json only. Every Dockerfile takes it
# as a build arg and fails the install when it is empty, so a missing pin
# breaks the build instead of silently benchmarking whatever npm ships today.
UPSTREAM_HOST_VERSION="$(python3 -c "import json;print(json.load(open('harnesses.json'))['versions']['upstreamHost'])")"
: "${UPSTREAM_HOST_VERSION:?harnesses.json is missing versions.upstreamHost}"

# The pre-fork commit the jardopi row is rebuilt from - pinned in
# harnesses.json for the same reason the host version is.
JARDOPI_REF="$(python3 -c "import json;print(json.load(open('harnesses.json'))['versions'].get('jardopiRef',''))")"
: "${JARDOPI_REF:?harnesses.json is missing versions.jardopiRef}"

want() {
  [ ${#FILTER[@]} -eq 0 ] && return 0
  for f in "${FILTER[@]}"; do [ "$f" = "$1" ] && return 0; done
  return 1
}
blocked_reason() {
  python3 -c "import json;print(next((h.get('blocked','') for h in json.load(open('harnesses.json'))['harnesses'] if h['id']=='$1'),''))"
}

mkdir -p results
# A full run must not inherit rows from an earlier one. Each harness's results
# dir is cleared just before IT runs, so a harness that is skipped (blocked, or
# its image fails to build) keeps stale run-*.json that aggregate.py folds into
# the new report as though it had just run. Clearing up front makes a full run
# mean only what this invocation actually measured. A filtered run
# (./run-all.sh opencode) deliberately leaves the other harnesses alone.
if [ ${#FILTER[@]} -eq 0 ] && [ -z "$DOCTOR" ]; then
  find results -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +
fi
if [ -z "$DOCTOR" ]; then
  echo "== fetching live deepseek pricing from OpenRouter =="
  if ! python3 fetch-pricing.py; then
    echo "ABORT: could not fetch live pricing - refusing to spend credits on a report with no cost." >&2
    exit 1
  fi
fi

echo "== building shared base =="
docker build -f Dockerfile.base -t sypi-bench-base:latest .

for id in "${ALL[@]}"; do
  want "$id" || continue
  reason="$(blocked_reason "$id")"
  if [ -n "$reason" ]; then
    echo "== SKIP $id: $reason"
    continue
  fi

  echo "== building $id =="
  # sypi is the product under test and builds FROM THIS REPOSITORY - the fork
  # vendors the host under packages/, so its image gets the repo root as build
  # context. jardopi rebuilds the pre-fork product from this repository's git
  # history, so it needs the repo root (for .git) plus the pinned ref. Every
  # other harness installs from a registry, so its context stays this dir.
  CONTEXT="."
  BUILD_ARGS=(--build-arg "UPSTREAM_HOST_VERSION=$UPSTREAM_HOST_VERSION")
  case "$id" in
    sypi) CONTEXT="$REPO_ROOT" ;;
    jardopi)
      CONTEXT="$REPO_ROOT"
      BUILD_ARGS+=(--build-arg "JARDOPI_REF=$JARDOPI_REF")
      ;;
  esac
  # Non-fatal: a provisional harness with a wrong package name fails to build;
  # skip it and keep the suite going rather than aborting every other harness.
  if ! docker build "${BUILD_ARGS[@]}" \
      -f "harnesses/$id/Dockerfile" -t "bench-$id" "$CONTEXT"; then
    echo "== SKIP $id: image build failed (provisional config? see the build log above) =="
    continue
  fi

  rm -rf "results/$id"
  mkdir -p "results/$id"

  # disk footprint (heaviness a user weighs): image size in bytes.
  size=$(docker image inspect "bench-$id" --format '{{.Size}}' 2>/dev/null || echo 0)
  python3 -c "import json; open('results/$id/image.json','w').write(json.dumps({'imageBytes': $size}))"

  if [ -n "$DOCTOR" ]; then
    echo "== $id: doctor preflight =="
    docker run --rm \
      --cpus="$CPUS" --memory="$MEM" --memory-swap="$MEM" \
      -e OPENROUTER_API_KEY \
      -v "$PWD/results/$id:/out" \
      "bench-$id" --doctor || echo "  ($id doctor exited non-zero)"
  else
    for i in $(seq 1 "$REPEATS"); do
      echo "== $id: cold run $i/$REPEATS =="
      docker run --rm \
        --cpus="$CPUS" --memory="$MEM" --memory-swap="$MEM" \
        -e OPENROUTER_API_KEY \
        -v "$PWD/results/$id:/out" \
        "bench-$id" --repeat "$i" || echo "  (run $i exited non-zero; partial result kept)"
    done
  fi

  # Reclaim disk immediately: drop this harness's image + build cache so the
  # roster's images never pile up (~20GB peak -> ~2GB). The shared base is kept.
  docker rmi -f "bench-$id" >/dev/null 2>&1 || true
  docker builder prune -f >/dev/null 2>&1 || true
done

if [ -n "$DOCTOR" ]; then
  echo ""
  echo "== doctor summary (compare settled-wchans across harnesses to find a universal ready signal) =="
  python3 doctor-summary.py
else
  echo "== aggregating =="
  python3 aggregate.py
fi
