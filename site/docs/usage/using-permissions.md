# Using Permissions

For the engine itself — the ruleset model and the catastrophic floor — see
[Permissions](../concepts/permissions.md).

## `/permissions`

An interactive view/edit surface for the active ruleset — no hand-editing
needed. It lists the numbered rules and lets you add a rule (allow/deny ×
command-glob / path-glob / tool-only), toggle a rule allow↔deny, remove a
rule, or switch to another ruleset file. Every edit is a full-file rewrite
(not an append), so rules can be removed or replaced. Without an interactive
UI it falls back to a read-only numbered listing plus the file path.

Secret files are deliberately **not** blocked here — masking is the redaction
extension's domain; permissions passes them through rather than adding
override friction.

## `/fuckit`

The deliberate escape hatch. While on, the **entire** gate — ruleset,
semantic guard, and catastrophic floor — allows everything, no asks or
denies. `/fuckit on` fires a plain-text warning notification; the state is
strictly session-scoped (off by default every new session, never persisted)
and shown as a warning indicator on the statusline.

- `/fuckit` — show current state
- `/fuckit on` — bypass everything (this session only)
- `/fuckit off` — restore gating instantly
