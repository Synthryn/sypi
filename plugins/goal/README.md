# Goal workflows

Independent optional package for SyPi Alpha 0.1.0 / SDK 0.5.0, host protocol 1.1, Node 22.23.2. No runtime dependencies beyond Node and SyPi. The core does not install, load or prompt for this package.

## Build and install

From a prepared SyPi checkout, run the canonical `npm run build`, then in `plugins/goal`:

```sh
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false
npm run build
npm run pack
```

Use the Plugins page to review and install `sypi-goal-0.1.0.tgz`, then enable its command and portable session-panel view. The manifest digest is an unsigned development placeholder; installation review binds the actual archive hash. Removal withdraws command, view and model tool without deleting core conversations or package state.

## Use

`/goal <text>` saves one goal for the current session and publishes a progress panel. `/goal resume`, `/goal stop` and `/goal status` act on it. Command arguments use `{ "text": "…" }` on the public command route. A new goal uses a new session so earlier checkpoints are not overwritten.

### Running steps as host child work

Select `goal-run` in the host-owned profile tool selections and bind exactly one role to contribution `goal-run` in `hostChildWork` (the same pre-approved role mechanism as `subagents`; a package cannot grant itself a role). Each model call to `goal-run` runs up to `maxSteps` (default 1, at most 5) steps. A step is one `child.start` (one level deep; the host enforces its provider/active/queued/total limits and joins the child with its parent run) followed by `child.await`. The child is told the goal and the last progress note and must end its reply with `GOAL: continue`, `GOAL: complete` or `GOAL: blocked <reason>`. Anything else counts as blocked, so unclear text never continues the goal. `complete` is the child's claim and is not verified.

- **Original snapshot.** The first step records the role id and its binding revision. Later runs (including after a profile switch) refuse to start work if the binding revision differs; start a new goal to use a new binding. Each run supplies its own host context revision to `child.start`; the revision seen at the first step is stored as evidence only.
- **Stop.** `/goal stop` fences new steps immediately. A step in flight is cancelled with `child.cancel` at the next await boundary, and a result that arrives after Stop never continues the goal. The host's own Stop also cascades to the child. A late or repeated `goal-run` after Stop, completion or uncertainty starts nothing.
- **Resume.** `/goal resume` never revives a cancelled or interrupted child. A step that was started but not recorded (lost process, host Stop) is abandoned and its number is never reused; resume flips a stopped goal back to running and the next `goal-run` starts a new step keyed `goal:<workflow>:<n+1>`. Inside one run the host deduplicates a repeated start with the same key.
- **Unknown outcomes.** A child whose outcome or retirement cannot be established records `unknown`, which blocks resume and further steps until reconciled outside this workflow.

Select `goal-checkpoint` as well to let the model save `{ "progressNote": "…", "outcome": "checkpoint" }`. Invocation requires separate per-tool consent. Saving uses the authenticated package state namespace and compare-and-exchange: conflicts and unconfirmed effects fail, never retry or overwrite newer progress. Notes are limited to 2048 UTF-8 bytes and goals to 8192 bytes.

The package does not run on startup, does not replace the core loop, execute commands, replay tool effects, or certify external completion. Child results are untrusted context, not approval. The workflow's `running` label describes an open goal, not proof that a core task is executing. Original configuration/operation references are provenance, not restorable snapshots or authority.

`outcome: "unknown"` records uncertainty and blocks resume and further checkpoints. It cannot be cleared by model claims. Inspect and reconcile the original effects outside this workflow, then use a new session/goal rather than replaying them. Core Esc, completed results and next-message continuation remain available whether this package is installed, disabled or removed.

## Permissions and impact

`state.read`, `state.write` and `presentation.publish` for the package's own session checkpoint, drive state and progress view, plus `child.roles`, `child.start`, `child.await`, `child.status` and `child.cancel` for `goal-run`. The package requires host feature `host.child-work.v1`. `tool.invoke` is separately requested by each model tool descriptor with per-tool consent, not a blanket installation grant. No network, desktop, credential, process-execution or loop permissions are requested. Package processes are not a sandbox.

Installation adds no static or conditional prompts and initiates no model calls. Selecting `goal-run` adds its reviewed schema/description to requests for that profile (impact depends on provider tokenization) and each step causes child model calls under the bound role's model and limits (disclosed as `afterInvocation: unknown`). Unselected/absent tools contribute no schema. Checkpoints are local package state, not canonical conversation or execution receipts; uninstalling never erases core state.
