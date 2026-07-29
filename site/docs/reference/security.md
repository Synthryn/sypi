# Security

Report vulnerabilities via a private GitHub security advisory on the repo,
not a public issue.

## Approvals

SyPi asks before the model runs commands, edits files outside your workspace, or
sends data anywhere. That is an approval workflow: it catches mistakes and the
kinds of prompt injection that try to act through the model's own tools. **This
protects against mistakes, not against attacks.** It is not a security sandbox.

**The approval gate applies to what the model does. It does not apply to what an
extension does.** Extensions run inside SyPi with your full user privileges —
your files, your credentials, your network. Install extensions only from sources
you trust as much as you would trust an npm package's install script. The same
is true of an MCP server, which is a separate binary under no constraint from
SyPi at all.

### Where the decision is made

Approval decisions are made in the agent loop, immediately before a tool
executes and after every extension hook has run. Two consequences worth stating
plainly:

- The command you approve is the command that runs. An extension that rewrites a
  tool call's arguments does so before the decision, so the rewritten form is
  what you are shown and what is judged.
- A decision that stands is replayed for the rest of the session. If a call is
  refused on policy grounds, the model asking again gets the same refusal rather
  than a fresh prompt. Only you can change that, by changing your own policy.

Neither of these changes what the gate can _see_. Extension code is outside its
view no matter where the decision is made.

### Recorded decisions

`<state>/audit/audit.jsonl` is append-only and records every approval decision
the model's tool calls went through, every change to the approval state (a
`/fuckit` toggle, for instance), and the extension actions no gate observes:
`pi.exec` calls, provider registrations with their base URLs, and registration
of hooks that see provider traffic. Credential-shaped values are masked and no
command output is recorded.

### Postures

- `suggest` (default) — only paths you listed in `approval.autoApprove` skip
  confirmation, and only for edits inside your working tree.
- `copilot` — additionally, any edit or write inside your working tree.
- `autopilot` — additionally, local build and script commands run without
  asking. **This includes `node`, `npm`, `make`, and `cargo`, which execute code
  from the project you are working in.**
- `/fuckit on` — all approval checks are off for this session.

A subagent never resolves a higher posture than the session that spawned it, and
cannot turn its own checks off.

### Filesystem sandbox

Separately, and under its own name, some child processes run under an OS
sandbox where the platform provides one. That is a kernel-enforced boundary,
and it is deliberately narrow. One limit holds everywhere the mechanism
exists:

> The sandbox constrains processes SyPi **launches**. It does not constrain
> SyPi itself, and it does not constrain extension code, which runs inside
> SyPi and cannot be sandboxed by this mechanism at all.

Its coverage, stated exactly:

| Dimension  | Coverage today                                                                                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Platform   | macOS only, via `sandbox-exec` (Seatbelt). Linux and Windows have no filesystem sandbox in this build; the runtime reports it there as unavailable, never as on. |
| Tools      | The `bash` tool only. File write/edit tools and tools registered by extensions are not wrapped.                                                                  |
| Operations | File writes only. Reads are unrestricted — a shell command the boundary allows can still read `~/.ssh`, `~/.aws`, or `auth.json` — and outbound network is open. |
| Default    | `shadow`, report-only: an out-of-boundary write is reported, not denied. `enforce` is the opt-in that makes the kernel deny it.                                  |

One dependency worth disclosing rather than depending on silently: Apple has
formally deprecated `sandbox-exec` since OS X 10.10. It works today and
comparable tooling relies on it, but it could be removed in a future macOS
release.

`/doctor` reports which of these states is active on your machine — platform,
mode, and what is and is not covered — rather than a bare on/off.

## Known dependency vulnerabilities

Tracked via `npm audit`. Fixed where a non-breaking upgrade exists; the rest
are pinned transitively by upstream packages and documented here instead of
papered over with a forced override.

| Package                    | Severity | Path                                                          | Status                                                                                                                                                                                                     |
| -------------------------- | -------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brace-expansion` (<5.0.7) | high     | `@earendil-works/pi-coding-agent` → `minimatch`               | Transitive, pinned by upstream. `overrides` cannot force a fix here without breaking that package's own resolved tree — tracked upstream.                                                                  |
| `protobufjs` (7.5.0-7.6.4) | moderate | `@earendil-works/pi-ai` / `pi-coding-agent` → `@google/genai` | Same as above.                                                                                                                                                                                             |
| `tar` (<=7.5.18)           | critical | `fastembed`                                                   | Fix requires downgrading `fastembed` to `1.0.0` (`npm audit fix --force`), a breaking change to our embeddings dependency. Deferred until `fastembed` ships a fix on `tar` >=7.5.19 without the downgrade. |

Re-run `npm audit` after bumping `@earendil-works/*` or `fastembed` to check
if these clear on their own.
