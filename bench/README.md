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
- `SYPI_PERF_PHASE=library`: create 300 independently admitted recorded sessions,
  page their real catalog, render/refresh/filter the native Library and search
  saved messages. Run once per prepared fixture; seeding is excluded from the
  individual catalog/input/search timings, but included in whole-process CPU.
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

Runtime and authenticated client share the benchmark process; managed plugin
hosts are actual children. The checkpoint `ps` census sums current RSS once per
process across that process and descendants, excluding the observer. This is
not peak RSS, heap usage, or a production split-process deployment. CPU percentage
is `ps`'s lifetime average, not an interval-utilization estimate; per-process
cumulative CPU times are retained, while `localCpuMs` uses Node's user+system CPU
for the benchmark/runtime/client only. No escaped-descendant or OS-sandbox claim.
