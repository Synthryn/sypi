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

## Picker UI convention (T-089)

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

**Self-seeding on first session (formerly done by `jardopi install`):**

- `jardopi-profile` seeds `~/.pi/agent/jardopi/profiles/{personal,work}.json` + `state.json`.
- `jardopi-permissions` seeds `~/.pi/agent/jardopi/permissions/{personal,work}.jsonl` (T-093 — the retired role rulesets are migrated away, never clobbered if hand-edited).
- `jardopi-statusline` installs the `maple` theme into `~/.pi/agent/themes/`.

All are idempotent and never overwrite an existing file (L3).
