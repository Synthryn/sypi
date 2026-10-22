# Provisional data SDK

The private `sypi` package exposes five ESM-only, Node-only entrypoints:

| Import                   | Purpose                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------ |
| `sypi/sdk/protocol`      | Public session types, canonical codecs, handshake negotiation and client-node guards |
| `sypi/sdk/host`          | Host envelope types, framing and negotiation (data only)                             |
| `sypi/sdk/hooks`         | Hook input/output types, validation and capture                                      |
| `sypi/sdk/contributions` | Contribution descriptors, negotiation and snapshot codecs                            |
| `sypi/sdk/client`        | Transport-free `PublicExchange` and `PublicExchangeFailure`                          |

These exports are provisional, not a permanent compatibility commitment. Package
version `0.5.0` is not the product Alpha target `0.1.0` or the negotiated core wire
version `1.0`/`1.1`. Host, hooks and contributions negotiate their own versions/features.
Unknown required features and incompatible versions are rejected, not silently
downgraded. Publication remains separately authorized; this package stays private.

```ts
import { PublicExchange } from "sypi/sdk/client";
import { encodePublicResult, parsePublicRequest } from "sypi/sdk/protocol";

const exchange = new PublicExchange();
const pending = exchange.prepare("client.session.detach", { attachmentId: "first" });
const request = parsePublicRequest(pending.frame);
// Inert example response, not a connection to a running host.
exchange.receive(encodePublicResult("client.session.detach", request.id, { status: "detached" }));
const result = await pending.result;
exchange.close();
```

Callers supply transport, authenticated identity and authority. This SDK starts no
host, installs or activates no plugin, registers no callbacks and grants no
permissions. `close()` rejects pending promises; it is not remote cancellation or
descendant cleanup. The exchange bounds pending requests and uses the existing
canonical method-specific schemas. Invalid replies do not consume pending work.
Local transport, credentials, runtime admission/issuer, storage, installers, failure
projection and history helpers are not exported. Root imports and undocumented deep
imports (including `sypi/dist/...`) are now rejected by package exports. Declaration
support modules in the archive are not supported entrypoints.

Core-only sessions do not capture or track plugin lifecycle state. The empty
authenticated contribution route remains available for first installation, but
lifecycle capture and journal/message interception start only with an active
package and stop again when the last package is removed or disabled. A configured
route without observers or commit-time listeners skips event construction; an
unsubscribed publisher skips delivery cloning while retaining synchronous safety
listeners for committed transitions.

Archive parsing is loaded on explicit package review/activation, and process
supervision and effect backends initialize only when a package needs them.
The journal schema/version gate still completes before runtime readiness.

`parseControlFrame(Uint8Array)` parses one LF-delimited JSON control frame, bounded
to 1 MiB and 64 nesting levels. It rejects malformed UTF-8/Unicode, duplicate keys,
non-finite numbers and invalid framing with the standard `SyntaxError` (there is
no SDK-specific error class). Its `ParsedControlFrame` result exposes a
`ControlValue` and canonical `logicalIdentity`; `ControlObject` describes object
values. The identity is not a digest or replay guarantee. Callers still validate
method schemas and authority; parsing alone grants neither.

## Generic route contracts (host/public 1.1)

Host 1.1 selects required/optional `host.effects.v1`, `host.observation.v1` and
`host.contributions.v1` only from the caller's `supportedCapabilities` set passed
as the fifth argument to `negotiatePluginHost`. The default supports supervision
only. The process host supports effects only when both the effect ledger and
trusted occurrence capture are supplied; observations and contributions additionally
require their trusted runtime bindings. Unselected methods are refused by the codecs. Host 1.0
feature-list overlap remains accepted and selected features are deduplicated.
Route feature selection also requires `identifierBytes >= 36` for runtime-issued
UUID occurrence identities; smaller selected bounds refuse negotiation before readiness.
Pass `protocol`, `features`, selected `limits` and (for contribution
messages or presentation effects) `contributionMode` in `PluginHostDecodeContext`.
Contribution registration requires registry protocol 1.1; portable views also
require `contribution.portable.v1`. Full envelopes obey both selected bounds.
For replies, also pass `responseMethod`, `responseId` and `responseParams` to check
request direction and instance/occurrence/action correlation.

`PluginHostOccurrenceReference` contains only wire identity, not an issuer or
authorization API. Routed invocations require `occurrenceId`. Generic effect
admit/execute/cancel contracts bind exact `PluginHostEffectSpec` arguments to an
action identity; results never establish that cancellation undid an effect.
Facilities are state read/CAS, portable presentation, desktop submit and bounded
POST network requests. `PluginHostMutation` describes host-stamped provenance.
These codecs do not implement a backend or approve execution.

The runtime transport multiplexes effect requests while an invocation is waiting;
six non-control peer requests may be active, with cancellation on a separate
control path. Runtime callers inject the authoritative occurrence capture,
current-authority evaluator and facility backends. None is available to package
imports. An occurrence freezes its original profile/configuration, generation,
reviewed digest, permission ceiling and registry lease. The authority evaluator
must check current installation/lease, exact resource and trusted approval,
and advance its epoch for stop, revocation or eligibility changes before ACK.

An admitted action captures its arguments and an absolute monotonic deadline.
Execute accepts only its issued identity/revision, consumes it once and rechecks
authority after backend acquisition, immediately before dispatch and before
releasing results. Terminal identities remain until occurrence close; exhaustion
refuses admission. Cancellation before dispatch has no effect; interruption after
dispatch is unknown unless completion is actually observed. Pending backend
cleanup retains capacity even after occurrence close. Restart never restores
executable handles. Declared capabilities and the captured profile ceiling both
apply; inherit-profile removes only the manifest ceiling, never current checks.

Inherit-profile effects use the original admitted profile's persistent consent
store, not the profile currently selected in a client. Admission can return an
eligible action before consent; side-effect-free preparation raises a generic
`runtime.plugin.approval.pending` notice when no exact grant matches. Only trusted
user clients can choose Deny, Allow Once, Always allow for this Workspace, or
Always Allow through `client.plugin.approval.offers.get` and
`client.plugin.approval.decide`. Packages cannot call these as trusted users or
issue their own receipts. There is no package-specific consent bridge.
Command and observer admission capture the original profile's eligible capability
ceiling, not an automatic grant. Session/configuration observations keep a null
run id: their consent is bound to the genuine occurrence/action, not a synthetic run.

Selectors fix origin, package id, reviewed digest, capability, state namespace/key,
presentation registration/revision, desktop target class, or network destination
id/revision/method as applicable. All-workspaces is exact-selector-only and requires
high-risk confirmation. Changed package bytes or destinations need new consent.
The receipt additionally binds the immutable effect, occurrence, action/revision,
original run (when present)/configuration and deadline. A committed grant that advances the epoch
produces a fresh validated execution claim; it never relaxes epoch equality.
Revocation fences pending consent and prepared dispatch, including once claims.
Declared mode retains its install-time manifest ∩ grant ∩ current-epoch checks.
Consent offers disclose the state namespace/key, presentation registration,
desktop notification target, or exact configured network URL and revision.
Network disclosure explicitly warns that data leaves the machine.

Backend acquisition receives actionId/actionRevision and the original ownership
snapshot for trusted approval. The evaluator distinguishes admission, resource
acquisition, final dispatch and result release; plugin callbacks cannot approve
themselves. An optional runtime settlement sink receives original-owner outcomes,
including observed late completion after an earlier unknown response or detach.
Wire cancellation does not rewrite that history. The ledger retains only bounded
terminal metadata, not private result bodies. Sink/cleanup failure retains
capacity and reports an incomplete reason rather than pretending cleanup passed.
Backend-owned awaits must call the runtime context's `assertCurrent()` immediately
before publication or send. The network adapter repeats this at socket readiness,
before submitting request bytes; revocation during connection setup sends nothing.

The generic private-state adapter uses existing private file ownership, locking
and atomic JSON publication. Namespace keys derive from authenticated
profile/origin/package/state namespace, not plugin paths. Deletion retains its
CAS revision and host-stamped mutation provenance. Publication uncertainty is
unknown, never permission to retry blindly; atomic publication does not promise
power-loss durability. Missing presentation, desktop and network ports refuse
before dispatch. The runtime's `NetworkRequestBackend` implements the network port;
it is host-injected, not a package export or automatic service registration.
Credential and Host header overrides are refused at effect admission. These ports
do not themselves provide contribution registration or live service dispatch.

### Network backend

Trusted user configuration uses `PrivateNetworkDestinations(stateRoot, workspace)`
and `setFromUser({id, url, method: "POST", allowPrivateAddresses,
loopbackDevelopment, credentialReference, returnCredentialedResponseBody?, ca?})`.
The optional `returnCredentialedResponseBody` flag defaults to false. When host
credential headers are attached, the response returns its `statusCode`, `body: ""`
and `bodyWithheld: "credential-bearing response withheld"` without reading the body.
Only the user can opt in with `returnCredentialedResponseBody: true`: **the endpoint
can echo your credential to the package; only enable for endpoints you trust not to**.
Optional `ca` is a PEM CA bundle (at most 16 KiB) scoped to that destination,
replacing the default trust roots.
Its private, locked, atomic version-1
JSON store is `network-destinations/destinations.json` beneath the runtime state
root (outside the workspace, owner-only directories/files). Every edit creates a
new revision; removal or revision mismatch refuses pending dispatch. These write
methods have no plugin route. A credential reference is an opaque host key, never
a secret. The injected credential resolver must authorize that reference against
the original profile/occurrence and exact destination before returning headers;
missing or out-of-scope credentials must reject, never borrow another profile.

`NetworkRequestBackend(store, credentialResolver[, dnsResolver])` checks the exact
destination revision during acquisition and again immediately before send.
HTTPS is required; HTTP additionally requires explicit `loopbackDevelopment`,
`allowPrivateAddresses` and loopback-only resolved addresses. Otherwise private,
loopback, link-local, multicast and reserved addresses are denied unless the user
explicitly allows private addresses for that destination. All DNS answers are
checked and one address is pinned for the connection while preserving URL Host
and TLS identity. Certificate verification is always enabled, even when
`NODE_TLS_REJECT_UNAUTHORIZED=0`. The optional resolver is only a DNS-boundary test seam.

Package headers cannot override credentials, Host, Cookie, Forwarded,
`X-Forwarded-*`, `Proxy-*`, `Accept-Encoding` or transport framing
(case-insensitive). The host sends `Accept-Encoding: identity`. For bodies allowed
by the destination policy (or requests with no attached credential), a response
with any non-identity `Content-Encoding` returns its status with an empty body and
`bodyWithheld: "unsupported-content-encoding"`. This relies on the endpoint's
declared `Content-Encoding`; undeclared or falsely labelled compression is not detected.
For opted-in credentialed bodies, reflected host credential values, raw Bearer/Basic
material and base64/base64url forms are replaced with `[redacted]`. Matching permits
each character to be literal or UTF-8 percent-encoded, with case-insensitive hexadecimal
digits. This is defence-in-depth, not a credential confidentiality guarantee: JSON
Unicode escapes, HTML entities, hex and arbitrary transformations can evade matching.
Default body withholding prevents those body echoes, but status, response-length
and timing side channels remain; this is not protection against a malicious endpoint
communicating credentials through those channels.
Transport errors expose only fixed settlement messages, never remote error details.
Requests (body plus serialized headers) and returned response bodies are capped at
16 KiB; oversized requests are refused. Responses without credentials are truncated
without following redirects. Opted-in credential-bearing responses reaching the cap
are conservatively withheld in full (`body: ""`, `bodyWithheld: "response-body-limit"`),
since truncation could split an encoded secret. Withholding preserves the observed
status and completed/known settlement. A 3xx status is returned, not followed.
Incomplete UTF-8 tails are omitted. The monotonic effect deadline bounds DNS, credential acquisition and
transport (120-second backend cap); cancellation destroys the owned connection.
The backend makes one POST attempt, with no automatic retry or connection reuse.
Observed bounded responses complete; transport failure after handing bytes to the
socket is unknown. Proven pre-send transport failures throw
`EffectFailure({effects: "none", reason: "not-delivered"})` (`failed/none`);
policy refusals remain `EffectRefusal` (`refused/none`). A plugin must never
automatically replay an unknown delivery.

Backend authors return JSON from `EffectBackendSlot.dispatch()` for
`completed/known`. Throw `EffectRefusal(kind)` only when no effect occurred
(`refused/none`). Throw `EffectFailure({ effects: "none" | "known", reason })`
for an observed failed operation with definite effect certainty, or
`EffectCancellation(reason)` only when cancellation is confirmed before external
dispatch (`cancelled/none`). These typed outcomes may also originate in `prepare()`.
Other dispatch exceptions remain `unknown/unknown`; other acquisition exceptions
remain `refused/none`. Do not convert an interrupted or unobserved external
operation into a definite failure or cancellation. Every acquired slot must still
release its resources; cleanup failure remains incomplete.

### Desktop backend availability

The runtime-only `createDesktopBackend` adapter implements `desktop.submit`
(title at most 128 UTF-8 bytes; body at most 512, enforced by effect admission).
macOS requires executable `/usr/bin/osascript`; a fixed `on run argv` script
receives title/body as arguments, never script source. Linux requires a configured
`DBUS_SESSION_BUS_ADDRESS` and executable `notify-send` on the trusted runtime PATH,
or `gdbus` when `notify-send` is absent. Availability checks do not send a
notification or guarantee that the session service will accept a later request.
Windows, missing tools and missing Linux session buses refuse `unavailable`
before dispatch. There is no fallback after a selected tool fails and no retry.

Execution uses the owned command runner without a shell, with a five-second
ceiling (including cleanup), bounded stdout/stderr, and no inherited environment
on macOS. Linux passes only the session bus address, display variables and
`XDG_RUNTIME_DIR`, not credentials or the parent environment. Trusted runtime
options may supply platform/environment and an absolute macOS executable path;
plugins cannot select executable paths or environment.

Exit zero with complete owned-process cleanup returns `{status: "submitted"}`;
this proves neither visibility nor reading. Failure before process creation is
`failed/none`; confirmed pre-spawn cancellation is `cancelled/none`. A timeout,
signal, nonzero exit or incomplete cleanup after process creation is
`unknown/unknown`: a utility failure cannot prove that the service received nothing.
The adapter is injected by its runtime caller, not exported through the data SDK.

Scoped observation uses subscribe/unsubscribe, observe/cancel and events.closed.
The host observation envelope includes occurrence, stream, canonical decimal
sequence and `PluginObservationOrigin`; legacy standalone observation payload
guards remain unchanged. Approval waiting/resolved and run blocked phases require
an operation context, related transition identity and their prescribed outcomes.

Contribution mutation/result types are shared with the registry and exported from
`sypi/sdk/contributions`, together with data capture and envelope/config guards.
Use `isContributionDescriptor(value, mode, true)` for the routed view contract:
`actionHandler` is required (null for display-only); interactive trees require a
validated handler. Omitting the third argument retains legacy descriptor checks.

Public 1.1 explicitly negotiates `plugin.commands.v1` for `client.command.invoke`
and `plugin.contributions.v1` for `client.contributions.snapshot` and
`runtime.contributions.changed`. Pass `PublicDecodeContext` after the selected
limits to request/result/notification codecs. Contribution replacements require
the selected contribution mode and matching attachment-local view bindings.
Event notifications and replay events must match `PublicDecodeContext.protocol`;
without a context, the codecs retain public 1.0 decoding. Command arguments use
the same bounded JSON validator as host invocation input, including safe integers,
string/key lengths and selected collection/nesting limits. Registration references
and observation event references obey the selected identifier-byte limit.
`PublicActionValue` is only press/choice/input, never arbitrary JSON.
The existing `PublicExchange` is a legacy public-session exchange; use the codecs
directly for these new selected methods. No sixth entrypoint or runtime internals
are exposed. This slice supplies contracts only: live dispatch, effects,
subscriptions and portable presentation are not implemented by the SDK.

### Runtime dispatch and observation

The process host can negotiate contributions and observations alongside effects.
Registration joins the authenticated instance to committed activation bindings,
reviewed manifest command declarations/hook phases, and validated handler contracts.
Registry discovery remains metadata, not permission. Command dispatch repeats that
join against the selected generation, exact revision and live eligibility.
Changing the selected profile or generation does not relabel an admitted result.

The runtime event publisher accepts committed transition captures, filters them
against the connection's profile and authenticated session associations, and runs
one observer callback per subscription. FIFO sequence numbers are stream-local.
Queue or reservation overflow closes the stream visibly through `host.events.closed`;
another subscription is not blocked. There is no historical replay or durable outbox.
Observation cancellation uses reserved control capacity even when normal output is
saturated; overflowing one subscription must not retire its shared process host.
Observer acknowledgements do not continue runs. Effect deadlines are captured
before callbacks and cannot be renewed by their completion.
Pending plugin approvals remain available after core termination until that exact
effect settles. Overlapping plugin approvals are presented in arrival order;
deciding one never discards another.
Controllers are refused while an observer for that run is active. Committed terminal
transitions fence later controllers independently of terminal observer delivery.
Subscription closure fences every owned occurrence, including acknowledged callbacks,
before acknowledging closure or advancing the stream cutoff. Approval resolution
closes pending waiting/blocked occurrences before resolution delivery. Presentation
targets must match the captured runtime, history, session and operation identity.
Independent permission-checked effects remain available during observer callbacks.

Portable host 1.1 negotiation accepts the same `group`, `text`, `choice`, `input`
and `button` interaction set as the contribution contract. Required and optional
sets must be unique and disjoint; legacy plugin 1.0 interaction rules are unchanged.
`presentation.publish` returns `{deliveryId, revision, status}`. Echo the returned
host-issued `revision` as `expectedRevision` when replacing that operation/run's
view; the initial publish uses the registration revision. Replacement invalidates
the previous attachment action bindings.

The private application accepts a trusted `pluginRoute` binding for the dispatcher,
publisher, attachment authentication and profile permission capture. Command admission
checks that binding, the selected profile and expected configuration revision; client
arguments never supply a permission ceiling. Public transport feature negotiation and
portable attachment delivery remain separate client integration work.

Queued submissions acquire their generation lease synchronously before admission
waits and retain it through execution or removal. Terminal queue paths release it;
restart enumeration acquires none. Explicit Resume revalidates the frozen selection,
acquires the current generation and refuses unavailable or changed plugin bytes.
Observer queues and active callbacks retain independent leases, so settlement of the
source submission cannot retire code still serving a terminal observation.

Application observation captures include the original profile, configuration revision
and submission ID. Durable message, model and tool receipts are published only after
their commits; queue transition captures are flushed after the queue lock releases.
No transcript, tool arguments or approval payload is added to these observer events.
Session open/attach/detach/close transitions retain the original session profile and
configuration capture; detachment never resolves identity from a later selection.

Activation publishes `plugin.activated` from the committed generation bindings only
after graph/state publication completes. Pass the same event publisher to activation
and its process hosts: shutdown or failure publishes `plugin.deactivated` once for
an actually activated instance, using its original profile/configuration/package
capture. Readiness failure and repeated shutdown do not invent lifecycle transitions.
A committed activation still publishes its captured bindings if state-backup cleanup
fails; the cleanup error remains visible to the caller.
Replacing selection alone is not proof the draining old instance has deactivated.

The private application command route is exercised with an authenticated local
client and a real child peer. Declared commands retain the admitted configuration
and generation; undeclared registrations and foreign attachments refuse dispatch.
A reused submission identity refuses a second invocation, including after completion.

### Live withdrawal and uninstall

The runtime-only `PluginRemovalController` binds each owned process host and accepts
`remove({ review, mode: "drain" | "cancel", uninstall })`. Withdrawal synchronously
detaches discovery, closes observer subscriptions and fences new invocations,
portable actions and effect occurrences before returning its cleanup promise.
Drain retains already-admitted invocation results; cancel explicitly stops them.
Neither mode undoes external effects or deletes sessions, drafts, history or private
plugin state. Runtime settlement retains completed and unknown effect outcomes.

The result is `removed` only after owned process cleanup, effect-resource release
and generation-lease release; otherwise `removal-incomplete` lists remaining owners.
Uninstall deletes only sealed staged package bytes, and only after those references
are gone. Call removal again after releasing retained work to finish uninstall.
Required dependents must be removed first: otherwise removal reports incomplete,
preserves the readable installed graph and keeps staged bytes.
Withdrawal revokes captured artifact approvals and prepared activation authority;
enabling again requires a fresh explicit user approval, not replay of a profile draft.
A crashed host exposes its failure through `removalStatus()`, withdraws only its own
registrations and occurrences, and never automatically restarts. Process-group
cleanup is not an OS sandbox or proof against session-escaped descendants.

## Authenticated workspace presentation

The workspace subscribes even before the first package is installed. Installation,
withdrawal and relevant configuration edits replace its authenticated contribution
snapshot in the same session, including open command-palette results. Refreshing
contributions never replays a command.

Portable content carries a host-owned `<package name> · plugin` header and visible
Plugin content / End plugin content boundaries. Labels inside that boundary are
plugin content, not SyPi approval authority. Equal choice labels retain separate
option identities. Installation approval belongs to the displayed review only;
replacing or discarding it invalidates its old approval control.

## Build and external consumer qualification

Use prepared Node `>=22.23.2 <23`, the repository's installed TypeScript, and matching
`@types/node` declarations for consumer development. The codecs use Node builtins
and `Buffer`; browser and CommonJS compatibility are not promised.

`npm run build` is the canonical build/pack command. It emits application JavaScript,
then `tsc -p tsconfig.sdk.json` emits only the five barrels' declaration closure,
then packs `.cache/package/sypi-0.5.0.tgz`. The archive remains the existing application
artifact with bundled SyTUI dependencies, not an isolated lightweight SDK.

Copy `tests/fixtures/sdk-consumer` to an external scratch directory. Install the
exact local archive there with `npm install --offline --ignore-scripts --no-audit
--no-fund /absolute/path/to/sypi-0.5.0.tgz`. Prepare matching Node type declarations
there without workspace links, source paths or ambient shims. Set `PREPARED_NODE`,
`PREPARED_TSC` and `SDK_CONSUMER` to absolute paths, then run:

```sh
"$PREPARED_NODE" "$PREPARED_TSC" -p "$SDK_CONSUMER/tsconfig.json" --noEmit --module NodeNext --moduleResolution NodeNext --skipLibCheck false
"$PREPARED_NODE" "$PREPARED_TSC" -p "$SDK_CONSUMER/tsconfig.json" --noEmit --module ESNext --moduleResolution Bundler --skipLibCheck false
"$PREPARED_NODE" "$SDK_CONSUMER/consumer.mjs"
```

Both compiler modes use the same fixture and archive. Consumed `@ts-expect-error`
controls reject invalid detach parameters and method-specific results. The real
ESM fixture asserts out-of-order replies, preservation of pending work after a
wrong result, all five entrypoint resolutions and deep-import refusal before
printing `SDK_DATA_COHORT_OK`. Record archive and fixture hashes with results.

The maintained language-neutral corpus is
`tests/fixtures/protocol-peer/control-values.json`. From the repository, select:

```sh
"$PREPARED_NODE" scripts/test.mjs --process-scope group --files packages/plugin-sdk/src/protocol-peer.test.ts --case "packed SDK data consumer and Python peer preserve canonical framing" --external-inputs .cache/external-inputs.json --deadline-ms 120000
python3 tests/fixtures/protocol-peer/peer.py tests/fixtures/protocol-peer/control-values.json
```

The selected ordinary test imports the source SDK barrel (`./protocol.ts`) and
validates source framing without `dist/`; it does not prove packed-export resolution.
It uses canonical TypeScript codecs as the oracle for accepted logical values and
refusals, without launching Python or a compiler. Packed exports and type contracts
are qualified only by the separate manual NodeNext, Bundler and `consumer.mjs`
commands above. The separately run Python command is a stdlib-only peer check for
this bounded corpus, not a packed-export check or canonical production validator.
Both exercise legal controls, false versus absent, decoded duplicate keys, safe
numbers, canonical cursors, strict UTF-8, negotiation rejection and frame limits.

This TypeScript/Python data cohort does **not** prove Rust conformance, other-language
support, real host register/invoke/cancel, live enable/disable/swap, authentication,
permission enforcement, generation fencing or resource cleanup. Those proofs and
per-platform security qualification remain separate required work. No compatibility
freeze, activation, remote actuation, release or publication is authorized here.
