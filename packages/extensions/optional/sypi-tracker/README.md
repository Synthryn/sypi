# sypi-tracker

Optional GitHub Issues access through one `tracker` tool. It shells out only to the user's
authenticated `gh` CLI; no credential passes through SyPi. Install requires npm, GitHub CLI
on PATH, and a GitHub account authenticated with `gh auth login`. Profile settings are scoped
under `tracker`: `backend` currently accepts `github`, `repo` optionally pins `owner/repo`, and
`readOnly` defaults to `true`. Writes appear only in a session registered with `readOnly: false`.
