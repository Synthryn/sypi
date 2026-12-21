# Session export package

Optional, separately installed `@synthryn/sypi-export`; absent from the core artifact and startup. Requires Node.js 22.22.3+, 24.15+ or 26 and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies and makes no network request.

## Build and install

From a prepared SyPi checkout, run the canonical `pnpm run build` first. Then:

```sh
cd plugins/export
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-export-0.1.0.tgz` and its SHA-256 digest. No restart is required for install or removal.

## Use

`/export [path] [--format html|md]` previews, then (on approval) writes the current session.

- **Format:** `html` (default) or `md`. A `.md`, `.html` or `.htm` path chooses the format; a conflicting `--format` is refused. A path without an extension gets the chosen one.
- **Path:** relative to the workspace, or absolute but still inside it. The default is `sypi-exports/session-<time>-<session>.<ext>`. Paths outside the workspace (also through symlinks) and existing files are refused; nothing is overwritten. Paths cannot contain spaces.
- **Preview and approval:** the command only builds the export and shows the target, size, entry count, how many strings had secrets masked, and an outline of the conversation. Nothing is written until you press **Write file**; **Discard** drops it. Files are created with mode 0600.

## What is exported

Messages in order (Markdown rendered in HTML), each tool call joined with its result as a collapsed card (`<details>`), and a line diff for every `edit` whose file was read or written earlier in the same session. When no earlier copy is known the new text is shown instead. Tool output is cut at 6000 characters.

The HTML page is a single self-contained file: inline CSS, light and dark through `prefers-color-scheme`, server-side code highlighting, no script, no font, image or link fetched, and a restrictive content security policy. Every character of the conversation is escaped; only `http(s)` and `mailto` links survive.

## Secrets

Every message, tool input, tool output and diff passes through SyPi's redaction service (the same patterns as the transcript surface) before rendering. Redaction runs on the copy that is written; the session itself is unchanged. Extra patterns you add in SyPi settings are not visible to this package; review the preview and the file before sharing.

## Authority and data access

The manifest requests only `presentation.publish`. SyPi's host protocol has no session-read or file-write effect, so the package reads this session's conversation records read-only from the runtime's `journal.sqlite` (located next to the package's own state directory) and writes the approved file itself. SyPi does not sandbox arbitrary Node process code; this package reads only the current session's records and writes only the one previewed, still-free path inside the workspace after a button press. A change to the journal's conversation table layout needs a matching package release.
