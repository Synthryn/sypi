# OS enforcement probe: threat model and capability reporting

SyPi's managed file and
command permissions are **host mediation**: the runtime checks a request against
profile grants before it acts (see [permissions](permissions.md)). Nothing here
makes a hostile executable, a plugin or the same OS account unable to act outside
those grants. A mechanism is only described as _restricting_ an operation after a
probe observed the denial on the host it ran on.

## Threat model

| Path                         | Mediated today                                                                                                                                                                                                              | What an OS mechanism would have to add                                     | Probe evidence                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Shell/argv escape            | Commands are exact argv under an approved grant; a shell script is opaque argv.                                                                                                                                             | Deny writes/exec outside the admitted root for the whole command tree.     | Child process (`node -e`) launched inside the restriction cannot write the denied target.        |
| Symlink / alias              | Dispatch revalidates canonical resource and parent identity ([permissions](permissions.md)).                                                                                                                                | Resolve aliases in the kernel so a swapped link cannot cross the boundary. | A write through a symlink that points outside the allowed root is denied (`EPERM`).              |
| Credentials                  | Credential secrets live in the OS secret store (macOS Keychain / Secret Service) or, headless with an explicit warning, in `<runtime-home>/auth/auth.json` (mode 0600), and never enter profiles, journals or command argv. | Deny reads of the runtime home to commands run for the model.              | **Unmeasured.** The read allowance of the probe profile is broad on purpose.                     |
| Network egress               | Plugin and provider network use is destination-consented; direct commands are not network-confined.                                                                                                                         | Deny outbound sockets for confined commands.                               | **Unmeasured.**                                                                                  |
| Child / descendant processes | POSIX process-group cleanup only; detached descendants are not certified ([permissions](permissions.md)).                                                                                                                   | The restriction must be inherited across `fork`/`exec`.                    | The denied write is attempted by a spawned child and is refused, with the target left unchanged. |
| Same-account tampering       | Not mediated. Same-uid code can edit runtime state.                                                                                                                                                                         | A separate protected authority; a sandbox profile does not provide one.    | `macos-authority-probe` records every authority cell as `unqualified`.                           |

## Capability reporting contract

`tests/platform/permission-probe.ts` reports, per capability, one of
`measured-restricted`, `not-established` or `unavailable`, plus `unmeasured` for
capabilities the probe never attempted. Consumers must treat anything other than
`measured-restricted` as **no restriction**:

- the host lacks the mechanism (`sandbox-exec` missing): `unavailable`;
- the mechanism ran but an operation was not refused, or the child could not be
  observed: `not-established`, and the probe test fails rather than skipping;
- a capability that was never attempted stays `unmeasured`, so no universal
  "safe" badge exists and one filesystem-write measurement cannot imply network or
  credential isolation.

A request that needs a restriction the host cannot report as `measured-restricted`
must be rejected, or must ask for an explicit unrestricted (full user access)
execution that names the missing capability. It must never run unconfined while
the interface shows a restricted state. The conditions for offering that
unrestricted choice, and which mechanism SyPi adopts, are not decided;
this probe does not select or ship one.

## What was run

`runDarwinPermissionProbe()` runs on macOS with Seatbelt (`/usr/bin/sandbox-exec`)
in a temporary directory: an allowed write, a denied direct write, a denied write
through a symlink alias and a denied write from a child process. It also checks the
denied bytes are preserved and the child target was never created. Select it with:

```sh
node scripts/test.mjs --files tests/platform/permission-probe.test.ts \
  --process-scope group --case "denied operation has no external effect" --deadline-ms 120000
```

`runSandboxReadProbe()` runs the runtime's own command wrapper on macOS or Linux with a made-up home
and state folder, and reports whether a command reads the runtime token and `~/.ssh` and sees another
process in `ps aux`, with the sandbox off and on. On a Linux host with `bwrap`, run it twice, as
installed and with user namespaces refused:

```sh
node_modules/.bin/vitest run -c vitest.base.ts tests/platform/permission-probe.test.ts
sudo sysctl -w user.max_user_namespaces=0   # restore the previous value afterwards
node_modules/.bin/vitest run -c vitest.base.ts tests/platform/permission-probe.test.ts
```

No Linux run is recorded yet. Windows is not probed; its cells stay `unavailable`. The probe uses synthetic temporary
paths only and never touches a user's home or project directories.
