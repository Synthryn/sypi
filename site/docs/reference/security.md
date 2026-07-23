# Security

Report vulnerabilities via a private GitHub security advisory on the repo,
not a public issue.

## Known dependency vulnerabilities

Tracked via `npm audit`. Fixed where a non-breaking upgrade exists; the rest
are pinned transitively by upstream packages and documented here instead of
papered over with a forced override.

| Package                    | Severity | Path                                                          | Status                                                                                                                                                                                                     |
| -------------------------- | -------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brace-expansion` (<5.0.7) | high     | `@earendil-works/pi-coding-agent` → `minimatch`               | Transitive, pinned by upstream. `overrides` cannot force a fix here without breaking that package's own resolved tree — tracked upstream.                                                                  |
| `protobufjs` (7.5.0-7.6.4) | moderate | `@earendil-works/pi-ai` / `pi-coding-agent` → `@google/genai` | Same as above.                                                                                                                                                                                             |
| `tar` (<=7.5.18)           | critical | `fastembed`                                                   | Fix requires downgrading `fastembed` to `1.0.0` (`npm audit fix --force`), a breaking change to our embeddings dependency. Deferred until `fastembed` ships a fix on `tar` >=7.5.19 without the downgrade. |

Re-run `npm audit` after bumping `@earendil-works/*` or `fastembed` to check
if these clear on their own.
