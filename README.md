# SyPi

This repository is being rebuilt. The current checkout contains TypeScript
protocol contracts and selected validation fixtures; it is **not** a runnable
application, installer, or release package. No application startup or user-data
behavior is implemented here.

## Current source

- `packages/protocol/src/` contains event, handshake, RPC-envelope, and session
  contract code with focused tests.
- `bench/measurement.ts` summarizes task and attempt costs without running a
  benchmark workload.
- `tests/consumer/` and `tests/platform/` retain prepared consumer and
  platform-specific proofs. They are not part of the default protocol test
  selection; see [CONTRIBUTING.md](CONTRIBUTING.md) for their evidence limits.

## Development checks

Use Node.js 22.23.2 or newer. `npm run check` performs the scoped TypeScript,
lint, and format checks. Run a literal test selection through the maintained
runner; it supervises one Vitest process and requires a prepared external-input
closure:

```sh
node scripts/test.mjs \
  --files packages/protocol/src/session-contract.test.ts \
  --case "ambiguous control values fail before dispatch with identical logical identities" \
  --process-scope group \
  --deadline-ms 120000 \
  --external-inputs /path/to/prepared-inputs.json
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, changed-file checks, and the
retained native/platform evidence boundaries.
