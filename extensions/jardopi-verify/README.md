# jardopi-verify

Outcome-grounded verification: five deterministic, no-LLM guards that make the agent's success claims true, wired onto two Pi hook seams (`tool_result` and `turn_end`) plus a shared in-memory session ledger. It registers **no model-facing tool**; everything is a hook, every switch is a `verify` key in the active profile (no new command), and nothing is written outside `~/.pi` (the ledger is per-session memory).

**Turn-end verification**

- **Green-lie tripwire**: when the model's final message asserts success but the last verification command (tracked from `bash` results) exited nonzero and was never re-run green, the turn is blocked with a corrective `triggerTurn` message. Needs only the last exit code.
- **Verification receipt**: on a done-claim, emits a compact `commands + exit codes + files changed` receipt assembled from the ledger. Proof, not prose; no LLM.
- **Outcome-grounded done-gate**: a done-claim that _follows unverified edits_ re-runs the discovered gate (core `discoverGate`) synchronously and blocks on failure. It never re-runs on a claim with nothing pending. The gate is rooted at each edited file's **nearest enclosing repo** (core `findGateRoot`, ceiling the session cwd), so a turn touching several sub-repos under a workspace root runs _each_ distinct sub-repo's gate in its own directory and blocks on the first that fails, naming which repo it was; a file with no enclosing marker falls back to the session cwd.

**Edit/test feedback**

- **Diagnostics-on-edit**: after an `edit`/`write`/`ast_edit`/`apply_patch` applies, runs diagnostics on the touched file and appends only the **new** errors, each rendered with its enclosing function and the offending line marked (`> 12 | …`). A **baseline** is seeded the first time a file is opened via `read` (its pre-existing findings are captured as "known"), so the first edit surfaces only the errors it _introduced_, not ones that were already there. A file edited with no prior read has no baseline and reports all findings, the least-surprising fallback, since that case is dominated by `write` of a brand-new file where every finding genuinely is new (and Pi's edit tool requires a prior read anyway). Fail-closed when no diagnostics source is available; off by default and TS/JS-only (per-edit typecheck is heavy, so it's opt in via `verify.diagnosticsOnEdit`).
- **Test-on-nonzero**: after edits (no claim), runs the discovered gate synchronously and bounded, injecting output **only on failure**. The fired command is explicit and rate-limited so the agent never polls a process to learn the outcome. `verify.testOnNonzeroMode: "done-claim"` turns the mid-work run off entirely (the gate then runs only via the done-gate). On both this path and the done-gate, exit 127 (a command that could not be spawned) is reported as a soft **tooling-absent** note, never a red gate, never recorded in the ledger, so a missing binary cannot arm the tripwire or block a claim.

**Citation-validity**

- **Citation check**: once edits have landed (line numbers may have shifted), scans the model's own turn-end message for `file:line` citations and flags the stale ones: a path that no longer exists, or a line past the file's EOF. Zero-LLM and bounded: each cited path is resolved _inside_ the working tree (out-of-cwd and leading-slash absolute paths are ignored), read at most once, capped in count, and only project-relative refs with a recognizable source/doc extension are considered (so URLs, clock times, and version numbers never register). A soft nudge, never a block, night-gated and rate-limited like the other nudges. The file probe is injectable (`probeFile`) for deterministic tests.

**Incident brief on red**

- **Incident brief**: when either red path above fires (done-gate or test-on-nonzero), the failure carries a compact brief instead of a bare error: the failing output (tail-capped), a churn **summary** of what changed since the last green (`git diff --stat` scoped to the changed files, never the raw diff, which could be hundreds of lines), and pointers to those files so the agent pulls specifics on demand. The "since last green" delta lives in the ledger (reset on any green gate); the whole brief is hard-clamped to a char budget. The `git diff --stat` is READ-ONLY and scoped to the failing repo root (its changed files); it never mutates the project repo, and degrades to bare file pointers when git is unavailable.

All ask/nudge/gate injections are rate-limited; soft nudges (receipt, test-on-nonzero) also honor a night "don't-nag" window, while the correctness guards (tripwire, done-gate) still fire. The gate/diagnostics source, command runner, config, and clock are all injectable (`registerVerify(pi, deps)`) so the suite is driven deterministically in `test.ts`.

**Profile config** (`verify` key, all optional): `greenLie`, `doneGate`, `receipt`, `testOnNonzero`, `citations` (default on) · `testOnNonzeroMode` (`"every-dirty-turn"` default, or `"done-claim"`) · `diagnosticsOnEdit` (default off) · `night` (`{start,end}` local hours, default `22→7`, or `false`) · `gateTimeoutMs` (default 120000) · `rateLimitMs` (default 60000).

**Design note:** the diagnostics source is an injectable `DiagnosticsProvider`; the default runs the discovered typecheck gate and filters findings to the touched file, since extensions cannot import `jardopi-code-intel`. Wiring the code-intel LSP backend as a faster provider is a host-composition concern the injection seam exists for.
