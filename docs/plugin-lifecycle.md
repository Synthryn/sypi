# Private plugin lifecycle

The production application constructs its plugin runtime and management owner. Only
an authenticated private-user connection can manage packages; model and plugin
principals cannot approve, install or change enablement. No executable package code
is imported into the client.
An installation with no packages still selects an empty generation so ordinary
session admissions can acquire and release their generation leases.

## Client API

`createPluginClient(connection, contributionMode)` in
`packages/client/src/plugin-client.ts` uses an existing authenticated
`PrivateLocalConnection`. Pass the negotiated portable contribution mode. The
management methods are also available on the remote profile peer.

| Client method                                              | Runtime method                  | Result                                                                                                                        |
| ---------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `listPlugins()`                                            | `client.plugins.list`           | generation and packages, including enablement/source, live `state`, `remaining` resources and `stateData` namespace inventory |
| `reviewPlugin(artifactPath, sha256)`                       | `client.plugins.review`         | connection-bound review of a local `.tgz` and exact `sha256:` digest                                                          |
| `updatePlugin(artifactPath, sha256)`                       | `client.plugins.review`         | replacement review; does **not** approve or activate                                                                          |
| `approvePlugin(reviewId)`                                  | `client.plugins.approve`        | committed generation and installed packages                                                                                   |
| `setPluginEnabled(origin, packageId, scope, enabled)`      | `client.plugins.enabled.set`    | effective state; scope is `profile`, `project` or `global`, null clears the override                                          |
| `removePlugin(origin, packageId, mode, uninstall, purge?)` | `client.plugins.remove`         | `removed` or `removal-incomplete`, plus remaining resources; purge defaults false                                             |
| `settlePluginUpdate(origin, packageId, mode)`              | `client.plugins.update.settle`  | wait for old work (`drain`) or request its cancellation (`cancel`); returns current installed state                           |
| `restartPlugin(origin, packageId)`                         | `client.plugins.restart`        | clear a crash halt and start that package again; other halted packages stay halted                                            |
| `pluginResources()`                                        | `client.plugins.resources`      | resident memory and recent CPU of each running package, read when called; a stopped package is absent                         |
| `contributionSnapshot(attachmentId)`                       | `client.contributions.snapshot` | full snapshot and attachment-local view bindings                                                                              |
| `listPluginCommands(attachmentId)`                         | `client.contributions.snapshot` | eligible command records, including registration IDs and revisions for invocation                                             |
| `invokePluginCommand(params)`                              | `client.command.invoke`         | admitted operation/invocation IDs                                                                                             |
| `pluginViewAction(params)`                                 | `client.view.action`            | accepted/stale view revision                                                                                                  |
| `subscribeContributions(params, listener, onError)`        | `client.session.subscribe`      | initial replacement followed by `runtime.contributions.changed`; returns an async unsubscribe function                        |

Requests and responses are validated before exposure to the caller. Portable methods
use the public 1.1 codecs and selected contribution bounds. Management responses
validate closed fields, reviewed manifests and declaration impact; they are not
permission grants.

Review stages validated archive bytes without running package code. It discloses the
selected declaration graph, origin, digest, requested permissions or inherit-profile
mode, dependency/command/runtime impact, and this warning:

> Full user access — unsigned; managed permissions do not sandbox this package

Where [`plugins.sandbox`](security.md#plugins-in-a-sandbox) confines the package, the warning says
instead what the sandbox lets its process do.

An origin and digest identify reviewed bytes, not publisher trust or a sandbox.
Approval belongs to the reviewing connection and current graph and is single-use.
Updating requires reviewing and approving the **new digest**; new admissions select
the next committed generation while admitted work retains its original leases.

When a dispatcher-owned invocation or view callback settles, its captured effect
occurrences remain fenced until their individual deadlines. Later operations,
including reuse of the same submission ID, cannot reauthorize those occurrences.
View callbacks do not fence core lifecycle observations for the shared submission.

Managed state compatibility is declared by `state.schema` and
`state.concurrentGenerationWrites`. A replacement with the same schema and both
old and new concurrent-write flags true activates without waiting for old work;
both generations share the existing state, including late writes (no one-time copy).
A schema change without `state.migrateFrom` naming the effective persisted schema
and a `state.migration` process entry is refused before candidate code starts.
A declared migration adds this explicit warning to review before approval:
“this update changes the plugin's stored data format; your data will be migrated
by the plugin.” Approval drains old work and stops old executable writers even
when both versions declare concurrent writes. Under a new-generation writer
lease, the new package's one-shot migration entry runs over attributed managed
documents and executable state directories before replacement hosts start.
Permission approval is prepared and published before migration. Only enabled
profiles authorized for both state read and write (including digest-bound grants
for declared permissions) are supplied. Other profiles' data stays unchanged;
their plugin remains refused, including on refresh or restart, with the reason
reported in runtime status. Migration does not grant access to another plugin's data.
The migration process has the same **full user access** as executable plugins:
the supplied paths are not filesystem confinement or an OS sandbox. The exception is a plugin that
[`plugins.sandbox`](security.md#plugins-in-a-sandbox) confines: its migration can write only those paths.
SyPi takes **no backups**. The plugin developer owns compatibility, migration
atomicity and rollback. Once migration executes, refusal and cleanup errors retain
the warning “Data was migrated and not rolled back; the previous version may not
read it.” The old graph may remain selected, but old-version hosts are not restarted
over possibly migrated data, even after refresh or restart. A versioned private
migration boundary records the target schema and excluded profiles before execution,
independently of the archive digest. The boundary stays uncertain until the migration
process succeeds; uncertain or unreadable records refuse activation rather than
replaying migration. After success, repacking old-schema code cannot bypass the fence.
Recovery qualification uses that persisted schema even if publication left an older
graph selected: matching-schema code needs no migration declaration; newer-schema
code must migrate from the persisted schema, not the stale graph. Updating another
package skips unchanged fenced packages without restarting their refused hosts.
Excluded profiles remain absent from readiness and ordinary-save host reconciliation.
Enable and profile reconciliation refuse competing activation while migration
and publication/refusal cleanup run; saved profile edits are reported as saved
with failed reconciliation, not as successfully active. Unattributed legacy
documents cannot be guessed or automatically migrated.
For an unchanged schema with either concurrent-write flag false, managed approval
withdraws new admissions to the old package and drains its admitted work before
stopping its hosts and fencing writers. During this gap new calls are unavailable;
they are never routed to a stopped host. Activation then starts the replacement.
If activation is refused the old revision remains selected and its original profile
and configuration bindings are restored with restarted hosts, without publishing
another graph revision. A published update with failed cleanup is reported as
committed (`done` with a reason), never as refused or restored.
Private document publication (including legacy ownership attribution) holds a
writer lease through publication. An executable can write its state directory at
any time, so it holds a writer lease until its owned process tree is reconciled.
The same rule applies whenever refresh actually starts a replacement executable:
unchanged bytes do not make a fresh instance the same writer. Failed candidate
cleanup retains its writer ownership and blocks quiescence and new readiness until
cleanup is reconciled.
`listPlugins()` reports in-memory per-package `update` progress: `staged`,
`activating`, `draining`, `done`, or `refused` with a reason. Draining includes
retained work-owner and writer lease counts (duplicate invocation/queued leases
for the same owner count once across the captured old generations).
The Plugins page allows Refresh during approval and explicit Drain / Cancel old
work actions by keyboard or pointer. Cancel does not undo external effects or
abandon writer cleanup; activation still waits for leases and process cleanup.
Settlement is bound to the approving connection and profile and only targets the
update's captured old-instance membership. Removal work cannot be settled through
the update RPC. Further reviews do not replace a live update's progress.
Retained/current executables are excluded from completed-update controls, including
same-digest reapproval. Settlement returns only after admitted callbacks, observer
deliveries, leases and old-host cleanup finish; cancellation requested is not settled.
Failed restoration cleans up only that restart attempt, preserving unrelated hosts
and their frozen contribution contracts.
Withdrawal stops new command/view admissions and observer events, but already
admitted callbacks and queued observer deliveries retain live-authorized writes
until they settle; explicit permission revocation still applies.
Progress is not persisted across restart.
Initial installs and packages without a previous state declaration need no fence.

Enable belongs to the profile selected when the operation starts, even if the user
switches profiles while it completes. Successful profile Save (including guarded
editor Save), Copy, and inheritance changes reconcile executable discovery without
restarting. Existing admitted model tools and their children retain their exact
registrations across another profile's Enable, including admission persistence and
tool preparation before queue insertion. Replaced hosts stop accepting new observer
events immediately and remain alive until all generation leases drain. Upgrade migration
uses the same startup profile selection, including an unbound deleted-profile fallback;
it does not enable an unrelated first-listed profile.
Graph commits reconcile each package digest/profile binding independently. Healthy
unchanged hosts retain their immutable instance, registrations, operation ownership
and lifetime writer lease while unrelated bindings start or stop. Saved configuration
edits capture fresh configuration for new operations; admitted work keeps its original
snapshot. Explicit refresh still replaces concurrent-write hosts when bindings are
unchanged, but retains unchanged non-concurrent executables rather than fencing them
for an unrelated change. Replacing that package's bytes still fences its old writers.
New admissions select tools and route operation events through their captured graph's
exact instance membership, including retained hosts from earlier generations. A host's
immutable generation is not the graph revision; superseded bindings receive neither
new tool selections nor events from admissions in the replacement graph.
If profile persistence succeeds but reconciliation fails, the RPC explicitly reports
that changes were saved and live plugin state may differ; it does not claim rollback.

Readiness reserves room for a replacement graph: at most four candidate hosts per
profile and eight physical hosts across the runtime, including selected, staged
and draining hosts. Drained superseded generations finish process cleanup before
the next readiness pass. Retained work still counts toward capacity until its
leases drain and owned process cleanup completes; capacity refusal leaves the
previous graph selected rather than stopping admitted work to make room.
Cleanup failures remain visible and block another clean readiness transition;
they never free reservations merely to make the next graph fit.

Declared-mode installation consent creates exact capability grants for the approving
session's original profile in the canonical runtime-home journal. Effects require
both a manifest declaration and a current grant, within any explicit profile
ceiling. Adding replacement grants preserves already authorized declared state
actions; explicit revocation still fences admitted actions even when their own
grant remains active. Another profile does not inherit install consent.
Approval stages the originating profile's enablement for readiness without
persisting it. After readiness, capability grants publish in one journal transaction,
then profile enablement publishes. Compensation is captured before saving enablement,
since a save may publish before lock cleanup fails. Refused publication restores and
confirms the original saved profile configuration before withdrawing this approval's
grants; compensating revocations retain their audit receipts. If restoration fails
or cannot be confirmed, approval reports an uncertain restoration failure and retains
the grants rather than leaving saved enablement without its authority. This is failure
consistency, not cross-file power-loss atomicity or rollback of arbitrary plugin effects.
Inherit-profile installation creates no grants. Eligible effects without a matching
remembered grant prepare without side effects and raise
`runtime.plugin.approval.pending` for the original admitted profile. Only a trusted
user client can fetch `client.plugin.approval.offers.get` and decide through
`client.plugin.approval.decide`: Deny, Allow Once, Always allow for this Workspace,
or Always Allow. All-workspaces requires an exact selector and explicit high-risk
confirmation. Packages cannot approve themselves. Revocation fences pending consent
and prepared effects, including once claims; hard/current-authority checks still
apply. See [SDK consent and selectors](plugin-reference.md#model-facing-tools).

Project enablement overrides global enablement, including false. Clearing an override
resumes inheritance. Enablement is a preference, not installation approval or an
authority grant. Live state is reported separately as `active`, `disabled`, `failed`,
or `removal-incomplete`; an unavailable live-host status is never reported active.
A graph with no enabled profile binding has no expected host and reports `disabled`;
explicit cleanup failures remain `failed` even when no profile enables the package.
Obsolete-host cleanup debt retains its exact package, instance and generation attribution.
Reenabling or replacing the current generation does not clear unresolved old-host debt
or mark unaffected packages failed.
Disable and removal RPCs retain their completion response, but do not hold the
connection reader while admitted work drains. Consent and Stop requests on the
same authenticated connection remain available until that work settles.
Command delegation retains the command's captured session, configuration, command
approval settings and exact role binding even if settings change before delegation.
Live authority and explicit revocation are still checked immediately before effects.
Cancellation
also reaches a root promoted from the queue. Disable waits for admitted commands
and their children to join; graceful drain permits further originally offered
children within the frozen budget, while cancellation fences new child admission.
Child approval resolution matches the child's owner independently of the parent's
Stop target, including decisions made by another client.

Disabling withdraws new calls immediately, drains all admitted work, then awaits
process host shutdown, including owned children. Retained hosts are not interrupted
while their admitted loop, command or language query is still running.
Incomplete or unknown process shutdown is reported as failed with remaining cleanup
resources, never as a clean disabled host. Delegation cancellation is an execution
outcome only after the delegated family confirms quiescence; uncertain retirement
keeps removal incomplete. Code-intelligence configuration is read only when its
own package activates, so corrupt configuration cannot block unrelated packages.

Removal readies and atomically publishes a matching live generation for the
surviving packages before retiring the removed bytes. A survivor-readiness refusal
keeps the prior durable graph and unrelated registrations; the removed package's
new availability is still withdrawn. Other profiles retain their enabled packages.
Old admitted graph leases continue to protect every referenced artifact and may
keep uninstall incomplete until their owners release them. A package can belong
to that graph even when none of its model tools was selected; an empty tool
selection is not proof that its artifact has no live lease. A later explicit retry
can finish without restarting or replaying that work. Repeated withdrawal revokes
old approvals and interrupts prepared plans without publishing an unprepared
replacement revision for an already absent package.
An empty or all-disabled surviving cohort retains the exact committed durable/live
generation rather than synthesizing a second empty selection.

## Profile execution order

`pluginConfiguration.hostExecutionOrder` is a SyPi-owned list of
`{origin, packageId}` entries, not a package namespace or permission grant.
`getPluginExecutionOrder(profileId)` on the remote profile peer reports eligible
hook/observer packages in resolved order and conflicts. Duplicate entries are
reported and use their first explicit position; unavailable entries are reported
and omitted from resolution. Unlisted packages follow by identity, independent
of discovery order. `setPluginExecutionOrder(profileId, order)` changes only the
calling client's profile draft; ordinary profile inheritance, Save, Discard and
stale-save conflict handling apply.

Committed observer delivery uses the originating admission's profile snapshot.
An asynchronous observer completes before the next package's observer starts;
later profile edits do not reorder an admitted run's events. Live disable/removal
still fences delivery. This order does not promise transactional rollback of
plugin effects or override phase/dependency/authority rules.

`compaction.waiting` is a host observer phase published when an admitted request
offers user compaction consent. Its operation scope retains the originating
admission and its related id identifies the compaction plan, not an approval.
Notification destinations are private host configuration managed through the
user-only Plugins → Network destinations editor (Full, Minimal and Zen). Packages
store destination id/revision references only; installation grants never replace
destination-specific send consent.

`model.usage` carries the API family that answered (`provider`) and the input tokens written to the
provider's cache (`cacheWriteTokens`) besides the counts it already reported. A subagent's calls are
reported too, with the subagent's own session and operation in the scope. `tool.finished` is
published for every tool call, whatever its outcome: its `tool` field has the call's kind (`name`:
command, read, edit, write, mcp-tool, ...), `outcome` (completed, failed, denied or stopped),
`durationMs`, `files` (1 when the call named a file; the path itself is withheld) and `lines` (the
lines an edit or write put in a file; 0 for a call that did not complete). Arguments and file
contents never travel. `tool.completed` and `tool.failed` are unchanged.

## Removal

Removal routes through `PluginRemovalController`, withdrawing discovery and fencing
actions before awaiting cleanup. `mode: "drain"` retains admitted work until settlement;
`"cancel"` explicitly cancels it. `uninstall: true` deletes staged package bytes only
after resource retirement succeeds. False retains the staged bytes; the current
management owner reports the withdrawn package disabled and permits subsequent
explicit uninstall. That retained listing is local to the running owner, not a new
durable installed-package record. The raw route defaults omitted `uninstall` to true.
Hosts without retained loop/provider admissions release their observers and event
listeners synchronously when removal starts, before asynchronous cleanup.

Queued loop/provider admissions retain their selected registrations during drain,
even after discovery is withdrawn. Cancel removes those queued admissions, including
work paused by Stop, and aborts active provider-only transport before releasing its
owners. An already-sent request with an unknown outcome still requires reconciliation;
removal does not make it retry-safe.

`removal-incomplete` names unresolved resources and remains visible for retry in the
running management owner. Startup failure before acquiring a host releases its empty
activation lease; retirement failures and unsettled effects still prevent successful
uninstall. Removal never deletes sessions, drafts or history and does not undo
external effects. By default plugin state is kept, including across reinstall.

`purge: true` requires `uninstall: true`. Only after resource retirement and package
removal succeed, the management owner deletes this exact origin/package's private
state documents across profiles and namespaces, then executable state directories
for all durable profiles (including profiles currently refused admission),
boundary-excluded profiles and profiles recorded in those documents. After this
cleanup succeeds it clears the migration boundary, allowing
an explicitly fresh install with a different schema. Keep-data uninstall preserves
both the data and the boundary; reinstalling old-schema code remains refused.
Other packages, origins and core state are untouched. Historical executable
directories without attributable profile ownership may remain; the successful purge
result reports “unattributed historical directories may remain” when hash-only
directories remain. Deleted profile IDs are not reused, so these directories cannot
feed state to a fresh install. `listPlugins().packages[].stateData.namespaces` lists
`{profileId, namespace}` entries; `unattributed` warns of older hash-only documents
whose owners cannot be recovered safely. New writes record authenticated ownership;
reading an older document by its exact authenticated key records its ownership.
Unattributed data is never guessed or deleted: purge reports `removal-incomplete`.
Deletion failures likewise remain incomplete; the running owner permits retry
without repeating completed package removal. These incomplete listings are local
to the running owner, not durable recovery records.

## Portable contributions

Use an authenticated attachment belonging to the current session. Command invocation
includes its current registration/revision, submission ID, profile/config revision
and JSON arguments. Reusing a submission ID cannot dispatch a second command.
Ordinary configuration edits apply to future command admissions without restarting
the package. Already admitted work retains its captured configuration.

Subscriptions carry bounded full replacements, not deltas. The client subscribes
before fetching its initial snapshot. Repair/invalid replacement errors reach
`onError`; callers must refresh rather than keep executing stale handles. Unsubscribe
is connection-owned and fences its attachment bindings.
Delivery uses the authenticated connection's lifetime notice channel, not a completed
request's response channel. Attachment reuse after a profile/session change is
refused; create a fresh attachment so old handles cannot change owners.

View actions include attachment, target, execution, view scope/revision, node ID,
action ID/nonce and typed value. Runtime consumes a valid handle before waiting for
plugin code. Foreign attachments, duplicate actions, replaced views and withdrawn
registrations cannot admit another callback. Plugin action return data does not
update a view; packages publish replacements through `presentation.publish`.
Live delivery slots are released when their contribution is removed, disabled or
replaced. A superseded generation's exact admitted operation may keep publishing
and accepting required interactions until it settles; its views remain reachable
without restoring old discovery. Settlement reclaims those deliveries and fences
their actions. Retained inert registry metadata does not consume live presentation capacity.
Explicit update pre-drain overrides this presentation retention: no new view action
is admitted, while callbacks that were already executing keep their admitted authority.
Registrations are isolated by host instance, including separate profiles. Commands,
hooks and portable views must fit their reviewed manifest declarations before handler
installation. Other families without a manifest-bound check are refused.

## Interface modes

A package's `ui.modes` (default `["full", "minimal", "zen"]`) says which client interface draws its UI.
Host-drawn portable UI appears in both. A package drawing its own UI (client module, terminals,
layouts) must declare `ui.modes` as `["full"]` or ship a Zen variant. Enabling or disabling a
package takes effect live in whichever mode is mounted; switching modes remounts the client and
re-registers each package's entries for the new mode.

## Client management

**Extensions** (the `extensions.open` palette entry, also on the settings page) is the
client's extension manager. It lists installed extensions with their state and permission
declaration, and the catalog's extensions that are not installed yet (`extensions.showCatalog`).
A package is chosen from the catalog (**Details**) or by the path of a local extension folder
(**Review**); the runtime inspects its declarations without running package code. The review
shows origin, digest, permission declaration and the unsigned-package warning; read it and
choose **Install** explicitly. Editing the path discards the review. **Update** uses the same
review and does not change the active generation during review.

`extensions.enableScope` (`project`, `global` or `profile`) decides where Enable and Disable
apply. The labels of every control are `extensions.*` settings.

Project overrides still take precedence over global settings. Removal offers drain or
cancel plus **Remove (keep data)** and **Remove and delete package data**.
Both require a second confirmation. The delete choice lists the package's state
namespaces by profile and warns about unattributed legacy data before confirmation.
Incomplete removal lists unresolved resources and can be retried; cancel does not
undo external effects. Failed mutations report an unknown outcome and require
Refresh rather than claiming success. Sessions and composer drafts are not removed.
Legacy managed-state documents are attributed only when their exact authenticated
key is read. Ownership metadata has separate storage headroom, so attribution
preserves the full existing 65,536-byte document budget and mutation evidence.

The workspace subscribes to profile-scoped portable contributions over its
authenticated connection. Full, Minimal and Zen render panels, forms, choices and
notifications in a bounded scroll area. Eligible plugin commands appear under
`@commands` in Search. Invocation passes the snapshot's runtime-issued
`configRevision`; stale configuration is refused without invoking the plugin.
Typing `/name <text>` in either composer's send flow invokes an unambiguous eligible
plugin command with `arguments: {text}`. Duplicate names open Search with the text
retained until the user chooses the exact package registration. Recognized commands
are never sent to the model; unknown slash input keeps ordinary composer behavior.
Commands invoked without trailing text receive `arguments: null`.
Replacement, disable, removal, profile/session changes and disconnect detach
old views and callbacks without deleting session or composer drafts.
Observer callbacks retain their owner's admitted configuration and revision across
ordinary edits; publications use that retained scope, while live grant and epoch
checks still run before effects.

Installation disclosure scrolls with PageUp/PageDown; Home returns to its start.
Narrow layouts reserve space for the unsigned/full-user-access warning and controls.

## Limits

Prepared generated test inputs must be listed with exact SHA-256 identities in
the selected runner's `--external-inputs` closure; undeclared or changed generated
inputs remain refused.
Executable local archives use the prepared process runtime. Package archives
themselves are never fetched and package lifecycle scripts are never run. The one
download path is a **managed runtime** (see [Managed runtimes](plugin-installation.md#managed-runtimes)).
Inherit-profile consent does not broaden the captured profile ceiling, installation
or live generation lease. Changed package bytes or destinations need new consent.
Strong same-account OS sandboxing and automatic restart/replay are not promised.

## Child journal compatibility

The journal's additive version 7 stores host-owned child associations and result
revisions alongside independent child submissions. Admission and its parent link
commit together. Older writers refuse this format rather than downgrade it.
Reopening never resumes children: queued, undispatched work becomes interrupted;
nonterminal dispatched work becomes outcome/retirement unknown. Retained terminal
results and parent links remain readable without an installed orchestration package.
This is clean-reopen behavior, not a promise that remote effects were undone or a
power-loss durability qualification.

Child handoffs are explicit immutable receipts retained with the child's result.
Each receipt records its parent and child runs, result revision, context revision,
and summary. Summaries are derived, untrusted context, not user approval. Their
conversation sequence fences request membership: an already captured provider
request never gains a later handoff, while subsequent requests in the parent's
conversation include accepted receipts. Reopening retains receipts without
restarting work or replaying a handoff effect.
The application releases its child backend binding on close; reopening with the
same dispatcher binds the new runtime owner, never the closed journal.

The managed effect channel separately negotiates `host.child-work.v1`. Its
`child.roles`, `child.start`, `child.status`, `child.await`, `child.cancel`, and
`child.handoff` effects, `child.message` (a follow-up for a live or finished child; a finished one is revived) and `child.revive`, with `detached` on `child.start`, and `child.worktree` (diff, apply or discard an isolated child's git worktree, requested with `isolation: "worktree"` on `child.start`), are exported through `@synthryn/sypi/sdk/host`. The host binds them
to the admitted parent and invoking contribution; initialization and observers
cannot supply a parent identity to create work. A start returns its durable
reference without waiting for the child. Await releases provider capacity and
remains subject to the occurrence deadline. Cancellation is a request, not proof
of retirement.

`pluginConfiguration.hostChildWork` freezes explicit role bindings and limits at
parent admission. Non-null role effort must match a supported effort configured
on that role's explicit provider binding; unsupported effort and missing bindings
are refused, never replaced by the parent's account. Parent and child provider
streams share the configured `providerRequests` bound, which `providers.maxInFlight`
and `subagents.parallel` can raise but never lower. Ordinary root submissions
remain FIFO, with one root family executing at a time; children do not re-enter
that root queue. Parent completion joins its children, and Stop cancels its family.
Package lifecycle settlement retains admitted child generations until observed
quiescence; unknown retirement remains reconciliation-required.
Selected role tools are intersected with the parent's original offers and rebound
to the child's execution and submission before use; child tool effects and consent
must not retain the parent's run identity.
Discovery withdrawal prevents new tool calls, but an admitted tool may finish under
its retained dispatcher lease and live consent. Its completed result is not
rejected merely because the package was disabled while it ran; revocation still
prevents completion through the dispatcher's final consent check.

Full, Minimal and Zen list child roles and live states underneath the parent queue
item, including completed parents with retained children. Handoff status distinguishes
an available result from an explicitly accepted receipt. Recovered children show
stopped or unknown outcomes rather than a running animation or automatic resumption.
Child approvals identify the child role, parent run, and admitted profile. They
retain the ordinary Deny, Allow Once, Always for this Workspace, and Always Allow
choices; attribution never changes the approval target or borrows the current
profile's authority.
