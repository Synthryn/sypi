# Optional code intelligence

This separately installed package adds six individually consented model tools:
`code.diagnostics`, `code.definition`, `code.references`, `code.rename`,
`code.symbols`, and `code.ast-edit`. Core does not include this package or its
TypeScript dependency. Installation does not select tools or grant invocation.

## Build and install

Build core first (`npm run build` at the repository root). In this directory run
`npm install --ignore-scripts --no-audit --no-fund --package-lock=false`, then
`npm run build` and `npm run pack`. Review the resulting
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

TypeScript/JavaScript use a lazy child process running the TypeScript language
service from **this package's runtime dependency**, not a global compiler. It
loads the workspace tsconfig (or inferred source files without one). Other
languages require an explicit executable/argument array speaking LSP over stdio;
missing configuration refuses the request, with no fallback installation or
network access. External commands are trusted user configuration, not tool input.
No server starts before first use. Disable/removal shuts down owned server
children; cancelling or exceeding the 15-second request deadline awaits supervised
process-group retirement and reconciliation before rejecting the request.
Later explicit requests start a fresh server. No automatic retries or background indexing in core.

## Tool arguments and edit proposals

`file` is relative to the configured workspace (absolute in-workspace paths also
work); offsets and range ends are zero-based UTF-16 indices, not line numbers.
`language` defaults to `typescript`; use `javascript` for JS or the configured
external language key. Diagnostics accepts an optional file; symbols takes
`query`. Definition/references take file and position. Rename also takes `name`.

Every successful result is `{ "json": "..." }`, containing JSON language-service
results. Rename and AST refactors return proposals only, never direct writes.
TypeScript proposals contain `file`, `start`, `length`, `oldText`, `newText`.
Apply them using the host's ordinary core `edit` tool, with its **separate managed
file-edit consent**. Re-read before applying a stale proposal; invocation consent
is not edit consent. External rename returns the server's LSP WorkspaceEdit;
resource operations are not executed. AST edit without `refactor`/`action` lists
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
pull diagnostics requires LSP 3.17 `textDocument/diagnostic` or
`workspace/diagnostic`; push-only diagnostics are not consumed. Client effects,
server-initiated edits, dynamic registration and external AST refactors are not
supported. External results preserve server-native URI/range shapes. This package
does not promise atomic multi-file edits or automatic edit application.
