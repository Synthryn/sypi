# Meta addresses

An address names something SyPi itself keeps, the way a path names a file: `@kind/path`, optionally
followed by `?selector=value` and `:` line selectors. Addresses are for the agent: its `read`,
`search`, `write` and `edit` tools take one as their path, and a command may name one (see
[Tools and the shell](#tools-and-the-shell)). In the message box `@` is for workspace files only; a file
or folder called like a kind attaches as a file. A bare `@kind` lists that kind, and `@help` lists every kind; `@help/addresses` is the full reference and `@help/<tool>` and
`@help/<tool>/<topic>` explain a tool's parameters.

When the agent mentions a core address in a reply, or reads one in a tool card, it is a link: press
it (or Tab to it and press Enter) to read what it names in a sheet; Esc returns to the link. The
runtime reads it for you with the profile's scoping and the same masks as the agent's own read, and
never writes. An address that names no known kind stays plain text. Settings: `addresses.links`
(off keeps every address text) and `addresses.linkStyle`.

```
@agents/peers                      other sessions open in this runtime and the other windows attached to it
@agents/<id>                       one of this session's subagents: status, live progress and result
@agents/<id>/model                 write a model name to move an unfinished subagent (its next attempt)
@agents/<id>/stop                  write anything to stop a subagent and what it started
@session/<id>?turns=-3&budget=4000 the last three turns of a session, within 4000 bytes
@session?query=deploy&since=7d&tool=shell&toolArg=rm&project=app search the profile's past sessions (messages and tool calls); `offset`/`limit` page the hits, `stats=1` counts calls by tool, and sessions, messages and calls by day, model and project instead. `since`/`until` take an ISO date or a time ago (`90m`, `7d`, `2w`) and filter on when a session started; `project` matches the session's working directory. It reads the newest `addresses.sessionSearchSessions` sessions (default 400, 1-2000), `addresses.sessionSearchRecords` records each (default 4000, 100-20000), and says when that cut the scan. Sessions started while `session.private` was on, and other profiles' sessions, are never searched; matches are masked and fit `budget`, which defaults to `addresses.sessionSearchBudget` (16384 bytes, 256-65536; a call may ask for any value in that range).
@history/<id>                      the stored transcript of a finished subagent or an imported session
@history/current[/full]            this session's own transcript; /full is the text as written, without compaction notes
@attachments/<n>[?q=<question>]     a file or image attached to this session's prompts
@out/<path>:10-40                  lines 10 to 40 of a scratch file or saved tool result; `@out` and `@out/<dir>` list
@jobs/<id>                         a background command: status and the end of its output
@plugins/<name>                    an installed package: commands, tools, hooks, capabilities
@settings/<key>                    a setting's value, type, meaning and where it comes from
@docs/<page>                       a bundled documentation page
```

Names with spaces are quoted, `@"out/my notes.md":3-9`. A reserved kind name always wins over a
file; a file called like one is `@./agents`. An unknown kind answers with the list of kinds.
Trailing punctuation in prose (`see @docs/composer.`) is not part of the address.

## Line selectors and file queries

Every address of a `lines` kind, and every plain file path given to `read` (or `@./name`), takes
the same selectors after the path: `:N` one line, `:N-M` a range, `:N+K` K lines from N, `:N-` to the
end, `:-N` the last N lines (the whole text when it is shorter), and comma lists of those
(`:1-12,40,-15`; overlapping parts merge, a gap shows as `[… n lines skipped]`). `:raw` gives the
lines verbatim, with no line numbers, anchors or skip notes, and goes before or after the lines
(`:raw:5-9`, `:5-9:raw`). A bad selector is refused with the part that is wrong.

On a plain file path, `read` also understands, using the same grant and consent as any read:

- `data.json?q=.items[] | select(.id > 3 and .tag == "odd") | .id` runs a jq-style filter over JSON
  or JSON Lines: paths (`.a.b`, `."odd key"`, `.[0]`, `.[-1]`, `.[2:5]`, `.[]`, `?`), pipes and
  commas, `select(...)`, `map(...)`, comparisons with `and`, `or` and `not`, `//` for a default,
  `+ - * / %`, array and object construction (`[.a, .b]`, `{id, name: .title}`), and `length`, `keys`,
  `has(k)`, `type`, `first`, `last`, `add`, `sort`, `unique`, `reverse`, `tostring`, `empty`. A
  missing key is `null`, as in jq; a query that gives nothing is refused. Several results, or an
  array result, page with `&offset=` and `&limit=`. Variables, assignment and user functions are
  not supported, and a query that does too much work is stopped.

SQLite databases and archives are not read by `read` on a plain path. While the optional
`reader-formats` package is enabled they are served by its kind, `@reader-formats/<workspace path>`,
with the package's own consent and the same workspace limits as its tools:

- A SQLite file: `@reader-formats/app.db` lists tables, views and columns;
  `@reader-formats/app.db/users?limit=20&offset=40&where=age>30&order=name` pages one table;
  `@reader-formats/app.db?q=SELECT ...` runs one read-only statement (a statement that writes is
  refused, and a query still running after 8 seconds is abandoned).
- A zip (zip64 too), tar or tar.gz, found by content (so `.jar`, `.docx`, `.xlsx` and `.epub`
  work): `@reader-formats/a.zip` lists entries, `@reader-formats/a.zip/docs/` lists a folder, and
  `@reader-formats/a.zip/docs/readme.md` reads one text entry without extracting it. A reply is cut at about 16 KB to fit the plugin
  host's limits; the cut names the `?offset=` that continues (an entry index for a listing, a byte
  for an entry).

The `:lines` and `:raw` selectors apply to what the kind returns.

## Kinds

| Kind          | Reads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents`      | `peers` (other open sessions and windows of this profile, readable and writable), `inbox` (messages left for this run) and, while the `subagents` package is enabled, the session's subagents (a running one shows its latest intent, current tool, elapsed time and tokens so far; `<id>/<json path>` reads into a JSON result), `parent` and `all`                                                                                                                                                                                                    |
| `session`     | A session's saved messages; selectors `turns` (`-3` the last three, `3` the first three), `budget` (bytes) and `detail=brief`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `history`     | Stored transcripts of finished subagents and of imported sessions, with the `session` selectors; read from storage, never re-run. An imported session is readable by the profile it was imported for (`sypi import-history --profile <id>`)                                                                                                                                                                                                                                                                                                             |
| `attachments` | The files and images attached to this session's prompts, as sent: a file's text (at most 64 KiB, `:from-to` lines), an image described rather than dumped (selector `?q=<question>` on an image tells the model to answer from the image it already received; there is no separate vision call)                                                                                                                                                                                                                                                         |
| `out`         | The session's scratch folder (nested files, listed as links) and saved results of this run's tool calls (`<n>.log`, paged like any file). A command's output longer than `tools.outputInlineBytes` (50 KiB) or `tools.outputInlineLines` (3000) reaches the model as its start and end with a marker naming `@out/<call id>`; that address pages the whole output (up to `tools.outputMaxBytes`, 16 MiB per stream, start and end beyond it, stdout then stderr, redacted, kept as long as other originals) by `:N-M` without running the command again |
| `jobs`        | This session's background commands; the end of the output, or a line range of all of it; `<id>/streams/stdout` and `<id>/streams/stderr` keep the two apart                                                                                                                                                                                                                                                                                                                                                                                             |
| `plugins`     | Installed packages and what they contribute                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `settings`    | Effective settings of the admitted profile and every setting of SyPi's own (type, allowed values, meaning, current value, source); a change is proposed to the user, never applied by the model                                                                                                                                                                                                                                                                                                                                                         |
| `docs`        | The documentation pages SyPi ships                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `skills`      | Skills selected for the run, and `@skills/<id>/<file>` for the files in a skill's folder (read under the skill's own grant; searchable)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `rules`       | `all` (the composed rule text) and `sources`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `git`         | `log`, `branches`, `tag/<name>`, `commit/<sha>`, `diff` (`diff/staged`, `diff/unstaged`, `diff/<rev>`), and any revision (`@git/HEAD`); completion offers branches, tags and recent commits; needs a read grant covering the whole workspace                                                                                                                                                                                                                                                                                                            |
| `reply`       | Write-only: a progress reply to the user that does not end the turn                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `mcp`         | Connected MCP servers, their resources, and a resource's contents, each read behind the server's consent                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `help`        | The kinds and the grammar                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Packages add their own kinds, `@<package>/...`; they appear only while the package is enabled.
Memory, GitHub, GitLab and SSH hosts come from their packages (`@memory/...`, `@github/...`,
`@gitlab/...`, `@ssh-hosts/...`). Results of earlier runs are not listed under `@out`: only the
current run's tool calls are.

## The router

Every kind registers one `AddressKindSpec` on the runtime's single address router, and every model
tool asks the router instead of knowing a kind by name. A spec declares:

| Field       | Meaning                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `kind`      | The name after `@`: lowercase letters, digits and `-`. Core kinds use the names the protocol reserves                               |
| `summary`   | One line (at most 100 characters) shown in the model's instructions and `@help`                                                     |
| `backing`   | `file` (real local files, so `locate` is required), `generated` (built on demand), `remote` (another party), `live` (runtime state) |
| `selector`  | `lines` (line selectors and `:raw` only), `none` (no selector), `opaque` (the kind's own `?query` and range)                        |
| `list`      | The entries under the kind: a bare `@kind`, and completion after `@kind/` (`complete` may narrow it)                                |
| `read`      | The text an address names                                                                                                           |
| `available` | Optional: false hides the kind from this run's instructions (for example `@git` without a workspace-wide read grant)                |
| `locate`    | Optional, file-backed only: the real local file an address names (or would create)                                                  |
| `write`     | Optional write policy, below                                                                                                        |

A write policy is `{ performer, scope, tier, maxBytes, handler?, validate? }`:

- `performer`: `handler` (the kind's own function does it) or `located-file` (the address is a real
  file; the router writes it in the session sandbox, or the normal file tools write it for
  workspace scope);
- `scope`: `workspace` (workspace files; located-file only), `sandbox` (the session's artifacts),
  `coordination` (messages and stops for the agent's own agents and jobs), `reply` (an answer to
  the user) or `settings` (a setting change the user approves);
- `tier`: `write` or `exec`, the risk a command is judged at when it involves this address;
- `maxBytes`: the most one write carries; `validate` refuses a target that breaks the kind's rules.

`register` validates the spec and throws on a contradiction: a file-backed kind without `locate`,
`locate` on a kind that is not file-backed, a write on a remote kind, a handler write without its
handler, a located-file write on a kind that is not file-backed, a workspace write by handler, or
a coordination or reply write on a kind that is not live. Registration also refuses a name the
protocol does not reserve and a name already taken. The selector grammar is enforced before a
kind's reader runs, so a kind that takes `lines` never sees a `?query`.

```ts
router.register({
  kind: "out",
  summary: "saved tool outputs of this run and the artifacts the session wrote",
  backing: "file",
  selector: "lines",
  list: async (run) => [...],
  read: async (run, address) => "...",
  locate: (run, address) => path | undefined,
  write: { performer: "located-file", scope: "sandbox", tier: "write", maxBytes: 262_144,
           validate: (run, address, mode) => { /* throw AddressError */ } },
});
```

## Tools and the shell

- `read` returns the text. A whole read of an address the model may edit (an artifact, with writes
  allowed) returns the text with a revision, like a workspace file.
- `write` follows the write policy; it is refused unless the admitted run allows model writes
  (`@reply` excepted).
- `edit` edits an existing located-file address (`@out/<path>`) with the same revision check and
  edit formats as a workspace file. A stale revision answers with the current one.
- `search` takes one address, a container (`@out`) or a glob (`@out/*.md`); a container or glob
  searches every entry and reports matches as addresses. A located file is searched as the file.
- `command`: an argument or script word naming a file-backed address (`cat @out/notes.md`) becomes
  its real path; `echo hi > @out/dir/x.txt` (or `>>`) makes the redirect target a scratch file (its folders are created), which
  needs the model-writes setting and the kind's write policy and is refused otherwise. A redirected
  artifact that grows past its limit is removed. A bare token names the real file at the `read`
  tier (the approval note says "the command receives the real file"); a command is not sandboxed,
  so it can change that file, and an artifact it grows past its limit is removed too. The command then goes through the shell's
  normal review and approval; the addresses it involved, with their tier, are added to its stated
  reason. Words that name no file-backed kind (`user@host`, `@types/node`) are left alone.

## Model instructions

A run whose tools offer files tells the model its usable kinds: one line per kind (`@kind summary`,
marked `(writable)` when writes are allowed and the kind has a write policy), and a pointer to
`@help`, which carries the full grammar. Kinds that are unavailable to the run (`@git` without a
workspace-wide read grant, `@skills` with no skill selected) are left out. The instruction preview
shows the same text.

## Model writes

Addresses are read-only for the model. Setting `addresses.modelWrites` (Settings > Agents > Meta
addresses, "Model writes") set to `allowed` lets the model, through the `write` tool (and `edit`
for artifacts, and `>` redirects in a command), do exactly these things to its own things:

- `@agents/<id>`, `@agents/parent` (from a subagent) and `@agents/all` (the top-level agent only):
  leave a message for a subagent, its parent, or every live subagent. A message is delivered, not
  just stored: a running recipient reads it at its next step, labelled as from the sender and never
  as the user's instruction; a queued subagent receives it when it starts; a finished one refuses
  it. The write answers with a receipt (delivered, queued until start, not running). Siblings
  reach each other by run id; a nested subagent is `@agents/<id>/<childId>` (or `<id>.<childId>`).
  `?progress` on `@agents/parent` is a quiet progress note. A message to a top-level parent
  arrives even after its turn ended (it reads its session's box), and the write is refused when
  nothing would ever read it; if that parent session is idle and is the window's open one, the
  message wakes it with a read-only, rate-limited turn. Each message reaches the model with its
  body quoted line by line, so no text can pose as another sender. A sender (a session, or a
  subagent) may leave at most 6 messages per recipient and 24 in all per minute, across turns;
- `@agents/peers/<sessionId>`: leave a message for another session of the same profile (never
  another profile's): its running turn reads it at its next step; an idle session that is the
  window's open one is woken with a read-only turn; any other idle session reads it when its next
  turn starts, and the receipt says so;
- `@agents/<id>/stop`: stop a subagent and everything it started (the person's approval for the
  `exec` tier applies). `@agents/<id>/<path>` reads one key or index of a subagent's JSON result,
  and `@agents/inbox` lists the messages left for this run with their senders;
- `@agents/<id>/model` and `@agents/<id>/effort`: move one of its own queued or running subagents
  to another model its profile allows (its own, its model roles', the role's fallbacks), or to another
  effort that model is configured with. The change applies to the subagent's next attempt; an
  attempt already under way is not interrupted. Paths to subagents, the parent, siblings, `all`,
  `stop` and retargeting exist only while the `subagents` package is enabled; otherwise `@agents`
  lists only `peers` and `inbox` and says so;
- `@out/<path>`: create, replace or edit a file of its own session's scratch folder, with nested
  folders (`@out/notes/day1/log.md`; created on write, letters, digits, `.` `_` `-` per name, up to
  16 MiB per file, 256 MiB and 4096 files per session, 8 folders deep). A symbolic link inside the
  folder is never followed, so no path leaves it; the folder belongs to the session, and no other
  session can read it;
- `@jobs/<id>`: write `stop` to stop one of its own background jobs, or write text to
  `@jobs/<id>/stdin` to send input to one of its own running service jobs, or write anything to
  `@jobs/<id>/eof` to close an interactive job's stdin, or write a pattern to `@jobs/<id>/watch` (see
  [agent work](agent-work.md#background-commands-and-the-jobs-tray)), or write `session` or `detached` to
  `@jobs/<id>/mode` (`detached` keeps a running job going when its run stops; the session ending
  still stops it; `persist` is refused because no job survives a SyPi restart). The person's
  approval for the `exec` tier applies and shows the exact text; a job that takes no input says so.

- `@<package>/...`: only a package that declares an `address-write` tool (see the plugin SDK page):
  the write goes to that tool through the package's own consent, up to 16 KiB, and the package may
  still refuse. `@ssh-hosts/<host>/<path>` and `@merge-conflicts/<n>` are the bundled ones.

Other profiles' sessions and finished subagents, and package kinds without an `address-write` tool,
are never writable through an address, whatever the setting says. The runtime takes the setting when a run is admitted, so changing it
affects runs that start later; models and packages cannot change it. The `write` tool is offered
only when the profile has a write grant, which `@out` writes also need.

### Mid-task replies, `@reply`

`@reply` is the one write the model-writes setting does not gate, because it is a reply and not a
mutation. The model writes Markdown (up to 64 KiB) with the `write` tool, and the person sees it
in the transcript as a message part labelled "Update" while the turn goes on. It is refused for a
subagent (a subagent returns its result to its parent) and for an unattended run (no one is reading;
the refusal tells the model to put the text in its final answer, which is the recorded result), and
it is rate limited: `addresses.replyPerMinute` (Settings > Agents > Meta addresses, default 6; 0
turns replies off). A refused reply is an ordinary failed tool card.

### Changing a setting, `@settings/<key>`

`@settings` lists every setting SyPi has, and `@settings/<key>` describes one: its current value,
where that comes from, its type and allowed values, what it does, and whether the model may propose a
change. The list is built from SyPi's own settings registry, then the settings installed packages
declare (`plugins.<package>.<field>`). SyPi sends the runtime the whole list once, then only the
values that changed; if the runtime does not hold the list (a new workspace, a restart), SyPi sends
it whole again. A setting added later appears without anything else changing. A setting the model
may not change shows no value. A package's settings are hidden and refused to the model unless the
package's manifest marks the field `sensitive: false`, which lets the model read its value; no
change to a package setting is offered to the model yet. The description of one setting carries its
built-in default and the layer its value comes from (the default, the user's settings file, the
project's or profile's settings, or a change made in this window).

`@settings/<namespace>` lists a whole namespace (`.` and `/` both separate parts: `@settings/ui` and
`@settings/ui/density`). The model proposes one change at a time by writing the new value (one line)
to `@settings/<key>`, which changes it until SyPi restarts (for the client's window, not one
session), or to `@settings/<key>/save`, which asks to keep it in the user's settings; each card
offers only that choice, besides declining.
This has its own switch, `addresses.settingsWrites` (Settings > Agents > Meta addresses, "Settings
changes"): `ask` (the default) lets proposals through even with model writes off, `off` lets the
model read settings but not propose changes. Nothing happens until the person approves that exact
change in an approval card showing the setting, its value today, where that value comes from, the
proposed value, the values it accepts and what it does. The choices are decline, until SyPi restarts,
or save to the user's settings; a setting that only takes effect after a restart (or that only the
user's settings file may set) offers just the choices that can hold, and the card says when the change
applies after a restart. The card is always shown; the model cannot approve its own change. If nobody answers before the card
times out (`addresses.settingApprovalSeconds`), nothing changes and the model is told not to propose
it again unless the user asks. A value the project's or profile's settings pin (they override the
user's file) cannot be saved: the model is told why and the person is not asked; a session-only
change is still offered.

Structured settings (lists and tables) are proposed as one line of JSON. Settings are refused
without asking for credentials and secrets, for approval, grant, redaction, model-writes and
settings-changes settings, for anything about unattended runs, for settings that name a program, a
path (a folder, a root or a file) or a network destination, for the settings that bound this very
approval (its timeout, press guard and value length) and for every setting the registry marks
sensitive; plugin and profile
values are the user's to edit in Settings and Profiles. Unknown keys, values a setting does not accept
and values longer than `addresses.settingMaxValueChars` (default 512) are refused with the reason
before the user is asked. The card waits `addresses.settingApprovalSeconds` (default 600) before it
counts as a refusal, and ignores presses for `ask.settingGuardMillis` (default 1000) after it appears.
With no interactive client attached (a subagent, an unattended run, a headless client) a proposal is
refused outright.

The client lists every setting to the runtime with the policy it sends. A value too long to send is
left out and read as "(too long to show)", a long description is cut off, and a malformed entry is
dropped by the runtime; none of these costs the rest of the policy.

### MCP resources, `@mcp/<server>/<resource>`

`@mcp/<percent-encoded uri>` without a server reads the resource when exactly one connected server
advertises it; if several do, the refusal lists `@mcp/<server>/<uri>` for each. `@mcp` lists the profile's connected servers; `@mcp/<server>` lists the resources a server
advertises; `@mcp/<server>/<percent-encoded uri>` reads one (the URI is one encoded path segment, as
the listing shows it, so its own `/`, `:` and `?` never read as address syntax; `:from-to` takes
lines). Every read goes through the same per-server consent as MCP tool calls: a grant the person
already gave applies, otherwise the person is asked for that one read, and with no one to ask it is
refused. Binary content is summarised, text is cut at 64 KiB.

## Package kinds

See the plugin SDK page, "Address kinds".
