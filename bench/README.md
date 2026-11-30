# Local responsiveness samples

The offline samplers in this directory (`context-sample.mjs`, `history-reopen-sample.mjs`,
`task-cost-sample.mjs`, `tool-output-sample.mjs`) measure the headless runtime and need no
terminal client. The client's own timing budgets live with it: run them with
`pnpm --filter sypi-app run test:perf`.
