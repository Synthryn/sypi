# jardopi-scope

Scope & blast-radius guard — enforces the surgical-changes law
mechanically, with three deterministic, zero-LLM checks on a single `tool_call`
hook (no model-facing tool, per L2). **Read-before-edit** hard-blocks an
Edit/Write/patch to an existing file that was not opened with the `read` tool
this session ("an agent should not edit something without reading it first");
brand-new files and files it just wrote are exempt. **Blast-radius preview +
diff-size budget** previews a batch that trips the file-count or estimated-line
budget — `N files, ~M lines, touches auth/db/config` — and blocks it once; a
deliberate repeat of the same batch is then let through. A recovery carve-out
also applies: a whole-file write to a path this session already edited
incrementally (dirty, unverified since) passes without the repeat ritual — the
correct fix for a botched incremental-edit sequence is a fresh whole-file
write, not another patch. **Scope flag** derives
the declared scope from the active goal entry and any doing-tasks (reading their
session-entry / ordna-markdown shapes directly — it never imports jardopi-goal
or jardopi-tasks, per L1) and softly flags an edit that lands outside it. The two
blocks always fire; only the soft flag is rate-limited and honors the night
"don't-nag" window. All tunables (`readBeforeEdit`, `scopeGuard`, `blastRadius`,
`maxFiles`, `maxLines`, `night`, `rateLimitMs`) live under a `scope` key in the
active profile — no new command. State is in-memory per session; nothing is
written to the repo (L3).
