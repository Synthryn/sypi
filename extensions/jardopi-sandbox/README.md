# jardopi-sandbox

Opt-in macOS filesystem sandbox (seatbelt) for the agent's bash tool, built
observe-before-enforce. A `tool_call` hook reads the active profile's two-axis
`sandbox` field and either **observes** commands that write outside the
workspace boundary (`shadow`, report-only) or **enforces** the boundary with the
kernel by wrapping the command in `sandbox-exec` (`enforce`). It rewrites the
bash command in place through the same seam jardopi-rtk uses to proxy commands
(mutate `event.input.command`), which is the only mechanism Pi exposes that can
change what bash runs. On Windows/Linux the extension registers nothing and is a
complete no-op; with no `sandbox` field in the profile it is inert (opt-in).

## Profile field (two axes, Codex shape)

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
`enforce` mode. A malformed `sandbox` field disables the layer with a one-time
warning rather than failing silently.

## YOLO bypass

Prefix a single command with `YOLO ` (e.g. `YOLO rm -rf /tmp/x`) to run that ONE
command unsandboxed. The prefix is re-typed per invocation, never persisted as a
setting, and every use is appended to `~/.pi/agent/jardopi/logs/sandbox-bypass.log`
(extending `/fuckit` accountability). The next command is sandboxed again.

## Notes

- Manifest entry: `extensions/jardopi-sandbox/index.ts`. It MUST be the LAST
  entry in `pi.extensions` (load-order security requirement, guarded by a test):
  enforce mode wraps the bash command after every other `tool_call` hook runs, so
  it sees the fully-decided command and never blinds the permission guard, and no
  later extension has its own bash view wrapped by us. A model-forged
  `sandbox-exec` is not trusted — our profiles carry a per-process signature, and
  an unsigned wrapper is nested inside our deny-default outer (macOS can only
  further-restrict a nested sandbox, never widen it).
- L1: imports only `jardopi-core`. L2: no model-facing tool, no new command.
  L3: state (the bypass log) lives under `~/.pi`, never the repo.
