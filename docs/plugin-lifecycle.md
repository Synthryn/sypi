# Private plugin lifecycle

The production application constructs its plugin runtime and management owner. Only
an authenticated private-user connection can manage packages; model and plugin
principals cannot approve, install or change enablement. No executable package code
is imported into the client.

## Client API

`createPluginClient(connection, contributionMode)` in
`packages/client/src/plugin-client.ts` uses an existing authenticated
`PrivateLocalConnection`. Pass the negotiated portable contribution mode. The
management methods are also available on the remote profile peer.

| Client method                                         | Runtime method                  | Result                                                                                                  |
| ----------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `listPlugins()`                                       | `client.plugins.list`           | generation and packages, including effective enablement/source, live `state`, and `remaining` resources |
| `reviewPlugin(artifactPath, sha256)`                  | `client.plugins.review`         | connection-bound review of a local `.tgz` and exact `sha256:` digest                                    |
| `updatePlugin(artifactPath, sha256)`                  | `client.plugins.review`         | replacement review; does **not** approve or activate                                                    |
| `approvePlugin(reviewId)`                             | `client.plugins.approve`        | committed generation and installed packages                                                             |
| `setPluginEnabled(origin, packageId, scope, enabled)` | `client.plugins.enabled.set`    | effective state; scope is `project` or `global`, null clears the override                               |
| `removePlugin(origin, packageId, mode, uninstall)`    | `client.plugins.remove`         | `removed` or `removal-incomplete`, plus remaining resources                                             |
| `contributionSnapshot(attachmentId)`                  | `client.contributions.snapshot` | full snapshot and attachment-local view bindings                                                        |
| `listPluginCommands(attachmentId)`                    | `client.contributions.snapshot` | eligible command records, including registration IDs and revisions for invocation                       |
| `invokePluginCommand(params)`                         | `client.command.invoke`         | admitted operation/invocation IDs                                                                       |
| `pluginViewAction(params)`                            | `client.view.action`            | accepted/stale view revision                                                                            |
| `subscribeContributions(params, listener, onError)`   | `client.session.subscribe`      | initial replacement followed by `runtime.contributions.changed`; returns an async unsubscribe function  |

Requests and responses are validated before exposure to the caller. Portable methods
use the public 1.1 codecs and selected contribution bounds. Management responses
validate closed fields, reviewed manifests and declaration impact; they are not
permission grants.

Review stages validated archive bytes without running package code. It discloses the
selected declaration graph, origin, digest, requested permissions or inherit-profile
mode, dependency/command/runtime impact, and this warning:

> Full user access — unsigned; managed permissions do not sandbox this package

An origin and digest identify reviewed bytes, not publisher trust or a sandbox.
Approval belongs to the reviewing connection and current graph and is single-use.
Updating requires reviewing and approving the **new digest**; new admissions select
the next committed generation while admitted work retains its original leases.

Declared-mode installation consent creates exact capability grants for the approving
session's original profile in the workspace journal. Effects require both a manifest
declaration and a current grant, within any explicit profile ceiling; epoch changes
invalidate already admitted actions. Another profile does not inherit install consent.
Inherit-profile installation creates no grants and effects refuse with
`approval support pending`. Revoking an install grant blocks subsequent effects.

Project enablement overrides global enablement, including false. Clearing an override
resumes inheritance. Enablement is a preference, not installation approval or an
authority grant. Live state is reported separately as `active`, `disabled`, `failed`,
or `removal-incomplete`; an unavailable live-host status is never reported active.

## Removal

Removal routes through `PluginRemovalController`, withdrawing discovery and fencing
actions before awaiting cleanup. `mode: "drain"` retains admitted work until settlement;
`"cancel"` explicitly cancels it. `uninstall: true` deletes staged package bytes only
after resource retirement succeeds. False retains the staged bytes; the current
management owner reports the withdrawn package disabled and permits subsequent
explicit uninstall. That retained listing is local to the running owner, not a new
durable installed-package record. The raw route defaults omitted `uninstall` to true.

`removal-incomplete` names unresolved resources and remains visible for retry in the
running management owner. Startup failure before acquiring a host releases its empty
activation lease; retirement failures and unsettled effects still prevent successful
uninstall. Removal does not delete sessions, drafts, history or plugin state and does
not undo external effects.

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
Registrations are isolated by host instance, including separate profiles. Commands,
hooks and portable views must fit their reviewed manifest declarations before handler
installation. Other families without a manifest-bound check are refused.

## Limits

This API does not implement TUI Plugins navigation or portable rendering. Callers
must provide the established attachment and negotiated mode; it does not establish
a public handshake/session on their behalf. Executable local archives use the
prepared process runtime; no runtime downloads or lifecycle scripts are supported.
Inherit-profile managed effects explicitly refuse with `approval support pending`
until grant/approval integration is available. Strong same-account OS sandboxing and
automatic restart/replay are not promised.
