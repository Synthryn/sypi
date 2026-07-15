# Extensions map

Reference archive of the extension catalog. The authoritative **install list** is
now the `pi.extensions` array in [`package.json`](../package.json) (T-081 — Pi
packaging replaced the old `extensions.json` + `jardopi` CLI). This file preserves
the design metadata that catalog carried — build **tier** (rough dependency order)
and each extension's **core** modules — which the `pi` manifest has no place for.

All 36 extensions ship. Runtime npm deps are installed automatically by Pi when it
installs the package (`npm install --omit=dev` in the clone); the host libraries
(`@earendil-works/*`, `typebox`) come from `peerDependencies` and are aliased to the
host install, never bundled.

| Extension                 | Tier | Core modules used                        | Runtime deps                        | Notes                                                          |
| ------------------------- | ---- | ---------------------------------------- | ----------------------------------- | -------------------------------------------------------------- |
| jardopi-anthropic-billing | 1    | paths                                    | @anthropic-ai/sdk                   |                                                                |
| jardopi-cc-seed           | 1    | —                                        | —                                   | optional                                                       |
| jardopi-effort            | 1    | profile, paths                           | —                                   |                                                                |
| jardopi-goal              | 1    | paths                                    | —                                   |                                                                |
| jardopi-hashline          | 1    | —                                        | —                                   |                                                                |
| jardopi-openrouter        | 1    | paths                                    | —                                   |                                                                |
| jardopi-profile           | 1    | profile, paths                           | —                                   | seeds personal/work profiles + state.json                      |
| jardopi-prompt            | 1    | caveman, profile                         | —                                   |                                                                |
| jardopi-rtk               | 1    | rtk, paths                               | —                                   |                                                                |
| jardopi-statusline        | 1    | usage, profile, paths                    | —                                   | ships the `maple` theme                                        |
| jardopi-checkpoint        | 2    | paths                                    | —                                   |                                                                |
| jardopi-compaction        | 2    | paths                                    | —                                   |                                                                |
| jardopi-memory            | 2    | paths                                    | fastembed, sqlite-vec               |                                                                |
| jardopi-permissions       | 2    | perm-client, profile, paths, secrets     | —                                   | seeds the personal/work rulesets                               |
| jardopi-redact            | 2    | secrets, paths                           | —                                   |                                                                |
| jardopi-scratch           | 2    | paths                                    | —                                   |                                                                |
| jardopi-ask               | 3    | —                                        | —                                   |                                                                |
| jardopi-bash-timeout      | 3    | —                                        | —                                   |                                                                |
| jardopi-codegraph         | 3    | paths                                    | —                                   |                                                                |
| jardopi-mcp               | 3    | profile, paths                           | —                                   |                                                                |
| jardopi-skills            | 3    | profile, paths                           | —                                   |                                                                |
| jardopi-slashguard        | 3    | —                                        | —                                   |                                                                |
| jardopi-tool-pair-guard   | 3    | —                                        | —                                   |                                                                |
| jardopi-web               | 3    | profile, paths                           | @extractus/article-extractor, unpdf |                                                                |
| jardopi-applypatch        | 4    | —                                        | —                                   |                                                                |
| jardopi-ast-edit          | 4    | —                                        | —                                   |                                                                |
| jardopi-atlassian         | 4    | oauth-code, oauth-device, profile, paths | —                                   |                                                                |
| jardopi-code-intel        | 4    | paths                                    | —                                   |                                                                |
| jardopi-fff               | 4    | —                                        | —                                   |                                                                |
| jardopi-sessions          | 4    | paths                                    | —                                   |                                                                |
| jardopi-subagents         | 4    | perm-client, paths                       | —                                   | bundles the 14-role `agents/` roster                           |
| jardopi-tasks             | 4    | —                                        | —                                   | reads/writes a project's own `tasks/` dir (L3 ordna exception) |
| jardopi-tools             | 4    | width                                    | —                                   | overrides the 7 built-in tools' rendering (L2 carve-out)       |
| jardopi-view              | 4    | markdown                                 | —                                   |                                                                |
| jardopi-xai-oauth         | 4    | oauth-device, paths                      | —                                   |                                                                |

**L10 conformance (open gaps).** Everything above obeys the Part 1.5 contract except these tracked
gaps: the subagent roster is bundled in-repo, not seeded to `jardopi/subagents/roster/` (T-106);
`/history`, `/tasks`, `/mcp`, `/atlassian`, `/permissions`, `/mysql`, `/memory` are not yet
Convention-A boards (T-101 / T-109 / T-110 / T-111 / T-112 / T-113 / T-114); `skills.json`
duplicates the per-profile skills gate (T-116); and the `maple` theme is a bundled copy-out rather
than a hand-editable `jardopi/themes/` file (T-116).

## Board-on-enter UI standard (T-089 → T-099 / L10)

**The standard (Convention A, canonical).** Every command that surfaces persistent, standing
state opens a **board on Enter**: a `SelectList` mounted **anchored above the prompt** via
`ctx.ui.custom(factory, { overlay: false })` — the same code path Pi's own `/model` uses. Rows
drill in; edits act in place. This is the single picker convention for the whole jardopi surface
(PLAN Part 1.5, clause 6). The sweep covers **every** standing-state command, including
`/permissions` and `/mysql`, which used Pi-native dialog primitives and are being converted
(T-112, T-113). Two other UI kinds are legitimate but are **not** boards and must not be confused
with one: **fast-path** (a single action on Enter, no picker) and **dialog** (a transient
Pi-native `select`/`input`, or a deliberately floating form). The overlay mechanics that make
Convention A work — and why the earlier "opens in the center of the screen" complaint happened —
are the original T-089 finding, preserved below.

**Command classification.** Board = standing state (Convention A). Fast-path = one action, no
picker. Dialog = native primitive / floating form, by design.

| Command                        | Class     | Mechanism / note                                                            | Conforms         |
| ------------------------------ | --------- | --------------------------------------------------------------------------- | ---------------- |
| `/effort`                      | board     | `ctx.ui.custom` overlay:false SelectList                                    | yes              |
| `/profile` (+ profile editor)  | board     | overlay:false SelectList                                                    | yes              |
| `/skills`                      | board     | overlay:false SelectList                                                    | yes              |
| `/agents`, `/subagents`        | board     | overlay:false SelectList + live monitor drill-in                            | yes              |
| `/permissions`                 | board     | currently `ctx.ui.select`/`input` (native dialog) → Convention-A board      | → T-112          |
| `/mysql`                       | board     | currently native picker → Convention-A board                                | → T-113          |
| `/memory`                      | board     | list + forget rows                                                          | → T-114          |
| `/mcp`                         | board     | per-server rows, drill-in reconnect                                         | → T-110          |
| `/atlassian`                   | board     | auth state, scopes, tools, write step-up                                    | → T-111          |
| `/tasks`                       | board     | list rows + create/move/assign                                              | → T-109          |
| `/history` (was `/sessions`)   | board     | transcript list + resume                                                    | → T-101          |
| `/goal`                        | fast-path | write/read/clear via args; footer pill                                      | n/a              |
| `/review`, `/md`, `/ultracode` | fast-path | single-shot action / render / mode                                          | n/a              |
| `/exit`, `/fuckit`             | fast-path | single-shot                                                                 | n/a              |
| `/ask`                         | dialog    | multi-question floating form (`overlay: true`, by design)                   | n/a (deliberate) |
| inline confirms / step-ups     | dialog    | `ctx.ui.select`/`ctx.ui.input` mid-flow (permissions prompt, write step-up) | n/a (transient)  |

**Finding:** Pi does support anchored, native-style extension pickers — this was not a Pi
limitation. `ctx.ui.custom()`'s `overlay` option (`ExtensionUIContext.custom`,
`node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/types.d.ts`) defaults to
`false`, and `false` is exactly the code path Pi's own builtins use: `interactive-mode.js`'s
`showSelector()` — the shared helper behind `/model`, `/permissions`, `/settings`, etc. —
clears the editor container and mounts the picker component in its place
(`this.editorContainer.clear(); this.editorContainer.addChild(component); this.ui.setFocus
(component)`), and `showExtensionCustom()` (the implementation behind `ctx.ui.custom`) runs the
identical branch when `overlay` is falsy. `overlay: true` instead calls `TUI.showOverlay()`
with `OverlayOptions` (`node_modules/@earendil-works/pi-tui/dist/tui.d.ts`) — a
centered/anchored-by-`anchor:`-option floating pane composited over existing content, which is
what produced the "opens in the center of the screen" complaint.

**Fix:** every jardopi `SelectList`-style picker (`/effort`, `/profile` incl. its profile
editor, `/skills`, `/agents`) now calls `ctx.ui.custom(factory, { overlay: false })` instead of
`{ overlay: true }`, so they render anchored above the prompt exactly like native `/model` —
no core helper was added since the change is a one-flag flip at each of the four call sites,
not shared logic. `jardopi-permissions`'s `/permissions` was already out of this family (it
uses `ctx.ui.select`/`ctx.ui.input`, Pi's own native dialog primitives, not a jardopi
`SelectList` overlay) and needed no change. `jardopi-ask`'s multi-question form (`overlay:
true`, custom `overlayOptions` sizing) is a deliberately different UI — a floating form, not a
single-select list mimicking a builtin picker — and stays an overlay by design.

## Seeding and resource dirs (T-099 / L10, Part 1.5)

Each extension **self-seeds** its defaults on `session_start` (there is no installer step —
Part 4 retired, T-081). Every seeded resource is a plain, **user-editable** file loaded from its
global dir at runtime, not a bundled constant — add/edit/remove needs no code change. Seeding is
idempotent and **write-if-absent**; a retired default is **migrated, never clobbered** (L3, Part
1.5 clauses 2–4).

| Extension           | Global dir                                        | Resource kind      | Seeded on first session                                                  | User-editable |
| ------------------- | ------------------------------------------------- | ------------------ | ------------------------------------------------------------------------ | ------------- |
| jardopi-profile     | `jardopi/profiles/` + `state.json`                | profiles           | `personal.json`, `work.json`                                             | yes           |
| jardopi-permissions | `jardopi/permissions/`                            | rulesets           | `personal.jsonl`, `work.jsonl` (T-093 migrate-don't-clobber)             | yes           |
| jardopi-subagents   | `jardopi/subagents/roster/`                       | subagent role defs | 14 bundled `*.md` role defs (→ T-106)                                    | yes           |
| jardopi-skills      | `jardopi/skills/`                                 | skills             | bundled `SKILL.md` + user drop-ins                                       | yes           |
| jardopi-statusline  | `~/.pi/agent/themes/` (→ `jardopi/themes/` T-116) | theme              | `maple.json`                                                             | yes           |
| jardopi-slop        | `jardopi/slop/` (→ T-108)                         | slop rules         | 47 consolidated rules, seeded-editable                                   | yes           |
| _config consts_     | per-profile / seeded (→ T-115)                    | tunables           | bash-timeout, compaction thresholds, rtk-wrap — promoted, nothing closed | yes           |

All are idempotent and never overwrite an existing file (L3).
