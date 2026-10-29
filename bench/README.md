# Local responsiveness samples

`performance.native-test.ts` is a bounded, offline workload for maintainers. Emit it
with the same TypeScript/native setup as the other `*.native-test.ts` consumers,
then run the emitted file with Node 22's direct `--test --test-concurrency=1` runner.
No provider credentials or external network are used. Use a disposable, pre-created
absolute directory in `SYPI_PERF_STATE`, never an existing user state directory.
The workload writes a workspace file and persistent profiles/sessions there.

Inputs:

- `SYPI_PERF_PHASE=prepare`: open the store and, with
  `SYPI_PERF_PACKAGES=selected`, review/install/activate the locally built
  notifications, memory and plan archives. Build those packages first. Preparation
  disables each package after installation, closes the runtime, then saves the
  complete enabled selection through the profile store. This avoids overlapping
  old/new graph reservations while preparing the combined startup fixture; it is
  not evidence that sequential live installation of all three succeeds.
- `SYPI_PERF_PHASE=measure` (default): start a real runtime, authenticate the native
  client, render the selected `SYPI_PERF_PRESENTATION=full|minimal`, type during
  controlled SSE bursts, stop a held response, then allow a real file-read request.
  The continuation must contain the actual `read-fixture` tool result with completed
  read status and the exact file sentinel; a denied/failed read cannot certify a sample.
- `SYPI_PERF_PHASE=library`: create 300 independently admitted recorded sessions,
  page their real catalog, render/refresh/filter the native Library and search
  saved messages. Run once per prepared fixture; seeding is excluded from the
  individual catalog/input/search timings, but included in whole-process CPU.
- `SYPI_PERF_PHASE=library-read`: repeat the Library measurements on an already
  seeded fixture without creating another 300 sessions.
- `SYPI_PERF_RENDERER=detached`: render startup and assert streaming typing normally,
  then detach only the test renderer before cancellation/approval. Keep the runtime
  and client alive. This diagnostic control isolates synchronous native test-frame
  observation from local runtime settlement; it does not measure terminal frames.
- Optional `SYPI_PERF_START_NS`: parent's `process.hrtime.bigint()` immediately
  before spawning this Node process, to include module loading in first-frame time.

Each run emits JSON metrics and a final `sypi.performance` record. Retain all raw
samples externally; use an explicitly stated quantile convention, medians and IQR.
Compare first-launch and repeated-process samples on the same prepared store.
These are process-cold/cache-warm measurements, **not** flushed OS-cache cold boots.
First frame can be onboarding; entering the workspace is a separate untimed action.

The native renderer is the public SyTUI test renderer at 100x42, not a physical
terminal. Typing samples include input delivery and native settled-frame work
while real local runtime SSE processing is runnable. Stream bursts are bounded,
not a sustained flood. Cancel/approval timings begin at the trusted peer request,
not a human key/click, and include runtime settlement and a subsequent frame idle.
The provider fixture supplies bytes immediately and holds the stream only under
explicit workload control; reported first-byte wait excludes intentional hold
and does not estimate live provider latency.

Boundary metrics split startup into runtime startup, authenticated connection,
client workspace creation and initial native render. `typingInputMs` includes the
test renderer's input delivery and automatic frame capture, not just the composer
callback. Cancellation records request→provider abort and abort→terminal, plus RPC
acknowledgement. Approval records decision→next provider fetch, fixture response
wait and response completion→terminal. These use one monotonic clock because this
workload colocates runtime, fixture and native renderer. They are not live-provider
timings. Detached controls have `detachRenderer: true` and intentionally omit
cancel/approval frame metrics; never pool them with rendered samples.

The workspace batches child-source updates from each runtime notice into one
settled publication. This avoids intermediate full-workspace renders while
preserving synchronous model updates and existing approval/stop ownership guards.

Runtime and authenticated client share the benchmark process; managed plugin
hosts are actual children. The checkpoint `ps` census sums current RSS once per
process across that process and descendants, excluding the observer. This is
not peak RSS, heap usage, or a production split-process deployment. CPU percentage
is `ps`'s lifetime average, not an interval-utilization estimate; per-process
cumulative CPU times are retained, while `localCpuMs` uses Node's user+system CPU
for the benchmark/runtime/client only. No escaped-descendant or OS-sandbox claim.

## Local Mac evaluation — 2026-10-29 (SYPI-104)

This is a bounded Alpha G7 / PI-034 evaluation, **not Linux CI or release
qualification**. The measured source is the clean Git archive of
`9349a4b20d455104426fb2c80c97f0a62e24cb43` from the canonical SyPi repository
(`/Users/dev/Projects/sypi`). Uncommitted owner changes were excluded. Only
Full, core-only, offline workloads were measured; no provider credentials,
network/model latency or billed calls were involved.

### Environment and inputs

- Apple M1 Pro, 10 logical CPUs, 16 GiB RAM; Darwin arm64 25.2.0,
  macOS 26.2 build 25C56.
- Node v22.23.2 at
  `/Users/dev/.local/share/mise/installs/node/22.23.2/bin/node`;
  TypeScript 7.0.2, Vitest 4.1.10, React 19.3.0.
- SyTUI dependency pin: `e03bb1f957446388e5dbe2764b5cdb3c2ce837cc`.
  Consumed native binary:
  `/Users/dev/Projects/sypi/node_modules/@sytui/host-node/dist/native/sytui-napi.node`,
  SHA-256 `8efd757de2512b3769d7eba4a09c4a0c4037b796cadee8df0aec176837546090`.
- `package-lock.json` SHA-256:
  `ddc84c094f1ea10bd9b35c0f357e56e2b5f69e467e78210b420275ef78efb0e2`.
- Public native **test renderer**, 100×42 cells, no physical terminal or
  multiplexer exercised. Shell environment: `TERM=dumb`, `TERM_PROGRAM=herdr`,
  `TMUX` unset. This does not qualify that terminal application.

### Method and commands

The run root was `/Users/dev/.omp/wt/t2b4e80b38/m/.cache/sypi104`.
Below, `RUN` denotes that exact absolute path. `snapshot` was populated by
`rtk git archive 9349a4b20d455104426fb2c80c97f0a62e24cb43 | rtk proxy tar -x -C .cache/sypi104/snapshot`
from the assigned checkout. Its `node_modules` symlink targeted
`/Users/dev/Projects/sypi/node_modules`.

In `snapshot`, preparation used `rtk npm run build`, then
`rtk proxy node node_modules/typescript/bin/tsc -p .cache/ci-native.json`.
The latter config used the existing CI native emission recipe: extend
`../tsconfig.json`, enable emission, `noCheck` and
`rewriteRelativeImportExtensions`, set `rootDir: ".."` and
`outDir: "./ci-native"`, and include the root source selections plus notification
TS/TSX sources. As in CI, the emitted journal worker URL was corrected from
`journal-worker.ts` to `journal-worker.js`, and `catalog/packages.json` was copied
to `.cache/ci-native/catalog/packages.json`. No production source was changed.

Each native child used this exact argument selection in `snapshot`:

```sh
rtk proxy node --test --test-reporter=tap --test-concurrency=1 \
  '--test-name-pattern=^native performance sample retains real runtime and input outcomes$' \
  .cache/ci-native/bench/performance.native-test.js
```

The parent used `spawnSync(process.execPath, args, options)` with
`SYPI_PERF_STATE=$RUN/state`, `SYPI_PERF_PHASE=measure`,
`SYPI_PERF_PACKAGES=core`, `SYPI_PERF_PRESENTATION=full`, and
`SYPI_PERF_START_NS=String(process.hrtime.bigint())` immediately before spawning.
Three serial fresh processes reused that initially empty disposable store:
one first-launch sample and two repeated-process samples; zero discarded warmups,
no cache flushing. Every process executed the same five 512-character stream
bursts, typed five characters, cancelled, and approved a real sentinel file read.
One additional diagnostic used the same selection/store with
`SYPI_PERF_RENDERER=detached`; its results are not pooled with rendered samples.

Child deadlines were 119,000 ms for the first process, 43,000 ms each for the two
repeats, and 68,000 ms for the detached control, with `SIGKILL` on timeout.
The corresponding outer command deadlines were 120 s, 88 s for the paired repeat
launcher, and 69 s. Actual native process wall time totaled **52.738 s** against
the admitted cumulative 120 s native ledger; no deadline fired. Build preparation
took 7.17 s. Measurements were serial, with no retries or library seeding;
unrelated host load was not controlled.

The unchanged task-cost helper was qualified separately:

```sh
rtk proxy node scripts/test.mjs --files bench/measurement.test.ts \
  --case 'accounts for failed attempts in total task cost' \
  --process-scope group --deadline-ms 120000 \
  --external-inputs /private/tmp/sypi-staging-inputs-gI5ihw/sypi-vitest-inputs.json
```

That selected test passed (one case, 900 ms runner elapsed; process group empty).
The prepared-input identity was
`6b8e1459ddc6e7576b57be7577b64ccc6e356663619c74b8a3e81aae6a9751f0`.
The CI-emitted `bench/measurement.js` was copied to
`$RUN/artifacts/measurement.mjs`; the external helper manifest recorded source
SHA-256 `4d5b2e7dcdddb07bf71852842a1c04fd1eee7213391d9cd1042f7172824e7dd6`
and emitted SHA-256
`94d3f809c61aad5a6388ec8f025d78f6e32a308755e2d89cd5e0da3c54259ce8`.

E08 used the maintained selection, once, with zero warmups (the workload has no
repeat/warmup parameter):

```sh
rtk proxy node --test --test-reporter=tap --test-concurrency=1 \
  '--test-name-pattern=^packed coding attempts retain known stale refusal and approved edit costs$' \
  bench/task-cost-workload.test.mjs
```

For that child, `SYPI_PACKED_ROOT=$RUN/snapshot`,
`SYPI_TASK_COST_DIRECTORY=$RUN/artifacts`, and
`SYPI_TASK_COST_HELPER_MANIFEST=$RUN/artifacts/task-cost-helper.json`.
The parent imposed a 20,000 ms child deadline and a 21 s outer deadline; actual
wall time was 272.502 ms. Despite the maintained case/environment names, this is
explicitly **non-packed snapshot-dist evidence using shared prepared
dependencies**. Build generated an archive, but extraction refused traversal
members such as `package/../../../../../../../Projects/sypi/node_modules/node_modules/@sytui/core/LICENSE`.
That archive reflects the symlinked-dependency preparation, not a diagnosed
product defect. Unsafe extraction was not enabled; no packed-install claim is
made. Archive SHA-256:
`90785e7a31ced06ee923b26487ce47701d452fd12efc8f176c1cffca68fe7eed`.

### Responsiveness and resources

All four native processes passed exactly one case, with zero failures, skips,
cancellations or todos. Medians and IQR below use R7 linear interpolation
(`h = (n - 1) p`, zero-based); IQR is Q3−Q1. There are only three independent
rendered processes: **no p95/p99 or significance claim**. Typing rows summarize
the three per-process medians of five observations, not 15 independent runs.
Times are milliseconds, rounded to three decimals; exact emitted numbers remain
in the external raw logs.

| Rendered core-only metric                              |    Median |     IQR |
| ------------------------------------------------------ | --------: | ------: |
| Runtime startup                                        |    51.295 |   2.654 |
| Authenticated client connection                        |     2.716 |   0.174 |
| Client workspace creation, including connection        |    44.811 |   2.200 |
| Initial native render                                  |   732.736 |   1.666 |
| Workload entry → first frame, excluding module loading |   829.179 |   3.115 |
| Parent spawn → first frame, including module loading   |  1388.997 |   7.912 |
| Typing input plus automatic native capture             |   117.454 |   7.528 |
| Typing → settled streaming frame                       |   117.551 |   7.527 |
| Fixture first-byte wait                                |     0.157 |   0.001 |
| Cancel → provider abort                                |     0.736 |   0.064 |
| Cancel → terminal notification                         |  2027.648 |  64.025 |
| Cancel → settled frame                                 |  2027.700 |  64.030 |
| Approval decision RPC acknowledgement                  |   463.430 |  80.632 |
| Approval → next provider fetch                         |  1845.118 |  99.757 |
| Approval fixture response wait                         |     0.077 |   0.007 |
| Provider completion → terminal notification            |  1626.467 |  19.004 |
| Approval → terminal notification                       |  3458.459 |  87.331 |
| Approval → settled frame                               |  3458.514 |  87.332 |
| Whole workload elapsed                                 | 15467.066 | 397.633 |
| Local cumulative user + system CPU                     | 17212.325 | 449.231 |

First-launch spawn→frame was 1376.918 ms; the two repeated-process samples had
median 1390.870 ms. These are process-cold/cache-warm observations, not OS-cold
boots or warmed in-process startup. **Cold start to an interactive composer is
unavailable**: the existing first-frame marker precedes the separately untimed
workspace-entry action and can be onboarding. It must not be relabeled composer
readiness.

The streaming checkpoint's total product-process RSS had median **322,320 KiB**
(314.766 MiB), IQR 17,728 KiB. After the short workload completed and its renderer
was disposed, the still-running runtime/client process had median **436,848 KiB**
(426.609 MiB), IQR 18,344 KiB. This is an idle-after-short-session checkpoint,
not idle with the UI attached, baseline idle, a high-water mark or long-session
memory. Each census contained one combined runtime/client/native-renderer process
and no plugin children; measurement-launcher processes are not product RSS.
Per-process lifetime CPU percentages/times are retained in the raw census.
**Long-session memory and leak qualification are unavailable** in this bounded
selection; these checkpoints alone do not establish a leak.

The detached diagnostic retained the runtime/client and successful read, but
removed native observation only after streaming typing: cancellation→terminal
was 36.586 ms, approval→terminal 56.478 ms, approval→fetch 32.373 ms, and
provider-complete→terminal 23.994 ms. The rendered multi-second settlement is thus
strongly sensitive to synchronous native test-frame observation, not fixture
provider wait. This identifies the measured observation/publication boundary for
further profiling, not a production-terminal latency estimate or a demonstrated
historical regression. No speculative optimization was made.

### Maintained task cost (E08)

`coding-attempt-v1` passed all existing assertions: the known-stale edit left
bytes unchanged, the fresh explicitly approved edit produced exact expected
bytes, private-file bytes were preserved, and the separate unsupported-tool
admission was refused without mutation. The successful coding task retained
**two attempts: one failure and one success**, with two provider fixture requests
per attempt. Including the separate refused-tool task retained **two tasks
(one successful, one failed), three attempts (one successful, two failed)** and
five provider fixture requests. Test failures and workload failures were empty;
the journal closed and the disposable task directory was removed.

The stale attempt's usage is unavailable. Each of the successful attempt's two
fixture responses reports 11 input / 7 output / 18 total tokens: the known
subtotal is 22 input / 14 output / 36 total, not the whole workload's token
total. Cache and reasoning counts are unavailable. Monetary total and cost per
successful task are **unknown**, not zero: the main task retains one
usage-unknown and one pricing-unknown attempt; the all-admission ledger retains
two usage-unknown and one pricing-unknown attempt. Its known USD subtotal of
zero does not price the unknown attempts. Model quality, billing, subscription
amortization, compaction/replay cost, and optional-package overhead were not
measured; no PI-034 cost-reduction claim follows from this synthetic fixture.

### Matched reduction with retries (offline fixture)

SYPI-59 ran the same `e06-tool-output-v2` task twice (seed **376**, identical
32-KiB source, model, tool selection and scripted responses): first with core
output projection and no reducer installed, then with the official reducer
explicitly reviewed and installed. The task-critical diagnostic reached the
provider in both runs; stored-original reconstruction and revocation checks
also passed.

| Offline fixture measurement           | Core projection | Official reducer |
| ------------------------------------- | --------------: | ---------------: |
| All provider fixture requests         |               4 |                4 |
| Failed requests                       |               1 |                1 |
| Auxiliary diagnostic-summary requests |               1 |                1 |
| Retried requests                      |               1 |                1 |
| Reported input tokens (all requests)  |             154 |              154 |
| Reported output tokens (all requests) |              22 |               22 |
| Continuation request UTF-8 bytes      |          36,993 |            4,468 |
| Final task outcome                    |         success |          success |

The fixture provider adapter returns a 503 continuation with **13 input / 3
output** tokens, makes one explicit auxiliary request (**17 / 5**), and retries
once (**101 / 7**); the initial read request reports **23 / 7**. The adapter owns
this synthetic retry/summary policy: this is not proof of runtime automatic
retry or compaction behavior. Fixed reported token counts deliberately match
across configurations; request-byte reduction is not a measured token or
real-cost reduction. Billing, cache usage and real-model quality remain unknown.
No live provider was contacted and no monetary-cost claim is made.

Run the maintained matched selection with Node **22.23.2**:

```sh
SYPI_MATCHED_TASK_COST=1 \
SYPI_REDUCER_PACKAGE="$RUN/snapshot/.cache/catalog/sypi-reducer-0.1.0.tgz" \
SYPI_PACKED_ROOT="$RUN/snapshot" \
SYPI_TOOL_OUTPUT_INPUTS="$RUN/inputs.json" \
SYPI_TOOL_OUTPUT_INPUTS_SHA256="$INPUTS_SHA256" \
SYPI_TOOL_OUTPUT_REPORT="$RUN/matched-report.json" \
rtk proxy node --test --test-concurrency=1 \
  '--test-name-pattern=^packed tool-output workflow retrieves bounded original ranges without replay$' \
  bench/tool-output-workload.test.mjs
```

`inputs.json` pins absolute dist-file paths to SHA-256 digests, as required by
the existing tool-output harness. Matched mode fixes zero warmups and one run
per configuration, and forbids the extra model-retrieval tool so both tasks have
the same tool selection. The accounting regression
`bench/task-request-measurement.test.ts` checks failed/auxiliary usage, replay
deduplication, conflicting replay refusal and failed final outcomes (D02-07 F28).
It passed; deliberately omitting failed/auxiliary usage made it fail.

Local evidence: Darwin arm64, archive snapshot of `78021d89a` plus the owned
bench changes, shared prepared dependencies, one selected workload passed in
1.41 s (110 s outer deadline). Both child processes exited, all acquired
resources closed, and the acquisition-cancellation control passed. This is
**snapshot-dist, not packed-install qualification**. External reports/logs remain
under `/private/tmp/sypi-59-validation-Hyqol7/` (`matched-final-report.json`,
`matched-final.log`). An earlier run rejected a stale plugin-directory archive
(`selectors-v1`); the successful run used the catalog-pinned `selectors-v2`
archive instead. Approved seven-day retention/pins/override behavior is unchanged.

### Baseline comparison, evidence and remaining boundaries

The existing [presentation notes](../README.md#choose-the-terminal-presentation)
record ten interleaved Darwin arm64 pairs: Full readiness median
1011.32→1074.50 ms (+6.25%) and Minimal 1000.91→1034.71 ms (+3.38%) across the
React migration. The current 1388.997 ms spawn→test-frame result is numerically
314.497 ms (+29.27%) above that recorded Full post-migration number, **but the
readiness marker, fixture and sampling protocol are not established as
equivalent**. It is not a defensible regression comparison. No same-workload
historical streaming, approval, RSS or E08 timing baseline was found in the
maintained benchmark guide or presentation notes; no attributable historical
regression is established by this run.

Raw logs, all emitted numbers, nested samples, process censuses, helper provenance
and summary JSON remain outside tracked source under `$RUN/artifacts`:
`native-first.log`, `native-repeat-2.log`, `native-repeat-3.log`,
`native-detached.log`, `native-summary.json`, `inputs.json`, `task-cost.log`,
`coding-attempt-50623.json`, `task-cost-helper.json`, and `cleanup.json`.
These are local evidence paths, not published artifacts. The failed extraction
log is retained separately as `artifact://4137`. A final census found none of the
recorded benchmark/test PIDs or their direct children remaining; this is not an
escaped-descendant or OS-sandbox proof.

Minimal, selected-extension overhead, physical terminal behavior, fresh packed
installation, cold composer readiness, baseline/UI-attached idle memory,
long-session memory, live/billed task comparisons and the wider E01–E10 matrix
remain unqualified. No 300-session phase ran: **SYPI-457 remains blocked on
SYTUI-3104**. This report does not clear that gate or near-release user assessment.

## Discovery strategy comparison (offline fixture)

SYPI-57, 2026-10-29: `discovery-workload.test.ts` runs the same task in fresh
runtime/journal selections: ask the local eight-tool MCP fixture for its protocol
revision using `lookup`, then report it. `discovery-sample.ts` applies the existing
`summarizeTaskCosts` accounting, following the task-cost sample's real admission,
request-loop and scripted-response pattern. No provider or paid call is made.

| Strategy          | Schemas sent, all tools | MCP/discovery schemas sent | Discovery calls | Total model requests | Retries | Outcome |
| ----------------- | ----------------------: | -------------------------: | --------------: | -------------------: | ------: | ------- |
| all               |                      24 |                         16 |               0 |                    2 |       0 | success |
| pinned (`lookup`) |                      10 |                          2 |               0 |                    2 |       0 | success |
| on-demand         |                      17 |                          5 |               1 |                    3 |       0 | success |

Counts sum declarations across every request, including the final-answer request,
not unique tool names. Four ordinary built-in schemas are unchanged per request.
On-demand starts with only the local discovery schema, then sends discovery plus
the single found tool on each following request. Every strategy makes exactly one
remote fixture tool call and asserts its returned revision. The extra on-demand
request is counted, not hidden as free discovery. These are **offline fixture
measurements, not real-provider cost or evidence of model task quality**.
Provider/cache token usage, cache effects, prices and billed cost remain unknown;
the cost summarizer reports unknown rather than treating absent pricing as zero.

Reproduce with prepared dependencies and the ordinary selected-test runner:

```sh
node scripts/test.mjs --files bench/discovery-workload.test.ts --process-scope group \
  --external-inputs /absolute/path/to/prepared-inputs.json --deadline-ms 120000
```

Optionally set `SYPI_DISCOVERY_REPORT_DIRECTORY` to an existing empty directory
outside the checkout to retain `discovery-comparison.json` (exclusive creation,
no overwrite). The recorded run used Node 22.23.2 and Vitest 4.1.10 on macOS arm64;
raw measurement output remains external, not committed.
