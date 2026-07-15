# Skills, effort, memory, statusline, MCP — brief usage

## Skills (`jardopi-skills`)

Pins Pi's **native** skills machinery to two jardopi roots instead of running a parallel
loader: the user root `~/.pi/agent/jardopi/skills/<skill>/SKILL.md`, and the project
override `.pi/jardopi/skills/<skill>/SKILL.md` (the one in-repo path jardopi ever reads;
only honored in a trusted project).

```
/skills                 # interactive toggle picker (enter toggles, esc closes, /reload applies)
/skills enable <name>    # scriptable per-skill toggle, persisted to the active profile
/skills disable <name>
/skills on|off           # global switch (writes Pi's native enableSkillCommands setting)
```

Per-skill `disable-model-invocation` still works natively — the skill stays out of the
system prompt but remains explicitly invokable via `/skill:<name>`.

## Effort (`jardopi-effort`)

Which of Pi's seven thinking levels (`off · minimal · low · medium · high · xhigh · max`)
is active, persisted per active profile.

```
/effort            # picker — lists levels the current model supports, current level preselected
/effort <level>    # fast-path set + persist
```

The saved level re-applies on session start, after a model change (re-clamped to the new
model's capabilities), and on profile change.

## Memory (`jardopi-memory`)

Local vector memory — one `memory` tool (`op: add|search|forget`) plus a `context` hook
that auto-retrieves the top-k relevant notes each turn. Notes are embedded with
bge-small-en-v1.5 and stored in a `sqlite-vec` file at
`~/.pi/agent/jardopi/memory/memory.db`, keyed by a per-project namespace plus a shared
`global` bucket.

```
/memory              # list most recent notes
/memory <query>       # semantic search
/memory forget <id>   # delete a note
```

`op:add` takes `scope: "project" | "global"` (project-local by default).

## Statusline (`jardopi-statusline`)

The footer HUD, replacing Pi's built-in footer. Self-refreshing (1s tick), no commands —
just always on. Line 1: model · effort badge · context% · session token counts ·
cache-hit% · `$cost` (API-billed turns only) · tokens/sec · CPU/MEM bars. Line 2:
directory · profile · active agent (`(agents) <name>`, when one is selected via `/agents`) ·
git branch/diff stats · session elapsed · active goal, followed by one bar-row per authed
provider showing subscription usage. A warnings row appears only when `/fuckit` is on or
`/ultracode` is on. Ships the `maple` theme (dark-only), installed automatically.

## MCP (`jardopi-mcp`)

Pi has no native MCP support; this is jardopi's generic client. It connects to the
servers listed under `profile.mcp` in the active profile's JSON and surfaces each
server's tools as `<server>__<tool>`. Server selection is profile-gated — a server absent
from the active profile, `enabled: false`, or restricted via a `profiles: [...]`
allowlist surfaces nothing.

```
/mcp   # reports active connections (with tool counts), inactive servers (with why:
       # disabled / gated to other profiles / malformed config), and failed-to-start
       # servers with their error — or, if nothing is configured, the profile.mcp shape
       # to add one
```

Servers connect on `session_start`; switching profiles triggers a clean reload so the new
profile's servers connect. Both local (stdio) and remote (streamable-http) transports are
supported — `jardopi-atlassian` uses the latter internally but is a separate, first-party
tool, not one of these MCP servers.
