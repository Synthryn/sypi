# Profile configuration

Profiles keep your working defaults together: model selection, effort,
permissions, theme, and optional capabilities. Use `/profile` for guided
editing; it validates values and helps you keep changes scoped to the active
profile.

Global profile files live under the sypi state root. A trusted project may add
a limited `.sypi` override. Unknown or invalid settings do not expose secrets
and should be corrected through the profile surface.

See [Profiles](../concepts/profiles.md) for precedence and
[Permissions](../concepts/permissions.md) for authority settings.
