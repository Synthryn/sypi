# Runtime permission records

The private runtime journal owns profile permission records. Journal format v4
(`journal-candidate-v4-authority`) upgrades v1–v3 transactionally. Older binaries
refuse the new schema; unknown/newer formats refuse rather than reset authority.
The private `openJournal(...).grants` API is runtime-only, not an SDK authority API.
Use the canonical runtime-home journal for every workspace, not separate workspace
copies. Profile ids are durable principals: copying/importing a profile must issue
a new id and never copy these records.

## Selectors

Every match requires the original profile id, actual trusted workspace id, active
status, family and admitted operation. Workspace identities are not client cwd
strings. All-workspaces affects only that profile and accepts exact selectors only.

- Files enumerate `read`, `write`, `edit` separately. Exact paths and globs are
  normalized workspace-relative paths. Literal segments, `*` (zero or more segment
  characters), `?` (one segment character), and whole-segment `**` (zero or more
  segments) are supported. No absolute paths, empty/dot/parent segments, backslash,
  drive syntax, character classes or brace expansion. Paths are bounded to 1024
  characters. Matching is lexical: dispatch still requires canonical resource,
  symlink/parent identity, revision and replacement checks.
- Commands bind a canonical absolute executable, relative cwd selector and admitted
  environment digest (not environment secrets). Exact argv and exact cwd is the
  default. `positions` admits a fixed arity of literal, finite enum or relative
  workspace-path constraints; no implicit trailing arguments. `program-in-folder`
  admits any argv in the selected cwd scope and is high-risk. Both broader modes
  require explicit risk confirmation and cannot be all-workspaces. A shell script
  is opaque argv, not a shell prefix matcher. Executable identity must still be
  revalidated; this store does not freeze dependencies or provide OS confinement.
- Plugin selectors bind origin, package id, reviewed digest, capability, namespace,
  target, destination and revision, all exactly. Irrelevant dimensions must be given
  a runtime-defined explicit identity, not omitted/wildcarded. The admitted ceiling,
  installation/generation and live lease checks remain separate requirements.
- MCP selectors bind configured server/account identity, tool, reviewed schema and
  exact arguments digest. Metadata annotations confer no authority.

Selector JSON has closed keys. Digests/references must be computed by the runtime
from final admitted values. Never put credentials in selectors or expose potentially
secret-bearing argv in settings projections.

## Consent, epochs and revocation

The runtime registers an immutable pending offer binding approval/consent ids,
authenticated user origin, original execution/config, operation digest, displayed
selector/scope/risk revision and expected profile epoch/incarnation. Registering is
not consent. `resolve` compares that offer and the current epoch in one SQLite
transaction, writes a consent receipt and (for workspace/all-workspaces) a grant,
and removes the pending approval. Identical retries return the original receipt,
even after revocation, without recreating authority. Conflicting replies and stale
pending epochs refuse. All-workspaces and broader command offers require explicit
high-risk confirmation. `deny` and `once` do not create grants. A once receipt is
history only, **not a replayable dispatch token**; the effect owner must enforce its
runtime incarnation, deadline and single-use claim.

Persistent creation increments the profile epoch. Revocation compares epoch and
grant revision, increments both and keeps the revoked row as a tombstone. Runtime
callers must synchronously fence live work before awaiting persistence; a persistence
failure must retain the live denial. Notify clients only after committed success.
Every dispatch must recheck current epoch/revision after awaits and before effects;
a successful selector match does not bypass hard denials or manual-only gates.
Persistent human consent is an explicit exception to Always ask for matching
commands; Auto-approve still independently reviews them. These mode/enforcement
joins are not implemented by the record store.

Legacy configured command sources are recorded by stable source id, executable,
directory, manual-approval flag and configured/revoked/migrated status. Recording
never creates a grant. Revoked/migrated sources cannot return to configured status;
trusted migration must separately select original ownership and explicit selector.

Durability means committed SQLite transaction/reopen, not physical power-loss
resistance. The stored authority incarnation is retained on reopen. A restored
backup also restores its incarnation: backup detection/reconciliation must be done
by the runtime owner before using a restored store; this module cannot detect an
out-of-band rollback. Never use an old receipt or backup to resume/replay an effect.
Corrupt/unreadable storage errors propagate, not permissive defaults. This record
layer connects the private file/command consent routes, but not persistent-grant
enforcement in execution, plugin/MCP consent, the four-choice UI or starter setup.

## Private service and client APIs

Only authenticated private user connections may call these routes. Models, plugins,
reviewers and project configuration cannot choose a principal or mint an offer.

- `client.approval.offers.get {approval}` and
  `client.command.approval.offers.get {target}` return runtime-issued selectors,
  the original admitted profile/workspace, authority incarnation/epoch, display
  revision and default exact offer id. The adapters remain separate.
- The existing `client.approval.decide` / `client.command.approval.decide` accept
  `deny | allow-once | always-workspace | always-all`. Persistent decisions must
  echo `offerId`, `revision`, `expectedEpoch`, and `highRiskConfirmed` alongside
  the exact displayed `approval` / `target`. They cannot supply a profile, scope
  or selector. Deny/once may send only the exact operation and decision; they
  never grant reusable authority. The client peer fetches and validates the offer
  for those choices too.
- Command offers default to exact argv/cwd/environment binding. For normalized
  relative path arguments, separately displayed per-position sibling-path patterns
  retain fixed arity and all other literals. Shell/eval payloads stay opaque.
  Program-in-folder permits arbitrary argv and is explicitly high risk. Broader
  selectors cannot receive all-workspaces offers. All-workspaces exact offers and
  broader workspace offers require explicit risk confirmation. Redacted/truncated
  commands allow deny/once only and disclose why persistence is unavailable;
  unredacted secret-bearing argv is not written to consent/grant projections.
- `client.profile.grants.list {profileId}` returns incarnation, epoch, grants with
  exact selector/scope/status/revision, and disclosed legacy configured sources.
  `client.profile.grants.revoke {profileId, incarnation, expectedEpoch, grantId,
expectedRevision}` compares the displayed identity and returns the committed
  snapshot. Neither route switches the active run's profile.

`RemoteProfilePeer` exposes `getApprovalOffers`, `getCommandApprovalOffers`,
`listProfileGrants`, and `revokeProfileGrant`; persistent decision methods require
the displayed offer choice. Parsing rejects changed scope, offer identity, stale
epoch and mismatched grant revisions. Clients receive `runtime.consent.resolved`
and `runtime.grants.changed` only after the consent transaction commits, including
epoch and grant revision. An identical retry reconciles a lost response without
creating another grant; a conflicting reply loses the journal CAS. Reconnect
within the same runtime may retry the retained displayed decision. Restart does
not resume an old operation or turn a receipt into a dispatch token.

Consent/grant creation has one journal transaction. The existing operation
approval receipt is subsequently committed through its existing owner before
settling the effect; failure there remains fail-closed and a retry reconciles
the already committed consent. No execution path matches remembered grants yet:
file/command hard gates, legacy authority and exact once approval behavior remain
unchanged until the enforcement leaf.
