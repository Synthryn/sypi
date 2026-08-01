# sypi-profile

Active-context switcher behind Settings Profiles. Profiles are JSON files under
`~/.sypi/profiles/`; a trusted project can pin one with `.sypi/profile` and layer
policy with `.sypi/profile.json`. `/profile` is the compatibility deep-link into
the same centered picker and editor reached from Settings. Rows show effective
values with profile, trusted-project, or code-default provenance. Global
appearance stays in Settings; profiles own context policy such as extensions,
skills, MCP servers, model, effort, permission ruleset, and commands.

The new-profile row is the empty state. Duplicate, delete, and reset validate
names and preserve recoverable backups. `/profile <name>` remains the scriptable
switch path. Profile writes use core `writeProfile`; extension activation is
synchronized before reload because filtering is evaluated only at reload time.
The extension never gates itself, so the picker remains recoverable.
