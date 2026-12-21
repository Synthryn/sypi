# Optional output reducer

`@synthryn/sypi-reducer` provides deterministic, failure-first projections of retained core
`read`, `search`, and `command` results on user-admitted turns. It does not select
another loop/provider, execute user code, summarize with a model, or retry tasks.

Build the canonical host first (`pnpm run build`), then in `plugins/reducer`:

```sh
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

Review and install `sypi-reducer-0.1.0.tgz` through the trusted plugin installer.
Enable it for the desired profile. Enabled `tool.after_result` hooks are captured
at admission; `pluginConfiguration.hostExecutionOrder` chooses package priority,
then stable package identity resolves ties. The first supporting projector wins;
a failure uses a bounded ordinary view. Live disable withdraws future admissions;
existing admitted generations drain under the ordinary plugin lifecycle.

## Per-tool settings

Use the profile editor's Plugins package settings, Apply to draft, then Save.
The `local:sypi-reducer` / `reducer` entry accepts, for example:

```json
{
  "resultProjection": {
    "read": { "enabled": false },
    "search": { "enabled": true, "maxBytes": 2048 },
    "command": { "enabled": true, "maxBytes": 4096 }
  }
}
```

Each tool defaults to enabled with a 4096-byte budget; supported budgets are
1–4096 UTF-8 bytes. Disabled tools retain their ordinary result unchanged.
Malformed policies refuse admission, not silently restore defaults. Policy and
hook priority are captured with the original admission; ordinary edits or profile
switches do not change queued/running work. Explicit cancellation/revocation still
applies. Manual Resume revalidates frozen bindings and refuses unavailable ones;
it never silently drops an admitted reducer or selected original reader.
Resume requires the same approved artifact and captured descriptor fingerprint;
only runtime-local registration IDs change. Older receipts without that metadata
refuse instead of being rewritten or rebound by name.

## Tool-specific summaries

The package settings `except` and `only` (comma-separated program names, e.g. `git, make`) pick which commands are reduced: a program in `except` never is, and a non-empty `only` limits reduction to its programs; `except` wins. A shell `-c` script counts as its first command.

The package setting `shapes` (default on) makes a command result that looks like a known tool's output lead with that tool's summary instead of head and tail excerpts: test runners (vitest/jest, pytest, cargo test, go test) give totals and the failed tests; builds (tsc, cargo) give error and warning counts and the error lines; package installs (npm, pnpm, yarn, pip, bun) give what was added and a warning count; `git status` gives the branch and per-section file lists; `git diff` gives files changed with added and removed line counts. Diagnostics a summary does not already name follow it, and every reduced view ends with a one-line notice that it was reduced, naming `@out/<call id>` (page it with `:N-M`) and `original-read` for the full output, which is always kept. A tool is recognised from its output, not its command line. Set `shapes` to `false` for the line excerpts only. Edit it in **Settings → Package settings** for this package.

The package setting `sourceOutlineLevel` (`default` or `aggressive`, default `default`) outlines a source file printed by `cat`, `head`, `sed` or `bat` (recognised by its content: Python, or brace languages such as TypeScript, Go, Rust, Java and C) when the output is 40 lines or longer. The view keeps imports, declarations and signatures with their output line numbers and replaces each function body longer than 8 lines with `… lines N-M elided`; `aggressive` elides every body and collapses comment blocks of more than 2 lines. Output that is short, not source, or has stderr text is reduced as before. Page the marked lines from `@out/<call id>` with `:N-M`.

## Disclosure

- No production dependencies, shell commands, network access, state writes, or
  additional model calls. One supervised Node 22 process while enabled; CPU,
  memory, context/token overhead and actual savings depend on results and are not
  claimed to be zero. Nothing from this package is imported, started, or injected
  when absent/disabled.
- No static or conditional instructions. One optional model tool, `original-read`,
  is disclosed in `sypi-plugin.json` with its complete input/output schemas. To
  offer it to a model, select `{ "origin": "local:sypi-reducer", "packageId":
  "reducer", "contributionId": "original-read" }` in the profile's supported
  `pluginConfiguration.hostSelections.tools` selection, retaining the chosen loop.
  Installation/enabling alone does not silently add it to the model tool list.
- The tool requests `original.read`, under ordinary plugin tool/effect consent and
  live original-output authorization. Its input is an exact `submissionId`,
  `effectId`, byte `offset`, and `length` (1–8192). Output contains a status and a
  stored-JSON range envelope serialized in ordered `storedJsonRangeChunks`
  (`original-read-output-v2`); join the strings before parsing. It includes exact
  base64 bytes, provenance,
  total bytes and final/partial flags. Retrieval never reruns a producer. A model
  that requests retrieval incurs its ordinary model request/tool/context costs;
  there is no automatic retrieval or extra summary request.

## Projection and recovery

The host preserves its immutable receipt-bound original before calling a
projector. Producer status, reason, exit code and signal are host-owned; plugin
output cannot replace them. Read/command text uses numbered first/last line
excerpts with `ERROR`, `Error`, `error`, `FAIL`, `FATAL`, `WARN`, `Warning`-prefixed
and colon-prefixed compiler error/warning lines first; diagnostics from stderr
then stdout precede ordinary excerpts from either stream (`selectors-v2`). Search uses the first eight exact structured
matches. This is selection, not semantic understanding: inspect the original if
important information might be omitted. Unknown/binary formats are unsupported,
not guessed. Projection text is at most 4096 UTF-8 bytes, without broken code
points. Small results stay unchanged. Plugin failure/overflow/invalid output uses
a bounded ordinary prefix marked `fallback` with the same original reference.

Every reduced view is marked untrusted and carries transform/version, original
result byte count/hash, omitted bytes, conservative `omittedErrors: true`, and an
exact expandable `{submissionId,effectId}` reference. `omittedErrors` means omitted
output **may** contain diagnostics; success/exit zero never proves otherwise.
Omitted-byte count compares serialized producer-result bytes with selected-text
bytes (line labels count as projection bytes), not token savings. Projection
`originalBytes`/`originalSha256` describe that serialized producer-result input;
stored-JSON ranges can include an additional provenance envelope.

The existing transcript expand action and bounded original-range API retrieve
stored JSON even after the source is changed/deleted. Model retrieval uses the
same live checks. Revoked/missing data returns unavailable; expired data returns
expired, never a rerun. An admitted model reader stays bound to its original
profile/session after a UI profile switch; user-facing reads remain cursor-fenced. Existing retention remains configurable (seven inactive
days by default); active references and user pins retain their existing
protection. This package adds no permanent pin or duplicate archive. Existing
original control-frame/storage limits still apply. Results without an authorized
retained original, extension/MCP outputs, and independently admitted child runs
are not reduced by this package.

## Offline comparison

Use the existing fixture with the same packed host and 32-KiB versioned input:

```sh
SYPI_PACKED_ROOT=/absolute/extracted/package \
SYPI_TOOL_OUTPUT_WARMUPS=0 SYPI_TOOL_OUTPUT_REPEATS=1 \
node --test --test-concurrency=1 tests/unit/bench/tool-output-workload.test.mjs
```

Repeat with `SYPI_REDUCER_PACKAGE=/absolute/sypi-reducer-0.1.0.tgz`. The fixture
explicitly reviews/installs the package and simulates exact human read consent;
it retains byte reconstruction, source-deletion stability, revocation/no-replay,
and acquisition-cancellation assertions. Reports measure serialized request
bytes and elapsed time, not provider tokens, dollars or real-model quality.

To qualify explicitly selected model retrieval offline, also set
`SYPI_REDUCER_RETRIEVE=1`. This seeds a fixture profile selecting only
`original-read`, approves its exact tool invocation, removes the producer before
retrieval, and checks that the model receives 8192 exact stored bytes without a
producer replay. The ordinary comparison leaves the retrieval tool unselected
and asserts that installation alone does not expose it. The shared fixture also
checks that live grant revocation refuses subsequent user original reads.

## Which commands are reduced

The reducer reads each command line before choosing a program: it skips `sudo`,
`env`, `npx` and `VAR=x` prefixes, so `sudo -u deploy git status` counts as `git`
for the `only`/`except` lists. It does not reduce pipelines (`a | b`), heredocs
and here-strings, lines it cannot read (an unclosed quote), or commands run with
output formats made for programs: `-z`, `--null` and `--porcelain=v2`. Those keep
the host's ordinary bounded view.
