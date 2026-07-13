# jardopi-goal

One persistent goal + continuation loop, no todos (G3/G4). One `goal` tool with `op: write|read|clear`: write pins the active goal (+ optional success criteria) to the footer and a session entry; while it's active, every `agent_settled` re-engages the agent with a continuation message until `op:clear` (or a 50-continuation hard cap). The goal survives reload/resume via session entries — zero files, zero in-repo state (L3). May soft-reference checkpoint ids from disk but never imports other extensions (L1).
