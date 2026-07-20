# Manual end-to-end test plan — parallel, paste-ready

What the unit suite can't verify: live TUI, real children, real providers,
cross-machine seeds. Built for speed with multiple pi sessions open at once.

**One rule that shapes the plan:** the active profile is GLOBAL (state.json,
last switch wins) — two terminals can't be on different profiles at the same
time. So: Phase 1 runs every terminal on **personal**, Phase 2 flips everything
to **work**, Phase 3 is a single terminal (it mutates seeds and restarts).

Prompts to paste are in fenced blocks. `»` = type into pi. Anything red: note
the item number + transcript, send it back.

---

## Round 2 — re-verify (fixes for the first run's findings)

Run after `pi update --extensions` + restart. Only the items that changed;
original item numbers in parentheses.

- [ ] R1 (A1). Ask any long question. `tok/s` now LINGERS ~10s after the reply
      finishes instead of vanishing. (The `↑128k ↓1.3k` figures were correct:
      up = session input incl. cached reads, down = session output — README's
      HUD legend now says so.)

- [ ] R2 (A3). Re-run the secret echo prompt. The masked value now reads
      `secret_token=[redacted:xxxxxxx]` — obviously synthetic, so the model
      should report "the value was redacted" instead of confabulating.

- [ ] R3 (B1). Spawn 2–3 agents at once (orchestrator). NO spawn cards in the
      transcript — spawns live only in the widget. One card per agent when it
      settles (done/failed), plus blocked/merge when relevant.

- [ ] R4 (B3). On a finished agent's done card, press `ctrl+o` → the card
      expands IN PLACE to the agent's full output, word-wrapped in the frame;
      `ctrl+o` again collapses. (alt+a still exists for live tail + abort.)

- [ ] R5 (W2). Work profile, retry `» Run: git checkout -b e2e-test-branch`.
      The deny now says it's a deliberate user policy and instructs the agent
      NOT to retry or work around it — watch that the agent actually stops and
      asks you instead of trying variants.

- [ ] R6 (W6). Work profile, `» What are my open Jira tickets?` — result
      renders as a compact bordered card (N results, first lines, ctrl+o
      expands); the model's answer is a short list, not a regurgitated dump.
      Sign-out/sign-in if you can: the session must NOT hang after the browser
      callback (every auth fetch is now timeout-bounded — worst case you get an
      error message, never a dead prompt).

- [ ] R7 (W9). `/mysql` → Import → your connections.xml — path (`~`/spaces OK)
      or PASTE the XML text directly. Your schema-less connections now import
      (empty schema accepted). Re-import → skipped duplicates.

- [ ] R8 (W10–12, unblocked). First query on an imported connection → a
      one-time anchored picker: `SHOW DATABASES`, real schemas first, system
      schemas last, "(none — no default)" row. Your pick persists (never asked
      again); a "Default schema:" row on the connection changes it later.
      Then re-run W10 (JDBC paste → password keychain-only), W11 (key-dir
      fallback), W12 (lock-one scope). NOTE: prod connections never enumerate
      databases (allowlist policy) — the picker is dev/test only.

- [ ] R9 (W13). `/provider` → both pickers filter as you type (esc clears the
      filter, then closes).

- [ ] R10 (L2). `/agents` → e → tools: pane title now names the scope
      (`tools — quick (work profile)`), hint says base is unchanged, and `b`
      switches to editing the base list so you can remove a tool everywhere.
      Flat lists no longer silently fork into a map when both lists match.
      (Your "stray edit" was pre-existing in quick's flat list — nothing was
      injected; round-trip purity is now test-enforced.)

---

## Prep (once per machine)

```
pi update --extensions
```

Restart every pi. Then in any session:

- [ ] P1. Startup: JarodPi logo + versions only — no `[Extensions]`/`[Themes]`.
- [ ] P2. `» /profile` → pick **personal**.

---

## Phase 1 — profile: personal. Open 3 terminals (A, B, C), run in parallel.

### Terminal A — HUD, cards, /md

- [ ] A1. Paste:

  ```
  » Explain in ~300 words how the statusline extension computes tok/s.
  ```

  While it streams: `tok/s` is a plausible rate (tens, not thousands); HUD shows
  model+effort · ctx% · branch · profile · cost · cache% · 5h + 7d bars.

- [ ] A2. Shrink the terminal narrow → segments drop in priority order, no wrap.
      Restore width.

- [ ] A3. Paste:

  ```
  » Run this exact shell command and tell me its output: echo secret_token=hunter2
  ```

  While the bash tool runs, watch the FOOTER working indicator: it may say
  `Running` but must NEVER show `hunter2` or the command text. (Transcript
  showing it is fine — the footer is the guard.)

- [ ] A4. Tool calls in A1/A3 rendered: one dim in-flight line → bordered card
      with glyph + duration. `ctrl+o` expands/collapses.

- [ ] A5. Paste:

  ```
  » /md README.md
  ```

  Styled markdown (headings/lists), not raw dump. Then NEXT turn:

  ```
  » /context
  ```

  README content must NOT appear in the model's carried context.

- [ ] A6. Cache% changed between A1 and A5 and stayed ≤ 100.

### Terminal B — subagents: spawn, monitor, abort, gates

- [ ] B1. Paste:

  ```
  » /agents
  ```

  Enter on **orchestrator** (become). Then:

  ```
  » Spawn a codebase-search subagent with the task: "List every extension that registers a command, one line each." Then wait for it.
  ```

  Widget below the editor shows a live row (glyph · name · summary · elapsed).
  A spawn card appears in the transcript.

- [ ] B2. When it finishes: widget row stays ~60s with done glyph + frozen
      duration, then quiets. Done card shows the first line of its answer.

- [ ] B3. Press `alt+a` → anchored monitor lists the finished agent. ↑↓ moves.
      **Enter** → full output, scrollable (`lines x-y / N`, ↑↓/PgUp/PgDn), esc
      back, esc closes. Output never dumps into the chat.

- [ ] B4. Type `/subagents` → command no longer exists.

- [ ] B5. Spawn another long task (same prompt as B1 but "very thoroughly").
      `alt+a` → select it → `x` → it aborts, settles failed, worktree (if any)
      pruned.

- [ ] B6. Delegate gate — `» /agents`, Enter on **quick**, then:

  ```
  » Spawn a subagent to summarize CLAUDE.md.
  ```

  Friendly refusal naming the tools quick DOES have — no crash, no spawn.
  `/agents` → Enter **general** afterward (daily driver — it also must NOT be
  able to spawn).

### Terminal C — crash hardening (isolated on purpose)

- [ ] C1. Corrupt-task resilience. In a shell:

  ```
  printf 'garbage \x00 bytes' > tasks/T-001.md.bak-test && cp tasks/T-001.md /tmp/t1 && printf 'garbage' > tasks/T-001.md
  ```

  Then in pi: `» /tasks` → lists the rest + one "skipped 1 unreadable" line.
  Restore: `cp /tmp/t1 tasks/T-001.md`.

- [ ] C2. Kill-a-child survival. **Wait until Terminal B has no live spawn**
      (pkill matches every json-mode child on the machine). Spawn any agent
      (B1 prompt), then in a shell:

  ```
  pkill -nf "pi --mode json"
  ```

  (`-n` = newest match — your just-spawned child.) Host pi survives; the agent
  settles failed in the widget/monitor.

- [ ] C3. (Only on a machine WITHOUT typescript-language-server) Trigger
      code-intel (open/edit a .ts file via a prompt) → warning + degrade, no
      crash.

---

## Phase 2 — flip ALL terminals: `» /profile` → **work**. 2 terminals.

### Terminal A — permissions + general's work surface

- [ ] W1. As **general**, paste:

  ```
  » List the files in this directory, then grep the repo for "registerCommand" and count the hits.
  ```

  Runs with ZERO permission prompts (ls/grep/read auto-allow).

- [ ] W2. Paste:

  ```
  » Run: git checkout -b e2e-test-branch
  ```

  Denied by the work ruleset. Then the chained form:

  ```
  » Run: cd . && git checkout -b e2e-test-branch
  ```

  Also denied.

- [ ] W3. Paste:

  ```
  » Run: npm view left-pad version
  ```

  If it prompts: choices are allow/deny once + always. Pick **always allow**,
  then `» /permissions` → a new `npm*` allow rule exists on work (note the
  generalization).

- [ ] W4. `» /permissions` → work deny list includes `git restore`,
      `git branch`, `git revert`, `git worktree` (reconcile delivered the newer
      seed). If you had personally edited this ruleset: your edits intact
      instead — that's the pass.

- [ ] W5. Jira. As general:

  ```
  » What are my open Jira tickets?
  ```

  The atlassian tool is available and runs (auth flow may prompt — that part is
  pre-existing).

- [ ] W6. Profile stability under load: while Terminal B's W8 spawn runs, flip
      `/profile` work→personal→work. Footer profile segment always shows what
      YOU set — never silently flips to default/personal on its own.

### Terminal B — fallback, review, mysql, provider

- [ ] W7. (Machine with ONLY OpenRouter authed) Paste:

  ```
  » Spawn a codebase-search subagent with the task: "find where tok/s is computed".
  ```

  Must NOT fail "no available provider" — spawn card / op:status shows an
  OpenRouter DeepSeek model.

- [ ] W8. Paste:

  ```
  » /review
  ```

  Anchored branch list, type-to-filter works. Pick a branch → review text only,
  NO raw diff in the transcript. Then `» /review master` → skips the picker.

- [ ] W9. `» /mysql` → Import → path to your real Workbench `connections.xml` →
      summary names your connections → confirm → they're in the board.
      Import again → all "skipped duplicate".

- [ ] W10. `/mysql` Import → paste an AWS key-value block
      (name/url/username/password). Parses `jdbc:mysql://host:3306/schema`.
      Check `~/.pi/agent/jardopi/` files — the password appears NOWHERE on disk
      (keychain only).

- [ ] W11. `/mysql` → set SSH key directory to your keys dir. A connection with
      a stale imported `sshKeyFile` whose basename exists there connects.

- [ ] W12. Unlock TWO prod connections → "Lock now" on one → the other still
      queries.

- [ ] W13. `» /provider` → anchored board (matches /model). Old machine:
      `~/.pi/agent/jardopi/openrouter/routing.json` exists, loose
      `~/.pi/agent/openrouter.json` gone, pins intact.

---

## Phase 3 — config lifecycle. ONE terminal (mutates seeds, restarts pi).

- [ ] L1. Doctor. In a shell:

  ```
  sed -i '' 's/^tools: read$/tools: read, atlasian/' ~/.pi/agent/jardopi/subagents/roster/quick.md
  ```

  Restart pi → startup diagnostic ≈ `roster: quick.md — unknown tool "atlasian"`.
  (quick still works; nothing crashes.)

- [ ] L2. Editor writes tools. `» /agents` → hover quick → `e` → "tools" row →
      the bogus `atlasian` shows as a toggleable entry (never silently dropped)
      → untick it, keep read → enter. Open the .md in a shell:

  ```
  cat ~/.pi/agent/jardopi/subagents/roster/quick.md
  ```

  Only the tools line changed; body byte-identical. Sidecar
  (`~/.pi/agent/jardopi/subagents/roster/.seed-hashes.json`) now marks
  `quick.md` as `"edited"`.

- [ ] L3. Never-clobber. Restart pi twice → your edited quick.md survives both
      restarts untouched. An UNTOUCHED file (e.g. reviewer.md, if you never
      edited it) matches the current bundle.

- [ ] L4. general.md got the new broad def via reconcile (unless you'd edited
      it):

  ```
  grep -A3 "^tools:" ~/.pi/agent/jardopi/subagents/roster/general.md
  ```

  Shows the `base:` / `work:` map.

- [ ] L5. Reset with backup. `» /profile` → any profile → "reset to defaults" →
      "subagent roster" → confirm → notice names `roster.bak-<stamp>`. Shell:

  ```
  ls ~/.pi/agent/jardopi/subagents/ | grep bak
  ```

  Backup dir exists with your old files (incl. the edited quick.md). `/reload`
  → roster re-seeds bundled defaults; `/agents` shows all 14 roles.

- [ ] L6. Reset cancel = no-op: same flow, Esc at the confirm → nothing moved.

---

## Fastest path (~20 min)

Phase 1: A and B and C simultaneously (~8 min, bounded by B's spawns).
Phase 2: flip profile once, A and B simultaneously (~8 min).
Phase 3: solo (~4 min).
