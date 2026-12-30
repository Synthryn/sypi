# Export

Adds `/export`, which writes the current session as a self-contained HTML page or Markdown file inside the workspace. It makes no network request.

## Install

```sh
sypi --plugin install export
```

Or open `/plugins` in a session, choose **Export**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Use

`/export [path] [--format html|md]` previews, then (on approval) writes the current session.

- **Format:** `html` (default) or `md`. A `.md`, `.html` or `.htm` path chooses the format; a conflicting `--format` is refused. A path without an extension gets the chosen one.
- **Path:** relative to the workspace, or absolute but still inside it. The default is `sypi-exports/session-<time>-<session>.<ext>`. Paths outside the workspace (also through symlinks) and existing files are refused; nothing is overwritten. Paths cannot contain spaces.
- **Preview and approval:** the command only builds the export and shows the target, size, entry count, how many strings had secrets masked, and an outline of the conversation. Nothing is written until you press **Write file**; **Discard** drops it. Files are created with mode 0600.

## What is exported

Messages in order (Markdown rendered in HTML), each tool call joined with its result as a collapsed card (`<details>`), and a line diff for every `edit` whose file was read or written earlier in the same session. When no earlier copy is known the new text is shown instead. Tool output is cut at 6000 characters.

The HTML page is a single self-contained file: inline CSS, light and dark through `prefers-color-scheme`, server-side code highlighting, no script, no font, image or link fetched, and a restrictive content security policy. Every character of the conversation is escaped; only `http(s)` and `mailto` links survive.

## Secrets

Every message, tool input, tool output and diff passes through SyPi's redaction service (the same patterns as the transcript surface) before rendering. Redaction runs on the copy that is written; the session itself is unchanged. In a tool card for a secret file (`.env*`, `.netrc` and the other built-in names) every value is masked, in the output and the diff. This package cannot know the extra patterns or secret-file globs you add in SyPi settings, nor the secrets the runtime has stored; review the preview and the file before sharing.

## Authority and data access

The manifest requests only `presentation.publish`. The host's `session.read` gives only capped user and assistant text, so the package reads this session's conversation records read-only from the runtime's `journal.sqlite` (located next to the package's own state directory) and writes the approved file itself. As an official plugin its process is not confined, also with `plugins.sandbox` on. This package reads only the current session's records and writes only the one previewed, still-free path inside the workspace after a button press. A change to the journal's conversation table layout needs a matching package release.
