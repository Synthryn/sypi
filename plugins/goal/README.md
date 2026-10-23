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

`/goal <text>` saves one goal for the current session. `/goal resume` reads its durable checkpoint and shows the goal and progress in a portable progress panel. Command arguments use `{ "text": "…" }` on the public command route. A new goal uses a new session so earlier checkpoints are not overwritten.

Select `goal-checkpoint` in the host-owned profile tool selections to let the model save `{ "progressNote": "…", "outcome": "checkpoint" }`. Invocation requires separate per-tool consent. Saving uses the authenticated package state namespace and compare-and-exchange: conflicts and unconfirmed effects fail, never retry or overwrite newer progress. Notes are limited to 2048 UTF-8 bytes and goals to 8192 bytes.

Continuation is **manual**: resume restores a progress view and returns context, not a provider request. Submit your next message normally, reviewing stored results before acting. This package does not replace the core loop, execute commands, replay tool effects, certify external completion, or automatically resume on startup. Future loop integration can consume the same checkpoint codec/projection; it is not required to use these checkpoints. The workflow's `running` label describes an open goal, not proof that a core task is executing. Original configuration/operation references are provenance, not restorable snapshots or authority.

`outcome: "unknown"` records uncertainty and blocks resume and further checkpoints. It cannot be cleared by model claims. Inspect and reconcile the original effects outside this workflow, then use a new session/goal rather than replaying them. Core Esc, completed results and next-message continuation remain available whether this package is installed, disabled or removed.

## Permissions and impact

Exactly `state.read`, `state.write`, and `presentation.publish`: read/update the package's own session checkpoint and render progress. `tool.invoke` is separately requested by the model tool descriptor with per-tool consent, not a blanket installation grant. No network, desktop, credential, process-execution or loop permissions are requested. Package processes are not a sandbox.

Installation adds no static or conditional prompts and initiates no model calls. Selecting the checkpoint tool adds its reviewed schema/description to requests for that profile (impact depends on provider tokenization). Unselected/absent tools contribute no schema. Checkpoints are local package state, not canonical conversation or execution receipts; uninstalling never erases core state.
