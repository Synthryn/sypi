# Extensions, MCP, skills and the browser package

The core is a coding agent with file and command tools. Everything else is optional and
installed on purpose: packages (extensions), MCP servers and skills. Installation alone adds
nothing to a model request; a package's tools join a profile only when you select them, and every
tool has its own consent.

## Extensions

**Extensions** (`extensions.open`, palette) is the manager. It lists what is installed with its
state, and the catalog's packages that are not installed yet (`extensions.showCatalog`). The
bundled catalog holds the official packages (all unsigned, pinned by digest), among them `goal`,
`memory`, `plan`, `search-fetch`, `code-intelligence`, `subagents`, `browser` and `git`; the full list
is [the catalog](../catalog/packages.json) (see [Official packages](#official-packages)).

`/plugins` and `/marketplace` open it too (aliases of `extensions.open`). Installing, enabling,
disabling and removing apply at once: there is no reload step.

1. Choose a catalog package (**Details**) or give the path of a local extension folder (**Review**).
2. Read the review: origin, version, digest, the permission declaration and the **unsigned**
   label. Official packages run with full user access; others run in an operating-system sandbox by
   default on macOS and Linux ([Plugins in a sandbox](security.md#plugins-in-a-sandbox)).
3. **Install**. Nothing installs before all of the review was on screen: until then the button shows
   its next page. Editing the path discards the review.

**Catalog sources.** Under the installed list, **Catalog sources** takes `owner/repo` (read as the
address in `extensionSources.shorthand`, GitHub's raw `index.json` by default) or the https address of
a JSON index. **Review source** makes one plain GET through a guarded fetch (https only, public addresses, size and time bounded) and shows what the index lists;
the source is kept (`extensionSources.list`) only when you press **Add source**, which waits until the whole list was on screen. **Browse** lists a kept
source's packages again, **Remove** forgets it. Listed packages are community and unsigned, and nothing
installs from a source: you get the archive yourself and review it as a local package, as above.

**Update** goes through the same review, which marks the permissions the installed version did not
have as **New**, and shows progress with drain and cancel. **Enable** and
**Disable** apply where `extensions.enableScope` says (`project`, `global` or `profile`).
**Enable…** in the list opens the plugin's details; you turn it on there, after all of what it asks
for was on screen.
**Remove** asks first (`extensions.confirmRemove`) and can keep or delete the package's data
(`extensions.purgeOnRemove` sets the default); the review names the data namespaces and discloses
command collisions with live commands. Plugin execution order and sidebar layout are edited in the
profile draft. The lifecycle rules are in [plugin lifecycle](plugin-lifecycle.md) and
[plugin installation](plugin-installation.md).

What an enabled package may add to the interface is described in [slots](slots.md#what-packages-can-do):
status segments, palette actions, slash commands (such as `/goal` or `/plan <text>`), views and
sidebar modules.

**Command names.** A package never takes a slash command away from SyPi or from a package listed
before it, and its own command is not dropped: when the name is taken it is offered as
`/<package>:<name>`, and the palette says which name is taken. With the `export` package installed,
`/export` is SyPi's own session export and the package's is `/export:export`. (The `goal` package's
`/goal` is the one SyPi draws itself, so it is not listed twice.) Headless, RPC and ACP runs have
no client commands, so there a package's command keeps its plain name.

**Model tools.** Enabling a package offers its model tools to the profile, up to 32 tools; disabling
it withdraws them. The extension manager lists the tools under **Tools offered to the model**, each
with an **Offer** or **Withdraw** button, so you can switch one tool off without removing the
package. Offering a tool never grants it: every call still asks for consent. A profile holds at
most 16 package instances. A package tool that runs too long is cut at the tool deadline the host
sets for it. A package names itself in cards and panels with its `displayName` and may give each
tool a title (`toolTitles`), so a card reads `Git · Show diff` and folds raw arguments behind **Show
arguments** when it already draws them in words. A tool that runs arbitrary code or programs
(`eval.run`, `debug.launch`, `debug.evaluate`) declares that every call asks: its approval offers no
session or saved grant. A tool a package declares read-only is the only kind of package tool plan
mode lets run.

**Plugin tokens.** A package that talks to a service you choose (a Git host, an image endpoint, a
search engine) uses a network destination you create under **Network destinations**
(`destinations.open`); that destination may name a credential. **Plugin tokens**
(`plugin-credentials.open`, also at the foot of the Destinations tab) lists each named token with a
`stored` or `not set` chip and a masked field to save, replace or clear it, and to choose whether
it is sent as `token` or `Bearer` (`pluginCredentials.*`). The runtime keeps the value and adds the
`Authorization` header when it sends; no package and no later screen can read it back.

**Leftovers.** If the runtime died with an isolated subagent worktree holding unsettled changes,
the next start shows a card to apply or discard it (see [agents and work](agent-work.md#subagents-and-fallback-chains)).

**Runtime after an upgrade.** A runtime started before you rebuilt SyPi would keep serving the old
build. When the client attaches to a runtime of another build it asks it to leave and starts one of
the current build; the runtime refuses while a run is active or queued or another client is
attached, and the old one stays until it is idle. One of 0.1.0-alpha.1 cannot serve this client: while
it is in use the start ends and asks you to close its windows first.

**Dialogs.** A package with the `dialog.ask` capability, or an MCP server that asks for input
(elicitation), can put a question to you: pick one or several options, confirm (the first option
confirms; the safe choice is recommended and pre-selected), or type a line. It appears as the
question card with the asker's name and where it comes from above the question, and a countdown
when it has a deadline. Escape or Skip dismisses it and the asker is told you declined to answer;
it disappears on its own when the asker stops waiting. The card's wording and countdown follow the
`ask.*` settings.

## MCP

**MCP servers** (`mcp.open`, also on the settings page) manages the servers a profile may use (form fields and the project file list: [MCP servers](mcp.md)):

- A _command_ (stdio) server has a command line and environment variables. Values you type are
  stored by the runtime, kept out of approval and review text, and shown only as `value stored`.
- A _remote_ server uses HTTP(S) with destinations pinned and private addresses refused unless
  you allow them. Bearer tokens are supported; so is MCP OAuth: a server that requires it shows a
  **Sign in** button. The runtime discovers the authorization server, registers a client (or uses the
  client id you configure), runs the PKCE code flow on a loopback redirect or, when no browser can
  reach the machine (SSH), asks you to paste the address the browser ended on, and keeps the tokens
  in its private credential store per profile and server. Sign out revokes them.
  If the authorization server accepts a Client ID Metadata Document, set
  `transport.oauth.clientMetadataUrl` to the https address of one and it is used as the client id;
  unset (the default) registers a client. The document names `http://127.0.0.1/callback`; the port
  differs per sign-in, which the server must allow for a loopback address (RFC 8252).
- A remote server may also carry **extra request headers** (`transport.headers`, for example a team
  or API-key header). Settings hold only the names; the values live in the runtime's private
  credential store, bound to the server's origin (pointing the server elsewhere drops them), and
  are set, checked and cleared through `client.mcp.header.set`, `.status` and `.clear`. They are
  shown only as `value stored`. A name the transport owns (`Authorization`, `Host`, `Cookie`,
  `Content-*`, `Mcp-*` and similar) cannot be declared, and a reply that echoes a stored value is
  refused.
- **Protocol revision** (stdio). A server starts with `initialize`. One marked
  `transport.protocolVersion: "2026-07-28"`, or an unmarked one that refuses `initialize` with a
  protocol or method error and keeps running, is asked `server/discover` instead, on the same
  process: a server is launched and approved once. A server that exits or stays silent fails to
  connect; SyPi never probes before `initialize`. A `2026-07-28` server's changed tool list is read
  again by itself, as an older server's is; changed prompts and resources are withdrawn until you
  refresh the connection. A call that asks for input SyPi cannot give ends as a failed result that
  says why.
- **Timeout per server** (`timeoutSeconds`, 1 to 600) replaces `mcp.connectTimeoutSeconds` for that
  server from its next connection.
- **Tool filter per server** (`tools.include`, `tools.exclude`): only the included tools are offered
  to the model when `include` is set, and excluded ones never are. The connection list reports the
  offered names (`toolNames`) and the held-back ones (`hiddenTools`). A filter hides tools; it
  grants nothing.
- **Server instructions** (`mcp.injectInstructions`, off by default). A server may send usage notes
  when it connects. When this is on, the notes of every connected server join the model's
  instructions at the start of a message, cut to 2 KiB each with control characters removed, and
  labelled with the server's name as untrusted text that grants nothing. Off, they are never read
  into a request.
- **Workspace folders** (`mcp.roots`, `ask` by default). A server using a current-protocol
  connection may ask which folders you work in (`roots/list`). `off` never advertises it. `ask`
  shows the workspace and every added folder with the server's name once per server (over several
  cards when they do not fit on one) and remembers your answer until the runtime restarts; `on` answers every server that asks. A refusal, a dismissal
  or a timeout answers an empty list, and a dismissal or timeout is asked again next time. When
  you add or remove a folder, servers that were told them hear that the list changed. This only
  tells a server the paths; reading them still goes through SyPi's own tools and consent. While a
  question waits for you, the server's call is not timed out.
- **Project file** (`mcp.readProjectFile`, `off` by default). The workspace's own `.mcp.json`
  (`mcpServers` with `command`/`args`/`env`, or `url`/`headers`) is read only when this is `ask`
  or `on`. Its servers are listed as candidates and never run from the file: you approve each
  exact command (or address), which saves it as a disabled project server you then enable like any
  other, and its command still asks before it first runs. Values of `env` and `headers` are never
  taken; the names are kept so you can enter the values in the vault. A bare command name is
  shown resolved on the runtime's PATH; a path relative to the workspace is rejected. A saved
  server whose command later changes in the file is listed as changed and stays as it was until
  you approve again. `on` saves servers new to the project automatically (disabled); a changed
  command still needs approval. A file that cannot be parsed reports itself and blocks nothing.
- **Forms** (`mcp.elicitation`, on by default; `mcp.elicitationSeconds` per question). A server
  using a current-protocol connection may ask you a form. You first see the server's name and
  words and choose Answer or Decline; then each field is one question (text, number, yes/no or a
  pick) titled with the server's name. Nothing of the server's text is cut: a long question goes on over
  several cards, and a form of more than 16384 characters, or with an option longer than 1024, is refused
  before you see it. Dismissing or timing out cancels the form. Only form
  requests are asked, never address (`url`) requests, and your answers go only to that server and
  are never logged. These questions use the same dialog cards as plugins' `dialog.ask`.
- Connecting is explicit, and each server's tools are listed (`mcp.maxTools` at a time) and admitted
  one by one.
- **Resources and prompts.** A server's advertised resources and prompts are listed without
  reading anything. Reading a resource asks for an exact consent of its own; the output is stored
  and never sent to the model (**Read stored context output** shows it, labelled untrusted).
  Prompts you map become slash commands whose result lands in the composer for review
  (`mcpContext.insertPrompts`). While mappings load, or if they failed, an unknown slash message
  is held instead of reaching the model (`mcpContext.hold`).

See [permissions](permissions.md) and the [what works](capability-support.md) for the
status of each feature.

## Timeouts

`mcp.connectTimeoutSeconds` (10) is how long a server has to start, list its tools and answer a
request; `mcp.sessionMinutes` (30) is how long a remote connection lives before it is closed and
connected again. Both apply from the next connection. `extensions.toolTimeoutSeconds` (60) is how
long an extension's tool call may run unless its package has a longer budget,
`extensions.consentWaitMinutes` (10) how long a call may wait on your answer, and
`tools.pluginDeadlineSeconds` (0 keeps the built-in 30 minutes) caps any single call.

## Skills

A skill is a folder with a `SKILL.md`. The runtime discovers skills in the declared roots (the
composer's `$` completes them from `composer.skillRoots`, default `.agents/skills`, relative to the
workspace; `skills.sources` ticks `.claude/skills`, `.codex/skills`, `.opencode/skills`, `~/.claude/skills` and `~/.agents/skills` on top) and a profile enables the ones it wants; the **Skills** page (`skills.open`) lists them
with their path and a preview (`skills.showPath`, `skills.previewLines`), the estimated tokens of the
skill's entry in the skill list and how many times it was invoked (`/skill:<name>`) in the open
profile. **Edit** opens a skill's `SKILL.md` in `$VISUAL` or `$EDITOR`; **Delete** asks first and
then removes the skill's folder, only for a folder the page lists (never a link, never outside the
skill roots). A skill's metadata grants no tool authority.

## Search and fetch

The optional [`@synthryn/sypi-search-fetch`](../plugins/search-fetch/README.md) package gives the agent
`web.fetch` and `web.search`, each use consented, through the host network backend, with results
drawn as search and fetch cards (`search.*`). It needs no paid service.

- **Search** tries the engines you configure in the order you set (`search.order`): DuckDuckGo
  (HTML results) and a self-hosted SearXNG need no key; Tavily and Exa use a key stored as the
  credential of that engine's own destination, as do Brave Search (scheme `X-Subscription-Token`) and
  Kagi (scheme `Bot`). A SearXNG instance behind a login takes a `basic` credential (user name and
  password). An engine that errors or finds nothing hands over to the next, and the result names the
  engine that answered and what was skipped; `search.engine` instead pins one engine with no
  hand-over. No engine is chosen by default and nothing falls back to a hosted service. Free public
  endpoints are not guaranteed.
- **Fetch** asks a site for `/llms.txt` (root URLs) and follows a page's same-site Markdown
  alternate before converting the HTML; turn it off with `fetch.preferLlmsTxt` `false`.
- **Fetch** returns the page as Markdown (main content chosen, links made absolute; plain text and
  JSON pass through). Long documents come in pages of `maxBytes` (default 12000) with `offset`
  and `nextOffset` to continue. Redirects are refused, and a PDF is reported rather than decoded:
  read it with the `read` tool.

## Official packages

Each is a separate, optional package: core neither imports nor bundles it, installation grants
nothing, and each tool or command asks for its own consent. The status of every package is in
[what works](capability-support.md#plugins).

| Package             | Adds                                                                                                                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `usage-insights`    | The `/stats` page (tokens, cost, models, cache use, sessions, messages and tools by day); plus the `/insights` panel with local records and CSV or JSON export. `/stats` is a client page: see [client surfaces](plugin-reference.md#client-surfaces-pages-and-terminals)                        |
| `panes`             | lazygit and Neovim panes on the client's terminal surface (the programs are your `panes.kinds` settings) and split view; runs no program of its own. Turning it off ends the panes it opened                                                                                                     |
| `export`            | `/export [path] [--format html\|md]`: previews, then writes the session as one self-contained HTML page or Markdown inside the workspace, with secrets masked; never overwrites a file                                                                                                           |
| `git`               | Read-only tools `git.status`, `git.diff`, `git.log`, `git.show`, `git.blame`, `git.branch`, and `/commit`: stages a checklist, drafts a Conventional Commit message with the selected model and commits only on your press                                                                       |
| `reader-formats`    | Read-only, bounded `document.read` (docx, xlsx and pptx text; `maxPages` setting), `archive.list`, `archive.read` (zip, tar, tar.gz), `sqlite.query` and `json.query`, plus the `@reader-formats/<file>` address kind (SQLite tables, paging and `?q=SELECT`; zip/zip64/tar entries); no network |
| `ssh-hosts`         | `ssh.hosts`, `ssh.exec`, `ssh.read`, `ssh.ls`, `ssh.upload`, `ssh.download` through your system `ssh`, and a `/ssh` panel; a host is unusable until you approve it there, and ssh never prompts (`BatchMode`)                                                                                    |
| `advisor`           | `/advisor ask`, `advisor.consult` and an optional auto mode: a bounded, redacted summary of the turn goes to a separately configured model whose advice is untrusted context; loop and token budget limits apply                                                                                 |
| `skills-registry`   | `/skills` panel and commands to search, install, update and remove skills from a git repository or folder after a review sheet, plus `skill.create` for a model-drafted skill you review                                                                                                         |
| `eval-kernel`       | `eval.run`, `eval.reset` and `/eval`: Python and JavaScript kernels that keep their variables between cells; tables, JSON and PNG figures come back as typed results; every `eval.run` asks and shows the code                                                                                   |
| `security-scan`     | `security.scan` and `/security`: an offline scan for secrets (masked), and risky code patterns (dependency advisories: `dep-updates` `/vulns`)                                                                                                                                                   |
| `debugger`          | `debug.*` tools and `/debug`: breakpoints, stepping, stack, variables and evaluate through the Debug Adapter Protocol (built-in Node adapter, `debugpy` for Python); launch and evaluate ask on every call                                                                                       |
| `stream-rules`      | `/rules`: declarative rules over replies and tool calls that `remind` the model, `hold` a call until you answer or `stop` the turn; a stop reads `Stopped by Stream rules: <message>`                                                                                                            |
| `custom-tools`      | `custom.list` and `custom.run`: tools you define as JSON files in `.sypi/tools/*.tool.json` (workspace or home), each a command with a flat argument schema; no shell, and the command is approved like any other `command` call                                                                 |
| `checkpoints`       | `/rewind`, `/undo`, `/redo`: the bytes of every file the agent edits or writes are kept per turn (no git needed); restore a turn or single files, a file you changed since is never overwritten without your word                                                                                |
| `loop`              | `/loop <prompt>`: runs a prompt again until a check command succeeds, the model reports done, a run or time limit is reached or you stop it; runs are read-only and approve nothing                                                                                                              |
| `keep-awake`        | Off by default: while a run is active, holds the computer awake with `caffeinate -i` (macOS) or `systemd-inhibit` (Linux); released when the run ends, SyPi crashes or the package is removed                                                                                                    |
| `prompt-suggest`    | Off by default (`suggest.enabled`): after a reply asks your fast model to guess your next message and shows it dimmed in the empty message box; Tab accepts it and typing dismisses it. Sends the last message and reply to that model; refused in offline mode                                  |
| `code-intelligence` | `/diagnostics [files...] [--all] [--new]`: errors for named files or the workspace in a panel; `--all` adds warnings and hints, `--new` shows only findings new since the last check of those files                                                                                              |

Several older packages grew with these. `plan` adds **plan mode**: `/plan` holds every edit, write,
command and non-read-only package or MCP tool until you approve a plan the agent submits (`/plan
checklist` keeps the old checklist). Its package settings `autosave` and `autosaveDir` save the plan to
a workspace Markdown file (default `.sypi/plans`) on your approval, each write asked of you. `memory` adds ranked `memory.recall`, pins, an approved
`memory.reflect` and optional auto-recall of the best matches into each request. `code-intelligence`
adds structural `code.ast-search` and returns typed results (tables, match lists, symbol trees,
diffs) for every tool. `search-fetch` tries several engines in order (above).

Packages that call a service need a destination you create under **Network destinations** and,
for authenticated ones, a token under **Plugin tokens**; their READMEs give the exact settings:
[export](../plugins/export/README.md),
[git](../plugins/git/README.md), [reader-formats](../plugins/reader-formats/README.md),
[ssh-hosts](../plugins/ssh-hosts/README.md),
[advisor](../plugins/advisor/README.md),
[skills-registry](../plugins/skills-registry/README.md), [eval-kernel](../plugins/eval-kernel/README.md),
[security-scan](../plugins/security-scan/README.md), [debugger](../plugins/debugger/README.md),
[stream-rules](../plugins/stream-rules/README.md), [custom-tools](../plugins/custom-tools/README.md), [plan](../plugins/plan/README.md),
[memory](../plugins/memory/README.md), [code-intelligence](../plugins/code-intelligence/README.md),
[checkpoints](../plugins/checkpoints/README.md), [loop](../plugins/loop/README.md),
[keep-awake](../plugins/keep-awake/README.md),
[prompt-suggest](../plugins/prompt-suggest/README.md).

## Browser package

The optional [`@synthryn/sypi-browser`](../plugins/browser/README.md) package drives a locally installed
Chromium-family browser (Chrome, Chromium, Edge or Brave) headless over the DevTools protocol, with
a throwaway profile. Nothing is downloaded: if no engine is found `browser.open` says what to
install.

| Tool                 | What it does                                                   |
| -------------------- | -------------------------------------------------------------- |
| `browser.open`       | Open a URL and wait for the load event                         |
| `browser.read`       | The open page as Markdown plus up to 50 links (untrusted text) |
| `browser.screenshot` | A JPEG of the viewport or full page, drawn inline              |
| `browser.har`        | Write the visit's network activity to `.sypi/har/<name>.har`   |
| `browser.snapshot`   | Accessibility tree with refs (`e12`) that other tools accept   |
| `browser.frames`     | The page's iframes and their handles                           |
| `browser.drag`       | Drag one element onto another                                  |
| `browser.upload`     | Put workspace files into a file input (asked on every call)    |
| `browser.dialog`     | Accept or dismiss a JavaScript dialog                          |
| `browser.console`    | Console messages and page errors of the tab (untrusted text)   |
| `browser.close`      | Close the page and stop the engine                             |

Headless is the default (`headless`); there are no slash commands. Package settings: `attachUrl`
attaches to a Chrome you started with `--remote-debugging-port` (loopback only, confirmed on every
attach, closing only detaches), `allowedHosts` lists host names that skip the approval prompt (never IP addresses or
`localhost`; a name resolving to a loopback, private or link-local address is still refused, and a
redirect to an unlisted host still asks), `allowUploads` (`ask` or `deny`) governs `browser.upload`
(every call asks on its own and shows the files), and
`consoleMaxLines` bounds the console buffer per tab.

Every host the browser loads a document from needs its own approval (the same network
destinations as search and fetch; see **Network destinations**, `destinations.open`). HAR files hold
URLs, headers, timings and sizes with credential headers redacted and no response bodies; the
agent can also read a `.har` you attach to a prompt with its `har` tool, shown as a HAR card
(`har.*`).
