# Agents and work

How the agent does long work, and how you stay in control of it: its plan, questions it asks you,
commands it runs in the background, helpers it delegates to, goals, the message queue and forks of
a session. Parts that need an optional package say so.

## Long turns and the request budget

A turn keeps calling tools until the model is done, you stop it, a usage limit applies or the
budget ends it. The budget is per profile, in the Context settings: `maxModelRequestsPerTurn`
(default 100, `0` is unbounded) and `maxModelRequestsPerChild` (default 30, for a subagent's turn).
Every request is rebuilt from the stored conversation, so compaction still happens mid-turn when
the window fills.

A subagent turn can also be nudged to finish before its hard limit: the profile's
`softRequestsPerChild` (default `0`, never) adds a short wrap-up instruction after that many requests,
so the child can report what is done and what is left. Keep it below `maxModelRequestsPerChild`.

A turn that uses its budget closes cleanly and shows a **Paused at the request limit** card with a
**Continue** button (`transcript.limitTitle`, `transcript.continueLabel`); the button sends
`runtime.continueText` in the same session. A runtime that was killed mid-request is never resumed
automatically.

When you reopen a session whose last turn a crash cut off (it never saved an ending), the
transcript shows an **Interrupted by a crash** card with a **Continue the interrupted turn** button
and a **Dismiss** button (`failures.interruptedTitle`, `failures.interruptedLabel`,
`failures.interruptedDismissLabel`). Nothing resumes by itself: only the button sends a new turn,
worded by `failures.interruptedPrompt`. It says the previous turn was interrupted, lists the tool
calls with no recorded result as unknown (their effects may have happened; they are never retried or
replayed) and asks the model to check the current state and carry on. The card offers this only while
the cut-off turn is still the last thing in the session; dismissing it hides the offer for that turn.

## Loops and early stops

SyPi watches a turn for the ways it gets stuck, and tells the model rather than failing:

- A reply that repeats one block of text four or more times in a row is cut off and dropped, and the
  model is told to move on (`model.loopGuard`). The reasoning text gets the same check
  (`model.loopGuardReasoning`) on the providers that stream it: Messages thinking, chat-completions
  style reasoning, Responses reasoning text and summary (when the request asks for a summary), and
  Gemini thought parts (when the request asks for thoughts). Bedrock Converse is not covered: its
  reasoning deltas are not read. After three cuts in a turn the text is let through.
- The same tool call with the same arguments `model.toolLoopThreshold` times in a row (5) adds a note
  saying so (`model.toolLoopGuard`). The tools in `model.toolLoopExempt` (`wait`) are never counted.
- An empty reply, or a stream cut off mid-reply, is answered with a nudge to carry on, at most twice
  per turn (`model.autoRecover`). If the model is still silent after the second nudge, the turn ends
  with a message asking you how to proceed. A cut that keeps happening ends as a provider failure.

## What a turn looks like

An assistant turn draws as one bubble under one label: its text, thinking and tool calls in the order
they happened (`transcript.groupReplies`, on by default; off gives each its own bubble). Text the
model writes before a tool call is saved with the turn and stays where it was written, so the
order text, tool, text, tool, reply survives a reload or a reattach; each round's text is bounded
and redacted. A tool card shows its arguments in words and folds the raw JSON behind **Show
arguments**. When a package refuses a request (plan mode, stream rules, an advisor hold) the turn
ends with a **Request stopped** card, `Stopped by <package>: <reason>`, with Retry; the next message
goes on in the same session.

## The plan (todos)

The core `todo` tool keeps a phased list per session, saved with it and restored on resume. Ops: `init`
(phases of tasks), `start` (one task active; exactly one always is, and the next pending one starts
when it finishes), `done`, `drop`, `rm` (delete), `append` and `view`. Tasks are named by their exact
text; a task or phase can be finished out of order. Results are one line of counts, `view` adds the
list. It shows as a pinned panel (sidebar, or above the composer) with the current phase open and the
others as a heading with `done/total`, finished items struck through, and as a card in the transcript
when it changes (`todos.*`). Alt+T collapses the list and Alt+Shift+T the current phase.
`todos.collapseOtherPhases` (on by default) keeps only the current phase open.
`todos.clearAfterSeconds` (0, never) hides a finished item from the panel that long after this client
first saw it done; the agent's own list is not changed.

Open todos are watched: when the model stops with tasks still pending or active, it gets a reminder
naming them (`todos.reminders`, at most `todos.remindersMax` per turn, 3 by default). Each reminder
also counts against the profile's `maxContinuationsPerTurn`, so `0` there turns reminders off too.
`todos.usage` (`low`, `balanced`, `high`) changes one sentence of the todo tool's guidance: `low`
keeps the list for long work, `high` has the model plan with it and update it after every step.

`/board` (or the Board button on the list) shows the plan as kanban columns: To do, In progress,
Done and Skipped. A card shows the task, how many tasks of its phase are done and how long it has been
running (to the minute, as this client saw it). Arrows or h/j/k/l move, `c` folds the done column,
`n` types a note for the focused card and `s` asks the agent to skip it. A note or a skip is sent to
the agent as an ordinary prompt, queued behind a running turn; the board never edits the agent's list.
Below `todoBoard.minColumns` columns the board is one stacked list. Settings (`todoBoard.*`): `enabled`,
`showDropped`, `collapseDone`, `showElapsed`, `density` (`compact` or `comfortable`), `minColumns`,
`clearDoneSeconds` (0 keeps done cards; otherwise a card leaves the board that long after it was seen
done), and the column and button words.

## Questions from the agent

The core `ask` tool lets the model stop and ask you something it cannot decide: a single choice, a
multiple choice, or free text. The question appears as a card above the composer.

- Arrow keys move, Enter submits, Space ticks an option of a multiple choice, Tab types your own
  answer, Esc skips. Several questions queue; the card shows how many wait.
- The model may recommend an option and set a timeout. With `ask.timeoutSeconds` above 0 a
  question that sets none answers itself with the recommendation after that long (`0`, the default,
  waits for you). A countdown shows while it runs (`ask.showCountdown`); your first key on the
  question stops it. `ask.maxTimeoutSeconds` (default 3600) lowers any longer limit, and `0` turns
  time limits off. Time the machine spent asleep counts.
- With no window attached, a question that never times out is skipped after
  `ask.unattendedMinutes` (default 10; `0` waits until a window returns), so an unattended run does
  not hang.
- In the answer field, `@` completes workspace files like the composer's popover.
- `ask.enabled` off stops offering the tool: the agent decides alone. `ask.maxRows`,
  `ask.showDescriptions`, `ask.showKeys` and the `ask.*` texts (labels, markers, hints) reword and
  resize the card.

## Background commands and the Jobs tray

The model can start a long command with `background: true` on the `command` tool. It passes
through the same grant and approval as a foreground command and answers at once with a job id. The
core `wait` tool waits for one, several or all jobs (`until: any` or `all`, up to ten minutes; jobs
keep running when the wait times out) and returns each job's status, exit code and the end of its
output. A job that ended earlier is reported once, by the next wait.

**Without a wait.** With `jobs.autoDeliver` on (the default) the agent does not have to wait: when a
job ends (not when it is cancelled) a message with its label, exit code and the end of its output is
left in the session's mailbox. A running turn reads it with its next request; an idle session gets
one read-only turn to read it, as for a message from another agent, so it can report but not act
until you reply. A job a `wait` already reported is not announced again. The message is labelled as
the job's, never as yours, and the mailbox's own limits apply (a full mailbox or too many messages a
minute drops it).

**Watching output.** The agent can write a pattern to `@jobs/<id>/watch` (the `exec` approval
applies): from then on, lines of the job's output that match it are sent the same way, collected
into one message at most every `jobs.watchIntervalSeconds` (10), up to `jobs.watchMaxLines` (20) lines
in all per job; after that the job stays silent. A pattern is 1 to 120 characters, is case-sensitive,
is tried on the first 400 characters of a line, and may not use look-arounds, back-references or a
repeated group that holds a repeat or an `|` (they could stall the runtime); `(error|fail): \d+` is
fine, `(a+)+` is refused. Writing again replaces the pattern. It needs `jobs.autoDeliver` on.

**Slow foreground commands.** With `jobs.autoBackgroundSeconds` above 0 (20 by default), a foreground
command still running after that long moves to the background: the agent gets the job id as if it had asked
for `background: true`, and the process keeps running as that job (under the job time limit instead
of the command one, output from the start kept). A command that ends first answers as usual. It does
not apply to commands you run yourself, and the value must be below the command time limit
(`runtime.commandTimeoutSeconds`) to have any effect.

Jobs belong to a session. At most 8 run and 32 finished ones are kept; they stop when the session
stops or a grant is revoked, and their output leaves the runtime redacted.

The client lists them in the **Jobs** tray (state glyph, command, running time, exit chip, the
newest output lines and Cancel). `/jobs` (`jobs.open`) opens one in a viewer above the composer,
`/canceljob` cancels it, the `jobs` status segment counts what still runs, and
`notifications.onJobFinished` notifies when one ends. Everything drawn is a `jobs.*` setting.

## Subagents and fallback chains

The optional [subagents package](../plugins/subagents/README.md) delegates work to child agents
with their own roles (a role is a model, instructions, tools and limits you bind in the profile).
`/delegate <role> <task>` runs one; the model's `delegate-tool` takes a single task or up to 16 in
`tasks`. Each use needs consent.

- **Parallel.** Children run through a pool of at most `subagents.parallel` at once (default 4,
  1 to 16); the rest queue. Stop cancels all of them and starts no more.
- **Isolation.** `isolate: true` gives a child its own git worktree and branch, file tools only.
  The result carries its diff; the model then calls `delegate-apply` with `apply` (merge into the
  workspace, uncommitted, refused on a conflict) or `discard`, each approved by you. A worktree
  nobody settled is removed when the turn ends, unless `subagents.worktreeOnExit` is `keep-all`:
  it is then kept, and the next start offers it as a leftover only if it holds changes. `subagents.isolation` off refuses
  isolated tasks; `subagents.worktreeBase` (an absolute folder) and `subagents.branchPrefix`
  (default `sypi/child-`) say where the copies and their branches go. `subagents.autoApply`
  (off) merges a completed child's changes into your files without the apply request; a change
  that does not fit stays in its worktree. Both are set only in your own settings.
- **Longest run.** `subagents.maxRuntimeSeconds` (0, none) stops a child that runs longer, as
  Stop would for that child alone.
- **Leftovers.** If the runtime itself was killed while an isolated child had unsettled changes,
  a card at the next start lists each leftover (`branch · N files` and every changed file) with
  **Apply**, which works once all of its files were shown, and **Discard** (`leftovers.*`;
  `leftovers.enabled` hides it). `/apply-leftovers` lists them all and asks before it applies them;
  `/discard-leftovers` drops them all. Worktrees with nothing in them are removed
  silently, unless `keep-all` is set. Only copies SyPi made for this repository, on a branch with
  the `subagents.branchPrefix`, whose run is gone, are looked at; a copy another running SyPi owns,
  and anything else in `subagents.worktreeBase`, is left alone. The folder is checked once, when
  the first policy arrives at start; changing it later only moves where new children go.
- **Fallback chains.** `subagents.fallbacks` maps a role id to up to eight `{ credential, model }`
  alternatives. When the role's own model is unavailable, or fails with a provider error or rate
  limit, the next one is used; a stopped run never falls back. The profile's own chain in the
  package settings is overridden by this setting while it is set.

- **Choosing models.** `subagents.allowedModels` lists `{ credential, model, efforts }` an agent may pick when it
  delegates; `subagents.maxEffort` (default `high`) caps the effort. Empty (the default) means agents never choose.
  A role never gains a tool or file grant this way.
- **Background and structured answers.** `subagents.maxBackground` (default 3, 0 off) bounds agents started with
  `background`; each result arrives as a session message and a result that lands after the last answer starts a short
  turn to read it. A background agent still ends with the turn that started it (see Detached agents below). `subagents.structured` (default on)
  lets an agent be asked for a JSON answer that is checked, with one retry.
- **Detached agents.** `detached: true` on `delegate-tool` starts agents that keep running after the turn that
  started them ends; the turn does not wait for them, and each result arrives as a session message that wakes an
  idle session to read it. `subagents.maxDetached` (default 0, off; 0 to 16) bounds how many run at once across the
  whole session, and the agents last only as long as the session's runtime: they are never kept across a restart.
  Stop during a turn ends them too, and so does stopping one from the agents list; a turn that finishes on its own
  leaves them running. Not combined with `isolate`, `outputSchema` or `background`. A detached agent's approvals
  go to the window that started it.
- **Messaging.** `agent-message` sends a follow-up to one agent of this session, from any later turn: a working
  agent reads it as its next input, and a finished or stopped one is revived with it. `agent-collect` reports named
  agents and their results (`wait` waits for each to finish). Both need the usual tool consent. What an agent
  sends back is context, never approval.
- **Between siblings.** A child can write to another child of the same session at `@agents/<id>` when the profile's `addresses` setting allows model writes; read-only refuses it, another session's agent is unreachable, and the same per-pair message limit applies. `agent-message` stays parent-to-own-child; there is no other channel.
- **Revive.** `agent-revive`, `agent-message` to a finished agent, or **Revive** on a stopped or failed agent in the
  agents list (`subagents.revive`, default on, `subagents.reviveLabel`) starts the agent again from its saved
  transcript. It is a new run (a new id) of the same agent, on the role, model, tools and file grants it first had;
  nothing is widened. It runs detached and counts against `subagents.maxDetached` (at least one is always
  allowed, so a person can revive with detached agents off). Nothing revives an agent by itself, not after a crash
  or a restart: revive works only while the runtime that ran the agent is still up, and an isolated agent (its own
  worktree) cannot be revived.
- **Director mode.** `subagents.directorMode` (off) adds a paragraph to the delegate tool's description that tells
  the model to coordinate: assign work with `detached` delegation, steer with `agent-message`, gather with
  `agent-collect`, and do the small work itself. It changes the model's instructions only; every limit above still applies.
- **Skip approval.** `subagents.autoApprove` (off) answers the tool approval for `delegate-tool`, `agent-message`,
  `agent-revive` and `agent-collect` without asking; each helper is model-billed. `delegate-apply` and any tool that
  asks on every call always ask, and an agent's own file, command and MCP approvals still surface. It is read on every
  request, so turning it off asks again at once; an "allow for the session" answer already given lasts until the
  session ends.
- **Role files.** Markdown files with a `---` header in `.sypi/agents`, the `agents` folder of the SyPi home and
  `subagents.rolesDirs` add roles that narrow a profile role's tools; they never widen it. Other
  tools' names are understood (`Bash`, `Grep`, `LS`, `MultiEdit`); an unknown or limited name such
  as `Bash(git:*)` grants nothing and is named in the role's label.
- **Isolated commands and copy method.** `subagents.isolatedCommands` (`deny` by default) set to `ask` lets an isolated
  agent ask to run commands in its own copy; each one asks you and no remembered approval covers it. Its approval
  offers only Allow once and Deny, with a short note saying that an isolated agent's commands always ask.
  `subagents.isolationBackend` `copy-on-write` makes copies with the `ovnfs` tool when it is installed (SyPi never
  installs it; it is recommended when found on the PATH). `ovnfs.path` names the executable to use; empty looks for
  `ovnfs` on the PATH, and a path that is not an executable file makes copy-on-write unavailable with an error naming
  it, never falling back to another binary. `subagents.delegation` (`low`, `balanced`, `high`) changes one
  sentence of the delegate tool's description to make the model delegate less or more.

The tray (`subagents.*`, hidden by `subagents.enabled` off) lists agents with model, intent and
running time. Alt+A opens an agent's live view, Alt+X stops it.

The agents list (`agents.open`, or **All agents** in the tray) is a small hub:

- **Tree.** A helper an agent started is listed indented under it (`subagents.hubTree`).
- **Filter.** The box matches name, state and model; matches keep the agents above them so a helper
  still shows its tree (`subagents.hubFilter`).
- **Unread.** A chip counts the messages waiting in `@agents/inbox`; the count clears when the list
  closes (`subagents.hubInbox`).
- **Steering.** A running agent's view has a **Steer** box (`subagents.hubSteering`). What you type is
  sent to the main agent as a request to pass it on by writing to that agent's `@agents/<id>` address,
  so it works only while the model may write to agent addresses. With `subagents.directSteer` (off by
  default) the box is labelled **Steer (to this agent)** and sends your words straight to that agent as a
  message from you, which it reads at its next step; it never interrupts a request in progress, and a
  finished agent refuses it and points to Revive. The runtime allows a few such messages a minute per agent.
- **Revive.** A stopped or failed agent shows a **Revive** button (`subagents.revive`, label `subagents.reviveLabel`); the
  runtime restarts it from its saved transcript, or says why not (revive off, still working, too many detached).

Wording of each part is under Settings, Agents, Hub.

## Goal

The optional [goal package](../plugins/goal/README.md) keeps one durable goal per session and
keeps the agent working on it, turn after turn, until the agent proves it done. `/goal <text>
[--budget 200k]` sets it; `/goal pause`, `resume`, `complete`, `drop`, `budget <tokens>` and
`status` manage it. The goal card shows status, token budget left, time and the latest note;
Alt+Shift+G pauses or resumes and Alt+Shift+D completes. Pressing Stop pauses the goal.
`goal.statusSegment` (off) adds a `goal` status line segment, placed by listing `goal` in a status
line group and worded by `goal.segmentFormat`.
Completion is the agent's `goal-complete` call with its evidence, or yours. Without the package
the commands are absent.

## Memory

The optional [memory package](../plugins/memory/README.md) stores profile-local records the agent
can write, read, search (exact substring), rank, pin and delete; **Memory** (`memory.open`) lists
them. `memory.recall` ranks by word match (BM25) scaled by recency and pins, all locally with no
embeddings. `memory.reflect` asks a `reflect` child role to consolidate memories into a proposal
that is saved only when you approve it in the memory list, once all of it was shown, or run
`/memory-reflect-apply` with the id the proposal names (`/memory-reflect-discard` drops it). With
`autoRecall` on (off by default) the best matches for your message join the request within a token
budget, and the memory panel says what was added. It is not a hosted service.

## The queue

A message sent while the agent is working waits in the queue shown above the composer
(`queue.*`). Esc stops the running task; Shift+Esc stops it and continues with the queue. A paused
queue resumes with `/continue-queue`. Quit SyPi with messages still queued and they
wait until a window is opened again; a running turn goes on. Messages sent by a script
(`--print`, `--mode ndjson`) do not wait.

One message is answered at a time, across all windows. While yours waits for a run that this window
does not show, in another folder or in a private session, the queue is headed "waiting for another
window or folder" (`queue.elsewhereTitle`).

## Forking a session

`/fork` copies the conversation up to the last finished reply into a new session (same profile and
model) and switches to it; `/fork pick` or `/fork-from` lets you choose the message. The copy holds
the conversation text and attachments, not tool receipts, so a fork does not show the original's
tool cards. The original is untouched.

Forking from an earlier message leaves the later part of the conversation behind. `fork.summarize`
decides what happens to it: `ask` (the default) opens a question offering to summarize it (also `/fork-summary`), `always`
summarizes it at once, `never` does nothing. The summary is written by the handoff summary model
(`handoff.modelRole`, which sees only that part of the conversation) and is sent to the new session
as its next message, so the branch can use what was learned. A fork from the last reply leaves
nothing behind and never summarizes.

The library lists a fork under the session it came from (`fork.*` settings), and `/tree` draws the
whole family of the current session and opens the one you pick. A session that cannot continue
offers **Fork from last good message** beside **Start new session**.

## Core file tools

- `read` of a directory (or `.`) lists two levels, most recent first, with sizes, up to
  `tools.listMaxEntries`.
- `read` of a png, jpg or webp inside the workspace returns `{operation: "read-image", mimeType,
  bytes, data}` and the image reaches the model as an image part (Responses, Messages and Bedrock).
  A profile whose `context.imageInput` is `withhold` refuses the read; Chat Completions and
  Gemini cannot carry an image in a tool result, so the model is told it was not sent. Files over
  `read.imageMaxBytes`, or whose bytes do not match the extension, are refused. Plugins that
  produce screenshots write them into the workspace and let the agent `read` them.
- `read` of a `.pdf` returns `{operation: "read-pdf", pages, shown, text, meta}`: the text of the
  first 10 pages, or the pages named by a suffix (`a.pdf:3`, `a.pdf:2-4,7`, `a.pdf:-2`; at most 50).
  Per `pdf.pageImages` it also renders pages to PNG through `pdftoppm` (poppler) and attaches
  them as image parts like an image read; the image limit `read.imageMaxBytes` is shared with the
  text, and a missing `pdftoppm`, an over-size page or a withholding profile is reported in the
  result (`imageNote`), never silently. Encrypted or damaged files are refused.
- `workspace_search` takes `regex`, `caseInsensitive`, `contextBefore`, `contextAfter`,
  `gitignore` and `offset` (pagination: the result's `nextOffset`). A regular expression is
  refused when `search.regex` is off or the pattern does not compile; matching stops after 2 s.
- `glob` lists workspace paths by pattern (`*`, `?`, `**`, `[a-z]`, `{a,b}`), skips dot names unless
  `hidden`, never follows symlinks, and stops at `tools.globMaxResults` or `tools.globTimeoutSeconds`.
  It needs a read grant covering the workspace root and asks one approval per call. It does not
  pass through plugin request hooks.
- `command` takes `timeoutSeconds` for foreground commands, lowered to `command.timeoutMax`.
  It is not part of the approval digest.
- Consecutive read-only calls of one turn start together (`runtime.parallelReads`); results return
  in call order, and writes, commands and approval prompts stay one at a time.
