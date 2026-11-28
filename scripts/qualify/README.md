# Headless end-to-end qualification

`node scripts/qualify/run.mjs <forgejo|ssh-hosts|reader-formats|eval-kernel> [--out <dir>]` proves a plugin flow through the real
runtime and client without a screen, and without fighting timing:

- Setup is **RPC-level and deterministic**: a private runtime in a throwaway home (never `~/.sypi`), a
  scripted OpenAI-compatible model (`fake-model.mjs`; the prompt text picks one tool call), the plugin
  installed from its packed `.tgz`, and every plugin approval allowed once by a peer on the socket.
- State is awaited, never slept for (`until`): the staged **Post** button, the plugin panel, the turn end.
- The client is attached **only at checkpoints**: one headless virtual-Kitty capture each (see the
  `virtual-kitty-shot` skill), written to `<out>/*.png` (default `/private/tmp/qualify/<scenario>`).
  Transcript captures use `--cells-only`: with Kitty graphics on, the capture model can layer a card's
  background image over its text, which draws empty bubbles.
- Each scenario ends with `check(...)` assertions (server log, tool results); a failed one exits 1.

| Scenario      | What it covers                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `forgejo`     | Guided "Connect a Git host" form typed in the client, `/pr`, a model-staged comment, **Post**, the posted card; `fake-forgejo.mjs` logs every request and the POST body to `forgejo-requests.log`.                                                                                                                                                                                                     |
| `github`      | Guided "Connect a Git API" form (the API root, repository, a PR number, token), `/pr acme/app 7` card (checks, review comments, files), a model-staged PR comment, **Post**, the posted card; `fake-github.mjs` logs every request, its masked token, User-Agent and POST body to `github-requests.log`.                                                                                               |
| `http-client` | Guided "Connect an HTTP API" form typed in the client (five destinations and a Bearer token the host adds), model calls: an environment, a saved request, `http.get` (response card), a run twice with a `PUT` between, the diff of the two runs, `DELETE`, a curl import run as a saved request; `/http` panel; `fake-api.mjs` logs every request (credential presence, body) to `http-requests.log`. |
| `ssh-hosts`   | Add `lh=jarod@localhost`, approve it, **Use my SSH agent**, check reachability, `ssh.exec uname -a`, `ssh.read /etc/hosts`, cards expanded. Needs Remote Login and a key in the agent.                                                                                                                                                                                                                 |
| `eval-kernel` | A Python cell that returns a table, one that draws a PNG (saved under `.sypi/eval`, shown inline) and one that does both; the `/eval` kernel panel. Needs a `python3`.                                                                                                                                                                                                                                 |

| `stats` | Four turns, their receipts moved to earlier days, then `/stats` in a fresh client: history is drawn on the days of the runtime's recorded finish times. |
| `debugger` | A conditional breakpoint in a small Node program, `debug.launch` under the built-in inspector adapter, variables expanded, an evaluation, a step, the `/debug` panel and the program's end. |
| `ast-search` | `code.ast-search` over a two-file TypeScript sample (`$LOG.info($$$ARGS)`); the match card grouped by file with snippets at their line numbers. |
| `security-scan` | `security.scan` over a small project with a leaked token, risky calls and a package.json pin; the findings card (severity order, masked snippets, fixes) and the `/security` panel. |
| `checkpoints` | Two scripted turns (an edit and a created file), `/rewind` with diffs, a restore held by a file the user changed ("Overwrite anyway"), `/undo` and `/redo`. Needs `--allow-file-writes .` (set in `run.mjs`). |
| `auto-format` | The model edits a file untidily; the project's oxfmt (found from `.oxfmtrc.json`) tidies it and the next request carries the diff; `format.run` card on an untidy file; the `/format` panel. |
| `code-intel` | `code.diagnostics`, `code.references`, `code.symbols`, `code.rename` over a small TypeScript project; severity-chip table, matches at their lines, symbol tree, rename diff. |
| `output-styles` | The `/style` picker over the built-ins and a user style file (descriptions, Use / Preview buttons), the status segment, then the chosen style reaching the model: the learning style's `TODO(human)` exercise and the user's own haiku file. |
| `cost-guard` | A session token limit with a 50% warning: two answered turns (warning notice, then the stop notice), a third turn refused before it reaches the model, `/budget` with spend by model and limit bars, the panel's "Raise limit for this session" button, then an answered turn. |
| `database` | A SQLite shop file: the model looks at the schema, describes a table, runs a grouped query and a second page, is refused a delete through `db.query`, and changes a row with `db.execute` (the approval names the statement); `/db` lists the tables, previews one and runs a typed read-only query (a `DROP` typed into it is refused). |
| `review` | `/review` over an uncommitted diff in a small git project; findings grouped by severity with a patch as a diff, Open, Apply (the file is rewritten), Dismiss. |
| `diagrams` | The model draws a Mermaid flowchart and a sequence diagram (built-in renderer, themed by the package settings), the same flowchart again (cache hit) and a diagram with a syntax error (an `ok: false` result naming the line); the PNGs in the package data folder, the request guidance reaching the model. Headless captures reserve the picture's space but do not paint Kitty graphics: use a real Kitty for the picture itself. |
| `plane` | Guided "Connect a work tracker" form typed in the client, `/plane` (my open items by state), a model `plane.item.list` card, `/plane link WEB-1` in the status line, a model-staged state change, **Post**; `fake-plane.mjs` logs every request (masked `X-API-Key`, body) to `plane-requests.log`. |
| `linear` | Guided "Connect an HTTP API" form typed in the client (a POST destination and a Bearer token the host adds), `/linear` (my open issues by state), a model `linear.issue.list` card, `/linear link ENG-1` as a toned chip in the status line, a model-staged state and description change with its diff card, **Post**; `fake-linear.mjs` logs every request (masked `Authorization`, variables) to `linear-requests.log`. |
| `shell-hooks` | Four granted hooks (prompt, pre-tool guard, post-tool check, turn-end marker) around a model edit and a refused edit of a protected file; the `/hooks` panel with last runs and the hook still waiting for a grant. |
| `task-runner` | A Makefile and package.json scripts with a favourite: the model lists the tasks, runs one, runs a failing one (exit 3 as a result) and starts a slow one in the background and reads it; `/tasks` groups, a task started with its Run button and the last output. |
| `file-explorer` | A git workspace with a modified and an untracked file and an agent edit: `/files` tree with git markers and the agent's mark, a folder opened on a choice, the filter finding a file by path, a preview as a highlighted code block and the attach/editor/copy buttons the client runs. |
| `todo-scan` | A git workspace with TODO/FIXME/HACK markers (one uncommitted, one gitignored): the model scans it (a table with age and author), the status segment counts the markers, `/todos-code` groups them by tag, a tag choice narrows them, a marker opens in the editor and the agent-fix button carries its prepared prompt. |
| `test-runner` | The real node:test runner on a small project: `tests.run` card (tree, failures with message, location and expected-against-actual), `/tests` panel, buttons rerunning one test, all and the failures, and the user's failed run reaching the model's next request once. |

Prerequisites: `pnpm run build` at the root; in the plugin `pnpm run build && pnpm run pack`; Node 22;
`unset NO_COLOR CI FORCE_COLOR` is done for the children. Built-in local providers listen on fixed
loopback ports (LM Studio 1234, Ollama 11434, vLLM 8000); the driver takes the first free one.

Cell coordinates for clicks (`ssh-hosts` card toggles) are measured on an 80-row cell-mode screen; if the
layout changes, re-measure from a capture.

| Scenario           | What it covers                                                                                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transcript-order` | Two turns (a client restart between and after) that each speak before every tool call: text, tool, text, tool, reply stay in order, turn after turn, live and after reattach.                                                                                 |
| `transcript-group` | A turn of three tool calls on the real runtime: one assistant bubble and label; a second capture with `transcript.groupReplies = false`.                                                                                                                      |
| `failure-cards`    | Provider failure card, request-limit card (Continue), a held turn with a queued message, and the quit dialog.                                                                                                                                                 |
| `leftovers`        | A crashed runtime's child worktree: the Apply/Discard card (`run.restart()`).                                                                                                                                                                                 |
| `stream-rules`     | The shipped default rules on the real runtime: a TODO reply is counted and reminded, a secret-like reply stops the next request; `/rules` with hit counts and the last stop.                                                                                  |
| `plugin-panels`    | `/ssh` hosts panel and the Memory page (a reflection is proposed and the page shows it with Approve and Discard).                                                                                                                                             |
| `fixture-surfaces` | Subagents tray and child view, ask dock (also 80x30), jobs tray and viewer, profile editor and settings page at 80 columns through `--fixture-provider`; `SURFACES=ask,jobs` limits the run. Scenarios that need a model wait for a free local provider port. |

Runtime flags per scenario: `runtimeArgs` in `run.mjs` (`--allow-files .` lets `read` ask for approval; `autoApprove` answers it).
