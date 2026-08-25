# Save a session as HTML

Turn a session into one HTML file you can open in a browser or send to someone.

```
/session
```

Choose **export**, then leave the destination empty.

```
session exported to: sypi-session-2026-08-05T09-12-44-031Z_0198f2c1-2b40-7a1e-9f10-6a3c4d5e6f70.html
```

The file lands in the folder you started SyPi in. Open it in any browser. It needs no server and no network.

## Choose the file name

Choose **export** from `/session`, then enter the destination:

```
~/Desktop/parser-rewrite.html
```

Any path that does not end in `.jsonl` is treated as the HTML output path.

## Export from the command line

```bash
sypi session export 0198f2c1
```

```
Exported to: sypi-session-2026-08-05T09-12-44-031Z_0198f2c1-2b40-7a1e-9f10-6a3c4d5e6f70.html
```

The first argument is a session id, an id prefix, or a path to a `.jsonl` file. A second argument names the output:

```bash
sypi session export 0198f2c1 review.html
```

`--mode json` prints a machine-readable receipt instead of the line above:

```json
{
  "schemaVersion": 1,
  "command": "session.export",
  "session": {
    "id": "0198f2c1-2b40-7a1e-9f10-6a3c4d5e6f70",
    "path": "~/.sypi/profiles/trusted/sessions/--Users-you-projects-app--/2026-08-05T09-12-44-031Z_0198f2c1-2b40-7a1e-9f10-6a3c4d5e6f70.jsonl",
    "cwd": "/Users/you/projects/app",
    "name": "Fix storage test",
    "created": "2026-08-05T09:12:44.031Z",
    "modified": "2026-08-06T07:13:10.000Z",
    "messageCount": 2,
    "firstMessage": "Fix the failing test in packages/storage"
  },
  "outputPath": "review.html"
}
```

`--export` does the same from a session file without opening a session:

```bash
sypi --export ~/.sypi/profiles/trusted/sessions/--Users-you-projects-app--/session.jsonl out.html
```

```
Exported to: out.html
```

SyPi exports and exits. The second argument is optional.

## What is in the file

One self-contained page. Styles, scripts, the syntax highlighter, and the session data are all inlined, so the file works offline and survives being emailed.

The page has two halves:

- A sidebar holding the session tree, with a search box and the same five filters as `/tree`: `Default`, `No-tools`, `User`, `Labeled`, `All`.
- The transcript, with tool calls, tool results, diffs, and images rendered the way the terminal interface renders them. Click an image to enlarge it.

An export made from inside a session also carries the system prompt and the tool definitions that were active. An export made with `sypi session export` or `--export` reads only the session file, so it carries neither.

The colours follow the theme that was active when you exported.

**The file holds everything the session holds.** Prompts, file contents the agent read, command output, and anything a tool printed. Read it before you send it.

## Export the raw session instead

Choose **export** from `/session`, then enter a `.jsonl` destination:

```
backup.jsonl
```

An output path ending in `.jsonl` writes the session data rather than a web page. SyPi writes a fresh header and the entries along the current branch only, re-chained into a straight line. Other branches are left behind.

That file is what the `/session` board's **import** action and `sypi session import` read.

## Bring a session file back

```bash
sypi session import ./backup.jsonl
```

```
Imported session 0198f2c1-2b40-7a1e-9f10-6a3c4d5e6f70
```

The file is copied into the session directory for the current folder, under its own name. The original is not moved. `--session-dir <path>` copies it somewhere else.

Inside a session, run `/session`, choose **import**, and enter the JSONL path. SyPi asks before replacing the session you are in:

```
import session
replace current session with ./backup.jsonl?
```

## If the export fails

**`Nothing to export yet - start a conversation first`.** The session file is written on the first reply from the agent. Send a message and wait for the answer.

**`Cannot export in-memory session to HTML`.** The session ran with `--no-session`, so there is nothing on disk to export.

**`Session not found: <value>`.** The id or prefix matched nothing. Run `sypi session list --all` and copy an id.

**`Session already exists: <path>`.** An import will not overwrite a session of the same file name. Rename the input file, or point `--session-dir` at another directory.

**`Session file is not a valid SyPi session: <path>`.** The first line was not a session header. Only files SyPi wrote can be imported.

## Next

- [Resume, fork, and branch a session](resume-fork-and-branch-sessions.md) — find the session id you want to export.
- [Slash commands](../reference/slash-commands.md) — `/report` files a bug instead of sending the whole transcript.
- [Where SyPi keeps your files](../configure/where-sypi-keeps-your-files.md) — the session directory an id resolves to.
