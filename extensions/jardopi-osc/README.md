# jardopi-osc

Free terminal-native polish behind profile toggles (T-257): three OSC escape families, each capability-detected and profile-gated, each costing **zero model tokens** because they are terminal control sequences, not context.

- **OSC 8 — clickable `file:line`.** On a supporting terminal, `path:line` citations in tool results become clickable links to the source (`file://`). The matcher is deliberately tight (a real project-relative `path:line` with a known source/doc extension, mirroring jardopi-verify), so URLs, clock times and version numbers never match, and only paths that resolve _inside_ the working tree are linked. This is the one family whose bytes ride along in tool-result content, so it is the most conservative: default **off**, applied only on a detected hyperlink-capable interactive terminal, and skipped for any text that already carries escapes.
- **OSC 133 — prompt/output/finished marks.** A prompt + output mark at each turn's start and a finished mark carrying the turn's exit status at its end, so a shell-integration terminal can jump between turns in scrollback and flag a failed one.
- **OSC 9;4 — dock/taskbar/tab progress.** Indeterminate progress for the span of an agent run — the "is it still working?" signal for an unattended night run. Set at the loop start; cleared at loop end, at settle, and at shutdown (idempotent).

**Capability detection** is a pure function of the environment (`TERM` / `TERM_PROGRAM` / emulator-specific markers) plus whether stdout is a TTY. Each family has its own conservative allowlist: WezTerm / Windows Terminal / kitty / ghostty / foot get all three; iTerm2 and VTE get hyperlinks + marks but not progress; Konsole/Alacritty/Hyper/Tabby get hyperlinks; **Apple Terminal gets nothing** (it implements none). A non-TTY stream, `TERM=dumb`, or the `JARDOPI_OSC=off` kill switch turns everything off. On an unsupported terminal the relevant handlers are never registered — a true no-op.

**Safety.** Every emission is gated on `ctx.hasUI && ctx.mode === "tui"`, so a headless / json / rpc context — most importantly a subagent whose stdout is a parent channel (T-105) — is never written to.

**Config.** No command; the toggles live under an `osc` key in the active profile JSON (read defensively — core's `Profile` type does not declare the key), all **off** by default:

```json
{ "osc": { "hyperlinks": true, "marks": true, "progress": true } }
```

**Laws.** L1: imports only `jardopi-core`. L2: registers **no** model-facing tool. L3: no in-repo state; toggles live in the profile.
