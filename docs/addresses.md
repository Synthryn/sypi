# Meta addresses

An address names something SyPi itself keeps, the way a path names a file: `@kind/path`, optionally
followed by `?selector=value` and `:from-to` lines. Addresses are for the agent: its `read` and
`search` tools take one as their path. In the message box `@` is for workspace files only; a file
or folder called like a kind attaches as a file. A bare `@kind` lists that kind, and `@help` lists every kind.

When the agent mentions a core address in a reply, or reads one in a tool card, it is a link: press
it (or Tab to it and press Enter) to read what it names in a sheet; Esc returns to the link. The
runtime reads it for you with the profile's scoping and the same masks as the agent's own read, and
never writes. An address that names no known kind stays plain text. Settings: `addresses.links`
(off keeps every address text) and `addresses.linkStyle`.

```
@agents/peers                      other sessions open in this runtime, with their latest output
@agents/<id>                       one of this session's subagents: status and result
@session/<id>?turns=-3&budget=4000 the last three turns of a session, within 4000 bytes
@out/<name>:10-40                  lines 10 to 40 of a saved tool result or an artifact
@jobs/<id>                         a background command: status and the end of its output
@plugins/<name>                    an installed package: commands, tools, hooks, capabilities
@settings/<key>                    a setting's effective value and where it comes from
@docs/<page>                       a bundled documentation page
```

Names with spaces are quoted, `@"out/my notes.md":3-9`. A reserved kind name always wins over a
file; a file called like one is `@./agents`. An unknown kind answers with the list of kinds.
Trailing punctuation in prose (`see @docs/composer.`) is not part of the address.

## Kinds

| Kind       | Reads                                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `agents`   | The subagents this session started, `peers` (other open sessions), and `inbox` (messages a parent left for a subagent)             |
| `session`  | A session's saved messages; selectors `turns` (`-3` the last three, `3` the first three), `budget` (bytes) and `detail=brief`      |
| `out`      | Saved results of this run's tool calls (by call id) and the artifacts the session wrote                                            |
| `jobs`     | This session's background commands; the end of the output, or a line range of all of it                                            |
| `plugins`  | Installed packages and what they contribute                                                                                        |
| `settings` | Effective settings of the admitted profile and the client settings the runtime was told of, with the source of each; never written |
| `docs`     | The documentation pages SyPi ships                                                                                                 |
| `skills`   | Skills selected for the run                                                                                                        |
| `rules`    | `all` (the composed rule text) and `sources`                                                                                       |
| `git`      | `log`, `branches`, `diff`, and any revision (`@git/HEAD`); needs a read grant covering the whole workspace                         |
| `help`     | The kinds and the grammar                                                                                                          |

Packages add their own kinds, `@<package>/...`; they appear only while the package is enabled.

Not addresses, on purpose: **MCP resources** (they are read only through the context you consent to
per server, and an address would bypass that), **memory** and **ssh hosts** (those belong to their
packages, which can offer `@memory/...` and `@ssh/...` themselves), and **history** (`@session`
covers saved conversations). Results of earlier runs are not listed under `@out`: only the current
run's tool calls are.

## Model writes

Addresses are read-only for the model. Setting `addresses.modelWrites` (Settings > Agents > Meta
addresses, "Model writes") set to `allowed` lets the model, through the `write` tool, do exactly
three things to its own things:

- `@agents/<id>`: leave a message for one of its own running subagents, which reads it at
  `@agents/inbox`;
- `@out/<name>`: create or replace an artifact of its own session (letters, digits, `.` `_` `-`, up
  to 256 KiB, 64 per session);
- `@jobs/<id>`: write `stop` to stop one of its own background jobs.

Settings, other sessions, finished subagents and package kinds are never writable through an
address, whatever the setting says. The runtime takes the setting when a run is admitted, so
changing it affects runs that start later; models and packages cannot change it. The `write` tool is
offered only when the profile has a write grant, which `@out` writes also need.

## Package kinds

See the plugin SDK page, "Address kinds".
