# Optional code intelligence

This separately installed package adds eighteen individually consented model tools (a nineteenth, `code.ask`, only when its setting is on):
`code.diagnostics`, `code.definition`, `code.references`, `code.hover`, `code.implementation`,
`code.type-definition`, `code.actions`, `code.rename`, `code.rename-apply`, `code.apply-action`,
`code.rename-file`, `code.symbols`, `code.servers`, `code.outline`, `code.ask`, `code.ast-edit`, `code.ast-search`,
`code.ast-rewrite` and `code.ast-rewrite-apply`. Core does not include this package or its
TypeScript dependency. Installation does not select tools or grant invocation.

## Build and install

Build core first (`pnpm run build` at the repository root). In this directory run
`pnpm install --ignore-workspace --ignore-scripts --lockfile=false`, then
`pnpm run build` and `pnpm run pack`. Review the resulting
`sypi-code-intelligence-0.1.0.tgz` with the ordinary user plugin installer.
Enable it and select the desired tools in the profile.

External server commands are read only from `code-intelligence.json` in the
trusted runtime state directory, outside installed package contents. The host
supplies the workspace; archive-local configuration is ignored. To change
servers, disable the package, edit this user-only file and re-enable it.

Example user-owned configuration:

```json
{
  "servers": {
    "rust": { "command": "/absolute/bin/rust-analyzer", "args": [] }
  }
}
```

TypeScript/JavaScript use the native TypeScript 7 compiler, started lazily as a language server.
It is **not bundled** (the binary is about 26 MB, over the plugin installer's per-file limit):
run `/diagnostics` and press **Download TypeScript**, which that panel shows at the top while the compiler is missing (about 11 MB). SyPi fetches one pinned
package from the npm registry (`@typescript/typescript-<platform>` 7.1.2, size and SHA-256
checked), unpacks only its `lib` folder (the `tsc` binary and the `lib.*.d.ts` files) into the
plugin's own data folder, and the tools work at once, with no restart. Nothing is downloaded
until you press the button; without it, TypeScript/JavaScript requests say so in plain words.
Supported: macOS and Linux, arm64 and x64. The compiler loads the workspace tsconfig or jsconfig. Without one,
a whole-workspace diagnostics check reads every TypeScript and JavaScript file with default options and a
workspace symbol search opens up to 500 of them. Extract-to-function/constant refactors are not available with it.
Other
languages use a language server speaking LSP over stdio: an explicit executable/argument
array from the file above, or a ready-made preset (see Language servers on demand). A missing
program refuses the request, with no fallback installation or network access. External commands are trusted user configuration, not tool input.
No server starts before first use. Disable/removal shuts down owned server
children; cancelling or exceeding the request deadline (15 seconds, setting `requestTimeoutSeconds`) awaits supervised
process-group retirement and reconciliation before rejecting the request. Every language-server tool also takes
`timeout` (seconds, 1–120) for one call.
Later explicit requests start a fresh server. No automatic retries or background indexing in core.

## Tool arguments and edit proposals

`file` is relative to the configured workspace (absolute in-workspace paths also
work). Point at a symbol with `line` (one-based) and `symbol` (its text on that line;
`occurrence` picks the Nth one when it repeats, default 1), or with a zero-based UTF-16
`position` (and `end` for a range). A `line` alone points at the first code on it and, for
code actions, spans the whole line; `symbol` without `line` searches the file. A line outside
the file, a symbol that is not there or an occurrence that does not exist is refused with the
count found, never guessed. `language` defaults to the file's language by extension (`typescript`
without a file); name it to override, e.g. `javascript` or a configured external key. Diagnostics
accepts an optional file; symbols takes `query`. Definition, references, hover, implementation,
type definition, code actions and rename take file and a position. Rename also takes `name`.

Every successful result is `{ "json": "..." }`, containing JSON language-service
results. Rename and AST refactors return proposals only, never direct writes.
TypeScript proposals contain `file`, `start`, `length`, `oldText`, `newText`.
Apply them using the host's ordinary core `edit` tool, with its **separate managed
file-edit consent**. Re-read before applying a stale proposal; invocation consent
is not edit consent. External rename returns the server's LSP WorkspaceEdit;
resource operations (create, rename or delete a file) are not executed. AST edit without `refactor`/`action` lists
available language-service refactors for `position`/`end`; pass a listed pair to
obtain edits. Refactors that create new files are refused; only edits to existing
workspace files can be proposed. This is not arbitrary AST pattern replacement.

## Versioned edits and server cards

External `didOpen` versions follow the saved content (never a fixed number), and a
rename answer computed for a different document version, or after a named file changed
on disk, is rejected as `Stale:` rather than returned; the server stays up and the
caller requests again. Bundled TypeScript proposals are likewise checked against the
text the service analysed. Language coverage is limited to servers with an admitted
card in `cards/`; other languages are candidates only.

## Limits and trust

This is full-user-access process code, not a filesystem sandbox. Language servers
read workspace dependencies, compiler libraries and imported files; external
servers can execute their own subprocesses and arbitrary trusted code. Install
only trusted code/configuration. File entrypoints reject paths outside the real
workspace, including symlinks. Project compiler resolution can read outside it.
Process supervision covers the owned POSIX group, not descendants that explicitly
escape into another session. Unavailable reconciliation is a cleanup error.

Only saved files are supported; no editor-buffer synchronization or file watcher.
Restart the package after changing project configuration/file membership.
TypeScript symbols cap at 100; results over 24,000 UTF-8 bytes fail explicitly
instead of silently truncating edits. External server capabilities differ:
servers that answer LSP 3.17 `textDocument/diagnostic` are asked; the others are push-only and are
read from `textDocument/publishDiagnostics` (see Push-only diagnostics). Workspace-wide diagnostics need a
pulling server. Client effects, server-initiated edits, dynamic registration and external AST refactors are
not supported. External results preserve server-native URI/range shapes. This package
does not promise atomic multi-file edits. `code.rename` and AST edits never write; the structural rewrite, `code.rename-apply`,
`code.apply-action` and `code.rename-file` do, and only through the host's file-write approvals.

## Structural search

`code.ast-search` finds code by shape using the bundled TypeScript parser (read-only,
no server). It returns at most `maxResults` matches; `skip` passes over earlier ones, and a cut result says
which `skip` value gives the next page. The pattern is ordinary code in which `$NAME` matches any one node (a
repeated name must match equal text) and `$$$NAME` matches zero or more list items
such as arguments, parameters or statements; a pattern without modifiers such as `export`
or `async` also matches declarations that have them; `$_` and `$$$` match without capturing.
Examples: `$A.foo($$$)`, `function $F($$$) { $$$ }`, `if ($C) return $X;`. Optional
inputs: `language` (`typescript` default, or `javascript`), `paths` (workspace-relative
globs with `*`, `**`, `?`, `{a,b}`; a glob without `/` matches file names at any
depth, a directory selects its contents) and `maxResults` (default 50, at most 500). Other languages
are listed under "More languages" below.
Results carry path, line range, snippet and captures per match, and say when they were
truncated. `node_modules`, `.git`, symlinks and files over `maxFileBytes` (1 MiB by default) are skipped; each match shows at most `snippetLines` (10) lines. A language
that is unknown or not enabled returns an explicit result naming what is supported; no external
server is consulted for structural search.

### More languages

The `languages` package setting (default `typescript,javascript`) chooses the languages structural
search and rewrite work on. Beyond those two, `python`, `go`, `rust`, `java`, `c`, `cpp`, `bash`,
`json`, `yaml`, `toml`, `css`, `html` and `markdown` use tree-sitter WebAssembly grammars through
the optional `web-tree-sitter` runtime (an optional dependency, added to `dist/node_modules` by
`CODE_INTELLIGENCE_TREE_SITTER=1 pnpm build`; without it these languages report the runtime as
unavailable). A grammar is not shipped: the first use asks once (address, size and SHA-256 are shown),
downloads it, checks it against the checksum pinned in `src/grammars.ts` and keeps it in the package's
`grammars/` data folder; a mismatching download is discarded. Without consent nothing is fetched.
Set `language` per call (`py`, `golang`, `rs`, `sh`, `yml`, `md` also work); files are chosen by
extension. Patterns are code in that language with the same `$NAME` / `$$$NAME` metavariables, and
a pattern the grammar cannot parse is rejected. JSON and TOML have no bare words, so write a
metavariable there as a string: `{"port": "$P"}`. Rewrites use the same staged proposal, panel and
per-file approved writes as TypeScript, and a file whose rewrite adds parse errors is skipped.
`parses(language, text)` (in `src/tree.ts`) returns `{ ok, errorRanges }` for the repair step.

## Structural rewrite

`code.ast-rewrite` turns a structural pattern into a staged **proposal** and writes nothing. It
takes `pattern` (as for `code.ast-search`), `replacement` (text in which `$NAME` and `$$$NAME` are
filled from what the pattern captured; every name must be captured by the pattern, `$_` and a
bare `$$$` cannot be used), and the optional `language` and `paths` of the search. Example:
`oldApi($A, $$$REST)` → `newApi($A, $$$REST)`. An empty `$$$NAME` takes one neighbouring comma
with it. The outermost match wins: code nested inside a match is left as it was, so propose
again after applying. `ops` (up to 8 objects of `pattern`, `replacement` and optional `language`) batches several
rewrites into one proposal and one approval, instead of `pattern`/`replacement`; where two rewrites overlap in a
file, that file is left out and listed. The result is a `proposalId`, the matches per file and a size-capped diff.
Files over `maxFileBytes`, binary or non-UTF-8 files, and files whose rewritten text would no longer
parse are skipped and listed in `skipped`.

The proposal is also drawn in the **Structural rewrite** panel: every file with its diff, a
toggle per file (`[x]`/`[ ]`), **Apply selected** and **Discard**, five files per page. Applying
writes each selected file through the host's `workspace.write` effect, so the person approves a
diff card per file. Each write carries the SHA-256 the proposal saw; a file that changed since
is refused (`changed since the proposal; propose again`) and left alone, and a file already
written is never written twice. A file too large for one host write is written in guarded
windows. `code.ast-rewrite-apply` (`proposalId`, optional `paths`) does the same for the model,
with consent asked on every call; the person's approvals still apply to each file. Proposals
live in the package process (the last eight) and end with it.

Settings (Settings → Plugins → Package settings → Code intelligence settings, read afresh for each request):
`maxFiles` (default 50, 1–100) and `maxMatches` (default 500, 1–2000). A proposal over either
limit is refused with the setting named, never truncated.
`requestTimeoutSeconds` (15, 1–120) bounds a language-server request, `maxFileBytes` (1048576, 65536–8388608)
the largest file read and `snippetLines` (10, 0–50) the lines shown per match.

## Outline

`code.outline` (`file`) returns a table (`line`, `kind`, `signature`) of a file's functions, classes, interfaces,
enums, types, constants and members: signatures only, bodies left out, members indented under their owner. The
`outlineLanguages` setting (default `typescript,javascript,python,go,rust,java,c`) names the languages it reads; any
other file, and files over `maxFileBytes`, are refused. TypeScript and JavaScript use the bundled parser. Python, Go,
Rust, Java and C use a declaration scanner in this package: it masks comments and strings, follows braces (indentation
for Python) and reads each declaration's head. It has no dependencies and works offline, where tree-sitter would add
wasm grammars to the archive; the cost is that it is heuristic, not a syntax tree. A member written on the same line as
its container's opening brace (`trait T { fn f(); }`) is not listed. `code.ast-search`, `code.ast-rewrite` and
`code.ast-edit` stay TypeScript and JavaScript only. `outlineMaxSymbols` (100, 1-200) bounds the rows; the result
still counts every declaration and says when it is truncated.

With `outlineOnRead` on (off by default) a read of a file of `outlineOnReadMinBytes` (20000) or more adds that file's
outline to the run's next request, once per file until it changes. The host has no hook that changes a read's result
(the result projection runs only for results over its byte budget, and a package that registers it truncates every large
read, search and command result), so the read itself is not shortened. This is the one setting that needs the path of
each read, so it registers a hook before file tool calls, and only while it is on: the host then runs file reads one at
a time and refuses a write or edit whose hook input exceeds 8192 characters. The hook is registered when the package
starts, so changing `outlineOnRead` takes effect after the package restarts.

## Ask about the workspace

`code.ask` (`question`) finds where something is from a plain-language question. It is off by default (`ask`; applies
at package start) because the tool description would be added to every request and each question spends fast-model
calls. Candidates come in three stages: file names that contain a keyword, whole-word content matches, and
declarations whose name parts match (so `retry` finds `computeRetryDelay`). The fast model then ranks them, and the
result is a table (`span` as `path:line`, `why`) of at most ten places, best first. With `askModelCalls` of 2 (default)
the model also extracts the keywords; 1 only ranks. If the model cannot answer, results are ordered by match score
and the summary says so. Budgets: `askMaxCandidates` (30), `askMaxBytes` (4 MiB read), `askBudgetSeconds` (30) and
`askModelCalls` (1-2, default 2); a search that runs out of one returns what it has and names the budget. Only workspace files
are read; `node_modules`, `.git`, symlinks, root `.gitignore` patterns (no negation or nested files), files over
`maxFileBytes` and private names (`.env*`, `.envrc`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `*.tfstate*`,
`.npmrc`, `.netrc`, `.pypirc`, `.git-credentials`, `.docker/config.json`, and the `.ssh`, `.aws`, `.gnupg`, `.kube`, `.azure` and
`.config/gcloud` folders) are skipped. A cancelled question makes no further model call. Files in
ignored folders still count toward the 20000-file walk.

## Diagnostics for edited files

`code.diagnostics` also takes a glob or `*` as `file` (workspace scope, at most `diagnosticsMaxFiles` files, with a note when cut), and `files` (workspace-relative paths, at most `diagnosticsMaxFiles`, default 10, 1–20;
more is refused), `severity` (`"error"` hides warnings, hints and info; default `"all"`) and `onlyNew`. This is the
action a client or the runtime calls after an edit or write to see what the edit broke:

```json
{
  "files": ["src/a.ts", "src/b.ts"],
  "onlyNew": true,
  "severity": "error",
  "language": "typescript"
}
```

The result is the usual diagnostics table (`type: "diagnostics"`, `summary`, `count`, `truncated`, `columns`
`["file","line","severity","message"]`, `rows`), merged across the files and sorted by file. With `onlyNew` the package
compares each file with what its previous check of that file saw (same severity and message, any line) and returns only
what is new; `summary` reads "No new diagnostics" when nothing is. Call once with `onlyNew: false` before editing to
record the baseline; without a baseline every finding is new. The memory lives in the package process. A file that
cannot be checked (outside the workspace, unsupported language, server unavailable) fails the whole call with the file
named. The slash command and transcript rendering belong to the client; this package never runs by itself after an edit.

### After the agent's own edits

`diagnosticsOnWrite` and `diagnosticsOnEdit` (both off by default) make the package check, by itself, the files the
agent changed. The host tells the package only that a write or an edit finished (never the path), so while either
setting is on the package watches the workspace folder (`fs.watch`, skipping `.git` and `node_modules`) to
learn which files changed while that call ran. On the run's next model request the language-server errors of each
changed file (at most `diagnosticsMaxFiles`) are added as one instruction of at most 20 lines. A call that wrote follows
the first setting, a call that edited (a patch set included) the second; with both off nothing is watched. The
watcher starts with the package when a setting is on; turning one on later starts it at the next model request or
finished write or edit, so an edit made just before that is not noted. A file is checked only if it is still inside the workspace
once symlinks are resolved. A failed watcher is retried with a growing delay (1 s up to 1 min).

Which run changed a file is a guess from timing: a call's window runs from 200 ms before it started to 300 ms after
it finished, and every change in the window counts. A file another process (a build, an editor) changed in that window
can be checked too. With `diagnosticsSubagentEdits` off, the main run skips changes heard while another run's own
window was open, which also drops its own edit made in the same few hundred milliseconds. On Linux, which has no
recursive watcher, each top-level folder is watched on its own, so a `node_modules` nested deeper is still watched
(its events are ignored). `diagnosticsDedupe` (on) reports only errors not
reported before for that file in the session; off repeats a changed file's errors every time.
`diagnosticsSubagentEdits` (on) also checks what a subagent changed, for that subagent's next request; the host
reports a subagent's finished calls like the main run's. `diagnosticsBudgetMs` (3000, 200-4000) bounds the wait; a file
not checked in time, in a language with no server (TypeScript and JavaScript use the bundled service; add
`serverPresets` for others) or that failed is skipped silently. The note arrives with the next request, not inside the
tool result. These settings add no hook before a tool call: reads still run in parallel and no write or edit is
refused because of them.

### `/diagnostics`

`/diagnostics [files...] [--all] [--new]` shows the same check in the **Diagnostics** panel: a summary line, then a
section per file with a row (line, severity, message) per finding. It does not call the model.

- No files: the configured workspace is checked (TypeScript and JavaScript through the compiler's own project API, with the workspace tsconfig or jsconfig, or every source file without one). With files: those files (at most `diagnosticsMaxFiles`).
- Errors only by default; `-a` / `--all` adds warnings, info and hints.
- `-n` / `--new` shows only what is new since the last check of those files (by this command or the tool), so it
  needs file names. A file name cannot contain a space.
- A bad option or an unreadable file is said in the panel; nothing is changed on disk.

## Syntax repair after an edit

With `syntaxRepair` on (off by default; applies when the package starts) the package notes each file the agent is
about to write or edit, and on the run's next request compares it with the result. If the edit left a syntax break
that was not there before, it asks the **fast model role** (`model.background`, under the run's own admitted
profile and model snapshot; no other permission) to repair only the broken region: the lines the edit changed plus
the error's lines, at most `syntaxRepairMaxLines` (30; a larger region is only reported). The fix is accepted only if
the file then parses and the fix is not simply the pre-edit text; it is applied as an ordinary host write, shown for
approval like any write, and the agent is told "Repaired syntax at file:line". A fix that reverts the edit, still
breaks or cannot be written is rejected and the break is reported with its location for the agent to fix. One attempt
per edit; a valid edit, a language without a checker, or the setting off makes no model call.

TypeScript and JavaScript are parsed by the bundled compiler. Other languages use their tree-sitter grammar when it is
already cached (never downloaded for this) and otherwise the bracket scanner, which finds only unbalanced brackets.
While the setting is on, the hook before calls makes reads run one at a time and the host refuses a write or edit over
8192 characters, as with `outlineOnRead`.

## Fix all (diagnostics panel)

With `diagnosticsFixAll` on (off by default) the `/diagnostics` panel shows a **Fix all** button; nothing runs until it
is pressed. A press collects the workspace's errors and warnings, groups them by file (weighted by severity, worst
first), asks you to confirm (the file and finding counts; Cancel starts nothing), and starts one read-only `fixer` helper per file, at most `diagnosticsFixMaxFiles` (5) files and
two at once, also bounded by the host's helper limits (more files than those allow is
refused before any helper starts). Helpers are children of the pressing run, so they stay bound to its profile and
session, one fleet per session at a time. A helper only proposes edits; the package writes each file through the
host's write approval, and a refused write, a failed helper, or a file changed meanwhile leaves that file as it was
while the others carry on. The panel lists every file with its state. Every helper is a model call on the profile's
`fixer` role (the package suggests one; bind it in the profile).

## Language servers on demand

Languages beyond TypeScript and JavaScript run on a language server you already have installed. The
language of a file comes from its extension, and a server starts only when a file of that language is
used by a tool (or an edit check); nothing starts at install or at session start, and nothing is ever
downloaded or installed. A missing program is reported with the name and the places searched.

Presets (`id`: program and arguments; python has three, and the first installed one of a language is used):
`go` `gopls serve`, `python` `pyright-langserver --stdio`, `basedpyright` `basedpyright-langserver --stdio`, `pylsp`,
`rust` `rust-analyzer`, `c` and `cpp` `clangd`, `java` `jdtls`, `ruby` `ruby-lsp`, `lua` `lua-language-server`,
`zig` `zls`, `bash` `bash-language-server start`, `yaml` `yaml-language-server --stdio`, and `json`, `css`, `html`
(`vscode-*-language-server --stdio`). The program is looked up on `PATH`, `~/go/bin`, `~/.cargo/bin`,
`~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin` and run by its resolved absolute path with only `PATH`
(those folders) and `HOME` in its environment, so scripted servers and their caches work. A server in your own
`servers` configuration for the same language wins over its preset and needs no question.

Consent: `serverPresets` (blank by default) lists the presets you approve; a listed one starts without
asking. For any other known preset whose program is installed, the first use asks (a dialog showing the
exact command line) and the server starts only if you agree; the answer is remembered until the package
restarts. `serverPrompt` (on by default) turns that offer off: with it off only listed presets and your
`servers` file can start a server. Checks that run by themselves (the after-edit notes, `/diagnostics`)
never ask: they use a server only if it is listed or you already agreed in this session, and skip the file
otherwise. Declining refuses the request and starts nothing. Presets add convenience only: the cards still
mark these servers as candidates, and only the TypeScript service is bundled.

Project servers: `localBinaries` (on by default) looks in the workspace's `node_modules/.bin`, `.venv/bin`,
`venv/bin` and `vendor/bin` before the machine-wide folders, so the server matches the repository's own
version. `projectServers` (on by default) reads `.sypi/lsp.json`,
`{"servers": {"<language>": {"command": "...", "args": []}}}`; `command` is an absolute path, a path relative to
the workspace, or a name looked up as above. Its entry replaces the preset for that language, always asks
before it starts (a repository file can name any program), and unknown keys or bad entries are ignored
with a message. `code.servers` lists each language server (running, starting, failed, idle, not installed;
pid, workspace root, last error); with `action: "reload"` (and optional `language`) it stops one server
or all so the next request starts a fresh one.

## Push-only diagnostics

Many servers only publish diagnostics after a file is opened or saved. For a server that does not answer
`textDocument/diagnostic`, the package sends `didOpen` and `didSave` (with the text), then waits for
`publishDiagnostics` for that file: until the first publication and a short quiet period, at most
`diagnosticsPushWaitMs` (2000, 100–10000). A server that publishes nothing in time fails the check with that
setting named, so a silent server is never read as a clean file. This is also what the after-edit notes
and `code.diagnostics` with `files` use for these languages.

## Hover, implementations, code actions, rename and file moves

`code.hover`, `code.implementation`, `code.type-definition` and `code.actions` are read-only and use the position
arguments above (TypeScript and JavaScript use the bundled service, except `code.actions`: use `code.ast-edit`
there). Hover returns text (cut at 8000 characters); the other two return matches like definition.
`code.actions` lists the language server's actions as a numbered table (`#`, kind, title); the server is sent the
diagnostics on that line so its quick fixes appear.

The three tools that change files ask consent on every call, and every file is shown to the person as a diff and
written only once they approve it (the same guarded `workspace.write` as structural rewrite; a file that changed
since the server answered is refused):

- `code.rename-apply` (position and `name`) renames the symbol and writes every file the server edited.
- `code.apply-action` (position and `choose`: a number from `code.actions`, or a title or part of one that matches one
  action) applies that action's edit, resolving it with the server first when it is lazy. An action that only runs a
  server command is refused.
- `code.rename-file` (`file` and `to`, inside the workspace and not existing) asks the server (`workspace/willRenameFiles`)
  for the import edits, asks the person to confirm the move, writes the edits one approved diff at a time, and moves
  the file only when every edit was written. A server that offers no file-rename edits just moves the file after the
  confirmation. TypeScript and JavaScript use the bundled service for the edits.

Limits: the move itself is not a host effect, so it happens inside this package after that confirmation rather than
through a host write; server resource operations in an edit are refused; command-only actions are not run.

## Workspace map

`repoMap` (off by default) adds one instruction to each request of the main run: the most-imported TypeScript and
JavaScript files of the workspace with their exported symbols, ranked by how many files import them and cut to
`repoMapBudget` tokens (1000, 200–8000; about four bytes per token). It is read with the bundled parser from at most
1500 files within three seconds, cached for a minute, and never sent by this package anywhere but into the request.

## Results

Every tool returns a typed result the client draws as a card, never a JSON string: hover is text, implementations and type definitions are matches, code actions a numbered table, the edit tools a summary of what was written or refused, diagnostics are a
table (file, line, severity, message) sorted by file, definition and references are matches at their
lines, symbols are a file tree, `code.ast-edit` lists refactors as a table, and `code.rename` and
`code.ast-edit` proposals are a diff plus the exact edits (`path`, `start`, `length`, `oldText`,
`newText`) to apply through the managed edit tool. The diff may be shortened; the edits never are.
