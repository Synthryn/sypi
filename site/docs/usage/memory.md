# Memory

`jardopi-memory` is local vector memory: one `memory` tool
(`op: add|search|forget`) plus a `context` hook that auto-retrieves the
top-k relevant notes each turn. Notes are embedded with bge-small-en-v1.5 and
stored in a `sqlite-vec` file at `~/.pi/agent/jardopi/memory/memory.db`,
keyed by a per-project namespace plus a shared `global` bucket.

```text
/memory              # list most recent notes
/memory <query>      # semantic search
/memory forget <id>  # delete a note
```

`op:add` takes `scope: "project" | "global"` (project-local by default).
