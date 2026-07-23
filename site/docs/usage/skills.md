# Skills

`jardopi-skills` uses Pi's native skills machinery, pinned to two jardopi
roots: the user root `~/.pi/agent/jardopi/skills/<skill>/SKILL.md` and the
project override `.pi/jardopi/skills/<skill>/SKILL.md` (the one in-repo path
jardopi reads, and only in a trusted project).

```text
/skills                  # interactive toggle picker (enter toggles, esc closes, /reload applies)
/skills enable <name>    # per-skill toggle, persisted to the active profile
/skills disable <name>
/skills on|off           # global switch (Pi's native enableSkillCommands setting)
```

Per-skill `disable-model-invocation` still works: the skill stays out of the
system prompt but remains invokable via `/skill:<name>`.
