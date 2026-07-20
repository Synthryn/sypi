# jardopi-playbook

Playbook injection (microagents, T-224): small **static** task-specific snippets injected into context only when a **deterministic trigger** fires. Touch a `Dockerfile` and a terse "Docker gotchas" playbook is appended to that tool's result, right where the model has just seen the file; run `git push --force` and the git history-rewrite gotchas appear. Pure keyword/path match, **zero embedding, zero LLM anywhere**. Fail-closed: no trigger match injects nothing, and each playbook is injected **at most once per session**.

The injection seam is a `tool_result` append (the same non-disruptive mechanism `jardopi-drift` uses for its detour nudge) — the extension registers **no model-facing tool** (L2), just a hook. A playbook's trigger is a set of `pathGlobs` (matched against path-like fields in the tool input) and/or `keywords` (case-insensitive substrings of the input's string values); a trigger with neither never fires. The trigger to inject matcher in `triggers.ts` is the reusable substrate future trigger-recall / path-glob recall can build on.

The seed corpus (`playbooks.ts`) is drawn from **documented AI-agent failure modes**, not guesses: the confident-green-lie (claiming tests pass without a real run), wrong-runtime / package-manager mixing, destructive schema/SQL clobbers, git history-rewrite clobbers, Docker gotchas, and secret leakage. Users author their own playbooks as JSON files under `~/.pi/agent/jardopi/playbooks/` (L3 — never the repo); each is validated and merged over the seed set, a matching id shadowing the seed.

Injection is **opt-in, off by default**. Turn it on via a `playbook` key in the active profile (no new command — [[no-new-commands-prefer-profile]]):

```jsonc
{
  "playbook": {
    "enabled": true, // opt-in: run trigger-based injection (default false)
  },
}
```

L1: imports only `jardopi-core`. L3: the corpus loads from `~/.pi` and the once-per-session dedupe is in-memory per process. L6: no provider requests, so no client identity is ever emitted. A missing or broken profile leaves injection off — fail-closed.
