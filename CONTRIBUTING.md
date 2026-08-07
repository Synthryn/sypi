# Contributing

A change is ready when `npm run check` is green and the change is focused on
one domain.

## Set up a checkout

You need Node.js 22.19.0 or later.

```bash
npm ci
npm run check
```

`npm run check` builds the packages, then runs the whole gate: typecheck, lint,
format check, import-boundary check, command-budget check, spec check, and the
test suites. GitHub Actions runs the same gate.

## Send a change

Work on a feature or fix branch and open a pull request into `dev`; `dev` is
where work lands first. A green PR merges to `dev`, and releases flow
`dev` → `master`. `master` is production — releases come from master, and
nothing is committed there directly. One release is one version bump and one
workflow dispatch; see [README.md](README.md) for the exact steps.

## Run the CI gate on Linux before you push

Several past failures happened only on Linux: integrity pins computed on macOS,
and artifact suites that behave differently there. Run the CI `check` job in a
Linux container instead of pushing and waiting for the result:

```bash
npm run ci:local
```

You need two things. First, a Docker daemon — Docker Desktop or colima. With
colima, point `DOCKER_HOST` at `unix://$HOME/.colima/default/docker.sock`.
Second, [act](https://nektosact.com), which `brew install act` provides.
Repo-level defaults live in [.actrc](.actrc).

The container runs on your host's native architecture. On Apple Silicon that is
linux/arm64, which is several times faster than emulating GitHub's amd64
runners, and it still catches the Linux-versus-macOS differences that matter
here. act warns on M-series hosts that `--container-architecture` is missing.
Expect that warning. Pass `--container-architecture linux/amd64` only when you
need exact runner parity and your Docker VM can emulate amd64, such as colima
with Rosetta.

Give the Docker VM real resources. With `colima start --cpu 4 --memory 8` the
full job takes about 9 minutes on an M-series host.

The first run downloads the base runner image, about 1.5 GB, and every npm
dependency inside the container. Later runs reuse the image.

The job runs as the image's unprivileged `ubuntu` user (uid 1000) with
passwordless sudo, the same shape as GitHub's non-root `runner` user.
`npm run ci:local` builds that as a thin local image,
[scripts/local-ci-runner.Dockerfile](scripts/local-ci-runner.Dockerfile). act's
stock images offer only root, and root bypasses permission bits. That turns the
tests that provoke permission errors — unreadable files, read-only files — into
false failures.

### The local CI job dies with exit 137

The Docker VM ran out of memory. At 4 GB the parallel typecheck phase gets
OOM-killed. It looks like a test failure and is not one. Restart the VM with at
least 8 GB.

## What a change must satisfy

- Keep the change focused. Do not reformat, rename, or refactor code the change
  does not target.
- Add deterministic tests for changed behavior. A test must not touch real
  state, credentials, the network, or the clock.
- Keep credentials, personal configuration, generated state, and benchmark
  results out of commits.
- Put required behavior in the package that owns it. An optional package
  imports the documented public SDK only. It must not reach into
  repository-root internals or into a sibling optional package.
- Preserve the MIT attribution in [LICENSE](LICENSE) and
  [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES).

`npm run check` enforces the import boundary and the attribution check. A human
reviewer judges focus and test quality.

## Next

- [docs/README.md](docs/README.md) — the contributor design notes.
- [spec/README.md](spec/README.md) — what counts as a contract, and how to
  change one.
- [docs/command-bar.md](docs/command-bar.md) — the bar a new command or tool
  must clear.
