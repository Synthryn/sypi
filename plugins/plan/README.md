# Planning and change-review package

Optional, separately installed `@sypi/plan`; absent from the core artifact and startup. Requires Node 22.23.2 and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies. No hooks, provider, loop, or reviewer registration.

## Build and install

From a prepared SyPi checkout, run the canonical `npm run build` first. Then:

```sh
cd plugins/plan
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false
npm run build
npm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-plan-0.1.0.tgz` and its SHA-256 digest. Review the declared runtime, capabilities and impact before installation. Enable for the desired profile; installation is not a permission grant. No restart is required for install or removal.

## Plans and stages

`/plan <text>` creates a checklist (1–4096 UTF-8 bytes); `/plan` opens retained plans. Public command arguments are `{ "text": "your plan" }`; `null` or `{}` opens without creating. Previous/Next browse plans; Advance stage checks the next stage, and Mark done completes the checklist. These manual counters are not review results or approval.

Edit **Stages for new plans (JSON array)**, then **Save stages**. Defaults are Outline, Review, Verify. Supply 1–16 nonempty criteria/stage labels of at most 128 UTF-8 bytes. Saved stages apply to future plans and future review requests; existing plans and requests retain their captured stages.

## Advisory change review

1. Create a plan, then invoke `/review change.ts,tests/change.test.ts` (public arguments `{ "text": "change.ts,tests/change.test.ts" }`). Use 1–16 unique workspace-relative names; commas in file names are unsupported.
2. The command submits a host-enforced read-only model turn using the profile's selected coding binding. Approve ordinary file-read consent when requested. No model-tool selection or second user message is needed.
3. The package stores structured findings from the final assistant text: every requested file and stage must be supplied in order, with severity (`info`, `warning`, `error`), location and text. Invalid or oversized results are refused, not silently repaired.

The panel's **Request change review** button only prepares a request. It cannot start model work; invoke `/review` to run it. A new request replaces that plan's previous review, without changing checklist completion.

The portable panel displays the request and structured results linked to its plan. Results retain the model-supplied file text; findings are advisory, not verified workspace provenance or independent command approval. Reopening a plan never calls a model or resumes a request. Change the coding provider/model in trusted profile settings, not plugin state.

**Public API route:** `/review` uses `model.submit` with mandatory `admission: "read-only"`. The host queues the package-attributed turn, runs ordinary compaction preflight and records usage. Only core reads are offered; mutation, commands, MCP and package tools are denied. The model reads named files and returns JSON findings as final assistant text. This package uses no private runtime imports, filesystem, command or network access. Named-file sets are supported, not automatic diff capture. Provider quality, reading completeness, request count and token use remain model-dependent.

## Authority, limits and retention

The manifest requests package-local `state.read`, `state.write` (durable compare/exchange), `presentation.publish`, and user-command-only `model.submit`. The package cannot widen the read-only ceiling, submit from a view/observer/background context, approve commands, change execution mode or appoint itself reviewer. “Read-only” applies to managed workspace/external effects, not package-local storage. SyPi does not sandbox arbitrary Node process code.

Preferences, plans and review results are profile-scoped in the package namespace. A concurrent stale save is refused, never overwritten; reopen `/plan` to refresh. Invalid/incompatible stored data is retained, not reset. Storage is bounded to 64 plans and 48,000 serialized bytes; each retained review is limited to 12,000 serialized bytes, each supplied file to 8192 characters. Full storage refuses additions without eviction; choose smaller file sets.

Remove with **keep data** (ordinary removal). SyPi detaches commands/view registrations; plans, preferences and results remain. Reinstall the same origin/package identity for the same profile and invoke `/plan` to see them again, including after application restart. Do not manually delete the state directory if you want retention. No automatic execution or resume occurs.
