# Plan mode, planning checklist and change review

Optional, separately installed `@synthryn/sypi-plan`; absent from the core artifact and startup. Requires Node.js 22.22.3+, 24.15+ or 26 and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies. It registers two request hooks (`model.before_request`, `tool.before_effect`) and a settle hook (`run.before_settle`) that do nothing while plan mode is off, one model tool (`submit`), and no provider, loop or reviewer.

## Build and install

From a prepared SyPi checkout, run the canonical `pnpm run build` first. Then:

```sh
cd plugins/plan
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-plan-0.1.0.tgz` and its SHA-256 digest. Review the declared runtime, capabilities and impact before installation. Enable for the desired profile; installation is not a permission grant. No restart is required for install or removal.

## Plan mode

Plan first, then act. `/plan` turns it on for the session; the agent may read, search and think, but every edit, write, command and MCP or package tool that is not read-only is refused until you approve a plan.

| Step                      | What happens                                                                                                                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/plan` or `/plan <task>` | Plan mode is on (status chip **Plan mode**). With `<task>` the client sends it to the agent as your message.                                                                                                               |
| Agent researches          | Reads and searches run as usual. An edit, write or command gets a policy denial, and the agent's next request says why, so it keeps researching instead of retrying.                                                       |
| Agent submits a plan      | The `plan__submit` tool takes a title, ordered steps (each with the files it touches) and the risks. It returns a result card (steps as a table) and the panel shows the plan with **Approve**, **Revise** and **Cancel**. |
| **Approve**               | Plan mode ends and the changes are allowed. The approved plan is added to every later request (so compaction cannot lose it) and the agent is told to seed the todo list from its steps before it starts.                  |
| **Revise**                | Type what should change in the field, apply it, then press Revise (or `/plan revise <what>`). The plan goes back to the agent with your words; it submits a new one. Writing to the agent while a plan waits works too.    |
| **Cancel**                | `/plan cancel` or `/plan off`: plan mode ends and the plan is dropped, approved or not. `/plan status` shows where it stands; `/plan approve` approves from the keyboard.                                                  |

Package setting `autosave` (default off) saves the plan as a Markdown file in the workspace when you approve it; the read-only `submit` tool never writes. `autosaveDir` names the workspace-relative folder (blank means `.sypi/plans`); an absolute folder or one with `..` is refused and the panel says so. A session keeps one file, named `<date>-<time>-<title>.md` on its first save and replaced when a later plan is approved. This is the package's `workspace.write` capability, so the host asks you to approve every write; a refused or failed write is reported in the panel and never changes the plan.

Package setting `startInPlanMode` (Settings → Package settings → Plan; default off) starts every session that has no recorded mode in plan mode; `/plan off` still leaves it for that session. The mode is per session and survives restarts. Select the `submit` tool for the profile (**Extensions → Plan → tools**) so the agent is offered it; without it the agent can only describe a plan in prose and nothing can be approved.

**What it is not:** a sandbox. The hold is a request hook that refuses core `edit`, `write` and `command` calls and every MCP or package tool that is not read-only (an MCP tool's `readOnlyHint`, or `"readOnly": true` in a package tool's manifest consent; this package's own `submit` is read-only); the host's own permission checks and approvals apply to everything the agent does. A hook that cannot read its stored mode lets the request through rather than failing it.

Package setting `autoApprove` (default off) approves a submitted plan at once, so the agent plans and then carries it out without waiting for you (plan-yolo); the plan is still pinned and saved as usual. A turn that ends in plan mode without a submitted plan is sent back once per planning round with a one-line reminder to submit or to ask its question (it hooks `run.before_settle`). Plan mode holds a child run's edits too (the hold does not look at who runs), but SyPi has no plugin hook to compact the session before work starts or to switch to another model at the first edit, so the plan keeps working under one model.\n\nContext cost: while the mode is on, one instruction (about 1.5 KB while planning, under 900 bytes while waiting) is added to each model request; once approved, the plan itself (at most 5500 bytes) plus a short preamble.

## Checklists and stages

`/plan checklist <text>` creates a checklist (1–4096 UTF-8 bytes); `/plan checklist` opens retained plans. Public command arguments are `{ "text": "checklist your plan" }`; `{ "text": "checklist" }` opens without creating. Previous/Next browse plans; Advance stage checks the next stage, and Mark done completes the checklist. These manual counters are not review results or approval.

Edit **Stages for new plans (JSON array)**, then **Save stages**. Defaults are Outline, Review, Verify. Supply 1–16 nonempty criteria/stage labels of at most 128 UTF-8 bytes. Saved stages apply to future plans and future review requests; existing plans and requests retain their captured stages.

## Advisory change review

1. Create a plan, then invoke `/plan-review change.ts,tests/change.test.ts` (public arguments `{ "text": "change.ts,tests/change.test.ts" }`). Use 1–16 unique workspace-relative names; commas in file names are unsupported.
2. The command submits a host-enforced read-only model turn using the profile's selected coding binding. Approve ordinary file-read consent when requested. No model-tool selection or second user message is needed.
3. The package stores structured findings from the final assistant text: every requested file and stage must be supplied in order, with severity (`info`, `warning`, `error`), location and text. Invalid or oversized results are refused, not silently repaired.

The panel's **Request change review** button only prepares a request. It cannot start model work; invoke `/plan-review` to run it. A new request replaces that plan's previous review, without changing checklist completion.

The portable panel displays the request and structured results linked to its plan. Results retain the model-supplied file text; findings are advisory, not verified workspace provenance or independent command approval. Reopening a plan never calls a model or resumes a request. Change the coding provider/model in trusted profile settings, not plugin state.

**Public API route:** `/plan-review` uses `model.submit` with mandatory `admission: "read-only"`. The host queues the package-attributed turn, runs ordinary compaction preflight and records usage. Only core reads are offered; mutation, commands, MCP and package tools are denied. The model reads named files and returns JSON findings as final assistant text. This package uses no private runtime imports, filesystem, command or network access. Named-file sets are supported, not automatic diff capture. Provider quality, reading completeness, request count and token use remain model-dependent.

## Authority, limits and retention

The manifest requests package-local `state.read`, `state.write` (durable compare/exchange), `presentation.publish`, user-command-only `model.submit`, and `workspace.write` (only for the optional plan autosave, each write approved by you). The package cannot widen the read-only ceiling, submit from a view/observer/background context, approve commands, change execution mode or appoint itself reviewer. “Read-only” applies to managed workspace/external effects, not package-local storage. SyPi does not sandbox arbitrary Node process code.

Preferences, plans and review results are profile-scoped in the package namespace. A concurrent stale save is refused, never overwritten; reopen `/plan checklist` to refresh. Invalid/incompatible stored data is retained, not reset. Storage is bounded to 64 plans and 48,000 serialized bytes; each retained review is limited to 12,000 serialized bytes, each supplied file to 8192 characters. Full storage refuses additions without eviction; choose smaller file sets.

Remove with **keep data** (ordinary removal). SyPi detaches commands/view registrations and the hooks; plans, plan-mode state, preferences and results remain. Reinstall the same origin/package identity for the same profile and invoke `/plan checklist` (or `/plan status`) to see them again, including after application restart. Do not manually delete the state directory if you want retention. No automatic execution or resume occurs.
