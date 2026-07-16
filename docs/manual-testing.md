# Manual end-to-end test checklist

What the unit suite can't verify: live TUI rendering, real child processes, real
providers, and cross-machine seed state. Run through this after `pi update
--extensions` + a fresh `pi` start on the machine under test. Check items off as
you go; anything that fails, paste the transcript back.

**Setup:** work machine (OpenRouter-only auth) covers the fallback/ruleset items;
any machine covers the rest. Have `/profile` set to the profile named in each
section.

---

## 1. Startup + statusline

- [ ] Startup shows only the JarodPi logo + versions — no `[Extensions]` /
      `[Themes]` lists (quietStartup).
- [ ] Footer HUD: model+effort, ctx%, branch, profile, cost, cache%, 5h AND 7d
      bars all present at your normal terminal width. Shrink the window — segments
      drop in priority order, never wrap.
- [ ] Ask something long. `tok/s` reads a plausible single-stream rate (tens,
      not thousands). If a subagent runs, the `(+N)` suffix is also per-second.
- [ ] While a bash tool runs, the working indicator shows a verb (`Running`) or a
      filename — **never the command text itself** (secrets guard). Try
      `echo password=hunter2` via a prompt that makes it run bash and confirm the
      string never appears in the footer.
- [ ] Cache % moves over a session and stays ≤ 100.

## 2. Tool cards + /md

- [ ] Tool calls render one dim line in flight, then a bordered card with status
      glyph + duration. ctrl+o expands/collapses detail.
- [ ] `/md README.md` renders styled markdown in the transcript (headings/lists),
      NOT a raw dump.
- [ ] After `/md` on a big file, run `/context` on the NEXT turn — the file must
      NOT appear as context the model is carrying (appendEntry is display-only).

## 3. Subagent monitor (alt+a) + widget

- [ ] Spawn something (e.g. ask orchestrator to delegate a research task). The
      belowEditor widget shows a live row: glyph, name, summary, elapsed.
- [ ] When the agent finishes, its row stays visible ~60s with a done glyph and a
      frozen duration, then quiets.
- [ ] `alt+a` opens the anchored monitor listing running AND finished agents.
      ↑↓ moves; the detail pane below updates.
- [ ] Enter on a finished agent → full output in a scrollable pane
      (↑↓/PgUp/PgDn, `lines x-y / N` header), esc returns to the list.
      The output must NOT dump into the chat transcript.
- [ ] `x` on a running agent aborts it; it settles as failed; if it had a
      worktree, the worktree is pruned.
- [ ] `/subagents` no longer exists as a command.

## 4. Permissions (work profile — the T-161 batch)

- [ ] As general on **work**: ls / find / grep / read run with NO permission
      prompt (read-only auto-allow).
- [ ] Ask it to `git checkout -b test-branch` → denied by the work ruleset.
      Also try it chained: `cd . && git checkout -b test-branch` → still denied.
- [ ] Trigger an ask prompt (e.g. `npm install left-pad` — don't confirm the
      install, just check the prompt): choices are allow/deny once + always;
      picking "always allow" appends a rule you can see in `/permissions`
      (note it generalizes to `npm*`).
- [ ] Run a session with 2–3 subagents spawning while you `/profile` between
      work/personal a few times. The active profile NEVER silently flips —
      check the footer profile segment stays what you set (the state-race fix).
- [ ] If a machine had old rulesets: open `/permissions` on work and confirm the
      deny list includes `git restore`, `git branch`, `git revert`,
      `git worktree` (reconcile delivered the newer seed). If you had EDITED
      your ruleset, confirm your edits are intact instead.

## 5. general = daily driver + per-profile tools

- [ ] On **personal**: ask general to list files, edit a scratch file, run a
      command — all work without persona-switching.
- [ ] On **work**: general can call the `atlassian` tool (see §8) and `mysql`.
      On **personal** those two are NOT in its surface (ask it — it should say
      it doesn't have the tool, not error weirdly).
- [ ] `quick` (or any non-delegate agent) asked to spawn a subagent gets a
      friendly "you only have access to …" error, not a crash.
- [ ] Orchestrator CAN spawn (delegate:true).

## 6. Work fallback backstop

- [ ] On the work machine (no Anthropic/Codex auth), spawn `codebase-search`.
      It must NOT die with "no available provider" — it should run on OpenRouter
      DeepSeek (check the spawn card / op:status for the model).

## 7. Roster doctor + editor + reconcile

- [ ] Edit `~/.pi/agent/jardopi/subagents/roster/quick.md` — add a fake tool
      `atlasian` to its tools line. Restart pi → startup diagnostic:
      `roster: quick.md — unknown tool "atlasian"`. Fix it back.
- [ ] `/agents` → hover an agent → `e` → "tools" row: toggle list opens,
      space toggles, enter saves. Open the .md afterward — only the tools line
      changed, body byte-identical. On work, saving writes under a `work:` key.
- [ ] Reconcile respect: your hand-edited roster file (any) survives a
      `pi update --extensions` + restart. An UNEDITED file (e.g. reviewer.md if
      you never touched it) picks up bundled changes.
- [ ] `general.md` on your machines now has the broad tools map (reconcile
      delivered it) — unless you'd edited it, in which case it's untouched
      (then use reset below if you want the new default).

## 8. Atlassian on work

- [ ] As general on work: "find my open Jira tickets" → the atlassian tool is
      available and authenticates/answers (T-162 wiring; auth flow itself is
      pre-existing).

## 9. /profile reset to defaults

- [ ] `/profile` → select a profile → "reset to defaults" row → domain picker
      (roster / rulesets / this profile / everything).
- [ ] Reset "subagent roster" → confirm → notice names a
      `roster.bak-<timestamp>` path; after `/reload` the roster re-seeds
      bundled defaults; the .bak dir contains your old files.
- [ ] Esc/cancel at the confirm = nothing moved.

## 10. Ask boards

- [ ] Trigger a multi-question ask (any flow that uses jardopi-ask). The
      question pane is ANCHORED above the prompt (not a centered floating box);
      ↑↓ moves options, Tab moves questions, Space toggles, Return submits,
      Esc cancels.

## 11. /review

- [ ] `/review` with no args → anchored, searchable branch list (type to
      filter). Pick a branch → you get the REVIEW text only; the raw diff never
      dumps into your transcript.
- [ ] `/review <branch>` skips the picker.

## 12. /mysql import + keyDir

- [ ] `/mysql` → Import → give it your real Workbench `connections.xml` path.
      Summary lists your connections by name; confirm → they appear in the
      board. Re-import → all skipped as duplicates.
- [ ] Import a pasted AWS key-value block (name/url/username/password) → the
      `jdbc:mysql://host:3306/schema` URL parses; the password goes to the
      keychain (never visible in `~/.pi/agent/jardopi/` files — check).
- [ ] Set the SSH key directory row to your keys dir. A connection whose
      imported `sshKeyFile` path is stale but whose basename exists in the key
      dir connects anyway.
- [ ] "Lock now" on ONE unlocked prod connection locks only that one — another
      unlocked connection still queries.

## 13. /provider (openrouter)

- [ ] `/provider` renders as the anchored board (matches /model), not a
      floating pane.
- [ ] Old machines: pins survived the state move — check
      `~/.pi/agent/jardopi/openrouter/routing.json` exists and the loose
      `~/.pi/agent/openrouter.json` is gone.

## 14. Crash hardening (spot checks)

- [ ] Machine without typescript-language-server: trigger code-intel — pi warns
      and degrades, no crash.
- [ ] Kill a subagent's process from another terminal mid-run → host survives,
      agent settles failed.
- [ ] Corrupt one task file in `tasks/` (junk bytes) → `/tasks` still lists the
      rest + one "skipped 1 unreadable" line. Fix the file after.

---

Anything red: copy the transcript + which item, and file it back to the session.
