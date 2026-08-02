# Profiles

A profile is your working setup: it selects defaults such as model, effort,
permissions, theme, and optional capabilities. Use `/profile` to see the active
profile, switch to another one, or change its settings.

Profiles live in product state under `~/.sypi/profiles/`, unless
`SYPI_CODING_AGENT_DIR` selects another state root. Your repository stays
unchanged. A trusted project may provide a narrow `.sypi` override; it is read
only after the project trust decision.

## Start simple

The first-run flow selects a starting profile and permission posture. You can
change either later. A useful pattern is one cautious profile for unfamiliar or
work repositories and one more permissive profile for personal projects.

Four launch profiles are seeded without replacing profiles you already edited:

| Profile    | Starting point                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------- |
| `personal` | Your own machine: loose permissions, remembered context, and useful status indicators.             |
| `work`     | Someone else's codebase: work permissions, no memory capture, sandboxed changes, and narrow scope. |
| `frontier` | A top-tier model: high effort, late compaction, broad scope, and fewer interruption checks.        |
| `economy`  | A small or cheap model: low effort, early compaction, narrow scope, and stricter verification.     |

`personal` is selected on a clean install. Selecting another profile changes
the saved global choice; existing selections and profile files are never
overwritten by later launches.

## How settings resolve

The product starts with built-in defaults, applies your selected global profile,
then applies a trusted project override when present. Invalid values fall back
to safe defaults and report a clear remedy rather than preventing a session
from starting.

Profiles contain configuration, not secrets. Provider credentials and tokens
are kept by the configured credential storage. Optional packages declare any
external requirements before installation.

See [Profile config](../reference/profile-config.md) for supported settings and
[Permissions](permissions.md) for choosing an authority posture.
