# Import conversation history

```
sypi import-history --state-directory <dir> <product> <session-file>
```

`<product>` is `claude-code`, `codex`, `pi`, `oh-my-pi` or `opencode`. The command copies **one
session** into a new namespace `import-<uuid>` under `<dir>/imported-history/` (owner-only,
0700/0600) and prints a report. Choose the file yourself; SyPi does not scan your agent homes.
Importing the same file again reports `Already imported` and creates nothing.

| Product     | Typical session file                                                 | Format notes                                                                                         |
| ----------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/projects/<project>/<session>.jsonl`                       | JSONL; `uuid`/`parentUuid` give the branch tree; each line may record the CLI `version`              |
| Codex       | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`                       | JSONL `{timestamp,type,payload}`; linear; `session_meta.cli_version` when present                    |
| Pi          | `~/.pi/agent/sessions/<project>/<timestamp>_<id>.jsonl`              | JSONL with a `session` header (`version` 1–3); `id`/`parentId` tree from version 2                   |
| Oh-My-Pi    | `~/.omp/agent/sessions/<project>/…jsonl`                             | Same session format as Pi                                                                            |
| OpenCode    | `<data>/opencode/storage/session/<project>/<id>.json` (JSON storage) | The importer also reads that session's `message/` and `part/` files; SQLite storage is not supported |

Formats follow each product's public documentation and observed session files; they are
matched by structure. The report states the recorded version and whether it is `declared` by
the source or `shape-only`, and lists every record kind that was not imported. Unrecognised
content is counted, never guessed.

## What is copied

- Messages, tool calls, tool results and the branch structure (parent links), with timestamps.
- Visible reasoning text. **Provider-opaque state** (signatures, encrypted or redacted reasoning,
  provider metadata) is **not** carried over: a `nonportable` marker records the provider, kind
  and size only.
- Attachments whose bytes are embedded in the source are stored by SHA-256. Attachments that
  point at a file or URL are labeled `reference-only` and absent ones `missing`; nothing is
  fetched or recovered.
- Provenance: product, format and version, source file name/size/SHA-256, source session id,
  working directory, counts and diagnostics.

## What is never done

- No historical tool, command, hook, agent or extension is run; a call with no recorded result
  stays **unresolved** and is listed (`tool-result-missing`). No result is invented.
- Imported records are stored outside the live conversation journal and are never admitted into
  a model request. They cannot be resumed as a live session by this command.
- Hooks, extension entries and agent definitions are reported as **executable references** with a
  proposal only. Hooks and extensions have no automatic conversion (the definition is not read or
  kept). Tool use that matches an optional catalog package (`subagents`, `plan`, `search-fetch`)
  names it; install it yourself from Plugins → Browse after review. Nothing is installed or
  enabled.
- The source is opened read-only without following links and is left byte-identical.

Limits: 64 MiB per source, 8 MiB per attachment, 100,000 records, 500 diagnostics.
