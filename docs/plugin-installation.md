# Reviewed local plugin installation (private runtime API)

This leaf supplies runtime-internal local staging and graph activation. It does not
wire an install command, public RPC, process host, or UI. The existing inspection
preview remains inspection-only, with both authority/readiness flags false.

A trusted user-facing runtime owner selects a local `.tgz`, reviews its complete
manifest/dependency graph, exact origin and archive SHA-256, and records approval
with `InstallReceiptStore.approve`. Only an authenticated user interaction may call
that method; never expose it to a plugin, model tool, imported configuration, or
agent. The supplied user-instance identifier is an assertion by that trusted owner,
not authentication performed by this storage module.

Approval binds the entire manifest, archive digest, declared exact capabilities or
explicit profile inheritance, `unsigned` source label and `full-user-access` label.
All packages have full user access; no OS sandbox or same-user tamper resistance is
claimed. Manifest identity digests remain metadata identity fields: the separately
reviewed archive digest identifies the complete `.tgz` bytes (a manifest cannot
contain the digest of its own enclosing archive).

`activateLocalGraph` validates the complete selected graph and supplied compatibility
inputs, requires matching approvals, stages every artifact, and calls the owner's
readiness implementation with the staged graph. That implementation must establish
real host/registration readiness and reject if it cannot. No database lock is held
across readiness. A compare-and-switch refuses a concurrent graph change; failed
precommit work never replaces the active revision. Returned success is a committed
transaction; the owner acknowledges it separately using `acknowledge`.

`currentGraphRevisionForAdmission` returns an independent selection snapshot for
**new admissions only**. Existing work retains its snapshot; this module does not
rewrite sessions, drafts, or admitted work. Host draining, state migration and
application admission integration are separate consumers of this private API.

## Archive contract

The archive contains `plugin-manifest.json` at its root, exactly equal to the
reviewed manifest. Hash verification precedes decompression/extraction. The runtime
uses maintained `tar`, bundled with its runtime dependencies for offline installation,
never lifecycle scripts, downloads or package-manager hooks.
Limits: 32 MiB compressed archive, 32 MiB total file payload, 8 MiB per entry,
2,048 entries, and bounded decompressed headers/metadata. Absolute, traversal,
non-normalized, duplicate, case-insensitive/Unicode-normalization-equivalent,
file/directory-conflicting, backslash and drive-style paths are refused. Only regular
files and directories are allowed: **symlinks and hardlinks are rejected**, including
links that would remain inside the package. Special files are rejected as well.

Staging is keyed by package origin/id plus archive digest. Complete temporary trees
are sealed before publication: directories and owner-executable files use 0500,
other files use 0400. Archive ownership and special/group/other mode bits are not
preserved. Reuse compares contents and sanitized modes and refuses writable trees.
Compressed input is captured incrementally under a hard byte ceiling; exactly those
captured bytes are verified and extracted. Failed extraction is removed. Old
generations remain available; no automatic deletion, install replay or effect replay occurs.
On macOS a writable publication envelope is renamed atomically around the already
sealed `package` root; no package-root permission change occurs after publication.

## Receipts and recovery

Private-files ownership checks keep receipts outside the workspace in owner-only
storage. Active selection and transaction commit status are published in the same
atomic JSON replacement, so there is no separate pointer/receipt commit window.
`recover` marks prepared transactions interrupted without invoking readiness or
installers. Committed-but-unacknowledged transactions preserve the selected revision;
acknowledgement is idempotent. Recovery never automatically resumes installation,
runs scripts, or retries effects. Unused staged bytes can remain after interruption.

This uses the existing private-files durability contract: complete atomic replacement
on process interruption, **not a power-loss/fsync guarantee**. Corrupt or unreadable
receipts fail closed rather than interpreting them as an empty graph. Locks record
an owner PID and unique token. Only an owner proven absent by the OS is reclaimed;
live/reused PIDs, legacy locks and unknown ownership fail closed. Concurrent reclaimers
serialize against that exact token. A crash during reconciliation itself leaves a
reclamation guard requiring manual owner reconciliation; no live lock is broken.
