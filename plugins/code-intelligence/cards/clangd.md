# C and C++ (clangd)

- **Status:** Candidate, not admitted. No C or C++ support is claimed.
- **Configuration key:** `c` or `cpp`, e.g. `{ "c": { "command": "/absolute/bin/clangd", "args": [] } }`, or the
  `c`/`cpp` entry of `serverPresets`.
- **Provisioning:** user-installed; the package does not download it.
- **Required before admission:** the same four checks as the [gopls](gopls.md) card, against `.c`/`.cpp` documents.
- **Out of scope:** AST refactors, server-initiated edits, dynamic registration.
