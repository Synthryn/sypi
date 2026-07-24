# CLAUDE.md — jardopi

@AGENTS.md

All project doctrine — design laws, storage model, comment standard, the gate, UX contract, commit conventions — lives in [`AGENTS.md`](./AGENTS.md). Read it before writing code here; it binds every agent and human in this repo.

This file is a pointer, not a second rulebook. It exists only so harnesses that auto-load `CLAUDE.md` but not `AGENTS.md` still pick up the rules. Keep it thin: a rule written here instead of in `AGENTS.md` is one some agents will never see, and duplicated bytes get injected twice.
