# Permissions

Permissions control what the model may do with tools. They help prevent
mistakes and prompt-injection-driven actions; they are not a security sandbox.

The active profile selects a ruleset. A rule can allow, deny, or ask. When a
rule asks, the interactive prompt lets you allow or deny the action once, or
save a future choice. Headless work and subagents do not receive an interactive
prompt, so actions requiring confirmation are denied.

## Choose a posture

Use **Settings → Permissions** to review and change the active posture.

- `suggest` asks before actions that are not already allowed.
- `copilot` permits ordinary workspace edits while retaining confirmation for
  broader actions.
- `autopilot` permits more local project commands. Review this choice before
  using it in a repository you do not trust.

Profiles make the choice repeatable: use a cautious profile for unfamiliar
codebases and a more permissive one only where it is appropriate. See
[Profiles](profiles.md).

## Safety floor

Some destructive shell patterns are denied regardless of a profile rule. This
floor covers operations such as destructive filesystem removal, forced history
rewrites, and disk-wide changes. It is deliberately not a substitute for
reviewing a command before approval.

## Trust and extensions

Trusting a project can allow its configured extension code to load. Extensions
run with your user privileges and are outside the model approval workflow.
Install extension packages only from sources you trust, and read any disclosed
external-account, credential, or tool requirements before installation.

The optional filesystem sandbox constrains only supported child processes on
platforms where it is available. It does not constrain the application or
extension code. Use `/doctor` to see the boundary your current environment can
enforce.

For everyday approval prompts and their remedies, see
[Using permissions](../usage/using-permissions.md).
