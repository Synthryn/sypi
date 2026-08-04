# sypi-report

On-the-fly bug reports for sypi itself (or anything else): `/report <text>` files a
complaint instantly — no interruption — capturing the session context with it (repo,
branch, cwd, active model, timestamp), and bare `/report` opens a Convention-A board
over the open reports where Enter views one, `y`/`c` copies **all** open reports to the
clipboard as paste-ready markdown and archives them (only after the copy succeeds), `n`
files a new one, `d` deletes, and `a` flips to the archived view. Reports live in
`~/.sypi/reports/reports.jsonl` (never in a repo); no tool is
registered, since the model isn't in this loop — the flush is a paste into whatever
session triages the complaints. The package uses the public coding-agent API (report
model, store, workspace, and board components included) and injects its clipboard
(pbcopy/clip/wl-copy/xclip) and git dependencies for testability.
