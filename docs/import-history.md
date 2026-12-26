# Import conversation history

```
sypi --import-history <product> <session-file>
```

`<product>` is `claude-code`, `codex`, `omp`, `dsh` or `opencode` (the products below). Without `--state-directory` it uses SyPi's own. The command copies **one
session** into a new namespace `import-<uuid>` under `<dir>/imported-history/` (owner-only,
0700/0600) and prints a report. Choose the file yourself; SyPi does not scan your agent homes.
Importing the same file again reports `Already imported` and creates nothing.

| Product     | Typical session file                                                 | Format notes                                                                                         |
| ----------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/projects/<project>/<session>.jsonl`                       | JSONL; `uuid`/`parentUuid` give the branch tree; each line may record the CLI `version`              |
| Codex       | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`                       | JSONL `{timestamp,type,payload}`; linear; `session_meta.cli_version` when present                    |
| OMP         | `~/.omp/agent/sessions/<project>/<session>.jsonl`                    | JSONL; `id`/`parentId` give the branch tree; read like Pi sessions                                   |
| DSH         | its session `*.jsonl` (header `type: session` with `createdAt`)      | JSONL `{type,data}` event log, versions 2-4; only user, assistant and tool-result events are read    |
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

## From the session library

The library's **Import** button takes the path of one Claude Code, Codex, OMP or DSH session file
(the format is detected from the file; you pick the file, nothing is scanned). The file is only
read. It is copied into a **new ordinary session** that appears in the library with a readable
transcript: the branch ending at the last record, as stored text and tool cards. Nothing in it is
executed again; a tool call with no recorded result is shown as text saying so, never as a result.
A new message in the copy continues from that stored text, not from the original provider state.
The copy records no workspace folder, so it sits under "No folder" when sessions are grouped by
worktree. OpenCode is imported with `sypi --import-history` only. Importing the same file twice makes two copies.

## Grouping the library by worktree

`library.groupByRepository` (off by default) puts a header over the sessions of each git worktree,
worktrees of one repository next to each other, in the library's usual order inside each group.
A session's worktree is read from the folder it was recorded in (`.git` entries only; no git
command runs).
