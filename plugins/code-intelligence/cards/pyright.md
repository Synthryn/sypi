# Python (pyright)

- **Status:** Candidate, not admitted. No Python support is claimed.
- **Configuration key:** `python`, e.g. `{ "python": { "command": "/absolute/bin/pyright-langserver", "args": ["--stdio"] } }`
- **Provisioning:** user-installed; owner decisions A04/A07 must approve running it.
  The package does not download it.
- **Required before admission:**
  1. Initialize over stdio and answer pull diagnostics (`textDocument/diagnostic`).
  2. Answer `textDocument/rename` with versions equal to the `didOpen` version for open
     `.py` documents and `null` for documents it reads itself.
  3. A fixture run showing a rename answered against a superseded version or a file saved
     mid-request is discarded and the next request succeeds on the same server.
  4. Cancellation reaps the server and every descendant it started.
- **Out of scope:** AST refactors (TypeScript/JavaScript only), server-initiated edits,
  dynamic registration, indexing caches managed by this package.
