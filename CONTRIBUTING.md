# Contributing

Make focused changes that preserve the product boundary and user data safety.

```bash
npm ci
npm run check
```

## Local CI

CI runs the same gate on Linux, and several past failures were Linux-only
(integrity pins computed on macOS, artifact suites behaving differently).
Instead of pushing and waiting ~25 minutes to find out, run the CI `check`
job in a Linux container:

```bash
npm run ci:local
```

Requirements: a Docker daemon (Docker Desktop or colima; with colima, point
`DOCKER_HOST` at `unix://$HOME/.colima/default/docker.sock`) and
[act](https://nektosact.com) (`brew install act`). Repo-level defaults live
in [.actrc](.actrc).

Notes:

- The container runs on your host's native architecture. On Apple Silicon
  that is linux/arm64 — several times faster than emulating GitHub's amd64
  runners and it still catches Linux-vs-macOS differences, which is the
  failure class that matters here. act's M-series warning about a missing
  `--container-architecture` is expected; pass
  `--container-architecture linux/amd64` only when you need exact runner
  parity and your Docker VM can emulate amd64 (e.g. colima with Rosetta).
- Give the Docker VM real resources: with `colima start --cpu 4 --memory 8`
  the full job runs in ~9 minutes on an M-series host (native arm64 beats
  GitHub's ~25). At 4 GB the parallel typecheck phase gets OOM-killed
  (exit 137), which looks like a test failure but is not one.
- The first run downloads the runner image (~1.5 GB) and every npm
  dependency inside the container; later runs reuse the image.
- The container runs as root, unlike GitHub's unprivileged `runner` user, so
  the few tests that assert permission-bit behavior (for example that a
  read-only file cannot be rewritten) fail locally while green on GitHub.
  Treat a local red in a chmod-shaped test as this limitation until GitHub
  confirms it.

Keep credentials, personal configuration, generated state, and benchmark
results out of commits. Add deterministic tests for changed behavior.

Required behavior belongs in the owning product package. Optional packages use
documented public SDK imports only; they must not depend on repository-root
internals or sibling optional packages.

Preserve MIT attribution in [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES).
