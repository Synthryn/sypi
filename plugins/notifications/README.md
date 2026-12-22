# Notifications

Sends a terminal, desktop or webhook notification when a run finishes, fails or waits for you.

The plugin runs as a full-access Node process, not an OS sandbox: install only bytes you trust. It requests exactly `desktop.submit`, `network.request`, `presentation.publish`,
`state.read` and `state.write`. It has no model tools, prompt additions, model
calls, runtime downloads, lifecycle scripts or runtime npm dependencies.

## Install

```sh
sypi --plugin install notifications
```

Or open `/plugins` in a session, choose **Notifications**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Preferences and status

`/notifications` publishes a portable status/preferences panel. The JSON policy
field and Save button use ordinary public input/button actions (keyboard and mouse
are the client's responsibility). The command also accepts
`arguments.preferences` containing a complete policy. A policy has `revision`,
`profileId`, `triggers`, `channels`, `priority`, `quietHours`, and
`externalDestinationId` (null unless the external channel is selected). Channels
are `terminal`, `native`, and `external`; triggers include `run.completed`,
`run.failed`, `run.blocked`, `approval.waiting`, `compaction.waiting`,
`child.finished`, `child.failed`, and `session.opened/closed/attached/detached`.
Defaults select the seven non-session triggers and the terminal/native channels.
Session lifecycle triggers are opt-in, observed even when no run is admitted.
Their terminal status uses a non-interactive session-owned notification (null
operation/run IDs), including suppression and native/external delivery failures.
It never borrows an earlier run or exposes run-bound preference actions.
Quiet hours use an explicit IANA `timeZone`
plus `startMinute` and `endMinute` (0–1439); equal endpoints disable quiet hours,
and wrapping midnight is supported. No priority bypasses quiet hours.

Preferences are profile-owned generic state documents saved with compare exchange;
a conflict or permission refusal appears in status rather than silently overwriting.
Approval waiting is high priority and resolution clears its pending status. The
paired approval-related `run.blocked` publication does not repeat an already
enabled terminal/native approval alert; unrelated blocked events still alert.
Native submission uses the runtime desktop backend (macOS osascript; Linux notify-send or
gdbus). Submission is not proof of display/read receipt, and uncertain submissions
are never retried. Failures are visible in the panel or peer diagnostics.

Observations and delivery deduplication are ephemeral. Restart does not replay an
outbox. Stream closure is reported; there is no automatic resubscribe/restart loop.

After unrelated plugin graph changes, a retained notifications host publishes
presentations under its own immutable instance generation. Event/source provenance
keeps the originating operation's graph generation.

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

In either Full or Minimal, open **Plugins → Network destinations**. Enter an id,
exact key-free POST URL without a credential reference, then Save destination. Select
**Edit <id>** to change it; Delete destination revokes delivery to that id. Save
creates a new revision, invalidating the old one. Copy the displayed id/revision
into preferences. HTTPS and public addresses are the defaults; private addresses
and HTTP loopback development each require an explicit user toggle.

The editor and `client.network.destinations.list/set/remove` routes are user-only;
model/plugin principals cannot read or mutate this private host store. Packages
cannot create destinations or grant consent. Every delivery uses `network.request`
admission/execution with destination/revision/method consent; installation consent
does not authorize an external send.

First-party notification examples use compatible key-free endpoints and do not
require paid services or additional API keys. Do not reuse AI-provider credentials
for a notification service. Generic credential-reference transport belongs only
to separately trusted third-party integrations; it is not a first-party service
sign-up or key recommendation. Secret values are never returned by the editor
or stored in package preferences.
Do not put secrets in URLs: URL path/query values are not redacted from the user
editor and may appear in consent or server logs. URL userinfo is forbidden.

`webhook` posts JSON `{title,body,priority,event,eventId}`. `ntfy` posts the body as
UTF-8 text to the exact configured topic URL, with `Title` and numeric `Priority`
(low=2, normal=3, high=4). Payloads use fixed summaries, not transcript contents.
Only 2xx responses succeed. Failure/refusal appears in the notification panel;
delivery does not fail or pause the session. Retry policy is **zero retries**,
including HTTP errors and uncertain deliveries, to avoid duplicating external
effects. Deduplication is generation-local, bounded to 1024 external event keys;
at capacity further external sends fail visibly until package reload. There is no
durable outbox or restart replay.

The host publishes `compaction.waiting` when an admitted request offers compaction
consent, using that request's original profile/run/configuration identity. It is
independent of approval-related `run.blocked`. The real paired `approval.waiting`
and `run.blocked` publication produces one external alert per approval identity;
unrelated blocked events remain distinct. Child completion/failure is published
once on transition to terminal, owned by the original parent admission, with the
child run ID as related identity. A later handoff cannot send the alert again.
Denied children count as failed; stopped/unknown children are not reported as
success or failure. These summaries contain no child transcript. Session lifecycle
events retain the host's captured session/profile identity; distinct attach/detach
occurrences remain distinct while repeated delivery of one event is deduplicated.
Quiet hours and destination consent apply equally to child and session events.
