# Core absorption ledger

This is the accounting record for the 73 former root runtime directories named
by T-423. Each source has exactly one planned outcome. “Core” means absorption
into the coding-agent package seam; it does not create a new root core layer.

## Core sources

| Source               | Outcome    | Target seam | Notes                                         |
| -------------------- | ---------- | ----------- | --------------------------------------------- |
| sypi-authnote        | core       | T-441       | authentication notices                        |
| sypi-ext             | core       | T-441/T-444 | optional selection and catalog flow           |
| sypi-profile         | core       | T-441/T-444 | profile and settings foundation               |
| sypi-redact          | core       | T-441       | secret-redaction service                      |
| sypi-skills          | core       | T-441       | resource trust/loading boundary               |
| sypi-bash-timeout    | core       | T-442       | session safety policy                         |
| sypi-cacheaudit      | core       | T-442/T-444 | automatic behavior; no command                |
| sypi-checkpoint      | core       | T-442       | checkpoint and review lifecycle               |
| sypi-compaction      | core       | T-442       | command-output compaction                     |
| sypi-inclean         | core       | T-442       | input cleaning                                |
| sypi-loopguard       | core       | T-442       | loop protection                               |
| sypi-outclean        | core       | T-442       | output cleaning                               |
| sypi-permissions     | core       | T-442       | authority policy                              |
| sypi-queue           | core       | T-442/T-444 | automatic behavior; no command                |
| sypi-tool-pair-guard | core       | T-442       | paired-tool guard                             |
| sypi-toolresult      | core       | T-442       | tool-result shaping                           |
| sypi-ask             | core       | T-443       | coupled ask tool                              |
| sypi-edit            | split core | T-443       | transaction, anchors, create, and delete only |
| sypi-hashline        | core       | T-443       | transactional editing support                 |
| sypi-jsonheal        | core       | T-443       | JSON repair                                   |
| sypi-subagents       | core       | T-443       | subagent lifecycle                            |
| sypi-tools           | core       | T-443       | tool rendering and selection                  |
| sypi-context         | core       | T-444       | shared usage accounting                       |
| sypi-doctor          | core       | T-444       | interactive lifecycle                         |
| sypi-editor          | core       | T-444       | editor integration                            |
| sypi-effort          | core       | T-444       | reasoning effort                              |
| sypi-onboarding      | core       | T-444       | first-run flow                                |
| sypi-osc             | core       | T-444       | terminal control                              |
| sypi-prompt          | core       | T-444       | prompt assembly; needs T-441 state seam       |
| sypi-report          | core       | T-444       | interactive lifecycle                         |
| sypi-rtk             | core       | T-443       | bash execution/wrapping tool seam             |
| sypi-scope           | core       | T-444       | interactive lifecycle                         |
| sypi-sessions        | core       | T-444       | interactive lifecycle                         |
| sypi-slashguard      | core       | T-444       | command guard                                 |
| sypi-statusline      | core       | T-444       | shared usage accounting                       |
| sypi-stdin           | core       | T-444       | standard input                                |
| sypi-theme           | core       | T-444       | profile/settings flow                         |

## Optional packages

Each source below moves to `packages/extensions/<same-name>` through T-089 and
uses only the public extension SDK. The inherited local provider is already
outside this root-directory list and remains an optional provider; no source
row is invented for it.

| Sources                                                                                                                                             | Outcome  | Target seam                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| sypi-anthropic-billing, sypi-atlassian, sypi-google-oauth, sypi-kimi-oauth, sypi-minimax-oauth, sypi-openrouter                                     | optional | T-089 provider/account packages        |
| sypi-ast-edit, sypi-code-intel, sypi-codegraph, sypi-debug, sypi-drift, sypi-netpeek, sypi-plumber, sypi-slop, sypi-swagger, sypi-verify, sypi-view | optional | T-089 specialized development packages |
| sypi-budget, sypi-digest, sypi-goal, sypi-memory, sypi-plan, sypi-playbook, sypi-sandbox, sypi-scheduler, sypi-scratch, sypi-survey, sypi-tasks     | optional | T-089 workflow/state packages          |
| sypi-mcp, sypi-telemetry, sypi-tracker, sypi-web                                                                                                    | optional | T-089 integration packages             |

`sypi-ast-edit` receives the AST-specific behavior extracted from `sypi-edit`.
`sypi-permissions` remains core authority; `sypi-sandbox` remains optional
containment. `sypi-authnote` remains core while provider OAuth packages remain
optional.

## Removal and unshipped sources

| Source           | Outcome                  | Target seam | Reason                                                                       |
| ---------------- | ------------------------ | ----------- | ---------------------------------------------------------------------------- |
| sypi-applypatch  | merge then delete        | T-443/T-445 | merge non-AST behavior into the edit survivor; no duplicate wrapper survives |
| sypi-diagnostics | unshipped                | T-423       | no endpoint/privacy decision; do not advertise it                            |
| sypi-mysql       | de-published test source | T-095/T-119 | L4: requires third-party database credentials                                |
| sypi-notify      | de-published test source | T-446/T-119 | L4: requires third-party notification credentials                            |

The ledger is a plan, not evidence of completed migration. T-445 closes only
when each planned target is implemented and the listed root sources are gone.
