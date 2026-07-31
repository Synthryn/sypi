# Security

sypi's approvals help you control what a model can do. They are not a security
sandbox and do not make untrusted code safe.

## Approvals

Before a model action runs, sypi evaluates your active permission posture and
may ask for confirmation. The prompt shows the action that will run. A choice
can apply once or become a saved rule for the active profile.

Use a cautious posture for unfamiliar repositories. `suggest` asks more often;
`copilot` permits ordinary workspace edits; `autopilot` permits additional
local project actions. Review a posture before choosing it, especially when a
repository can run scripts during normal development.

Some destructive shell patterns are denied by a safety floor regardless of a
profile rule. This reduces accidental harm but does not replace reviewing an
action's targets and effects.

## Extensions and project trust

Extensions run with your user privileges. They can access files, credentials,
network services, and local programs available to your account, and they are
not constrained by the model approval workflow. Install an extension only from
a source you trust. Read its declared external account, credential, and tool
requirements before installation.

Trusting a project may allow its configured extension code to load. Treat that
decision like running code from the project. Keep automatic project trust off
unless you understand the consequences for your workflow.

## Sandboxing

Where the operating system supports it, sypi can apply a narrow filesystem
boundary to supported child processes. This boundary does not constrain sypi or
in-process extension code, and it may not cover every tool or platform. Use
`/doctor` to see the exact support and mode on your machine.

## Credentials

Profiles hold configuration, not provider secrets. Credentials use the
configured secure storage. Avoid placing tokens in repositories, prompts,
command lines, or extension configuration. If a provider or extension requests
a credential, verify the source and scope before granting it.

## Reporting a vulnerability

Use the repository's private security reporting channel for a suspected
vulnerability. Include a minimal reproduction and redact credentials, tokens,
and personal data.
