# sypi-onboarding

First-run onboarding that teaches the few commands that matter instead of
dumping a list. Four screens, in the decided order: the wordmark reveal
(`core/tui/intro.ts`, the one signature animation), the freedom question
beside the why-this-project copy (placeholder text until the owner writes the
real voice), the starting-profile choice with the optional-extras shelf nested
inside it, and the telemetry consent ask deliberately last — its answer lands
in the diagnostics domain's state file, so that domain never asks twice.
Escape anywhere skips the rest, skipping still writes the first-run marker
(`onboarding.json`), and a session without UI leaves the ask owed rather than
burning it. The flow teaches `/profile`, `/ext`, and the `/` palette in
passing; `/permissions` and `/undo` arrive just-in-time from their own
domains. Replay-on-demand awaits a command-registry decision (the palette
budget is at its ceiling), so no command is registered yet.
