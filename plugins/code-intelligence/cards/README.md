# Language server cards

One bounded card per language server. A language is supported only when its card
says **Admitted**; the package makes no universal-language claim. Admission needs the
checks listed in each card, passing against the real server, plus owner decisions
A04/A07 for provisioning and executing that server. The package never downloads or
installs a server; the user configures an absolute executable in the user-owned
`code-intelligence.json` (see the package README). The ready-made presets for other servers
(java, ruby, lua, zig, bash, yaml, json, css, html, basedpyright, pylsp) have no card: they are launch
conveniences behind consent, not admitted languages.

Common contract for every external server (enforced in `src/backend.ts`):

- `didOpen` carries a per-document version that increases whenever the saved
  content changed, so a server never sees two different texts under one version.
- A `textDocument/rename` answer is discarded as stale when it names a version other
  than the one sent, when the opened document changed on disk meanwhile, or when a
  document the server read itself was modified after the request began. The server
  keeps running; the caller simply requests again.
- Cancellation and the 15-second deadline terminate the owned process group; an
  answer arriving afterwards has no pending request and is dropped.

| Card                                              | Status                                         |
| ------------------------------------------------- | ---------------------------------------------- |
| [typescript-javascript](typescript-javascript.md) | Admitted (bundled TypeScript language service) |
| [rust-analyzer](rust-analyzer.md)                 | Candidate, not admitted                        |
| [pyright](pyright.md)                             | Candidate, not admitted                        |
| [gopls](gopls.md)                                 | Candidate, not admitted                        |
| [clangd](clangd.md)                               | Candidate, not admitted                        |
