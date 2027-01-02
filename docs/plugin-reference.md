# Plugin reference

New to SyPi plugins? Start with [Your first plugin](plugin-sdk.md).

The private Node ESM package has these supported entrypoints:

| Import                             | Contents                                                                                                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@synthryn/sypi/sdk/protocol`      | Public session codecs, types and negotiation                                                                                                          |
| `@synthryn/sypi/sdk/host`          | Host framing, method types, turn-service ABI types, `trackEffects`, text helpers and child-work guards                                                |
| `@synthryn/sypi/sdk/hooks`         | Hook inputs, outputs, guards and handler input narrowing                                                                                              |
| `@synthryn/sypi/sdk/contributions` | Reviewed contribution descriptors, schemas, selections and snapshots                                                                                  |
| `@synthryn/sypi/sdk/client`        | Transport-free `PublicExchange`                                                                                                                       |
| `@synthryn/sypi/sdk/addresses`     | The `address`, `address-write` and `address-list` tools' requests, replies and schemas, for packages that offer an `@<package>/...` meta address kind |
| `@synthryn/sypi/sdk/embed`         | Start or attach to a runtime session, send prompts, stream typed events, answer approvals ([Embedding SyPi](embedding.md))                            |
| `@synthryn/sypi/sdk/draw`          | Raster `Canvas`, built-in font and PNG encoder for packages that render a picture                                                                     |
| `@synthryn/sypi/sdk/redaction`     | `Redactor`, `BUILTIN_PATTERNS` and `SecretPattern`: the runtime's own secret redaction, for plugins that show or store text                           |
| `@synthryn/sypi/sdk/process`       | `startOwnedSession` and `OwnedSession`: the runtime's owned process-group runner for plugins that spawn commands                                      |

The SDK ships with SyPi and has its version (`@synthryn/sypi-plugin-sdk` pins that exact
release and re-exports these entries). Negotiated wire versions are
separate. These pre-release contribution shapes replace the earlier shapes
directly: there is no legacy tool/provider/layout descriptor mode. Undocumented
root/deep imports are not supported. Publication requires separate authorization.
The SDK supplies no installer, credential access, authority issuer or process
sandbox. Callers supply transport. Closing a local exchange is not remote
cancellation or proof of descendant cleanup.

## Developer-owned state migrations

Executable packages may declare a one-shot entry in their new manifest:

```json
"state": {
  "schema": 2,
  "concurrentGenerationWrites": false,
  "migrateFrom": [1],
  "migration": { "kind": "process", "command": "node", "args": ["migrate.mjs"] }
}
```

`migrateFrom` is a nonempty, unique list of nonnegative integer schemas, excluding
the target schema; both fields must be present together. Undeclared schema changes
remain refused. Review warns the user before approval. After old work drains and
old processes stop, the new entry runs once per package, before new hosts start,
with a ten-second supervised deadline. Entry paths must stay inside the package.
It receives JSON in `SYPI_PLUGIN_STATE_MIGRATION`, typed as
`PluginStateMigrationContext` from `@synthryn/sypi/sdk/host`: `fromSchema`, `toSchema`,
`documents` (`path`, `profileId`, `namespace`, `key`), and executable `directories`
(`path`, `profileId`). Paths refer to the actual plugin namespace, including old
late writes, not copies. Managed JSON documents contain `value` plus runtime
`owner`, `revision` and `mutation` metadata; transform only `value`, preserving
the metadata and the existing 64-KiB document limit. Exit zero only after all work
has completed; nonzero exit, timeout or incomplete cleanup refuses activation.
Executable directory inventory includes known profiles, current bindings, and
profiles identified by attributed managed documents. Historical hashed directories
whose profile ownership is no longer identifiable are retained, not guessed.

SyPi takes **no backups**, and does not undo in-place writes on failure or a later
readiness refusal. The old graph may remain selected, but previous-version hosts
remain stopped over possibly migrated data, including after refresh or restart.
A persisted migration boundary refuses uncertain or incompatible schemas rather
than replaying migration; excluded profiles remain refused. The developer owns
compatibility and atomic migration/rollback. Unattributed legacy documents are
not guessed. Migration has the same unsigned full-user-access trust boundary as
other executable package code; writer leases are not a sandbox.

The real-process crash regression in `tests/integration/runtime-kill.test.ts`
interrupts a runtime-staged private-state migration before graph publication:
the old generation and original state survive. That staged-write proof does not
qualify developer-owned in-place migration rollback. A crash during a declared
in-place migration preserves uncertainty and keeps previous-version hosts stopped.

### Bounded network reads

`network.request` accepts `GET` with an empty `body` and optional `url`, in addition
to `POST`, `PATCH`, `PUT` and `DELETE` (no `HEAD`, no `OPTIONS`). `responseHeaders: true` makes the
result also carry `headers` (lower-cased names, `Set-Cookie` and authentication challenges left out,
secrets redacted, absent when the body is withheld) and `truncated` for every method. A trusted `PrivateNetworkDestinations` entry must match the method,
destination ID/revision and exact URL, or explicitly grant a same-origin directory
`urlPrefix` (any method; the user creates it, and each write still needs consent). Under a prefix a request path may carry an encoded slash
inside a segment (`/projects/group%2Fname`), because the prefix is also checked on the decoded path: a `.` or `..` segment (also with `;params`, as in `..;`),
an encoded backslash, a control character, any `%25` (so no second layer of encoding) or an escape from the prefix is refused. Plugins cannot create these entries. No redirect is
followed, no transport retry is made, private addresses require explicit permission,
and DNS is validated/pinned. GET results report `sourceUrl`, `contentType` and
`truncated`; bodies are capped at 16 KiB by default and the occurrence deadline
bounds all work (see below for raising or lowering the cap). Reaching the cap conservatively reports truncation. Credentialed
bodies remain withheld by default and credentialed content-type headers are hidden.
A stored destination token is sent as `Authorization: token <value>`, `Bearer <value>`, `Bot <value>` (Discord bots) or `Token token=<value>` (scheme `Token token=`), as the bare
`Authorization: <value>` (scheme `plain`, for services whose personal API keys take no prefix), as
`Authorization: Basic base64(user:token)` (scheme `basic`: the guided HTTP API setup asks for the email or user
name and the token separately, for example Jira Cloud; the pair is stored as one secret `user:token` and the user
name may not contain a colon), or, for services that read an API-key header, as `X-API-Key: <value>` (scheme `X-API-Key`), or as `X-Subscription-Token: <value>` (scheme `X-Subscription-Token`, Brave Search).

**Response cap.** A GET body reaches the package inside one host frame (64 KiB), so the cap has a hard
maximum of 48 KiB (49152 bytes) and defaults to 16 KiB. The first of these that is set applies:
the destination's `maxResponseBytes` (1024 to 49152, set by the person), the manifest's `maxResponseBytes`
(the package's own default, the same bounds; a manifest outside them is refused), else 16 KiB. The transfer
stops at the cap, so memory is bounded by it; `truncated: true` tells the package the body was cut. A
service whose answers are larger belongs behind its own paging parameters (streaming is not offered).
Host strings are at most 16 KiB, except a network result's body, which may use the frame: a package built
with an SDK older than this change refuses a longer body (the call fails), so rebuild it before raising its cap.
See the [optional web package](../plugins/search-fetch/README.md) for installation
and provider configuration. It includes search/HTTP retrieval, not a browser
engine or custom browser-control adapter; browser MCPs remain independent third-party choices.
All network effects require separate destination/revision/method consent, including
declared-capability packages. Installation's generic `network.request` permission
does not authorize a destination; a host without a consent service refuses network
effects.
The private destination editor supports GET, POST, PATCH, PUT and DELETE and preserves the chosen
method when editing. Credential references resolve from the occurrence's admitted
profile snapshot, not later profile edits; live revocation checks still apply.
A persistent destination grant created by a tool invocation may refresh that
invocation's parent consent claim only across consecutive grants attributed to
the same operation and execution. Revocations and unrelated epoch changes still
fence the parent result; an ambiguous dispatched call remains `unknown`.
The same rule covers persistent file-read consent inside a command's read-only
`model.submit`: host-only provenance links the nested read to that exact command.
Only its consecutive grants can refresh result release; revocation fences remain
in force even when a later grant exists.

### Large bodies through workspace files

A host frame carries at most 64 KiB, so bodies of megabytes (generated images, uploads) move
through files instead. A trusted destination opts in with `maxFileBytes` (1 KiB to 64 MiB).
Then a `network.request` may carry `saveTo`: an absolute path inside the workspace that the
host creates exclusively (an existing file or symlink is never opened) and fills with a 2xx
response body, so the plugin receives `{ statusCode, body: "", savedBytes }`. A non-2xx answer
still returns its short text body and leaves no file. The transfer stops past `maxFileBytes`
and when the body contains the stored credential in plain, base64, base64url or
URL-encoded form; the partial file is removed and the result carries `bodyWithheld`
(`response-body-limit` or `credential-bearing response withheld`). A `POST` may instead
carry `bodyFile` (with an empty `body`): a regular, non-symlink workspace file of at most
`maxFileBytes`, sent with an exact `Content-Length`. Both paths are resolved against the
workspace's real location; without `maxFileBytes`, outside paths, relative paths and
missing directories are refused before any request.

### Reporting effects of a failed invocation

`trackEffects(request)` from `@synthryn/sypi/sdk/host` wraps a plugin's host `request` function and
remembers which occurrences ran a `host.effect.execute` that completed, reported an
effect, or hit its deadline (outcome unknown). Pass `tracker.request` to the consumer and
answer a failed `plugin.invoke` with `effects: tracker.effects(occurrenceId)`: `"none"`
when the failure happened before any effect (admission refused, execution refused with
`effects: "none"`), `"unknown"` otherwise. Call `tracker.finish(occurrenceId)` once the
invocation reply is sent so the set stays bounded.

### Validating outgoing frames

Host JSON carries safe integers only (no fractions: send text or integer units), bounded
nesting and frames of at most the host's frame limit. `hostSender(write, limits?)` from
`@synthryn/sypi/sdk/host` returns a `send(frame)` that checks every outgoing request, result, publish
and state write against those rules and throws at the call site, naming the offending path
(`$.params.effect.value.rate=0.92 is not a safe integer ...`), instead of the host shutting
the plugin down on a refused frame. `checkHostFrame(frame, limits?)` is the same check
returning the encoded line. Settings that mean a fraction (a currency rate, a price) are
decimal text, e.g. `"0.92"`.

A tool that returns a picture answers with `{operation: "read-image", path, mimeType, data}`
(`data` is base64) next to its other result fields, and the model then sees the image. The
whole result is one frame of at most 65536 bytes and base64 adds a third, so keep a raw
image under about 44 KB (the other fields take a little of the frame). A larger image is refused
at the call site with an error naming the `read-image` result and the limit; shrink or
re-encode it first.

### Waiting for host replies

`Pending` from `@synthryn/sypi/sdk/host` tracks a plugin's requests to the host.
`call(id, method, params, ms)` rejects after `ms`, except `host.effect.execute`, which waits for
the host's longest deadline (30 minutes) plus one minute and is cancelled when that passes.
`settle(id, outcome)` delivers a reply; one that arrives after its deadline is dropped.

### Reading incoming frames

A plugin's stdin loop passes each line to `decodePluginHostFrame` with the method of the
request a response answers. `hostFrameId(line)` from `@synthryn/sypi/sdk/host` returns the frame's
string `id` (or `undefined`) so the loop can look that request up first; it accepts the line
as text or bytes and throws on text that is not JSON.

### Text helpers

`@synthryn/sypi/sdk/host` exports the small text helpers plugins keep needing:

| Helper                                 | Result                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| `clip(value, limit)`                   | `value` cut to `limit` characters, the last one `…`; shorter text comes back unchanged |
| `oneLine(text)`                        | Every run of whitespace becomes one space, the ends trimmed                            |
| `clipLine(text, limit)`                | `clip(oneLine(text), limit)`                                                           |
| `plural(count, one, many = one + "s")` | `"1 file"`, `"2 files"`; pass `many` for `"2 matches"`                                 |
| `isRecord(value)`                      | A plain object: not `null`, not an array                                               |

### Child-work results

`child.roles` answers a `ChildRolesResult` (`parentRunId`, `contextRevision`, `roles`,
`effectiveLimits`); `child.start`, `child.status` and `child.await` answer a
`ChildWorkSnapshot`. An effect's `value` reaches the plugin as `unknown`, so check it instead
of casting: `expectChildRoles(value)` and `expectChildSnapshot(value)` return the typed value
or throw a `TypeError`; `isChildRolesResult` and `isChildWorkSnapshot` are the same checks as
type guards. `ChildRoleBinding`, `ChildWorkLimits` and `ChildWorkSnapshot` are exported types.

### Typed handler values

A `plugin.invoke` request carries a hook handler's input as host JSON. `transformInput(value)`
and `controllerInput(value)` from `@synthryn/sypi/sdk/hooks` return a `PluginTransformInput` or
`PluginControllerInput` (the same checks the host applies) or throw; `observerInput(value)` does
the same for an observation's event. Going the other way, `toHostJson(value)` from
`@synthryn/sypi/sdk/host` returns `value` as `PluginHostJson` after checking it against the host JSON rules
(safe integers, bounded nesting), throwing with the offending path, so a handler's `output` or a
state `value` needs no cast. Type the host request function as `HostRequest` (exported from
`@synthryn/sypi/sdk/host`; it is what `trackEffects` takes and returns), and type a panel delivery as
`ContributionDelivery` so a malformed view tree fails at compile time.

The public session contract lists some calls no runtime answers yet: `client.handshake`,
`plugin.handshake`, `client.session.detach`, `client.session.cancel`, `client.session.replay`,
`client.session.snapshot` and `plugin.contribution.describe`.

## Where a plugin runs

A plugin whose entry runs on Node runs in a worker thread of the runtime, one thread per plugin;
any other entry keeps a process of its own. A plugin written for its own process runs unchanged:
it reads frames from stdin and writes them to stdout, `process.argv[1]` is its entry,
`process.cwd()` is its directory, SIGTERM handlers run when SyPi stops it, and `process.exit`
ends only that plugin. Permissions apply the same way in both.

Unless it is an official plugin, [`plugins.sandbox`](security.md#plugins-in-a-sandbox) (on by default on
macOS and Linux) runs it in a sandboxed process of its own instead: with nothing declared, no network,
no child processes, and no files but its package and the folders the host gives it. Declare
what you use in `machineUse`, or the plugin fails for the people who install it.

What differs in a thread:

- `process.chdir` is unavailable, and raw relative `fs` paths and an explicit relative `cwd` given
  to `spawn` resolve against the runtime's working directory. Build paths from `process.cwd()` or
  `import.meta.dirname`. A child started without a `cwd` starts in the plugin's directory.
- Children are killed when the plugin stops or exits. A child started with `detached: true` is
  not tracked and is not killed.
- The JS heap is capped at 256 MB. The extensions screen shows **Memory (JS)**: the thread's JS
  heap and the buffers it holds, plus its children's memory. Other native memory of the runtime
  is shared and not counted.

### Limits

- **Memory.** The 256 MB cap bounds the JS heap only. Buffers and native memory are not bounded.
- **Crashes.** An uncaught JS error, `process.exit` or a full heap ends the plugin's thread only.
  A crash in native code (a segfault in an addon) is not contained: it takes the runtime with it.
- **Shared thread pool.** Plugin threads share the runtime's libuv pool, so slow `fs`, `crypto`,
  DNS or `zlib` work in one plugin can delay the others and the runtime.
- **Relative paths** resolve against the runtime's folder, not the plugin's (above).
- **Frames** are at most 65,536 bytes, nested at most 16 deep, at most 128 entries a collection.
- **Views** have at most 128 nodes and at most 32 children a group. The 16-deep frame limit counts the
  envelope too: at most five groups fit around text or a button, four around a table, choice or badges.
- **Effects.** At most 128 admitted effects (256 KiB in all) are held at once, and they are freed
  when the call that admitted them ends. A finished panel update that a newer
  one replaced stops counting after a minute, so a long call can redraw its panel once a second.

## Test-only language peers

The Python and stdlib-only Rust peers in `tests/fixtures/protocol-peer/` are
test fixtures, not distributed SDKs or production protocol validators. They
consume the shared `control-values.json` corpus and exercise the same
`ProcessPluginHost` lifecycle as the Node peer.

Run the Rust peer test with Node 22 and `rustc` on `PATH`:

```sh
node --test --test-concurrency=1 tests/consumer/rust-peer.test.mjs
```

It compiles the fixture into a temporary directory, checks the shared corpus,
and covers registration/readiness, invocation, cancellation, failure and cleanup.
Missing `rustc` fails the cell; Rust is not required by default tests or CI.

## Manifest fields

A manifest (`plugin-manifest.json`) is a closed object: an unknown key refuses it as
`invalid-metadata`. Every field, with where it is explained:

| Field                   | Required | Meaning                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifestVersion`       | yes      | Always `1`                                                                                                                                                                                                                                                                                                                        |
| `identity`              | yes      | `origin`, `id`, `version`; an optional `digest`, which the official packages leave out                                                                                                                                                                                                                                            |
| `hostProtocol`          | yes      | Supported host protocol range, such as `1.x`                                                                                                                                                                                                                                                                                      |
| `platforms`             | yes      | Non-empty list such as `darwin-arm64`, `linux-x64`                                                                                                                                                                                                                                                                                |
| `dependencies`          | yes      | Identities of other packages (at most 1024; the official packages declare none)                                                                                                                                                                                                                                                   |
| `entry`                 | yes      | `{kind: "declarative"}` or `{kind: "process", command, args}`                                                                                                                                                                                                                                                                     |
| `runtimes`              | yes      | `{kind, range, managed}` per runtime the process needs                                                                                                                                                                                                                                                                            |
| `commands`              | yes      | Slash commands: `{id, name, description}`                                                                                                                                                                                                                                                                                         |
| `tools`                 | yes      | Complete tool descriptors, with `consent.readOnly` and `everyCall` ([Model-facing tools](#model-facing-tools))                                                                                                                                                                                                                    |
| `loops`, `providers`    | no       | Complete loop and provider descriptors                                                                                                                                                                                                                                                                                            |
| `childRoles`            | no       | Suggested default child roles                                                                                                                                                                                                                                                                                                     |
| `hooks`                 | yes      | `{event, activation}` per hook the package registers ([Request and tool transforms](#request-and-tool-transforms))                                                                                                                                                                                                                |
| `ui`                    | yes      | `portable`, `surfaces`, optional `richRenderers` (`table`, portable only), `layouts` and `modes` ([Interface modes](#interface-modes))                                                                                                                                                                                            |
| `state`                 | yes      | `schema`, `concurrentGenerationWrites`, optional `migrateFrom` and `migration` ([migrations](#developer-owned-state-migrations))                                                                                                                                                                                                  |
| `requestedCapabilities` | yes      | The exact permissions the package asks for, unique; empty with `permissionMode: "inherit-profile"`                                                                                                                                                                                                                                |
| `permissionMode`        | no       | `"inherit-profile"`: effects use the profile's own consent instead of a declared ceiling                                                                                                                                                                                                                                          |
| `impact`                | yes      | Your own statement, review metadata only: `staticPrompt` and `conditionalPrompt` (lists), `modelCalls` (`beforeInvocation`, `afterInvocation`), `contextBytes` and `tokens` (each `status`, `value`)                                                                                                                              |
| `hostValues`            | no       | Values the host hands the process at start: `userThemesDirectory`, `sshAgentSocket`, `packageSettings`, `dataDirectory`, `homeDirectory`, `environmentPassthrough`                                                                                                                                                                |
| `secretSettings`        | no       | Secrets the person enters in Settings: `{id, label, keyed}` (at most 16; [Host APIs](#host-apis-jobs-secrets-and-files))                                                                                                                                                                                                          |
| `settings`              | no       | The package's own settings, drawn as a form in Settings > Plugins and saved to its profile settings: `{id, kind, label, help?, default?}` with `kind` one of `text` (`maxLength`), `url`, `integer` (`min`, `max`), `boolean`, `choice` (`choices`); at most 32; an id that looks like a secret is refused (use `secretSettings`) |
| `channels`              | no       | Messaging channels the package holds: `{id, label, hosts}` (at most 4; needs the `channel` capability and the text settings `<id>Senders`, `<id>Approvers`; [Channels](#channels-inbound-messages-and-remote-approvals))                                                                                                          |
| `maxResponseBytes`      | no       | The package's default cap on a network GET body, 1024 to 49152 (default 16384); a destination's own cap wins                                                                                                                                                                                                                      |
| `guidedSetup`           | no       | `"git-host"`, `"git-host-api"`, `"git-host-api-directory"`, `"http-api"` or `"work-tracker"`: the client's guided setup for that recipe writes into this package                                                                                                                                                                  |
| `displayName`           | no       | How people read the package (at most 64 characters)                                                                                                                                                                                                                                                                               |
| `toolTitles`            | no       | Tool contribution id to a human title (at most 64 characters)                                                                                                                                                                                                                                                                     |
| `menus`                 | no       | Context menu items: `{id, target, label, command}` ([Reviewed contributions](#reviewed-contributions))                                                                                                                                                                                                                            |
| `provides`              | no       | Roles the package fills: `{role, command}`; see below                                                                                                                                                                                                                                                                             |

`loops`, `providers`, `childRoles`, `hostValues`, `guidedSetup`, `displayName` and `toolTitles`
are described under [Reviewed contributions](#reviewed-contributions).

## Reviewed contributions

`pluginManifest(declarations, { id, version, ... })` from the same entry writes a manifest from the
plugin's declarations ([first plugin](plugin-sdk.md)).

`PluginManifest` is exported from `@synthryn/sypi/sdk/contributions`. Manifest version 1
retains commands, hooks, dependencies, requested capabilities and impact
measurement declarations. `tools` now contains complete tool descriptors, not
command-like `{id, name, description}` metadata. Optional `loops`, `providers` and
`ui.layouts` contain their complete reviewed descriptors. Registration must match
the reviewed schema, handler and identity by JSON data, independent of object
prototypes or property order; a package cannot register a different schema under
an approved name. Installation review displays schemas and invocation
consent, plus loop/provider/layout declarations without executing package code.

The generic route remains LF-delimited JSON-RPC with strict UTF-8, duplicate-key,
safe-number, frame, nesting and collection limits. Negotiate contributions before
`host.contributions.describe`; every registration has runtime-issued identity and
revision. Metadata validation does not establish permission or executable support.
Existing command, observer, controller, portable view, configuration, workflow,
reviewer and navigation families retain their separate feature requirements.
Unknown required features refuse activation, not silently downgrade authority.

A manifest may add `childRoles` (at most 16): suggested default roles for its own child-work
contributions, each `{roleId, label, instructions (at most 2048 characters), tools, contributionIds}`.
`tools` is a subset of `read` and `todo`; `contributionIds` (1 to 8) must name the manifest's own
commands or tools; unknown keys and duplicate role/contribution pairs refuse the manifest. A
suggestion is not a grant: when the package is enabled in a profile that binds none of its roles,
the host binds them to that profile's own model, adds `read` and file grants only where the host
already holds a read grant, and never replaces explicit `hostChildWork` bindings.

A manifest may add `hostValues`: names from a closed list of values the host hands the package's
process at start, each as an environment variable. The host provides a declared value to any package
that declares it and to no other; unknown or duplicate names refuse the manifest, and install review
lists what the package will receive. `userThemesDirectory` is the user's themes folder
(`SYPI_PLUGIN_THEMES_DIR`, only when one is recorded); `sshAgentSocket` is the runtime's SSH agent
socket (`SYPI_PLUGIN_SSH_AUTH_SOCK`), an offer the package may use only after the user opts in
inside the package; `packageSettings` is JSON of `<state>/<package id>.json` plus the workspace id
(`SYPI_PLUGIN_SETTINGS`); `dataDirectory` is a private folder `<state>/data/<package id>` for the
package's own files (`SYPI_PLUGIN_DATA_DIR`), created on start and never read or pruned by the host;
`homeDirectory` is the runtime's own home folder (`SYPI_PLUGIN_HOME`, its `HOME`; absent when that is
unset or not an absolute path), for packages that read per-user files such as `~/.ssh/config`: the
plugin process has no `HOME`, so without it the operating system's idea of the home would be used.
`environmentPassthrough` is JSON of the runtime's variables that the person named in the package's settings
`envPassthroughNames` or `passEnv` (names) or `envPassthroughPrefixes` (beginnings of names), each a list or
comma-separated text (`SYPI_PLUGIN_ENVIRONMENT`, `{}` when none is named).
A value grants nothing beyond the environment variable.

Where `runtime.sandbox` holds an official package, its process gets `SYPI_PLUGIN_SANDBOX_NOTE`: a
text that says what the command sandbox closes and which setting opens it, for the package to add
when a program it starts fails.

A manifest may add `guidedSetup` (the field table above lists every value): the client's guided setup for that
recipe (palette actions "Connect a Git host" and "Connect a Git API") writes its settings into
whichever installed, enabled package declares it, so core names no package. Both recipes give the
package settings `{baseUrl, repository?, read, writes}` over network destinations and store the token
under a credential reference. For `git-host` the API lives under `<baseUrl>/api/v1/`; for
`git-host-api` the address the person types is the API root itself (`<baseUrl>/`), and the `POST`
destinations also cover creating issues and posting pull request reviews. A package whose settings
also accept a `writes` entry with `urlPrefix: true` declares `"git-host-api-directory"` instead: the
same recipe, plus an offered (and disclosed) `POST` destination for the repository's API directory.
For every `guidedSetup` recipe, the client's guided setup writes its settings into whichever installed, enabled package declares it, so core names
no package. For `git-host` the package reads settings `{baseUrl, repository?, read, writes}` over
network destinations. For `work-tracker` the settings are `{baseUrl, workspace, read, writes}`: a
GET URL-prefix destination for the API, plus one POST and one PATCH destination at the workspace's
folder prefix (`writes` entries are `{destinationId, destinationRevision, url, method}`), with the
API key stored as an `X-API-Key` credential. For `http-api` the settings are
`{destinations}`, entries `{destinationId, destinationRevision, method, url}`: one URL-prefix destination
per method (GET, POST, PUT, PATCH, DELETE) at the address the person types, with an optional token stored
as a `token`, `Bearer`, `Bot`, `Token token=`, `plain`, `X-API-Key`, `X-Subscription-Token` or `basic` credential; running it again for another address adds that address's
destinations and keeps the rest of the package settings.

A manifest may add `displayName` (1 to 64 characters, no leading or trailing space), how people read
the package: panel headers, the extension manager and tool cards name it instead of its id. It may
also add `toolTitles`, a map from a tool's contribution id to a human title of the same bounds (the key may carry the package prefix, `ssh.exec`, or not, `exec`; both find the title)
(`"ssh.exec": "Run on host"`); an id that names no tool in the manifest refuses it. A card's title
reads `<display name> · <tool title>` (`tools.pluginToolTitle`). Both are display text: they are not
part of the tool's identity, schema or consent.

A manifest may add `menus` (at most 16), context menu items for messages, code blocks, file paths and
links: `{id, target, label, command, prefill?}` with `id` as `[a-z][a-z0-9-]{0,63}`, unique; `target` one of
`message`, `code`, `path`, `link`; `label` of 1 to 64 characters; `command` the name of one of the
manifest's own `commands`. The client lists the item under the package's name on that target, and
choosing it runs the command as typing it would (same consent), with the target's text as the
argument (`{text}`): a message's markdown, the code, the path or the URL. An optional `prefill` (1 to
128 characters, no control characters, no leading or trailing space) makes the item run nothing: it
puts `/<command> <prefill> <text>` in the message being written for the person to finish and send
(refused with a notice while the message already has text). It adds no authority:
an unknown target, command, key or a repeated id refuses the manifest. See
[context menus](context-menus.md#items-from-packages).

A manifest may add `provides` (at most 16): `{role, command}` entries saying the package fills a client
role with one of its own `commands`, so core names no package. A role is filled once per manifest; an
unknown role, a command the manifest does not declare, a repeated role or an extra key refuses it. With
several installed, enabled packages filling a role the first by package id is used.

The mechanism lets core drive the goal, memory and plan packages without naming them.
`goal-control`: the command takes `{text}` (an objective, or `status`, `resume`, `stop`) and the
package publishes its progress as the `goal-progress` panel. `memory-store`: the command lists memories
(argument `{after}` for the next page) and the package also declares `memory-update`,
`memory-delete`, `memory-reflect-apply` (argument `{text}`, the id of the proposed summary the person
saw; any other id saves nothing) and `memory-reflect-discard` and publishes the `memory` panel.
`plan-view`: the package publishes the `plan-mode` panel the client reads the plan phase from.
Without a provider, the feature that needs the role has no state and refuses its commands.

A panel button whose node id reads `client:<verb>:<text>` asks the client for something only it can do
(client setting _Plugins > Buttons that fill the message_) and never reaches the package: `insert`
(text into the unsent message), `copy`, `edit` (open a path in the editor pane), `toast`, `attach`
(a picture at an absolute path), `cd` (move the session to a directory, as `/cd` does, with its confirmation), `connect` (open the guided "Connect an HTTP API" form; `client:connect:api`; `client:connect:api <address> <name>` opens it with that address and short name filled in, still editable). A node id is at most 256 bytes, so longer text is held by the view:
a `text` node whose id is `payload:<id>` is not drawn and `client:insert:payload:<id>` /
`client:copy:payload:<id>` use its text (at most `pluginViews.maxPayloads` such nodes per view, each
at most `pluginViews.maxPayloadBytes`; a missing or oversized one is refused). `client:clipboard:<command>`
and `client:selection:<command>` read the terminal clipboard (or its primary selection, where the
terminal has one) through the terminal's clipboard-read protocol and run the package's own command
`<command>` with that text as its argument. Per `pluginViews.clipboardRead` / `selectionRead` the
person is asked first (a second press of the button), always allows, or never allows it; a terminal
that cannot hand the text over is reported in the panel's status line. `client:run:<command> <argument>`
runs the package's own command at once, as if its slash command were typed and sent (no model turn
unless the command starts one).

A `toast` intent's text is either plain words or a JSON object `{text, title?, tone?, durationMs?,
actionId?, argument?, buttons?}` (`buttons`: up to three `{label, actionId, argument?}` that run a
client action when pressed). `clientToastNodeId(toast)` from `@synthryn/sypi/sdk/host` builds the node id and
refuses what the client would. The client marks the toast with the package that asked for it, and
the notification center (`/inbox`) keeps it, buttons included, after it has gone; do-not-disturb
holds the toast back but not the history.

Portable publications retain a read-only text rendering in session history, including
the producing package/version, digest and execution provenance. History does not
invoke plugins or retain callback/action handles; disabling or removing a package
withdraws its live controls but not its saved content. The generic TUI transcript
shows these entries as saved plugin output. Per session, the latest 32 publications
are retained, each capped at 4096 characters (with a truncation marker); older
publications fall out of this bounded display history. Saved publications are
grouped before the independently bounded latest 32 conversation entries, so
publication volume cannot hide recent user, assistant or tool messages.
Existing records from before this capture path are not reconstructed by executing a plugin.
Unknown or malformed saved display records are ignored rather than interpreted as
live contributions; private-file ownership and access checks still apply.

### Ghost text in the message box

A portable `view` placed on the `composer-ghost` surface (declare `"composer-ghost"` in `ui.surfaces`) is
not drawn as a panel: the client draws the text of its newest publication, collapsed to one line, dimmed
in the empty message box. Tab accepts it into the box, typing dismisses it, and publishing empty text
withdraws it. Use a `text` root and `requiredInteractions: ["text"]`. The setting `composer.ghostText` turns
the surface off.

A view placed on the `composer-words` surface (declare `"composer-words"` in `ui.surfaces`) is not a
panel either: its newest publication, a `text` root, is a vocabulary the client uses to finish the word
being typed at the end of the box. The text is the shortest prefix to complete (a number) followed by
candidate words, best first, all separated by single spaces (at most 32768 characters). The client
matches the typed prefix against the words locally and Tab accepts; publishing empty text withdraws it.

### Status line segments

A portable `view` placed on the `running-work` surface (declare `"running-work"` in `ui.surfaces`) is
not drawn as a panel: the client draws the text of its newest publication in the status line, as
segment `statusline.segment.<package id>.<view id>`. Publishing empty text hides it. A publication is
per session, so each session's status line shows what the package last published for that session; the
status line's own layout settings place it and decide whether unlisted segments show.

A `badges` root draws the segment toned: its labels are the text and the most severe tone among them
(`neutral`, `info`, `success`, `warning`, `danger`) picks the theme colour (setting `statusline.tones`).
The package lists `badges` in `optionalInteractions` when it negotiates; an empty segment is a plain
`text` root.

#### Press to open (`pressCommand`)

A status view may set `pressCommand` to the name of one of its OWN commands (the same name rule as
`client:run`: lowercase letters, digits and `-`, at most 64 characters, never dotted, so it cannot
reach another package's command). When the person presses or taps the segment, or focuses it with Tab and
presses Enter, the host runs that command as if its slash command were typed and sent, with no
argument. Nothing runs without a press. The field is accepted only on a `running-work` view; a
malformed or foreign name makes the descriptor invalid, and a name the package has not registered as a
command leaves the segment plain text. The segment is a quiet button, a full-size tap target on a phone.
The official cost-guard, containers and terraform packages use it to open `/budget`, `/containers`
and `/tf`.

#### Time tokens (the host's minute tick)

A package must not run timers at idle, so a clock or countdown would go stale between events. Instead
put a token in the segment text and the host keeps it current: `{time:24}` (`14:05`), `{time:12}`
(`2:05 PM`) and `{left:<end epoch ms>}` (`12m` while counting down, then `done`). Surrounding text is
kept (`focus {left:1764338700000}`). The host expands tokens when it draws, so the package publishes
once, not every minute, and is not woken.

While at least one drawn segment holds a token, the status line subscribes to one shared timer aimed
at the next wall-clock minute and redraws on each tick; with no such segment drawn (none published,
hidden, or empty) there is no timer at all. Put a plain-text rendering in the view's `fallback` for
hosts that do not expand tokens. Only these tokens are expanded; other `{...}` text is shown as written.

### Client surfaces: pages and terminals

A manifest may add `clientSurfaces` to put screens on the client itself, beyond panels and status
segments. It is versioned (`"version": 1`; any other value refuses the manifest) and lists
`pages` and `terminals` (at least one, at most 8 of each). Any package can add a page; the content
comes from one of two places:

```json
"clientSurfaces": {
  "version": 1,
  "pages": [{ "id": "board", "title": "Board", "slash": ["sprint"], "icon": "note", "view": "board" }],
  "terminals": [{ "id": "tasks", "title": "Tasks" }]
}
```

- **A page with a `view`** (`id`, `title`, at most 4 `slash` names, optional `icon`, and `view`: the id of a
  portable view the package publishes) is drawn by the client from that view's nodes, the same panel node
  contract as below, with the same controls, limits and look as its panel. The package never imports client
  code and ships none; it publishes the view as it does for a panel and the page shows the newest one (a short
  line says the package has not published it yet). The panel itself is not drawn while the page is open.
- **A page with a client `module`** (`"module": "usage-stats"`) is drawn by the client half that ships with the
  client (`apps/sypi/src/client-extensions/modules.ts`), for the richer first-party screens. A package never ships
  code into the client: a module name the client does not have adds nothing, and `plugins/manifest-contract.ts`
  refuses a manifest that names one. Without a `module`, every page must name a `view`.
- A page is a full-screen route that replaces the conversation while open. The host adds its palette entry and
  slash names, so keyboard, palette and pointer all reach it; the page draws at 40 to 200 columns and Esc (or its
  close button) returns to the conversation. Slash names may not shadow a command, an alias or another package's
  page.
- **A terminal** (`id`, `title`) is a program kind the package may open on the host's terminal surface. Its
  command line is never the package's: for `lazygit` and `nvim` it is the person's `panes.<kind>*` settings; for
  any other kind it is the person's `panes.programs` setting (`tasks=command arguments ; other=command`), and a
  kind the person did not list runs nothing. A terminal starts only when the person asks (a bundled module opens
  it from its own actions; a package without a module gets a palette entry "Open <title>"), and the package
  cannot widen or bypass that.
- Everything is tied to the package being **enabled**. Disabling, removing or updating it removes its pages and
  entries, closes an open page, ends the process group of every terminal it had open, and returns focus to the
  message box, all without a restart; enabling it brings them back. The protected controls (Search, Approvals,
  Stop, restore default layout) are never part of a page and stay reachable.
- The install review lists each page and terminal under **Adds to SyPi's screen**.
- A client module is loaded the first time one of its pages or actions runs, not when the package is enabled;
  the host registers the palette entries, slash names and key defaults up front. A module's actions declare their
  title, default keys and slash names in the client's `clientModules` entry, so they are in the palette, the keymap
  editor and the slash line only while the package is enabled; the person's `keymap.<id>` overrides apply to them
  like any action. The keymap SyTUI reads is compiled once per run, so a chord of a package that is off is
  compiled but does nothing.

A client half receives a `ClientExtensionApi` and registers the content for the module pages the manifest
declared; declaring nothing for an id throws:

```tsx
export const statsModule: ClientModule = {
  activate({ pages }) {
    return pages.register("stats", {
      render: ({ close }) => <StatsView close={close} />,
      onOpen: () => refresh(),
      onClose: () => stopReading(),
    });
  },
};
```

A package with no program of its own uses `"entry": {"kind": "declarative"}` (see `plugins/panes`); a package that
publishes the view its page shows runs its program as for any panel.

### Interface modes

The client has three modes (`ui.mode`): Full (header, sidebars, splits), Minimal, and the opt-in
Zen (a single column: transcript, composer, one status line). An optional `ui.modes` lists where the package's UI
is drawn: a non-empty, duplicate-free subset of `["full", "minimal", "zen"]`; it defaults to all three, and any
other value refuses the manifest as `invalid-metadata`.

Portable UI needs no author work: panels, running work, composer ghost text, status segments,
menu items, rich renderers and pages that name a view are drawn by the host in every mode. In
Zen there are no sidebars, so docked panels sit in the dock above the composer and a package's
page opens as a full-screen sheet.

Imperative UI is drawn by the package itself, so it must have two variants or be Full only. A
package with a client module, terminals or layouts must set `ui.modes`: `["full"]` when it has only
the Full variant, or include `"zen"` once its client module also ships a Zen rendering
(layouts have none, so they are Full only). The manifest contract check refuses a package that
leaves `ui.modes` out, or claims `"zen"` without that variant. A Full-only package's contributions
register for Full only; in Zen its slash command and palette entry stay listed and report that
the package is unavailable in the Zen interface. A package may also register different
contributions per mode. Turning the package on or off applies live in every mode.

### Panel node kinds

A portable view's `root` tree is made of nodes. Beside `text`, `group`, `input`, `choice` and
`button`, these kinds draw read-only content in the host's own look. A view's
`requiredInteractions` must list exactly the kinds its tree uses (at most 11 kinds; each node id is
unique, at most 128 nodes, at most 32 children a group; at most five groups
around text or a button, four around a table, choice or badges). A view that breaks
these limits (or any other frame contract) is refused alone: the publish fails with `not-authorized`
and a message naming the offending node id and its path, the package keeps running with the view it
had, and the extensions manager shows the reason on the package's card and as a toast
(`extensionOps.problemToast`) until a valid view replaces it.

| Kind       | Fields                                                                                                                                               | Drawn as                                                                                                                                                                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `diff`     | `label` (the file), `text` (unified diff, 64 KiB), optional `layout` (`split` or `unified`)                                                          | The coloured diff the tool cards use, headed by the file name; `@@` hunks optional, bare `+`/`-` lines ok. `layout` picks side by side or one column (a narrow view always draws one column); absent, the user's diff setting applies. |
| `table`    | `columns: {label, align: left\|right\|center}[]` (1-8), `rows: string[][]` (at most 64, each as wide as `columns`, 1024 bytes a cell, 16 KiB in all) | Aligned columns; status glyphs in cells become chips.                                                                                                                                                                                  |
| `code`     | `language` (may be empty), `text`                                                                                                                    | A highlighted code block.                                                                                                                                                                                                              |
| `image`    | `path`, `alt`                                                                                                                                        | A picture the client reads. `path` has no `..` step; it is taken from the workspace, then from the package's own data folder (`dataDirectory`), and a file that resolves (links followed) outside both is not drawn.                   |
| `progress` | `label`, `value`, `max` (integers, `0 <= value <= max`)                                                                                              | A bar and a percentage; its width, glyphs and percentage are settings (`pluginViews.progress*`).                                                                                                                                       |
| `badges`   | `items: {label, tone: neutral\|info\|success\|warning\|danger}[]` (at most 32)                                                                       | A row of chips.                                                                                                                                                                                                                        |

Like every node, these carry no styles or code: the host picks colours, fonts and sizes.

#### Icons on buttons and choice options

A `button` node, and each option of a `choice` node, may carry an optional `icon`: the id of an icon in the
client's icon pack (lower-case letters, digits, `.` and `-`, at most 32 bytes), for example
`{kind: "button", nodeId: "run", label: "Run", icon: "send"}`. The client draws it before the label and, where
the person asked for icons alone (`ui.labels`), instead of it (the label stays the accessible name and tooltip).
The ids a client knows are those of its icon pack (`appearance.icons`); an id it does not know is simply not
drawn, so a package may name an icon newer than the client. An `icon` that is not an id of this shape refuses the
tree like any other bad field; a node without one is unchanged.

#### Tabs and pick rows (`selected` on buttons)

A run of two or more `button` nodes that each carry `selected: true` or `selected: false` is one pick of several
(tabs, a root module, a connection): the client draws the run as a segmented control with the `true` button
marked, one font, tap and arrow keys to move, wrapping onto more lines on a phone-width window. Six or fewer
short labels (24 characters) make the control; a longer run, or longer labels, are listed one per row. A press
arrives as the usual button press of that node. Use it instead of `●`/`○` in labels (still drawn as a pick
list). The field is additive: a button without it is an ordinary button, and a client older than this field
refuses a tree that uses it.

#### Buttons that approve (`approves` on buttons)

A `button` node whose press approves what the view says (a plan, a staged change) carries `approves: true`. The
client then takes the press only once everything above the view's last controls was on screen: while a part is
unread the button reads **Show rest** and a press shows the next part. Such a view is drawn as plain text, with
nothing folded, shortened or hidden (`payload:` and `wake:` texts are shown too), and above the composer even when
its package is docked in a sidebar. A view published again with other words starts unread, and a press meant for the
earlier one is not sent. In a sidebar module such a button is inert. The only value is `true`; the field is
additive, and a client older than this field refuses a tree that uses it.

#### Multi-line text fields

An `input` node is one line by default: `{kind: "input", nodeId, label, value, maxBytes}`. Adding
`multiline: true` and `rows` (an integer 2-16; both or neither) draws it as a text area instead:
a bordered box `rows` lines tall (capped by the setting `pluginViews.textAreaMaxRows`) that scrolls
inside when the text is longer, where Enter inserts a new line and Tab moves to the next control.
The text the package gets back in `{kind: "input", text}` holds real `\n` line breaks, so a package
needs no escape convention. The value is at most `maxBytes` (1-65 536 bytes) like any input, which
the negotiated frame limit bounds further. Without `multiline` the node is exactly as before, so a
package that never sets it is unchanged, and a client that predates the field refuses the tree
rather than drawing it as one line.

#### Fields that send as you type

A one-line `input` node may add `live: true` (not together with `multiline`). The client then sends
`{kind: "input", text}` about a quarter of a second after the last edit, with no Enter, and keeps the keyboard in the
field when the package publishes its answer; text typed while an answer is on its way is kept and sent next, never
twice for the same view. The field stays editable while a send waits for its new view, and Enter sends at once. Use it
for search boxes; a package should answer with a new view as it does for any input, and keep its own request count
low (the client already waits for a pause). Without `live` the node is exactly as before, and a client that predates
the field refuses the tree.

The key that sends a text area is the setting `pluginViews.submitKey` (`ctrl+enter` by default, `alt+enter`,
`shift+enter`, `ctrl+s` or `never`, which leaves only the Apply button). The Enter
chords need a terminal that reports modified Enter (the enhanced keyboard protocol, which the
SyTUI input lease turns on); `ctrl+s` works in every terminal, and the Apply button always does. The hint under the field is the setting `pluginViews.textAreaHint`.

### Supervised rich views

A portable `view` descriptor and its published `PublicView` may include
`rich: {kind: "table", columns: ["Job", "State"], rows: [["Build", "Ready"]]}`.
Declare `ui.richRenderers: ["table"]` in the manifest; installation review
discloses this request before approval. Undeclared renderers cannot register.
Tables are the first supported kind: useful structured status/results without
introducing a new interactive widget protocol. Data is closed-schema JSON:
1–8 nonempty column labels (128 UTF-8 bytes each), at most 64 rectangular rows,
1024 bytes per cell, and at most 16 KiB for the whole rich payload. Ordinary
negotiated frame limits still apply and may be smaller.

The existing `root` portable tree and `fallback` text remain mandatory.
Put all required controls and a meaningful portable representation of the data
in `root`. SyTUI renders the table through its public `Table` API **alongside**
the entire portable root, so every required interaction uses the same bound
node IDs and single-use action handles in either representation. No plugin
code, callbacks, styles, or arbitrary renderer names enter the client.

Public handshakes recognize `view.rich.table.v1`. On the private contribution
route, `client.contributions.snapshot` advertises attachment-local
`richKinds: ["table"]`; omitted/empty means portable only. The service removes
rich data from both registration records and deliveries for unsupported
attachments, including subscription replacements. `createPluginClient` accepts
the supported kinds as its third argument (default `[]`); the SyPi client passes none, so
it draws portable views only. Capability declarations never grant execution authority.

## Model-facing tools

A tool descriptor has this shape (the same descriptor belongs in manifest `tools`
and the registration mutation):

```ts
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

const echo = {
  kind: "tool",
  contributionId: "echo",
  description: "Return the supplied short text",
  handler: {
    id: "echo",
    inputContract: "echo-input-v1",
    outputContract: "echo-output-v1",
  },
  inputSchemaRevision: "echo-input-v1",
  outputSchemaRevision: "echo-output-v1",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", maxLength: 256 } },
    required: ["text"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: { text: { type: "string", maxLength: 256 } },
    required: ["text"],
    additionalProperties: false,
  },
  consent: { family: "plugin", capability: "tool.invoke" },
} satisfies ContributionDescriptor;
```

`ToolSchema` is a closed, non-executable subset: root object, declared
properties/required keys, `additionalProperties:false`, strings with optional
length bounds and `pattern`, bounded arrays, booleans/null, numbers/integers,
enums and numeric bounds. Omitting `maxLength` adds no host string length limit.
Remote references, custom validators, coercion and default insertion are not
supported. `isToolSchema` validates declarations; `matchesToolSchema` validates
values against an already validated declaration. The runtime validates invocation
inputs and successful outputs too.

Installation is not enablement, selection or consent. Only eligible tools from an
enabled package and explicitly selected for the admitted profile enter model
requests. Disabled/unselected tools contribute no schema or description bytes.
Installation impact estimates are review metadata, never system instructions.
Aliases are allocated once for the admitted selection as the readable, sanitized
`<package>__<tool>` (a name two tools would share gets a numeric suffix), checked against built-in
and MCP names by each provider preparation path, and retained for late replies.
Withdrawal removes discovery without renumbering the admitted map; an old alias
cannot invoke a replacement registration. Responses, Messages, Generate Content,
Chat Completions and Bedrock use the common model-tool execution boundary.

Extension turns withdraw disconnected MCP schemas from later requests. Admitted
legacy (`all`) aliases still resolve late model replies and reach dispatch, which
returns the canonical denied tool result so the turn can continue. This retained
resolution does not publish schemas or relax pinned/on-demand request snapshots.

The runtime dispatches `plugin.invoke` with the tool's arguments directly. Tool
entry requires the existing four plugin choices: Deny, Allow Once, Always allow
for this Workspace, or Always Allow (all workspaces). The exact selector binds
origin/package/digest, `tool.invoke`, the authenticated state namespace, tool ID
and reviewed descriptor revision. The single-use receipt also binds the actual
arguments, run, profile, configuration and action. Installation permission does
not authorize every model tool. A remembered grant for one tool is not a grant
for another tool. Full-user-access package code is not confined by this managed
API boundary.

Nested managed effects still use their own state/network/presentation/desktop
permissions and receipts. Tool consent never grants them. The original admitted
profile remains the owner even if a client switches profiles. Authority is
rechecked after approval and before dispatch/result release. Unknown outcomes
are reconciliation-required, not retry permission. Tool intents and results join
the ordinary tool-result/conversation path.
The package's declared or inherit-profile permission mode is preserved for nested
tool effects: declared grants are checked against the admitted ceiling; inherited
effects use their separate host consent. Tool invocation never changes that mode.

A tool's `consent` may carry two optional flags, each only ever `true`. `readOnly` is the package's
own declaration that the tool changes nothing outside its own state: plan mode lets it run and
request hooks see it as `readOnly`; it changes no consent rule. `everyCall` makes each call ask on
its own: the approval offers no session or saved grant (it says so), and an existing grant does
not cover the tool. Use it for tools that run arbitrary code or programs.

## Address kinds: `@<package>/...`

A package offers the [meta address](addresses.md) kind `@<its id>/...` (the id without a scope, lower
case, 32 characters at most) by declaring one read-only tool whose contribution id is `address`
(`@synthryn/sypi/sdk/addresses` exports the id and the two schemas). When the user or a model reads
`@notion/page/abc?depth=2:1-40`, the runtime calls the tool with `{ "path": "page/abc", "query":
"depth=2" }` and applies the line range to the `text` it returns.

```json
{
  "kind": "tool",
  "contributionId": "address",
  "description": "Read a Notion page as an address: @notion/page/<id>",
  "handler": {
    "id": "address",
    "inputContract": "json-v1",
    "outputContract": "json-v1"
  },
  "inputSchemaRevision": "json-v1",
  "outputSchemaRevision": "json-v1",
  "inputSchema": {
    "type": "object",
    "properties": {
      "path": { "type": "string", "maxLength": 1024 },
      "query": { "type": "string", "maxLength": 1024 }
    },
    "required": ["path", "query"],
    "additionalProperties": false
  },
  "outputSchema": {
    "type": "object",
    "properties": { "text": { "type": "string", "maxLength": 65000 } },
    "required": ["text"],
    "additionalProperties": false
  },
  "consent": {
    "family": "plugin",
    "capability": "tool.invoke",
    "readOnly": true
  }
}
```

The handler is an ordinary tool handler: `addressRequest(input)` checks the input and it answers
`{ text }`. Rules the runtime enforces: the tool must declare `readOnly`; the call goes through the
package's normal consent (an `everyCall` tool asks each time); the kind exists only while the
package is enabled and disappears the moment it is disabled; a core kind (`@agents`, `@session`,
...) cannot be shadowed, and when two packages would take the same name the first by package id
keeps it. A package kind is read-only unless the package also declares `address-write` (below).

The host takes no string over 16384 UTF-8 bytes from a plugin (`ADDRESS_REPLY_MAX_BYTES`), so a
longer `text` is refused, not cut. Answer with `pageAddressText(text, request.query)`: it returns text
that fits unchanged and otherwise one page, cut between characters, ending in a notice that names the
`?offset=<byte>` that continues (the other query parameters stay). An offset past the end or inside
a character is refused. An `address-write` receipt cannot be continued: use
`pageAddressText(text, "", false)`, which cuts without naming an offset.

To let `write` reach the kind, declare a second tool with contribution id `address-write` whose
consent is not `readOnly`, whose input is `{ path, query, content }` (`ADDRESS_WRITE_INPUT_SCHEMA`,
`addressWriteRequest(input)` in `@synthryn/sypi/sdk/addresses`) and whose output is `{ text }`, the receipt the
model reads. The runtime calls it only for a run whose profile allows model writes
(`addresses.modelWrites`), through the package's normal consent and permission ceiling, with the
whole new text (at most 16 KiB); the package decides what the path means and may refuse by failing
the call, whose reason the model sees. Without the tool the kind stays read-only; with it the kind is
marked writable in the model's instructions.

To let completion after `@<id>/` and a search of the bare `@<id>` see what the kind holds, declare an
optional third tool with contribution id `address-list` (`ADDRESS_LIST_CONTRIBUTION_ID`): read-only
consent, the `address` tool's input schema, and an output of `{ entries: [{ path, detail }] }`
(`ADDRESS_LIST_OUTPUT_SCHEMA`, at most `ADDRESS_LIST_MAX_ENTRIES` entries). The runtime calls it with an
empty path and query. `path` is what follows `@<id>/` and must read with the `address` tool;
`detail` is a short note. Searching the bare kind reads each entry (up to 200); without the tool the
kind has no listing, completes nothing and is searched by explicit address or glob only.

The `@help/<tool>` pages also cover the tools a package declares, under the names a model calls them by.

The runtime registers a package's kind on the [address router](addresses.md#the-router) as a
remote-backed kind that takes `:from-to` lines. The `description` of the `address` tool
is the kind's one-line summary in the model's instructions and `@help`: the runtime clips it to
100 characters on one line, so write it as that line (`@synthryn/sypi/sdk/addresses` exports the limit as
`ADDRESS_SUMMARY_MAX_LENGTH`). Package kinds are listed only while the package is enabled, and only
for runs of profiles that have it enabled.

## Background model calls

An observer, request hook, command or tool may ask a model for text in the background with `model.background`.
Declare the `model.background` capability and use `host.effect.admit` / `host.effect.execute` with:

```ts
const effect = {
  kind: "model.background",
  text: "Guess the user's next message.", // 1 to 16384 characters
  role: "fast", // optional: fast, slow, plan, vision, task, memory or commit; default fast
  maxOutputTokens: 60, // optional, 1 to 4096; lowers the person's cap, never raises it
} as const;
```

The completed effect returns `{text}`, plus `usage` (`inputTokens`, `outputTokens`, `totalTokens`, `costMicroUsd` in millionths of a dollar; each null where the provider stated nothing) when the provider reported it, so a package can count what it spent. The call is read-only: no tools, no conversation, no journal
record and no turn. It uses the model the person bound to the role. Refusals, with no effect run:
`unavailable` with reason "offline mode is on" while offline mode is on, and `limit-exceeded` while
`runtime.backgroundModelTokens` is 0. The answer is cut to `runtime.backgroundModelTokens` (default 256)
and the call ends after `runtime.backgroundModelSeconds` (default 20) or when the caller cancels
(a cancelled call reports `cancelled`; a provider failure reports `failed` with a short reason). Both
settings are read when the runtime starts; offline mode applies as soon as it changes.

## User-command model submissions

A package may request `model.submit` only directly inside a command invoked by
the authenticated user. Declare the `model.submit` capability and use
`host.effect.admit` / `host.effect.execute` with:

```ts
const effect = {
  kind: "model.submit",
  text: "Read change.ts and return advisory findings.",
  admission: "read-only",
} as const;
```

The completed effect returns `{text, usage}`: the final assistant response and what the turn's model
calls used, as `{tokens, costUsd, unpriced}` (`unpriced` when a call had no price, so `costUsd` is
short). `addSpend`, `budgetOf`, `overBudget` and `spendText` from `@synthryn/sypi/sdk/host` keep a
budget with it. A turn that fails or times out after it started answers `{usage}` alone: throw
`new TurnError(answer)` and pass the caught error to `addSpend` to count it.
The admission field is mandatory and cannot widen the host's read-only ceiling:
reads retain their ordinary consent, while edits, writes, commands, MCP and
package tools are excluded. Observer callbacks, view actions, initialization,
model tools and background work cannot submit turns (for a background model answer without a turn, see `model.background` below). A view may prepare state
for a later user command; it cannot impersonate that command.

The host uses the profile's selected coding binding, ordinary queue, compaction
preflight and usage receipts. Package origin/ID is included in the recorded
submission and transcript. A changed selection before submission is refused;
the package cannot supply a provider, account, execution mode or wider ceiling.
No automatic retries or unsolicited/background submissions are performed.

The optional `role` field (`fast`, `slow`, `plan`, `vision`, `task`, `memory` or `commit`) is a hint, not a
binding: the host answers with the model the user bound to that role in Settings > Agents,
and with the profile's own model when the role is unset or its account is gone (`memory` and `commit`
use the `fast` role first). A package
uses `commit` for a commit message and `plan` for plan review, and never
names a model or account.

## Host-owned profile selections

Selections use stable `{origin, packageId, contributionId}` selectors, not runtime
registration UUIDs or plugin-owned mutable preferences:

- `pluginConfiguration.hostSelections = {loop, tools}`. `loop` is `{kind:"core"}`
  or `{kind:"extension", selector}`; `tools` is an array of selectors.
- `authReferences.providerChoice` is `{kind:"core", bindingId}` or
  `{kind:"extension", selector, bindingId}`. A core binding ID is the runtime's
  nonsecret binding identity, not an API key or plugin-supplied endpoint.
- `appearance.hostLayout` is an array of `{slot, contents, collapsed}`. Slots are
  `top`, `bottom`, `left`, `right`, and `main-replacement`; the last allows at most
  one selected layout. Duplicate slots/selectors are invalid.

These fields pass through existing profile section inheritance, draft validation
and Save; `hostSelections` is reserved against package configuration namespaces.
Plugins publish available contributions but cannot select themselves, change
billing/account or self-grant. Admission freezes effective selections and exact
registration/digest/revision bindings with the execution snapshot. Ordinary edits
affect later admissions, not queued work. Missing loop/layout selections retain
the saved preference but resolve to core with an explicitly SyPi-labelled warning
in runtime progress and the saved display. A missing provider refuses admission
before a provider request or enqueue receipt is created; the client must review
its profile selections rather than reconcile an uncertain submission. There is
no account/model fallback.

## Loop, provider, tools and layout execution

Selected loop and provider contributions execute in a separate full-user-access
plugin process, not an OS sandbox.
Selected tools remain subject to per-tool grants; nested effects require their
own permissions and never inherit authority from a loop or tool invocation.
Selection never grants credentials or replaces host consent, transport or effect
receipts. Full, Minimal and Zen render selected portable layouts in the client.

A loop descriptor uses `kind:"loop"`, a label/handler and the exact contracts
`turn.loop.input.v1` / `turn.loop.output.v1`. `LoopInput` contains normalized
conversation, admitted `ToolOffer`s, secret-free `ModelOffer`, context revision
and host-counted limits. `LoopOutput` is completed/needs-input/failed.
`PluginTurnEffectSpec` and `PluginTurnEffectValue` define managed `model.request`
and `tool.call` effects through `host.effect.admit` / `host.effect.execute`.
The loop's invocation input is its per-run snapshot; `host.turn.snapshot` remains
a reserved ABI shape, not a negotiated route. The runtime checks the turn/context
identity, counts model/tool calls, and prevents replayed actions from executing
twice. Tool calls use the same consent and effect journal as core execution.
Projected plugin text is extension context, never a user instruction or permission
receipt. Disabling a loop detaches new admissions but retains the running loop;
removal drains it unless explicitly cancelled. New admissions use warned core,
never a mid-run handover.
`needs-input` completes the current submission with the loop's question in the
conversation; the user's next submission is a new admission, not a replay.

`model.request.tools` is a list of `ToolTarget`s, not registration references:
core targets use `{kind:"core",id}`, MCP targets use
`{kind:"mcp",selectionId,toolId}`, and plugin targets use
`{kind:"extension",reference:{registrationId,expectedRevision}}`. Every target
must exactly match an entry in the run's frozen tool map; names, aliases and
partial references cannot authorize a tool.

The runtime submission RPC accepts `payload: {text, admission: "read-only"}`.
This is a host-owned narrowing ceiling, not a permission grant: it is frozen in
the queue admission and retained on explicit Resume. Native provider tool maps
and selected-loop tool offers contain only core `read`, `search`,
`workspace_search`, `glob` and `read_skill_resource` tools; MCP and plugin model tools are
excluded. The shared executor also refuses attempted mutation, command, MCP and
plugin tool calls under this ceiling, independently of profile grants. Existing read consent and
revocation checks still apply. Omitting the option preserves ordinary admission;
no other admission value is accepted. User-originated plugin commands can submit
a read-only model turn through `model.submit` as described above; other callback
origins cannot.

Normalized `ToolSchema` preserves core constraints: nullable type unions,
`minLength`, optional `maxLength`, string `pattern`, numeric bounds and closed
object properties. Omitting `maxLength` does not impose a new host length limit.
The host must not strip constraints when presenting core tools to an extension.

A provider descriptor has `adapterContract:"provider.normalized.v1"`, approved
family, capability claims, model declarations and exact `prepare`/`complete`
handlers (`provider.prepare.input.v1` / `provider.prepare.output.v1` and
`provider.complete.input.v1` / `provider.complete.output.v1`). The exported
`ProviderPrepareInput/Output` and `ProviderCompleteInput/Output` contain normalized
messages/options, never credentials or raw HTTP responses. Supported families are
Responses, Messages, Generate Content, Chat Completions and Bedrock Converse.
SyPi owns credentials, transport, endpoints, codec, streaming and receipts.
Credentialless local Chat Completions bindings retain their captured endpoint,
capabilities and response mode through context capture and capacity preflight.
Unknown capabilities are not support; adapters cannot replace admitted tool
schemas or choose an unselected model/account. New wire/auth families require a
separate host contract. A provider failure must not select a replacement account.

The host invokes `prepare` before transport and `complete` only over normalized
output. `prepare` cannot change the selected model, tool schemas or credential
binding. `complete` never receives raw response events or authentication headers.
An unavailable selection refuses before transport; neither callback failure nor
missing registration chooses a fallback provider.
Normalized requests pass through the host's context-capacity/compaction preflight
before transport, and use the core usage receipts and contributor observations.
Summary requests remain host-owned and do not enter adapter callbacks.
Chat Completions retains its existing host transport output-limit constraints;
the normalized output allowance does not add unsupported wire fields.

Layout descriptors contain placement slot/position, bounded row/column style,
package-local component contribution ids and text fallback. At activation, SyPi
resolves those ids to host-issued registration/revision references in the same
package instance, independent of declaration order. Components require the
manifest's portable UI declaration and their placement slot in `ui.surfaces`,
just as views require their declared surface. Both provider prepare/complete
handlers are discovered during registration. Geometry is portable data, not renderer
source. Whole-terminal replacement is permitted only if host-owned approvals,
Stop, provenance and recovery remain reachable and unmistakably host-attributed:
a package must neither hide nor impersonate them. The host must retain an
independent keyboard/mouse approval and Restore default layout path outside
plugin control. Removing/failing a layout restores core without losing session
or draft state or reviving old action handles. React remains lazily loaded;
layout selection does not authorize imports into Full startup.
Host-rendered package provenance has its own line so side regions do not clip
the package identity behind the plugin-content heading.

### Selecting layouts in Full, Minimal and Zen

In Profiles → Appearance, enter a **Plugin layout selection JSON**, Apply, then
Save to publish the SyPi-owned `appearance.hostLayout` field. For example:

```json
[
  {
    "slot": "right",
    "contents": [
      {
        "origin": "local",
        "packageId": "dashboard",
        "contributionId": "status-layout"
      }
    ],
    "collapsed": false
  }
]
```

Use `top`, `bottom`, `left`, `right`, or `main-replacement` (one replacement).
The client draws `left` and `right` as sidebar modules and `top` as a card on the
home dashboard of an empty conversation (the dashboard and its plugin cards are
settings under Interface > Home dashboard).
`contents` order is display order; `collapsed:true` hides that slot. `[]` selects
the default layout. Selection never enables a package or grants permission.
Both presentations render the same reviewed portable component tree through
public SyTUI React. Component controls without an action contract are inert.
Every region is enclosed by a host-drawn border and title with package identity.
The frame cells lie outside the clipped plugin tree. Inverse bold cyan chrome is
reserved for host frames and controls; portable plugin nodes cannot request it.
Copied marker text or a fake “SyPi · Host controls” block remains ordinary plugin
content inside that frame, and plugin buttons cannot invoke host actions.
`main-replacement` replaces the whole terminal workspace, including its title,
sidebar and navigation, except a protected **SyPi · Host controls** strip.
Its keyboard-reachable Search, Approvals, Stop and Restore controls belong to
SyPi, never the plugin. Other slots compose around the session surface.
An arriving approval suspends replacement and shows the host decision surface;
host dialogs remain outside plugin content. Compaction consent includes a
host-owned Stop button and Escape full-stop binding, including while a decision
RPC is pending. Stop does not continue the queue.
The host's **SyPi · Restore default layout** control restores the workspace without
changing the saved profile. Unavailable layouts/components restore the default with a
warning. The existing session shell owns the draft and active-run state throughout
layout changes; restoration does not recreate it.

A sidebar module is static: no action handle reaches its package, so only its `client:`
buttons (insert, copy, edit; client setting _Plugins > Buttons that fill the message_)
are live. To keep a package's published panel (live buttons, choices and fields) in a
sidebar beside the conversation, the person names its package id in the client setting
_Plugins > Panels docked in a sidebar_ (`pluginViews.dockedPanels`, side
`pluginViews.dockSide`). In a long choice whose option ids are `/`-separated paths, Up and
Down move a cursor, Enter picks, Right opens a branch (or steps into an open one), Left
closes an open branch (or steps out to its parent) and Escape returns to the composer.

For the existing managed effect, network, lifecycle and consent boundaries, see
[plugin lifecycle](plugin-lifecycle.md) and [permissions](permissions.md).
Credentialed generic network response bodies are withheld unless the trusted user
explicitly permits their return; that opt-in may expose an echoed credential and
must never be used as a provider-adapter shortcut.

## Structured child work

Negotiate `host.child-work.v1`. The SDK host entry exports the child effect,
role, limits, snapshot and handoff types. User-configured
`pluginConfiguration.hostChildWork` binds pre-approved roles to exact package
origin/id/contribution ids, provider credential/model references and narrowed
tools/file grants. Packages cannot self-grant a role. Default configurable
provider-request/active/queued/total limits are 2/2/8/16; `child.roles` returns
the effective limits and only roles offered to the current contribution.

Inside an admitted model-tool or loop operation, use `child.roles`, then
`child.start` with its context revision and the offered role revision, and
`child.await`. Status/cancel/handoff effects retain the same parent run and
contribution attribution. Model tools still require their ordinary per-tool
consent. One-level delegation, parent join, Stop cascade and durable receipts
are host-owned. Restart never automatically resumes a child; unfinished work
is interrupted/stopped or unknown and requires reconciliation.

Only a user-originated command handler may request
`{ kind: "child.delegate", parentRunId: scope.runId, roleId, task }`.
The host admits a new package-attributed, model-free structured root in the
current session for the original profile, starts the offered role child, awaits
and joins it, accepts its durable handoff and appends the untrusted result to
the transcript. The next user message sees that handoff. The effect returns
`{ text }` with the result and effective limits. It is refused outside that
command admission, including inside a model tool or view action; packages
cannot supply a replacement profile or execution owner.

A command may instead hand off to its own model tool with
`{ kind: "child.delegate", parentRunId: scope.runId, tool: "<contribution id>", input }`. The host admits the
same model-free run (no model turn), then invokes that tool of the same package in it through the ordinary
tool path: the per-tool consent prompt, input schema, tool deadline and child limits all apply, and the tool
may use `child.roles`/`child.start`/`child.await` (its children show in the Agents tray and Stop cascades).
The effect answers `{ status: "started" }` once the run is admitted, not when the tool ends: the run is
independent of the command, so it outlives the command's own deadline and is ended by Stop. The tool's `text`
output is appended to the transcript as an untrusted assistant message. The same refusals as role delegation
apply (command admission only; the tool must be one this package declares).

`host.configuration.read` also takes `includeInstalledTools: true` and then lists the tool names of the active
packages in the profile (`installedTools`, no core tools), so a package can tell what is installed.

The separately installable [subagents package](../plugins/subagents/README.md)
implements `/delegate <role> <task>`, a consented model tool and a portable
status panel. It is absent from the default core artifact/prompt. The host
queue owns authoritative live/restart child status; portable package content
does not approve execution or authorize recovery.

## Admission-owned package configuration

A host offering `host.configuration.v1` accepts `host.configuration.read` with
`{instanceId, occurrenceId}` only. The response contains those identities, the
admitted `configRevision`, and `configuration` (JSON or null when unconfigured).
The host chooses the namespace from the authenticated package's origin/id; callers
cannot select another package, profile, settings revision or credential namespace.
Closed, expired, initializing and withdrawn-instance occurrences refuse. This read
is not permission to perform a tool, network or credential effect.

Trusted users edit `pluginConfiguration.hostSettings` as unique
`{origin, packageId, value}` entries through the profile editor's Plugins controls.
Apply changes to the draft and Save explicitly. Entries inherit through the normal
plugin-configuration section; independent profiles have no implicit settings. Each
value is at most 8 KiB of UTF-8 JSON; the list is at most 64 KiB. Settings are not a
credential store. The original run's captured profile supplies the value, not the
currently displayed profile or a live configuration file.

## Retained result projections

The optional [reducer package](../plugins/reducer/README.md) consumes
`transforming-hook` phase `tool.after_result`. Enabled hooks and
`hostExecutionOrder` are captured with exact contribution revisions at admission.
The `@synthryn/sypi/sdk/hooks` `ResultProjectionInput` / `ResultProjectionOutput` contract
passes producer, original JSON in ordered bounded string chunks, exact reference
and UTF-8 budget; returns supported, text and transform/version. The host retains
status, exit/signal, omission flags and canonical provenance. Core read/search/
command results with readable retained originals are supported, not extension/MCP
or independently admitted child outputs. A malformed/failed/oversized hook falls
back to a bounded ordinary view; it cannot invent a successful producer outcome.
Existing frame/storage bounds still apply. Explicit Resume checks the admitted
artifact digest and canonical descriptor fingerprint before replacing runtime-local
registration IDs; missing/changed proof refuses. Older receipts are not rewritten.

A package's admitted `hostSettings` namespace may contain `resultProjection` with
`read`, `search`, `command` policies: optional `enabled` and `maxBytes` (1–4096).
Defaults are enabled/4096. Disabled producers bypass that hook; malformed policies
refuse admission. Each hook's own policy and priority remain frozen through
ordinary profile edits and manual Resume. Active-turn and explicit package
cancellation cover result hooks and the ordinary core provider route.

`original.read` takes submission/effect IDs, byte offset and length (1–8192).
Only an admitted run with the projection service, declared capability, ordinary
plugin consent and live original authorization may use it. Available responses
contain exact base64 stored-JSON bytes, provenance and final/partial flags;
expired/unavailable responses never rerun producers. Model bindings use the
admitted profile/session, not a mutable UI cursor; user-facing original reads
keep their cursor fence. No new retention policy or permanent pin is added.
The optional original reader is offered only when explicitly selected. Its
`original-read-output-v2` schema serializes the range envelope as ordered
`storedJsonRangeChunks`, avoiding a single oversized nested-JSON host string.

## Optional workflow call impact

The installed-package journey in `tests/integration/workflow-impact.test.ts`
measures actual provider requests and completed tool results with offline provider
responses. Its baseline is one completed core read: two model requests and one
tool call. Enabling goal, plan, subagents, reducer, memory, notifications or
search-fetch individually adds **zero requests and zero tool calls** to that
same workload; disabling each also adds zero. The reducer actually projects the
read result. The plan package's two request hooks answer every request and the
tool call (the journey asserts their handler calls) without a model or tool call
of their own, and change nothing while plan mode is off. No optional model tools
are selected in this comparison.

Explicit command workloads have separate measured totals:

| Installed command                                                | Model requests | Tool calls |
| ---------------------------------------------------------------- | -------------: | ---------: |
| `/goal <text>`                                                   |              0 |          0 |
| `/plan <text>` (starts plan mode)                                |              0 |          0 |
| `/plan checklist <text>`                                         |              0 |          0 |
| `/plan-review review.txt` (one read and final structured answer) |              2 |          1 |
| `/delegate review <task>` (one configured child, no child tools) |              1 |          0 |
| `/memory-list`                                                   |              0 |          0 |
| `/notifications` (inspect preferences)                           |              0 |          0 |

These are bounded workload measurements, not universal cost estimates. Review
and child costs vary with model-selected work; selected memory/web tools add their
own calls and follow-up requests. Search/fetch network invocations and external
notification delivery are not measured by this journey and must not be reported
as zero. Installation impact declarations remain separate from these observations.

## Request and tool transforms

Enabled `transforming-hook` contributions for `message.before_request`,
`model.before_request` and `tool.before_effect` are captured at admission with their
exact contribution revisions, in `hostExecutionOrder`. A run keeps that set and order;
a changed order or newly enabled package applies to the next admission. Each hook
receives the previous hook's output and has 5 seconds to answer.

Within a phase, packages run in the resolved user-selected order (unlisted eligible
packages follow in stable identity order). Hooks in one package use stable
contribution identity order. A later replacement wins when two hooks replace the
same value: it receives the earlier replacement, not the original request. There
is no merge or conflict arbitration. For example, two instruction replacements
in order A, B send B's replacement; reversing them sends A's. Disabled packages
are absent from the captured hook set and cannot contribute a transform.

- `model.before_request` receives the composed instructions as one string and may
  replace them.
- `message.before_request` receives the plain-text conversation turns this provider
  replays as text, identified by stored sequence. It may change text but not ids,
  roles or order. Turns replayed from native provider history are sent as stored.
- `message.before_request` may instead answer `{"status": "collapsed", "value": [{"after", "before",
  "report"}]}` (up to 16 runs, in order, not overlapping): the turns after message `after` and before
  message `before` (`null`: to the end), tool calls and results included, are replaced in that request
  by `report` as one message. `after` and `before` must be offered ids in order; a run may not hold the
  newest user message; a tool call and its result are never parted. It shapes the request only: stored
  history, originals and the transcript are untouched. Only the first hook to collapse takes effect;
  a second is refused.
- A `message.before_request` hook whose manifest hook entry and contribution carry
  `"includeResults": true` is given the request differently: `messages` is empty and `results` holds
  every text of the request (turns and stored tool results, strings only) as `{id, text}` pieces of up to
  4000 characters, a few pieces per call, joined again afterwards. It answers `{"status": "replaced",
  "value": {"messages": [], "results": [...]}}` with the same ids in the same order. The rewrite applies
  to that provider-bound request only: stored results, originals and the transcript are untouched. A hook
  without the flag sees no `results` and no change in its input or output.
- `tool.before_effect` receives each core tool call (read, search, edit, write,
  command, Skill resource) and may replace its arguments but not its kind or call
  id. The replaced operation then goes through normal permission checks and
  approval, so the user approves, and the journal records, what actually runs.
- `tool.before_effect` also receives each MCP and plugin tool call as a `mcp-tool`
  tool: `source` (`mcp` or `plugin`), `owner` (the MCP server identity, empty when
  unknown, or the plugin package id), the model-facing `alias`, the call's
  `arguments` with secrets redacted (`null` when over 8192 characters of JSON, so
  a large call is held or refused on what remains, never rewritten) and `readOnly`.
  `readOnly` is the MCP tool's `readOnlyHint` annotation, or `"readOnly": true` in
  a plugin tool's manifest `consent` (the package's own declaration; it changes no
  consent rule). A hook may `refuse` such a call, never replace it: any
  replacement of an `mcp-tool` is outside the contract. Plan mode uses this to hold
  every MCP or plugin tool that is not read-only while a plan is being made.
- Every `message.before_request`, `model.before_request` and `tool.before_effect`
  input carries `run`: `{ "kind": "root" }` for the user's run, or `{ "kind":
  "child", "owner": { origin, packageId, contributionId } }` for a child run and the
  role contribution that owns it. It comes from the run's admission, so a hook never
  has to infer a child from the text it was asked.
- A request hook (and a settle controller) may run `presentation.publish` for its own
  registrations, so a panel or status refreshes as the request goes out. It may also
  keep its own state, read the run's tool list and ask the fast model a short question with
  `model.background` (it must answer within the hook's 5-second deadline); network, file, child and
  every other effect stay refused.
  Each registration may publish at most 20 times per 10 seconds from hooks, then is
  refused `limit-exceeded`; at the delivery cap a publish replaces that registration's
  oldest delivery instead of failing.

Transforms change only the request or operation being sent; stored conversation
records keep their original content. `unchanged` passes the value on. `refused`, a
timeout, an exception or output outside the contract stops the phase: the provider
request is not sent, or the tool call does not run and the model receives a policy
denial. There is no fallback to the untransformed value. Text over the contract's
size limit is never delivered and also stops the request.

A refused output may carry `message`, the reason in the plugin's words. The runtime bounds it to 200
characters, redacts it and shows the failed turn as `Stopped by <package display name>: <message>`;
the failure is the turn's `request-refused`, which keeps Retry and does not block the session. A
hook that crashes or times out is named the same way, without a message.

Hooks never receive the selected provider credential: instructions or turns that
contain it are refused before any hook runs. Stop cancels the hook in flight and starts
no further hooks. Contributor receipts list transformed instructions or turns with an
unknown source rather than crediting the original profile, Skill or message. Child
runs apply the transforms captured with their parent's admission. Extension loops and
providers compose with request hooks exactly once at each managed `model.request`
boundary. Next-request compaction runs before provider preparation and these hooks,
so canonical checkpoint projections cannot restore text that they replaced. Retained
normalized tool calls and results keep their identities and typed payloads.
The serialized result still passes host capacity checks; preparation that expands it
beyond the allowance is blocked without repeating hooks. An estimated-overflow
**Send unchanged** decision permits only that request's unchanged body and output
reserve at the final check, never known overflow. Instruction hooks receive the
normalized system text; message hooks receive normalized user/assistant text with
request-local ids. Tool-call/result messages are not editable. A failed request
transform immediately fences every effect of the owning loop operation, including
already-admitted and new child starts, even after the invocation settles. Effects
whose owning operation has retired are refused. Hooks cannot change the selected
tools, model, options, authority or host-counted limits.

### Stopping a reply while it streams: `stream.watch`

A package may declare a `stream.watch` controller (an `event: "stream.watch"` entry in `hooks`, and a `{ kind: "controller", phase: "stream.watch" }` descriptor) to look at a reply while the model is still writing it. The host asks it about the newest text (`source: "text"`) or tool-call arguments (`source: "tool-input"`), and the handler answers `{ decision: "allow" }` or `{ decision: "abort", reason, instruction }` (`streamWatchInput` reads the input in a handler).

- Never blocks the stream: at most one question per run is in flight, each carries at most `MAX_STREAM_WATCH_CHARS` (4096) characters, a request is asked at most 64 times, and a handler slower than 4 seconds or that throws is dropped for that request. The answer may arrive after later pieces.
- When the stream ends the host waits for the question in flight (within the same 4 seconds) and asks once more about the text or arguments not yet asked, before the reply is accepted or any tool call runs. An abort answered then is honoured; an answer that comes later is ignored.
- An abort stops the stream, drops that request's partial output (history never holds it; a partial tool call never runs), and requests again with `instruction` added as a note, so the model learns why. The core setting `model.streamAbortRetries` (default 1; 0 to 5) bounds the retries per turn; past it the turn ends with "Stopped by <package>: <reason>".
- Like other request hooks it runs without effect authority and sees only the streamed text.

## Tools from inside a tool: `tool.catalog` and `tool.nested`

Two capabilities let a package's own model tool (or its request hook) work with the other tools of the run it
belongs to. Both are listed in `requestedCapabilities`, shown at the installation review with a plain sentence
under the permission chips, and refused outside a run.

| Effect         | Shape                                          | Value                                                                                                                                                                |
| -------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tool.catalog` | `{ kind: "tool.catalog" }`                     | `{ selected, tools: [{ name, description, schema }], omitted }`; `schema` is JSON text, empty if over 3000 characters                                                |
| `tool.nested`  | `{ kind: "tool.nested", name, argumentsJson }` | `{ status, text }`; `status` is `completed`, `denied`, `failed`, `cancelled`, `unknown` or `invalid`; `text` is the result as JSON text or the reason it did not run |

- The catalog is the set the model is offered in that run (built-in, MCP and other packages' tools, narrowed the
  way the run is: a read-only run offers only its read-only tools), never the calling package's own tools.
  `selected` says whether the package's own tool is part of the run. A request hook may read it too, to add
  instructions only while its tool is selected.
- A nested call is prepared, approved, hooked (plan mode, request hooks, consent) and recorded by the same code a
  direct model call goes through, so a program is never allowed more than the model. A refused call comes back as
  `denied` and nothing ran. The result text is capped at 48,000 bytes; a larger one comes back `failed` and asks the
  caller to narrow the call.
- Nested calls belong to the parent tool call: Stop cancels them, none starts after the parent ends, a package may
  not call its own tools, and at most 128 calls are made per parent call and 8 run at once. Each is recorded under
  the id `<parentCallId>::<n>`, which a client can use to show it under the parent's card.
- The same surface is available when a plugin-provided loop drives the turn.

Trust: `tool.catalog` shows a package the names, descriptions and input formats of tools it did not bring,
including other packages' tools. `tool.nested` lets it act with them, at the speed of code, without you seeing each
call before it happens: the checks and approvals are the ones the model's own calls meet, and the call, its result
and its place under the parent are kept in the transcript. Grant them only to a package whose program you accept
running with the run's tools. The `codemode` package (one `run` tool that takes a small JavaScript program, run by an
owned interpreter on its own thread with no eval, imports, timers or globals) is the reference user: see its README.

## Reading past sessions: `session.read`

A package that declares the capability `session.read` may look at the past sessions of **its own profile in this
workspace**: the same grant model as `secret.read` and `model.background` (listed in `requestedCapabilities`, shown at
the review with one plain sentence, revocable, and limited by the profile's permission list). Observers (such as
`run.settled`), commands and tools may use it; request hooks may not. There is no other-profile parameter: a session
that belongs to another profile (or does not exist) is refused the same way.

| Shape (SDK helper)                                               | Value                                                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `{ kind: "session.read", limit? }` (`listSessions`)              | `{ sessions: [{ id, title, lastActivity, turns }] }`, newest first, `limit` 1 to 32 (default 16) |
| `{ kind: "session.read", sessionId, maxChars? }` (`readSession`) | `{ sessionId, title, text, truncated }`; `maxChars` 256 to 12000 (default 8000)                  |

- `text` is the user and assistant text, oldest first, as `User: ...` and `Assistant: ...` paragraphs, cut at
  `maxChars` (`truncated` says so). Tool output and attachments are never included.
- `lastActivity` is the position of the session's latest turn in the workspace history (a larger decimal string is
  more recent); the journal keeps no clock time for it. `turns` counts the profile's recorded turns (prompt and reply).
- Only turns recorded for the calling profile are counted or read, even when a session was continued under another
  profile. `expectSessionList` and `expectSessionTranscript` check the values.

Trust: this lets a package read what you and the agent said in earlier sessions. Grant it only to a package that
needs it; the `memory` package uses it for `autoSummarize` (see its README).

## Compacting and naming the chat: `session.compact`, `session.name`

Two more capabilities of the same kind as `session.read` (declared in `requestedCapabilities`, one plain sentence at
the review, default-denied, revocable). They act on **the session the call belongs to**, never another one.

| Shape                                        | Capability        | Value                                                                                    |
| -------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------- |
| `{ kind: "session.compact", instructions? }` | `session.compact` | `{ status: "requested" }`, or `"unavailable"` when the session is not open               |
| `{ kind: "session.name" }`                   | `session.name`    | `{ text }`: the title (empty when untitled)                                              |
| `{ kind: "session.name", name }`             | `session.name`    | `{ status: "requested" }`, or `"unavailable"` when the session has no saved messages yet |

- `session.compact` stages a compaction exactly like the person's own compact command: it happens at the next request,
  nothing is sent now, and the package never sees the summary. `instructions` (up to 1024 characters) steer it.
- The `loop` package uses it for its `compactBetween` setting (off by default).

## Keeping a turn going past the profile limit: `run.continue`

A `run.before_settle` controller can keep a turn going, but the profile's `maxContinuationsPerTurn` bounds it. A package
that declares the capability `run.continue` (shown at installation as one sentence: it can ask to keep the agent working
past the turn limit, never on its own) may _ask_ for more by returning `{ continuation: { turns, tokens } }` from a
command. The host never arms anything from that answer alone:

1. The command must be one you ran yourself (typed, or a button you pressed). A command the client runs on its own, and
   everything the runtime's wake service runs, is refused and leaves a note in the transcript.
2. The host then asks you in its own words, "Allow `<package>` to keep working up to N turns / M tokens in this
   session?", as a question card with Allow and Deny. No answer within ten minutes counts as Deny.
3. Only Allow arms it, bound to this session, this profile and this package. The host caps it at 200 turns and
   50,000,000 tokens whatever was asked.
4. A request is refused while another one waits for you or while a turn is using an allowance: an allowance in use is
   never replaced or refilled.

The allowance covers the first message that reaches the end of a turn after it was armed. It ends when the package lets
the turn settle, when you press Stop, when another message starts, when the profile changes, when its turns or tokens
run out, or when a model call reports no usage (a visible note says so). Tokens counted are every input token of each
model call, cached input included, plus every output token, as the provider reported them. A profile limit of 0 still
means no continuation at all. It lives in memory only: a restart never carries one. A package that is denied should
stop for you (the goal package pauses the goal with a note and asks again on `/goal resume`).

## Host APIs: jobs, secrets and files

Each is a capability the manifest lists in `requestedCapabilities`; the installation review shows it.

### Jobs (`job.register`)

Effect `{kind: "job.register", jobId, title, stoppable}` (value `{status: "registered"}`) adds the
package's own job to the session's Jobs tray and `/jobs` viewer. `jobId` is the package's id for it
(unique per instance, at most 16 live). After that the package reports between calls with the notification
`plugin.job.update {instanceId, jobId, status?, exitCode?, append?}` (`status` is `running`, `exited`,
`failed`, `cancelled` or `timed_out`; `append` is output written since the last report, at most 8 KiB).
Once ended a job ignores later reports. With `stoppable`, the tray's stop sends the notification
`plugin.job.stop {instanceId, jobId}` and the job reads cancelled at once; a job without it cannot be
stopped from the tray. When the package process ends its running jobs end as failed.

### Wake at (`wake:` node)

A package cannot run timers of its own that reach the session, and the host keeps no polling timer. The headless runtime
offers one shared "wake at" instead. A package publishes a view that holds a text node whose id is
`wake:<epoch milliseconds>:<command>` (the command's `name`, lower case, at most 64 characters) and whose text is the
argument (at most 200 characters). The node is not drawn. The runtime keeps ONE timer, set for the earliest wake over
every package and view, and no timer at all while no view asks for one. When the time comes the runtime runs
`/<command> <text>` of that package as the person's own command (the way a typed slash command runs), and that wake is
spent: the package publishes again, with its next wake or with none, and that publication is the new request. A view
with no `wake:` node cancels the one it had; each view of a package has its own wake. The client only hides the node.

- Two runs of one view are at least 5 seconds apart, whatever time it asks for. After five wake runs of a view have
  failed in a row, its wakes are held (with that reason) until the runtime restarts.
- The runtime writes the wakes it holds to `<state>/wakes.json`, so a wake survives a restart.
- It fires with no client attached: the runtime reads the registry through its own connection, which is not an attached
  client (it neither holds the runtime up nor counts as the controlling user). A model turn the command starts lands in
  the session and fires the notification hooks like any other, and runs read-only because nobody is there to approve.
- A wake whose time passed while no runtime was running (or the machine slept) runs once, as soon as the package's
  command is offered again, and the runtime logs it as late (more than 30 s after its time). The package still sees the
  same argument, so a late wake is handled by the same command; its own schedule says what was missed.
- A wake waits for its package without a timer or a retry limit: the runtime attaches again whenever its packages become
  ready or the registry changes (a package that loads slowly, restarts or is refreshed). A due wake whose package is not
  ready (not loaded, disabled, draining, detached, or not offering the command) stays pending in `wakes.json`, the
  runtime logs `Wake <package>/<command> is held: <reason>` once per reason, and it runs once (the same single
  catch-up as a missed wake) when the package offers the command.
- A wake belongs to the profile that registered it and to the package origin (catalog or local path) it was published
  by; the key in `wakes.json` is `[profile, package, view, origin]`. It runs only while that profile is the one the
  runtime serves and the package of that origin offers the command; otherwise it is held with the reason (`profile <id>
  is not the open profile`) and runs when it is. The invoke names the wake's own profile and origin, so a profile switch
  between the due time and the invoke (even after the runtime attaches again) refuses it: it is never run under another
  profile or another origin's package. A wake saved by an older runtime, with no profile, is adopted by the
  profile the runtime serves when it starts and matches any origin.
- A runtime leaves 30 s after its last client does unless it is kept alive. For wakes to fire while SyPi is closed, start
  the headless entry with `--background`: `sypi-runtime --state-directory <dir> --workspace <dir> --background` (the
  same state directory the client uses, `~/.sypi/state` by default). It never leaves on idle, only on SIGINT or SIGTERM,
  holds no timer while no wake is due, and `sypi` attaches to it like to any runtime it started itself.
- The scheduler package (`/schedule`, `plugins/scheduler`) is the user: it publishes `wake:<time>:schedule` with the text
  `fire`, and `/schedule fire` runs what is due.

### Keep the host alive (`host.keepAlive`)

A plugin's host process is stopped after `plugins.idleStopMinutes` of idleness (default in Settings; 0 never stops it)
and started again on its next use. Whatever the plugin kept only in memory is lost when that happens, and anything it
left running (a detached child, a listening server) is cut off. A plugin that cannot lose either keeps its host up with
a hold:

```ts
import { keepAlive } from "@synthryn/sypi/sdk/host";

const hold = await keepAlive(request, instanceId, "relay listening"); // reason: 1 to 128 characters
// ... serve until done ...
await hold.release();
```

The wire form is the host request `host.keepAlive {instanceId, reason}` answering `{instanceId, holdId}`, and
`host.keepAlive.release {instanceId, holdId}`. Both work without negotiating any feature beyond the base one.

- While any hold is open the host does not stop for idleness; once the last one is released it stops after the next
  idle window.
- Releasing twice, or releasing an id the host does not know, succeeds and changes nothing.
- A hold belongs to one running host process. If that process exits, crashes or is restarted, its holds are gone and the
  new process starts with none; releasing an old hold later does not touch the new process's holds.
- One host process can have 128 holds open; a further one is refused with `limit-exceeded`. The extensions view lists each open hold's reason on the plugin, so a
  hold that was never released can be found.

### Secrets (`secret.read`)

A manifest `secretSettings: [{id, label, keyed}]` declares secrets. The person enters them in
**Settings → Plugins → Package secrets** (`keyed`: one value per name, such as a connection or an
environment); they live in the host's credential store (4-1024 printable ASCII characters) and are never
shown back. The package asks at call time with the effect `{kind: "secret.read", secretId, name}` (value
`{secret: string | null}`; `name` is empty for an unkeyed secret). Only declared secrets can be read. A value
the package read is masked (`[redacted]`) in its call results, failures and published views and
notifications from then on. Entering uses the user-only calls `client.plugin.secret.set|status|clear`;
`status` lists names, never values.

### Files (`workspace.open`, `workspace.write`)

`{kind: "workspace.open", path, line?}` asks the attached clients to show a workspace file in the editor
pane (`{status: "requested"}`, or `"unavailable"` when no client could; settings `pluginEditor.*`).
`{kind: "workspace.write", path, expectedDigest, oldText?, newText}` writes a workspace file once the
person approves it in the approval dock, which shows the change as a diff; every write asks, even with
the capability declared. `expectedDigest` is the SHA-256 (hex) of the file as the package read it, or
`null` when it must not exist; with `oldText` the one place it occurs becomes `newText`, otherwise
`newText` is the whole file (at most 24 KiB; the file at most 1 MiB). The path must resolve inside the
workspace without a link out of it; the file is replaced by a temporary file renamed over it. Missing
parent folders are created (each inside the workspace, never through a link out of it or over a file),
and the approval lists them as `createsFolders` (for example `[".sypi/"]`; the dock says "Creates folder .sypi/", in the words of `approvals.createsFolder`); a denied write creates none.
Failures are `outside-workspace`, `path-denied` (the path is on `permissions.deniedPaths`), `file-changed` (the file no longer has the digest given), `file-exists` (a create over a file that exists), `patch-does-not-match-once`, `file-too-large`,
`not-a-regular-file` and `folder-missing` (a parent that is not a directory), each with no effect.

### Open an address (`url.open`)

`{kind: "url.open", url}` opens an address in the person's browser (value `{status: "requested"}`, or
`"unavailable"` when no client could). The address must be `https:` (`http:` only on `localhost`,
`127.x.x.x` or `[::1]`), carry no user name or password and be at most 2048 characters; anything else is
refused with `not-authorized` before the person is asked. Like a network effect it needs the person's
consent, per destination **origin** (`https://vercel.com`): the approval dock names the address, and a saved
or session grant covers that origin for the package, not other origins. A local client hands the address to
`open` (macOS) or `xdg-open`; a client reached over SSH or mosh never starts a browser on the remote
machine: it shows the address in a toast and copies it to the terminal's clipboard instead.

### Start a new session (`session.handoff`)

`{kind: "session.handoff", note}` (note 1 to 8192 characters) starts a new session in the same workspace
and profile, recorded as a handoff from the current one the way `/handoff` records it, and seeded with
`note` as its first message. The current session keeps its history. It needs the person's
consent like other effects (the approval dock shows the note), and the new session starts
once the run that asked has ended. Value `{status: "requested"}`, or `"unavailable"` when no client could.

### Dialogs (`dialog.ask`)

A package that declares the capability `dialog.ask` can ask the person one blocking question: pick an
option, confirm, or type a line. The effect waits for the answer; nothing else about the package changes.

```ts
import {
  confirmDialog,
  expectDialogValue,
  inputDialog,
  selectDialog,
} from "@synthryn/sypi/sdk/host";

selectDialog("Deploy to which stage?", [
  { label: "staging" },
  { label: "production", description: "Live traffic" },
]);
confirmDialog("Overwrite the report?", {
  confirmLabel: "Overwrite",
  declineLabel: "Keep",
});
inputDialog("Name the release", {
  message: "Shown in the changelog",
  timeoutSeconds: 300,
});
```

The effect is `{kind: "dialog.ask", dialog: "select" | "confirm" | "input", title, message?, options?, multiple?,
confirmLabel?, declineLabel?, timeoutSeconds?}`: `title` is 1-256 bytes, `message` up to 768, both together up to
1023 characters; `select` takes 1-16 options with distinct labels (label up to 200, description up to 400) and
`multiple` picks several;
`confirm` takes two distinct button labels (default `Yes` and `No`); `input` takes none of those.
`timeoutSeconds` is 1-600 (default 120). The value is `{outcome, selected, text, confirmed?}`
(`expectDialogValue` checks it):

| `outcome`     | Meaning                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `answered`    | `selected` holds the chosen labels (for `confirm` the pressed button), `text` the typed words, `confirmed` is `true` only for the confirm button |
| `skipped`     | The person dismissed it; `confirmed` is `false`                                                                                                  |
| `timed-out`   | Nobody answered in time; a `confirm` is declined (`confirmed: false`)                                                                            |
| `unavailable` | No interactive client is attached (or the session is gone); nothing was shown                                                                    |

If the call that issued the effect is cancelled or reaches its own deadline, the dialog is withdrawn from every
client and the effect ends `cancelled`; no value is returned. There is no consent step of its own (the dialog is
the interaction), the package's name is always on the card, and an effect refused by the host (invalid shape) never
shows anything.

**Client rendering.** The host raises the dialog as the usual `ask.requested` activity event, so a client that
renders the agent's questions renders dialogs with these differences: `origin` is set (`{id: <package id>, origin}`)
and the card must show it as who asks; `clientId` is `dialog:<package id>` and `callId` starts with `dialog-`;
`question` is the title, then a newline and the message when there is one. `select` is `mode: "single" | "multiple"`
with the options; `confirm` is `mode: "single"` with exactly two options (confirm first, decline second) and
`recommended` is the decline label; `input` is `mode: "text"` with no options. `deadline` is the epoch time of the
timeout. The client answers with `client.ask.answer` exactly as for any question (`null` skips) and clears the card on
`ask.resolved` (`outcome` `answered`, `skipped`, `timed-out` or `cancelled`). MCP form requests use the same events
(see Extensions, MCP).

## Channels: inbound messages and remote approvals

A package that talks to people on a messaging service (a chat app, a mail box) declares a **channel**. The host
holds the long-lived link for it, decides who may reach the agent through it, and keeps every approval decision
itself: the package only moves text. There is no listening socket anywhere: the host connects out, and nothing
reaches the machine that it did not ask for.

### Declare it

```json
{
  "requestedCapabilities": ["network.request", "channel"],
  "channels": [{ "id": "chat", "label": "Chat", "hosts": ["*.chat.example"] }],
  "settings": [
    {
      "id": "chatSenders",
      "kind": "text",
      "label": "Members who may message the app"
    },
    {
      "id": "chatApprovers",
      "kind": "text",
      "label": "Members who may answer approvals"
    }
  ]
}
```

- `channel` in `requestedCapabilities` is reviewed and granted like any capability. Without the grant (or when the
  package is disabled in the profile) the host drops every channel frame and opens nothing. The grant and the sender
  list are checked again on every relayed frame and on every retry, so revoking the grant, disabling the package or
  emptying `<id>Senders` ends its link at the next frame. The link opens as soon as the package is approved for the
  profile, or the profile's settings are saved, with senders listed; no restart is needed.
- **Granting `channel` means trusting the package.** The [plugin sandbox](security.md#plugins-in-a-sandbox) does not limit this. A package with this
  capability can start turns of the profile and answer approvals itself by forging `inbound` and `answer` frames for
  any id it likes (the host cannot tell a person's message from the package's own). The sender and approver lists, the
  code and the checks below defend against _other people in the channel_, not against the package.
- **Shared channels are shared.** Mention replies and approval summaries (the file path or command about to run) are
  visible to everyone who can read the conversation. Use direct messages for approvals. Text the host sends back
  (replies, summaries) passes through the same secret redaction as the screen.
- `hosts` are the only hosts the link may reach: an exact name or `*.suffix` (never a bare `*`). The address must be
  `wss:`, without a user name or password (`ws:` only to a loopback address such as 127.0.0.1 when a development build turns on the
  loopback opt-in; never in production).
- `<id>Senders` and `<id>Approvers` are **text package settings you must declare** (the host refuses the manifest
  otherwise): ids separated by commas or spaces, up to 64 each. The person edits them in Settings > Plugins; the host
  reads them from the profile **at the moment of each message or answer**, so removing an id takes effect at once.

### What the package does

All of it is notifications; each carries `instanceId` and `channelId`.

| Direction      | Method                    | Params                                                                                       | Meaning                                                                                                                                                                                                                                        |
| -------------- | ------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| host → package | `plugin.channel.wake`     | `occurrenceId`, `remainingMs`                                                                | Connect now. The occurrence lets the package use effects (a secret, a network call).                                                                                                                                                           |
| package → host | `plugin.channel.connect`  | `url`                                                                                        | Open the link at `url` (checked against `hosts`). One link per channel; a new one replaces it.                                                                                                                                                 |
| host → package | `plugin.channel.event`    | `kind` (`open`, `message`, `closed`), `data?`, `code?`                                       | What the link did; `data` is one text frame from the far end (at most 32 KiB, larger are dropped); `code` is the WebSocket close code on `closed` when there is one. A `closed` also follows a link the host ended because access was revoked. |
| package → host | `plugin.channel.send`     | `data`                                                                                       | One text frame to the far end (for example an acknowledgement).                                                                                                                                                                                |
| package → host | `plugin.channel.close`    |                                                                                              | End the link; it is not retried.                                                                                                                                                                                                               |
| package → host | `plugin.channel.inbound`  | `sender`, `conversation`, `text`                                                             | A person's message. `sender` is the service's own member id; `conversation` says where to answer.                                                                                                                                              |
| host → package | `plugin.channel.reply`    | `conversation`, `text`, `occurrenceId`, `remainingMs`                                        | The agent's answer to a routed message.                                                                                                                                                                                                        |
| host → package | `plugin.channel.approval` | `conversation`, `approvalId`, `nonce`, `summary`, `expiresAt`, `occurrenceId`, `remainingMs` | Offer the approval with Approve and Deny. The package quotes `approvalId` and `nonce` back.                                                                                                                                                    |
| package → host | `plugin.channel.answer`   | `sender`, `conversation`, `approvalId`, `nonce`, `decision`                                  | A person pressed Approve or Deny (`approve` or `deny`).                                                                                                                                                                                        |

A package cannot start effects on its own (there is no session or call to hold them), so the host issues a short
occurrence (60 s) with each wake, reply and offer, and the package makes its secret reads and network requests under it
as usual (consent for a network destination still applies; save it as "always" so a wake is not left waiting for a
screen). After a link closes the host sends another `wake` after 2, 10, 30, 60 and 120 seconds, then stops until the
package starts again; the count starts over only when the link stayed up for at least 60 seconds, so a link that opens and
closes at once keeps backing off. While a link is open or no sender is listed there is no timer at all.

### Routing

A message is routed to the profile the package runs in when its `sender` is in that profile's `<id>Senders`. It becomes a
turn of the open session (only when that session is the profile's): of several open ones, the one a window entered last.
A [private session](configuration.md#private-and-offline-runs) never takes one. The text is marked
`[via <label> from <sender>]` and the turn runs under the profile's ordinary tool and approval policy, exactly as if the
person had typed it. Nothing else runs on its own. The assistant's final text goes back through `plugin.channel.reply`.

- A sender who is not listed is **dropped without any answer** (the channel must not confirm who is listening) and the
  drop is recorded with the sender id, never the text.
- A message that no open session takes is recorded as dropped, and its sender is told to open one in SyPi and send it
  again.
- At most 4 routed messages are in progress per package; more are dropped with a "busy" reply to the (listed) sender.
- A package that is not enabled, lacks the grant, or names a channel it did not declare is ignored and recorded.

### Remote approvals

An approval can be answered from a channel only when **all** of these hold, each checked again at the answer:

1. The approval belongs to a run a channel message started, and that message's sender is in `<id>Approvers`.
2. The offer carries a fresh 128-bit code (`nonce`), good for 5 minutes, bound to the approval, the package, the channel
   and the conversation it was offered to. The package shows it to people (in the buttons and in the message text, for a
   reply word) and quotes it back.
   An approval is **not offered remotely** when it changes a file (what a file holds is never sent to a channel), when
   its summary would be cut (over 1000 characters or over 2048 UTF-8 bytes, the frame limit), or when a part of the
   action is masked or cut: a person must be able to review the whole of it before answering. The conversation then gets
   an ordinary reply that names it without its content (`Approval needed: edit notes.md`, then `Answer it in SyPi.`).
   A read's summary is `read` and the path. A command's summary names where it runs (`Run <command> in <directory>`, the
   directory relative to the workspace). Hidden characters are written out in both. Show a summary as plain text or in a
   code block, never as formatted text.
3. The answer quotes the exact `approvalId` and `nonce`, comes from a sender who is in `<id>Approvers` **and** `<id>Senders` **now**, from that
   conversation. The code is compared in constant time.
4. The code is **single use**: it is spent before the decision is made. Three wrong codes void the offer; so does the
   approval being decided on the screen, a stop, or the package ending. There is no timer: expiry is checked when an answer
   arrives.

A remote answer is **allow-once or deny** through the same consent path as the screen: it never creates a saved grant,
never "allow for the session", and it only covers command approvals of that run. Every offer, answer and refusal is
recorded (event `approval-offered`, `approval-answered`, `approval-refused`; the reason, the sender, never a message text or
code) and shown in the session's Jobs tray as a finished line (for example `slack: approved once (U123)`), and sent to
clients as the `runtime.plugin.channel.record` notification. A sender who is not listed hears nothing about a refusal. Only the
Jobs-tray and history lines for refusals are capped at a handful per package per minute (one line says the rest are not
listed), so channel members cannot fill the tray; every refusal is still recorded and sent as a notification.

### Threat model

| Threat                                              | Defence                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An inbound listener on the machine                  | None exists. The host opens one outbound `wss:` connection per channel to a host the reviewed manifest names; a package has no way to bind a port through the host.                                                                                                                               |
| A package connecting somewhere it did not declare   | `connect` is checked against `channels[].hosts` (exact or `*.suffix`), `wss:` only (loopback `ws:` only behind a development opt-in), no credentials in the address, a granted `channel` capability and a non-empty sender list.                                                                  |
| A stranger messaging the agent                      | Messages are routed only for senders in the profile's own `<id>Senders`; others are dropped silently and recorded. The allow-list is read live from the profile, not cached by the package.                                                                                                       |
| Prompt injection by a listed sender or a thread     | The sender is the person who would otherwise type the same text; the turn runs under the profile's normal approval policy. Other people's text in a channel is data the model reads, not routed input.                                                                                            |
| Approving from the wrong place or person            | Needs the exact approval id and 128-bit single-use code, an enabled approver, and the offer's own conversation; refusals are recorded. An unlisted sender gets no feedback.                                                                                                                       |
| Guessing or replaying a code                        | 128-bit random code, constant-time compare, 3 wrong tries void the offer, spent before deciding (a replay finds nothing), 5-minute expiry checked on arrival.                                                                                                                                     |
| A stale approval after the person decided on screen | The code is voided when the approval settles anywhere, the run stops or the package ends.                                                                                                                                                                                                         |
| Remote approval widening permission                 | Only `allow-once` or `deny`; never an `always` grant, never for plugin or MCP approvals; the decision goes through the grant service like the screen.                                                                                                                                             |
| Token leakage                                       | A channel secret lives in `secretSettings` or in a network destination's credential (the host adds it; the package never sees it) and is masked in everything the package publishes. Records hold ids and fixed reasons, never texts, codes or addresses (a link address often carries a ticket). |
| A runaway or hostile package                        | Frames are bounded (text 8 KiB, link frame 32 KiB), at most 4 messages in flight, one link per channel, offers capped at 64, occurrences last 60 s and die with the package.                                                                                                                      |
| Spoofing another package's frames                   | A channel frame must carry its own instance id, or the host ends the package. Routing uses the host's instance, never an id in the payload.                                                                                                                                                       |

Known limits: a sender allow-list entry is trusted as the service reports it (the service authenticates the link and the
member); a person who controls a listed account controls the agent as that person would. A message goes to an ordinary
session of the routed profile that the runtime has open: one a window shows, otherwise the one opened last, even if no
window shows it. It never goes to a private session. With no ordinary one open the sender is told to open one.
Remote approvals cover commands only, not file changes, plugin consent or MCP approvals.

## Drawing pictures: `@synthryn/sypi/sdk/draw`

A package that renders a picture (a graph, a chart) needs no image library: `draw/canvas.ts` is an anti-aliased raster canvas (`Canvas`, `box`, `ellipse`, `polygon`, `measure`, `encodePng`), `draw/font.ts` and `draw/glyphs.ts` hold the built-in monospace outlines (printable ASCII; licence in `draw/FONT-LICENSE.md`, regenerated with `draw/make-font.mjs`), and `draw/hex.ts` the colour maths. The client's diagram renderer uses the same files, so a plugin's PNG matches the client's look. A package imports them from `@synthryn/sypi/sdk/draw` (`import { Canvas, box, ellipse, ADVANCE } from "@synthryn/sypi/sdk/draw"`); the files have no client or runtime imports.
