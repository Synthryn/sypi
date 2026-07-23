# Effort (Thinking Level)

`jardopi-effort` sets which of Pi's seven thinking levels (`off`, `minimal`,
`low`, `medium`, `high`, `xhigh`, `max`) is active, persisted per profile.

```text
/effort            # picker - lists levels the current model supports, current preselected
/effort <level>    # set + persist
```

The saved level re-applies on session start, on profile change, and after a
model change (re-clamped to the new model's capabilities).
