# sypi-sandbox

The hook half of the filesystem-sandbox subsystem. The subsystem itself —
profile resolution, the shadow-mode write scan, the seatbelt wrapper, and the
per-command policy — lives in `core/sandbox/` and needs no extension API. This
extension owns only what an extension can do: a `tool_call` hook that hands each
bash command to `decideCommand` and renders the answer, mutating
`event.input.command` in place (the same seam sypi-rtk uses, and the only
mechanism Pi exposes that can change what bash runs).

Opt-in and observe-before-enforce: the active profile's two-axis `sandbox` field
selects between **observing** commands that write outside the workspace boundary
(`shadow`, report-only) and **enforcing** the boundary with the kernel by
wrapping the command in `sandbox-exec` (`enforce`). With no `sandbox` field in
the profile it is inert.

## Platform coverage, stated once

`core/sandbox`'s `sandboxSupport(platform)` is the single place coverage is
claimed, and a core test asserts no platform but macOS claims any:

- **macOS** — a real, kernel-enforced boundary via `sandbox-exec` (seatbelt).
  Apple has deprecated `sandbox-exec` since 10.10; it works today and could be
  removed in a future release.
- **Linux, Windows, everything else** — **no filesystem sandbox at all**. The
  extension registers no hook rather than shipping a no-op that could read as
  coverage.

Even where it works, the boundary covers **processes sypi launches**. It does
not constrain sypi itself, and it does not constrain extension code, which runs
inside sypi. It is `bash`-only and write-only: reads and network are not
restricted.

## Profile field (two axes)

One field, `sandbox`, composes two orthogonal axes plus a write allowlist:

```jsonc
{
  "sandbox": {
    "mode": "shadow", // off | shadow | enforce   (filesystem boundary)
    "approval": "never", // never | on-request | untrusted  (human escalation)
    "trustedFolders": ["/abs/path"], // extra write roots beyond cwd + OS temp dirs
  },
}
```

- **mode** — `off` is inert; `shadow` reports out-of-boundary writes and never
  blocks (the low-friction on-ramp); `enforce` wraps every bash command in a
  deny-default seatbelt profile so the kernel denies writes outside cwd, the OS
  temp dirs, and `trustedFolders`. When the field is present but `mode` is unset
  it defaults to `shadow` (turning the sandbox on never silently starts blocking).
- **approval** — `never` (default) never prompts, so a long unattended run is
  never gated; `on-request` / `untrusted` prompt (only when a UI is attached and
  the command is flagged) to allow, block, or escalate a write out of bounds.

The `shadow` scan is a bounded, deterministic static analysis (no LLM, no added
bash latency); it is a heuristic, so the SOUND boundary is the kernel seatbelt of
`enforce` mode. A malformed `sandbox` field fails CLOSED to a shadow config —
observe and report, never block — with a one-time warning rather than silently
leaving the layer off.

## YOLO bypass

Prefix a single command with `YOLO ` (e.g. `YOLO rm -rf /tmp/x`) to run that ONE
command unsandboxed. The prefix is re-typed per invocation, never persisted as a
setting, and every use is appended to `~/.pi/agent/sypi/logs/sandbox-bypass.log`
(extending `/fuckit` accountability). The next command is sandboxed again.

## Notes

- Manifest entry: `extensions/sypi-sandbox/index.ts`. It MUST be the LAST
  entry in `pi.extensions` (load-order security requirement, guarded by a test):
  enforce mode wraps the bash command after every other `tool_call` hook runs, so
  it sees the fully-decided command and never blinds the permission guard, and no
  later extension has its own bash view wrapped by us. A model-forged
  `sandbox-exec` is not trusted — our profiles carry a per-process signature, and
  an unsigned wrapper is nested inside our deny-default outer (macOS can only
  further-restrict a nested sandbox, never widen it).
- L10: imports only `sypi-core`. L9: no model-facing tool, no new command.
  L11: state (the bypass log) lives under `~/.pi`, never the repo.
