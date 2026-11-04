# TypeScript / JavaScript

- **Status:** Admitted.
- **Server:** the TypeScript language service from this package's runtime dependency,
  in a lazy child process (`src/server.ts`). No download beyond installing the package.
- **Languages:** `typescript`, `javascript` (tsconfig-driven; `allowJs`).
- **Tools:** diagnostics, definition, references, symbols, rename, AST refactors.
- **Edit contract:** proposals are `{file,start,length,oldText,newText}`. Each is
  computed from the text the service analysed and stamped with that text's digest;
  the backend discards the whole answer when any named file no longer has that digest.
- **Evidence:** `test/application.test.ts` (consent, proposals, reaping),
  `test/session.test.ts` (stale analysis refused).
