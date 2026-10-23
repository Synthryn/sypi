# Planning checklist package

Optional, separately installed `@sypi/plan`; absent from the core artifact and startup. No model calls, prompt injection, tools, providers, loops, dependencies on other plugins, or reviewer registration. Requires Node 22.23.2 and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies.

## Build and install

From a prepared SyPi checkout, run the canonical `npm run build` first. Then:

```sh
cd plugins/plan
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false
npm run build
npm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-plan-0.1.0.tgz` and its SHA-256 digest. Review the declared runtime, capabilities and impact before installation. Enable for the desired profile; installation is not a permission grant. No restart is required for install or removal.

## Use

`/plan <text>` creates a checklist from the supplied text (1–4096 UTF-8 bytes). `/plan` opens existing plans. The public command invocation arguments are `{ "text": "your plan" }`; `null` or `{}` opens without creating. The portable session panel shows the selected plan, stage completion and done status. Previous/Next browse retained plans; Advance stage checks the next stage, and Mark done completes the checklist.

Edit the JSON array in **Stages for new plans**, then **Save stages**. Defaults are Outline, Review, Verify. Supply 1–16 nonempty stage labels of at most 128 UTF-8 bytes. Preferences are profile-scoped, stored alongside plans in the package state namespace using host compare/exchange. Existing plans retain their original stage list. A concurrent stale save is refused, never overwritten; reopen `/plan` to refresh. Invalid/incompatible stored data is retained, not reset. Storage is bounded to 64 plans and 48,000 serialized bytes; a full namespace refuses additions without evicting plans.

## Authority and retention

This is a user-maintained planning/review checklist, not an execution engine or independent reviewer. Checking stages or marking done does not approve commands, change execution mode, appoint a reviewer, or emit authority. It cannot write workspace files, execute commands or use network effects through the managed host API. The manifest requests **only package-local** `state.read`, `state.write` (required for durable CAS), and `presentation.publish`. “Read-only” describes workspace/external effects, not the package's own checklist storage. SyPi does not sandbox arbitrary Node process code; do not treat managed API denial as OS confinement.

Remove with **keep data** (ordinary removal). SyPi detaches command/view registrations; plans and preferences stay in the namespace. Reinstall the same origin/package identity for the same profile and invoke `/plan` to see them again, including after application restart. Do not manually delete the state directory if you want retention. No automatic execution or resume occurs.
