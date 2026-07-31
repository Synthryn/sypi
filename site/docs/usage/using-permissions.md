# Using permissions

Run `/permissions` to inspect and change rules for the active profile. Rules
can allow, deny, or ask before a model action runs. The interactive surface lets
you review a rule before saving it; without an interactive UI, use the
read-only status information to understand the active policy.

Choose a cautious posture when a repository is unfamiliar. A saved allowance
should be as narrow as practical and reviewed when the task changes.

The temporary bypass command is for deliberate recovery only. It affects the
current session and should be turned off as soon as the exceptional task is
complete. It does not make extensions or untrusted project code safe.

See [Permissions](../concepts/permissions.md) for the approval model and safety
limits.
