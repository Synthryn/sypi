# Notifications

Optional full-host Node process; not an OS sandbox. Install only deliberately trusted
bytes. It requests exactly `desktop.submit`, `network.request`, `presentation.publish`,
`state.read` and `state.write`. There are no model tools, prompt additions, model
calls, runtime downloads, lifecycle scripts or runtime npm dependencies.

## Build and pack

Build the core archive first with the repository's canonical `npm run build`.
Then in this directory, using prepared Node 22.23.2:

```sh
npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false
npm run build
npm run pack
```

The build typechecks and bundles only the used public `sypi/sdk/*` exports from
the pinned local core archive. `sypi`, TypeScript and esbuild are build-only inputs;
the independent archive needs only the already prepared Node runtime, not the core
application's dependency tree. No workspace membership or root dependency is added.
`plugin-manifest.json` is the installer's generated copy of `sypi-plugin.json`.
The manifest digest is declarative identity metadata, not the archive checksum;
review the actual `.tgz` SHA-256 and origin in the install receipt. Unsigned does
not mean publisher authenticated.

`npm run pack` creates the flat, allowlisted tar archive required by the current
installer; ordinary `npm pack` adds a `package/` prefix and is not installable
through that route.

The consumer and protocol tests require this preparation order too: core build,
notification install, notification build, then notification pack. Their selected
runner closure must include the installed `node_modules/sypi/dist` JavaScript
identities, not only the root dependencies. Installing alone does not create the
notification archive consumed by the integration fixtures.

The runtime process-host factory supplies `SYPI_PLUGIN_PACKAGE` as the JSON
serialized authenticated `instance.package` (including the reviewed archive
SHA-256), and `SYPI_PLUGIN_REGISTRY_REVISION` as the registration base revision.
It launches the staged entry during prepared-generation readiness and validates
the package's registration against its reviewed manifest before publication.
The runtime still checks every managed effect; bootstrap identity is not a grant.

## Preferences and status

`/notifications` publishes a portable status/preferences panel. The JSON policy
field and Save button use ordinary public input/button actions (keyboard and mouse
are the client's responsibility). The command also accepts
`arguments.preferences` containing a complete policy. A policy has `revision`,
`profileId`, `triggers`, `channels`, `priority`, `quietHours`, and
`externalDestinationId` (null unless the external channel is selected). Channels
are `terminal`, `native`, and `external`; triggers include `run.completed`,
`run.failed`, `run.blocked`, `approval.waiting`. Defaults
select all four and both channels. Quiet hours use an explicit IANA `timeZone`
plus `startMinute` and `endMinute` (0–1439); equal endpoints disable quiet hours,
and wrapping midnight is supported. No priority bypasses quiet hours.

Preferences are profile-owned generic state documents saved with compare exchange;
a conflict or permission refusal appears in status rather than silently overwriting.
Approval waiting is high priority and resolution clears its pending status. Native
submission uses the runtime desktop backend (macOS osascript; Linux notify-send or
gdbus). Submission is not proof of display/read receipt, and uncertain submissions
are never retried. Failures are visible in the panel or peer diagnostics.

Observations and delivery deduplication are ephemeral. Restart does not replay an
outbox. Stream closure is reported; there is no automatic resubscribe/restart loop.

Notification snapshots preserve the core configuration revision alongside the
registry revision, so clients receive the same configuration identity as the runtime.
Managed permissions are not protection against arbitrary same-account software.

## External destinations

The preferences JSON additionally accepts `destinations`, an array of up to 16
`{"id":"team","revision":"<host revision>","adapter":"webhook"}` records.
Select one with `externalDestinationId:"team"` and include `external` in channels.
Each profile can select its own destination, triggers, priority and quiet hours.
Changing a host destination requires updating its exact revision in preferences.
Package preferences contain only host references: URL, tokens and custom auth
headers are rejected, not stored as package state.

First configure the exact POST URL through the host's trusted network-destination
store (`credentialReference:null`). This package cannot create destinations or
grant consent. Every delivery uses `network.request` admission/execution, with
exact destination/revision/method consent; consent to one destination does not
authorize another.

**Warning:** this host revision has no working plugin credential resolver or
interactive destination editor. Only unauthenticated endpoints or tokens embedded
in the URL path/query are usable. URL tokens are sensitive: they reside in the
host's private destination store and may appear in exact-destination consent
disclosures or server logs. Never put them in package preferences. URL userinfo
(`user:password@host`) is forbidden by the host. Credential-reference destinations
fail closed until the host provides a resolver; no plaintext-header fallback is
provided. An unconfigured or revised host destination fails visibly.

`webhook` posts JSON `{title,body,priority,event,eventId}`. `ntfy` posts the body as
UTF-8 text to the exact configured topic URL, with `Title` and numeric `Priority`
(low=2, normal=3, high=4). Payloads use fixed summaries, not transcript contents.
Only 2xx responses succeed. Failure/refusal appears in the notification panel;
delivery does not fail or pause the session. Retry policy is **zero retries**,
including HTTP errors and uncertain deliveries, to avoid duplicating external
effects. Deduplication is generation-local, bounded to 1024 external event keys;
at capacity further external sends fail visibly until package reload. There is no
durable outbox or restart replay.

On this host revision `run.blocked` covers approval-related waiting; there is no
distinct public compaction-waiting or child-finished event. Such events cannot be
inferred safely from opaque related IDs.
