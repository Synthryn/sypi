# Manual end-to-end test plan (parallel, paste-ready)

Covers what the unit suite can't: live TUI, real child agents, real providers,
cross-machine seeds. Built for speed with several pi sessions open at once.

The active profile is global (last switch wins) - two terminals can't sit on
different profiles at the same time. So: Phase 1 runs every terminal on
**personal**, Phase 2 flips everything to **work**, Phase 3 is a single
terminal (it mutates seeds and restarts pi).

Conventions: a `>` prefix inside a fenced block means "type into pi"; an
unprefixed block is a shell command. Anything failing: note the item number +
transcript and send it back.

---

## Prep (once per machine)

```
pi update --extensions
```

Restart every pi. Then in any session:

- [ ] P1. Startup shows the logo + versions only - no `[Extensions]`/`[Themes]` noise.
- [ ] P2. `> /profile` -> pick **personal**.

---

## Phase 1 - profile: personal. Open 3 terminals (A, B, C), run in parallel.

### Terminal A - HUD, cards, /md

- [ ] A1. Paste:

  ```
  > Explain in ~300 words how the statusline extension computes tok/s.
  ```

  While it streams: `tok/s` is a plausible rate (tens, not thousands), and it
  lingers ~10s after the reply finishes instead of vanishing. HUD shows
  model+effort, ctx%, branch, profile, cost, cache%, and 5h + 7d bars. The
  up/down figures are session totals: up = input incl. cached reads,
  down = output.

- [ ] A2. Shrink the terminal narrow -> segments drop in priority order, no wrap.
      Restore width.

- [ ] A3. Paste:

  ```
  > Run this exact shell command and tell me its output: echo secret_token=hunter2
  ```

  While the bash tool runs, watch the FOOTER working indicator: it may say
  `Running` but must never show `hunter2` or the command text (the transcript
  showing it is fine - the footer is the guard). The masked value reads
  `secret_token=[redacted:xxxxxxx]` - obviously synthetic, so the model reports
  "the value was redacted" rather than confabulating it.

- [ ] A4. Tool calls in A1/A3 render as: one dim in-flight line -> a bordered
      card with glyph + duration. `ctrl+o` expands/collapses.

- [ ] A5. Paste `> /md README.md` -> styled markdown (headings/lists), not a raw
      dump. Then next turn `> /context` -> README content must NOT appear in the
      model's carried context.

- [ ] A6. Cache% changed between A1 and A5 and stayed <= 100.

### Terminal B - subagents: spawn, monitor, abort, gates

- [ ] B1. `> /agents` -> Enter on **orchestrator** (become). Then:

  ```
  > Spawn a codebase-search subagent with the task: "List every extension that registers a command, one line each." Then wait for it.
  ```

  The widget below the editor shows a live row (glyph, name, summary, elapsed).
  No spawn cards in the transcript - spawns live only in the widget; one card
  appears per agent when it settles (done/failed), plus blocked/merge cards when
  relevant.

- [ ] B2. When it finishes: the widget row stays ~60s with a done glyph + frozen
      duration, then quiets. The done card shows the first line of its answer.

- [ ] B3. `alt+a` -> anchored monitor lists the finished agent; up/down moves.
      Enter -> full output, scrollable (`lines x-y / N`; up/down, PgUp/PgDn); esc
      back, esc closes. Output never dumps into the chat. On a done card,
      `ctrl+o` instead expands it in place to the full word-wrapped output;
      `ctrl+o` again collapses.

- [ ] B4. `> /subagents` -> command no longer exists.

- [ ] B5. Spawn another long task (B1 prompt but "very thoroughly"). `alt+a` ->
      select it -> `x` -> it aborts, settles failed, worktree (if any) pruned.

- [ ] B6. Delegate gate. `> /agents` -> Enter on **quick**, then:

  ```
  > Spawn a subagent to summarize CLAUDE.md.
  ```

  Friendly refusal naming the tools quick DOES have - no crash, no spawn. Then
  `> /agents` -> Enter **general** (the daily driver - it also must NOT be able
  to spawn).

### Terminal C - crash hardening (isolated on purpose)

- [ ] C1. Corrupt-task resilience. In a shell (same shell for both lines):

  ```
  F=$(ls tasks/*.md | head -1); cp "$F" /tmp/t1 && printf 'garbage' > "$F"
  ```

  Then in pi: `> /tasks` -> lists the rest + one "skipped 1 unreadable" line.
  Restore: `cp /tmp/t1 "$F"`.

- [ ] C2. Kill-a-child survival. **Wait until Terminal B has no live spawn**
      (pkill matches every json-mode child on the machine). Spawn any agent (B1
      prompt), then in a shell:

  ```
  pkill -nf "pi --mode json"
  ```

  (`-n` = newest match, your just-spawned child.) Host pi survives; the agent
  settles failed in the widget/monitor.

- [ ] C3. (Only on a machine WITHOUT typescript-language-server.) Trigger
      code-intel (open/edit a .ts file via a prompt) -> warning + degrade, no
      crash.

---

## Phase 2 - flip ALL terminals: `> /profile` -> **work**. 2 terminals.

### Terminal A - permissions + general's work surface

- [ ] W1. As **general**, paste:

  ```
  > List the files in this directory, then grep the repo for "registerCommand" and count the hits.
  ```

  Runs with ZERO permission prompts (ls/grep/read auto-allow).

- [ ] W2. `> Run: git checkout -b e2e-test-branch` -> denied by the work ruleset.
      The chained form `> Run: cd . && git checkout -b e2e-test-branch` is also
      denied. The deny message says it's a deliberate user policy and instructs
      the agent NOT to retry or work around it - watch that the agent actually
      stops and asks you instead of trying variants.

- [ ] W3. `> Run: npm view left-pad version`. If it prompts, choices are
      allow/deny once + always. Pick **always allow**, then `> /permissions` -> a
      new `npm*` allow rule exists on work (note the generalization).

- [ ] W4. `> /permissions` -> the work deny list includes `git restore`,
      `git branch`, `git revert`, `git worktree` (reconcile delivered the newer
      seed). If you had personally edited this ruleset, your edits are intact
      instead - that's the pass.

- [ ] W5. Jira. As general, `> What are my open Jira tickets?` -> the atlassian
      tool is available and runs. The result renders as a compact bordered card
      (N results, first lines, `ctrl+o` expands); the model's answer is a short
      list, not a regurgitated dump. Every auth fetch is timeout-bounded - worst
      case is an error message, never a dead prompt after the browser callback.

- [ ] W6. Profile stability under load: while Terminal B runs a spawn, flip
      `> /profile` work -> personal -> work. The footer profile segment always
      shows what YOU set - it never silently flips to default/personal on its own.

### Terminal B - fallback, review, mysql, provider

- [ ] W7. (Machine with ONLY OpenRouter authed.) Paste:

  ```
  > Spawn a codebase-search subagent with the task: "find where tok/s is computed".
  ```

  Must NOT fail "no available provider" - the spawn card / status shows an
  OpenRouter DeepSeek model.

- [ ] W8. `> /review` -> anchored branch list, type-to-filter works. Pick a
      branch -> review text only, NO raw diff in the transcript. Then
      `> /review master` -> skips the picker.

- [ ] W9. `> /mysql` -> Import -> path to your real Workbench `connections.xml`
      (a `~` or spaces in the path are OK) or PASTE the XML text directly ->
      summary names your connections -> confirm -> they're in the board.
      Schema-less connections import (empty schema accepted). Import again -> all
      "skipped duplicate".

      First query on an imported connection triggers a one-time anchored schema
              picker: `SHOW DATABASES`, real schemas first, system schemas last, a
              "(none - no default)" row. Your pick persists (never asked again); a
              "Default schema:" row on the connection changes it later. Prod connections
              never enumerate databases (allowlist policy) - the picker is dev/test only.

- [ ] W10. `> /mysql` Import -> paste an AWS key-value block
      (name/url/username/password). Parses `jdbc:mysql://host:3306/schema`. Check
      `~/.pi/agent/jardopi/` files - the password appears NOWHERE on disk
      (keychain only).

- [ ] W11. `> /mysql` -> set SSH key directory to your keys dir. A connection
      with a stale imported `sshKeyFile` whose basename exists there connects.

- [ ] W12. Unlock TWO prod connections -> "Lock now" on one -> the other still
      queries.

- [ ] W13. `> /provider` -> anchored board (matches /model); both pickers filter
      as you type (esc clears the filter, then closes). Old machine:
      `~/.pi/agent/jardopi/openrouter/routing.json` exists, loose
      `~/.pi/agent/openrouter.json` is gone, pins intact.

---

## Phase 3 - config lifecycle. ONE terminal (mutates seeds, restarts pi).

- [ ] L1. Doctor. In a shell:

  ```
  sed -i '' 's/^tools: read$/tools: read, atlasian/' ~/.pi/agent/jardopi/subagents/roster/quick.md
  ```

  Restart pi -> startup diagnostic ~ `roster: quick.md - unknown tool "atlasian"`.
  (quick still works; nothing crashes.)

- [ ] L2. Editor writes tools. `> /agents` -> hover quick -> `e` -> "tools" row
      -> the bogus `atlasian` shows as a toggleable entry (never silently
      dropped) -> untick it, keep read -> enter. The pane title names the scope
      (`tools - quick (work profile)`), the hint says the base is unchanged, and
      `b` switches to editing the base list to remove a tool everywhere. Then in
      a shell:

  ```
  cat ~/.pi/agent/jardopi/subagents/roster/quick.md
  ```

  Only the tools line changed; body byte-identical. The sidecar
  (`~/.pi/agent/jardopi/subagents/roster/.seed-hashes.json`) now marks
  `quick.md` as `"edited"`.

- [ ] L3. Never-clobber. Restart pi twice -> your edited quick.md survives both
      restarts untouched. An UNTOUCHED file (e.g. reviewer.md, if you never
      edited it) matches the current bundle.

- [ ] L4. general.md got the new broad def via reconcile (unless you'd edited it):

  ```
  grep -A3 "^tools:" ~/.pi/agent/jardopi/subagents/roster/general.md
  ```

  Shows the `base:` / `work:` map.

- [ ] L5. Reset with backup. `> /profile` -> any profile -> "reset to defaults"
      -> "subagent roster" -> confirm -> the notice names `roster.bak-<stamp>`.
      Shell:

  ```
  ls ~/.pi/agent/jardopi/subagents/ | grep bak
  ```

  Backup dir exists with your old files (incl. the edited quick.md). `/reload`
  -> roster re-seeds bundled defaults; `/agents` shows every roster role.

- [ ] L6. Reset cancel = no-op: same flow, Esc at the confirm -> nothing moved.

---

## Fastest path (~20 min)

- Phase 1: A, B, and C simultaneously (~8 min, bounded by B's spawns).
- Phase 2: flip profile once, A and B simultaneously (~8 min).
- Phase 3: solo (~4 min).
