# @synthryn/sypi-sessions

Optional SyPi extension for automatic session naming.

After the first turn of a new, still-unnamed session, a fire-and-forget
completion on the cheapest reachable model derives a short title and sets it
via `setSessionName` — replacing the native `/name` workflow. Naming runs at
most once per session, never renames a session the user already named, routes
through the host auth and headers, and silently skips when no cheap model is
reachable. The package reads only; it creates no on-disk state.

The title ceiling comes from the `sessions.nameMax` profile setting
(`ctx.readScopedSettings("sessions")`), defaulting to 60; a present but invalid
value falls back to the default.

The legacy `/history` board remains in `extensions/sypi-sessions` (frozen) so
the bundled kit keeps it working until 3.5.
