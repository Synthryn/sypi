# @sytui/extension-host

Private supervised Component test host for SyTUI incubation. It admits a closed
value-only Component manifest, computes the effective capability intersection,
and drives an injected isolated runner through an injected deadline gate.

The first world denies imports by default and has no filesystem, network,
process, environment, clock, randomness, clipboard, terminal, raw-control, or
broad WASI authority. It enforces immutable numeric resource limits, current
instance/generation/revision identity, terminal task outcomes, host-owned
failure placeholders, and a finite restart breaker.

This package is a deterministic test host, not a production Wasm sandbox or a
terminal backend. A future process runner must implement the same injected
runner and deadline boundaries without broadening this private contract.

Component hosts enforce the independent extension API line by default. A
manifest declares an `extensionApi` major.minor comparator range, and admission
refuses missing, malformed, or incompatible ranges with a typed remedy before
runner startup. The host API version can be pinned with `extensionApiVersion`
for compatibility tests and staged rollouts.

For migration fixtures only, a host may explicitly set
`legacyExtensionApiCompatibility.expiresAt` to a canonical UTC timestamp. The
window is checked at admission and refuses expired manifests. Production
policies must omit this field; it is not a compatibility promise.

Runner failures never cross the boundary as thrown guest errors. Lifecycle
calls are serialized, failures produce a host-owned placeholder, and a
rejected cleanup attempts `forceDispose` while remaining pending until a
later stop is acknowledged. Deadline disposal is terminal and idempotent.

The host also exposes an app-local component-slot scope. A scope is created
from SDK declarations and optional JSON overrides, resolves defaults without
executing them, and is isolated to the caller. There is no process-global slot
registry or in-process plugin loader.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
