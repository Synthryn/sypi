# Extension permissions

Extension code runs in-process with the user's own permissions. It can read and write any file the user can, run shell commands, and use the network. SyPi does not sandbox it. An extension you install is code you run with your own privileges, so install sources you trust.

## What the gates cover

Three gates exist. None of them limits what extension code can do. They decide whether the extension loads and runs at all.

**API range gate.** The package declares `sypi.extensionApi`. The host checks the range before it imports the module, on every load. A missing, malformed, unreadable, or incompatible declaration fails closed: the extension does not load. The refusal names the remedy:

```
tally needs extension api >=0.2 <0.3 but this build is 0.3 - update the extension, or run a build in its range
```

**Enable gate.** The active profile's `extensions` block decides what runs among what is installed. `enabled` is a whitelist; `disabled` is a blacklist; an absent gate means enabled. A disabled extension never loads. See [Extension lifecycle](extension-lifecycle.md) for the gate shape.

**Project-trust scope.** An install into project scope requires project trust. The package manager refuses otherwise: `project is not trusted; refusing to access project package storage`. A project-scoped install lands under `<cwd>/.sypi/` and loads only while the project is trusted.

## The audit log

The host records extension actions that no approval gate observes. The log is append-only JSONL at `~/.sypi/audit/audit.jsonl`. Each record names the extension that acted.

| Kind                  | What it records                                                             |
| --------------------- | --------------------------------------------------------------------------- |
| `exec`                | the command, the arguments, and the working directory of a `sypi.exec` call |
| `exec_result`         | the exit code, whether it was killed, and the duration                      |
| `exec_error`          | the error text and the duration                                             |
| `provider_register`   | the provider name, the base URL, and the config keys, never their values    |
| `provider_unregister` | the provider name                                                           |
| `provider_hook`       | which provider-traffic hook registered                                      |
| `gate`                | every tool-call authority decision                                          |
| `posture`             | every change to the authority in force                                      |

The provider-traffic hooks are `before_provider_headers`, `before_provider_request`, and `after_provider_response`. Registering one is what gets recorded; the values passing through them never are.

The log is visibility, not enforcement. It never records a credential value.

## The one gated distinction

Model-facing tool calls go through tool authority. The agent loop authorizes each call the model asks for, with the approval policy, the ceilings, and the audit record applied. A tool you register goes through the same authority a built-in tool does. Your `execute` runs only after the authority allows the call, on the exact argument object it receives.

The extension's own in-process code does not go through that authority. A command handler, an event handler, or a tool body reaches `node:fs`, `node:child_process`, and the network directly. The authority does not observe extension code.

## Reduce the risk

- Install the smallest package that does the job.
- Install only the entries you declared, and nothing else.
- Review the source before you install or update.
- Keep the declared `extensionApi` range narrow, so a later build cannot load the package against a contract it never ran on.
- Prefer the host channels: `sypi.exec` for commands, `ctx.safeHttpGet` for network reads, and `withAuthorizedProjectWrites` for project writes.
- State any account, API key, or outside program in the README and the package metadata, so install discloses it before consent.

## Next

- [Extension API](extension-api.md) — the import surface and the version contract
- [Extension lifecycle](extension-lifecycle.md) — load, registration, and the enable gate
- [Install an extension](install-an-extension.md) — what an install records and refuses
- [Security](../about/security.md) — how SyPi protects a session
