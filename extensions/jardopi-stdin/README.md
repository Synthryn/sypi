# jardopi-stdin

Pipe a command's output straight into the session as its first turn, no copy-paste round-trip: `cat error.log | pi`, `git diff | pi`, `pytest 2>&1 | pi`. On `session_start`, when stdin is a pipe (not a TTY) and carries content, this extension reads it once and delivers it as the opening user message. Zero model tokens, no tool on the model surface (L2), no state written anywhere (L3) — just the Unix-native `cmd | agent` gesture.

It only acts in interactive `tui` mode where Pi leaves piped stdin unconsumed; in `rpc`/`json`/`print` the host owns stdin as its own protocol channel, so it no-ops. An interactive terminal is never touched (no blocking on, or consuming of, keyboard input). The read is capped at 128 KB (a stray multi-MB pipe can't flood context, truncation is noted) and time-bounded so a never-closing pipe (`tail -f | pi`) can't hang startup. Empty or whitespace-only pipes do nothing.
