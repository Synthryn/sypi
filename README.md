# SyPi

SyPi is under development. This checkout now has a private compiled native TUI
entry point and local runtime for profile editing, authenticated local-socket
requests, managed file operations, and separately granted bounded POSIX
commands. Command execution is absent by default and is not an OS sandbox. It
has reviewed local plugin installation and a private development archive, not
a public release installer. Imports require explicit review and independent
copies; no protected-service operation or full security support is claimed.

## Current source

- `packages/runtime/src/` owns profile resolution and private profile/session
  views, submission admission, the SQLite journal, local socket dispatch, and
  managed file and direct-command tools.
- `packages/client/src/` authenticates to the local runtime and projects its
  event and profile views for the client.
- `apps/tui/src/main.tsx` launches the compiled SyTUI client against that
  runtime; `apps/tui/src/` also contains the session shell, profile editor,
  and separate file/command approval views.
- `packages/protocol/src/` defines event, handshake, RPC-envelope, and session
  contracts.
- `apps/tui/src/**/*.native-test.ts` contains native-backed TUI cases;
  `tests/platform/` contains narrow synthetic OS probes. Neither is broad
  platform or security support.

See the [Capability and blocker inventory](docs/capability-support.md) for
source/evidence distinctions and remaining Alpha requirements.

Command approval settlements are broadcast only to authenticated user clients.
Observing workspaces remove the exact settled request and promote the next queued
approval; trusted reconciliation after a lost reply does not repeat settled requests.
Settlement notifications contain only approval identity/bindings and the decision,
not command arguments, environment, working directory, rationale, or plugin selectors.

## Optional search and fetch

The separately installable [`@sypi/search-fetch`](plugins/search-fetch/README.md)
provides consented `web.fetch` and `web.search` tools through the host network
backend. First-party service options require no paid service or additional API key;
only AI model/provider authentication belongs in first-party setup. Third-party
plugins may independently offer paid/key-based integrations. Search requires an
explicit compatible local or key-free endpoint; no free public endpoint is
guaranteed. Alpha v1 includes no first-party browser engine, automation or browser
MCP setup; independently managed third-party integrations are outside its scope.
No provider is silently installed. Disabled tools add no schema/prompt bytes to
new selections; admitted work retains its captured generation. The package is
absent from the core artifact.

## Accountless package discovery

**Plugins → Browse** lists the bundled, versioned catalog of goal, memory, plan,
search-fetch, notifications, code-intelligence, subagents and reducer. Setup offers
the same browser after saving the profile; package selection is optional and skippable.
Browse shows official/community attribution, **unsigned** status, exact source,
version and archive SHA-256. Executable packages have **full user access**;
managed permissions are not an OS sandbox. Curation is not a signature.

Choose a separately obtained local `.tgz` matching the catalog pin, then **Review
local .tgz / update** and explicitly **Approve reviewed installation** after reading
the permissions and overhead. Selection alone never installs. No SyPi account,
catalog/package network fetch or optional package code is required to browse.
Remote catalog URLs are not a supported setting.

Source users can prepare the core build and package-local offline dependencies,
then run `node scripts/catalog.mjs` to build reproducible pinned archives under
`.cache/catalog/`. This explicit build is never run at startup. Maintainers use
`--update` only after reviewing changed source/version/manifest pins. See
[`docs/plugin-installation.md`](docs/plugin-installation.md) in the source checkout
for the archive and approval contracts.

## Recorded session library

Open **Search → Recorded identities**. **Search session titles** is a draft until
**Refresh**; it searches stored session names, not message contents or only the
loaded page. Untitled sessions use their stored session ID. Names are manual—no
model call generates them. Results are bounded to32 per page with explicit
Previous/Next, pin-first recent/title order, active/archived/all views, pinned-only,
current-profile and stored-recovery filters. A recovery marker is not live work
or permission to Resume. Message search and retained previews remain explicit.

Select a session and open **Session details** to **Save name**, **Discard name**,
**Pin session / Unpin session**, or **Archive session / Restore session**. Names
allow512 UTF-8 bytes without control characters; surrounding whitespace is
trimmed and an empty name restores the identity fallback. Title queries allow256
UTF-8 bytes and match literal NFKC-normalized, case-insensitive text.

Unsaved names stay with their source/identity across in-client view changes.
Conflicts keep the draft and show the current saved revision; **Use current
revision** is an explicit choice before another Save. An uncertain save requires
**Read back details**, not automatic retry. Pins affect library ordering only,
not original-output retention. Archiving is a reversible preference: it does not
delete records/outputs, stop work, replay effects, change grants or add model
context. There is no implied Attach, Resume, Delete or Fork operation.

**Select sessions** opens checkbox selection for only the current page (at most32
records), initially empty. Click a row or use arrows and Enter/Space; **Select
page / Clear selection** never select unloaded matches. Choose **Pin selected /
Unpin selected / Archive selected / Restore selected** explicitly. Each row uses
its captured revision; successful rows are unselected. Conflicts and unknown
outcomes require **Read back selected** before a new explicit change. Readback
never retries a write or proves an unknown earlier outcome.

Bulk edits are sequential, not atomic: completed rows remain changed if another
row conflicts, the view closes, or **Cancel remaining** stops later calls. An
already dispatched call may still finish. **Back to library** discards selection;
a changed page starts a fresh selection. Names, other flags, conversations and
active work remain unchanged.

These preferences use SQLite journal format 10, which also indexes durable dispatch
evidence for reconciliation barriers. Opening a supported older journal upgrades it
transactionally; older SyPi binaries refuse the newer format. Do not treat a binary
rollback as a store downgrade.
Conversations, admitted execution and original-output ownership remain separate from catalogue edits.

Trusted clients use `pageSessionCatalog(query, cursor?)`,
`getSessionMetadata(sessionId)` and
`updateSessionMetadata(sessionId, expectedRevision, values)`. Their private routes
are `client.session.catalog.page`, `client.session.metadata.get` and
`client.session.metadata.update`; only the authenticated user principal may use
them. A changed catalogue invalidates old page cursors instead of mixing revisions.
The existing identity-only, message and filtered-history operations keep their
separate contracts.

## Development checks

Use Node.js 22.23.2 or newer in the Node 22 line, with SQLite 3.51.3. Prepare
the SyTUI bundle pinned to source revision
`ede88d3de1f5995e142fdbc54bcb124ee4b2a627`, with manifest SHA-256
`ffd03ca2381b72b06d93e8856145d9699c96ec3525f7e1190fbdae31cbebdac7`. Its
darwin-arm64 native artifact SHA-256 is
`fdae8cd0937f9b9a6ec3665871c5966ba43e384913e96a1a97d30bc5bb2b2b68`, with
attestation SHA-256
`0188c2f2c92c22d1e1edbd07be0b1c3c8e8f833afb9d4b69d6905b667eb96d6d`.
This immutable React SDK tuple is the macOS development input. It does not
establish Linux qualification or qualification for another native artifact.
Install the locked dependencies, compile, and create the private package archive:

```sh
pnpm run setup -- --sytui-bundle /path/to/qualified-sytui-bundle
pnpm install --frozen-lockfile
pnpm run build
pnpm run start -- --fixture-provider
```

`pnpm run start` launches the built TUI in the directory you ran it from. Everything lives in
one private home, `~/.sypi/` (override with an absolute `SYPI_HOME`): `config/` (config.toml,
keymap.toml, commands.toml, statusline.toml, themes/, prompts/), `profiles/`, `plugins/`,
`state/` (journal, sessions, artifacts, credentials, runtime socket and tokens) and `logs/`,
all mode 0700. Options after `--` pass through to the TUI; an explicit `--state-directory`,
`--workspace` or `--socket-path` replaces the defaults.

State from the old `$XDG_STATE_HOME/sypi` (default `~/.local/state/sypi`) is moved by an
explicit one-time copy: `pnpm run start -- --migrate-state --dry-run` lists every path that would
be copied, `-- --migrate-state` copies, verifies each file by SHA-256 and records the switch.
It refuses while an old runtime owns the directory, never modifies or deletes the old
directory, and reports what it left (runtime sockets and locks). A first run that finds old
state shows the same preview and asks before copying.

### The next client (`apps/sypi`)

`apps/sypi` is the new SyTUI client that will replace `apps/tui`. It depends on the single
`sytui` package packed from SyTUI source revision `c49e7d8c4562d54f71d7b3464ac3c017081b7fd5`
(archive `sytui-0.0.0.tgz`, SHA-256
`c10c248608a78de1c9e632f8b170bd62d26ffa161ac7c9cde1d4fa4dd050014b`, manifest SHA-256
`adb3461d832349d8aeea230217677bfff18bd16141080286362808cf54211fa4`; the archive embeds the
darwin-arm64 native addon, so another platform needs a bundle built there and its own pin).
Prepare it next to the legacy bundle with the same loader, then build and start:

```sh
pnpm run setup -- --sytui-bundle /path/to/sytui-c49e7d8c4-bundle
pnpm install --frozen-lockfile
pnpm run build
pnpm run start:next
```

`start:next` attaches to the runtime serving the same default state directory as `start` (or
starts it) and takes `--state-directory`, `--workspace`, `--config <file>` and `--theme <id>`.
Settings come from `$SYPI_HOME/config.json` (default `~/.sypi/config.json`; a placeholder
until the home-directory work lands): `theme.id`, `theme.directory` (user themes, one `*.json`
per theme, each may `extend` another), `theme.overrides` (any typography, spacing, radius,
elevation, motion, icon or colour token), `density`, `gem.{enabled,rows,glyph,seam}`, `labels.*`
and `keys.*`. Ctrl+T cycles themes at run time; `theme.set` selects one by id. The app's tests
run with `pnpm --filter sypi-next run test`.

Panes: `panes.lazygit.open` (Alt+G) and `panes.nvim.open` (Alt+V, or `edit` tool cards' open
button; the file is the argument, else the latest read, edit or write) run lazygit and Neovim on
a terminal surface beside the conversation, in the session's workspace. `pane.escape` (Ctrl+\)
returns focus to the composer; closing a pane, switching session, `/cd` or quitting ends the
program's whole process group. Placement, size, commands, arguments, titles, labels and the
install hint are `panes.*` settings; the `panes.fullscreen` setting and action cover the
conversation with the pane.

`setup` verifies the bundle and copies only the pinned runtime and consumer-test
archives into ignored `.cache/`; it does not install or build anything. Setup
refuses nonregular input files, including FIFOs, without waiting for a writer;
symlinks to regular input files remain supported. Package metadata is extracted from the checksum-verified byte snapshot, not a
second open of the source path. Prepared archives are published
exclusively from checksum-verified byte snapshots; changed input or conflicting
prepared bytes are refused without overwriting the existing destination. `build`
emits production JavaScript and creates `.cache/package/sypi-0.5.0.tgz`. The
archive includes the compiled client, protocol, runtime, TUI UI, and their
required private runtime dependency closure, including license notices. Tests,
benchmarks, and the component-testing package are not part of that closure.
The private archive installs local `sypi` and `sypi-runtime` commands; it is not
a public release package. Startup never builds, installs, or runs checks.

## CI and platform qualification

Linux and macOS are active Alpha support targets, not a claim that every target
is qualified. Required CI uses Linux x86_64 with glibc; the development tuple above
is macOS arm64 only and does not qualify Linux or other macOS architectures.
Windows is unqualified; portability intent or WSL use is not Windows support.

Forgejo owns CI in `.forgejo/workflows/ci.yml`; the GitHub mirror has no active
workflow. Push triggers include `dev`, `staging`, `master` and `sypi/reworkv2`;
pull requests retain actual history validation. Cancellation and qualification
selection depend on the ref/tier; see the workflow for the exact gates and deadlines.
Jobs use the serial `homelab` runner with 3 CPUs, 2176 MiB, 256 PIDs and no swap.
No services, host socket, production access or cross-platform matrix is required.
Compiler and selected-test concurrency is one. pnpm uses a job-local store under
runner temporary storage; no private SDK
archives, dependency cache or validated artifacts enter a shared Actions cache.
Incremental typecheck output remains local to the job. Shared cache access across
trusted and fork references is not qualified, so development-output caching is
not enabled; clean manual package qualification never restores outputs.

Before running qualification, build `scripts/ci-runner.Dockerfile` for Linux AMD64
under a separately admitted image-build envelope and configure `SYPI_CI_IMAGE`
as its immutable `registry/path@sha256:<64 hex digits>` reference. The base is
the official Node 22.23.2 Debian bookworm-slim Linux/AMD64 manifest, verified
against the Docker Registry API. Git, CA certificates and Python are preinstalled
for checkout/history and packed-consumer PTY tests; no compiler image is needed.
Every job requires that image, and refuses a missing variable, a mutable tag,
or incompatible Node/SQLite/platform versions. Building/publishing that private
image and configuring its repository variable require separately authorized
setup, not performed by CI. Actions are enabled, but that does not establish
that this workflow or its Linux inputs have passed qualification.

Provide `SYTUI_BUNDLE_URL` as a repository variable:
a private generic-package version URL such as
`https://git.jarodschupp.com/api/packages/Synthryn/generic/sytui-sdk/<version>/`,
serving `manifest.json` and the twelve tarball filenames without the local
`packages/` prefix. The downloader recreates that prefix locally. Provide
`SYTUI_BUNDLE_TOKEN` as a read-only repository secret scoped to those inputs.
The downloader refuses redirects and other hosts, authenticates requests, and
checks the existing manifest pin before requesting packages. The existing
`setup` loader verifies every archive and metadata pin before `pnpm install --frozen-lockfile`.
Do not put credentials in URLs or source. Fork pull requests without the secret
cannot prepare dependencies and fail rather than silently skip the gate.

CI selects checks by ref/tier in `.forgejo/workflows/ci.yml`; the bounded tier
contracts are covered by `scripts/ci-tier.test.mjs`. A configured gate is not
evidence that it passed. Packed-runtime/native-presentation consumer qualification
additionally requires a clean private archive build. Its Linux
preflight requires actual pinned ELF64 x86_64 addons and successful loading on
glibc Linux. The currently pinned Mac-only artifacts cannot pass that gate. This is
private qualification, not publication or a release workflow. Clean release and
native qualification require authentic Linux SDK/native inputs and their own
bounded admission and evidence. The currently pinned bundle is macOS-qualified
only; do not substitute its Mach-O addon or claim Linux runtime success. A new
Linux bundle/pin requires a coordinated dependency refresh. Reuse same-commit
artifacts only when their platform, inputs and required validation match; no
cached output substitutes for a clean release gate.

## Run an isolated private demo

After the build above, create a fresh demo folder outside the checkout. Its
owner-only state and workspace directories are siblings, and the fixture's
expected starting file is created only inside that new workspace:

```sh
umask 077
demo_root=$(mktemp -d /tmp/sypi-demo.XXXXXX)
demo_root=$(cd "$demo_root" && pwd -P)
mkdir -m 700 "$demo_root/state" "$demo_root/workspace"
mkdir -m 700 "$demo_root/workspace/allowed"
printf 'before\n' > "$demo_root/workspace/allowed/notes.txt"
printf 'Demo folder: %s\n' "$demo_root"
```

Resolving the new folder with `pwd -P` matters because `/tmp` may be a
symlink: the runtime requires physical paths for its private state checks. Keep
the printed path if you want to reopen this demo later; use the same state and
workspace paths to revisit saved profiles and session views. A restart does not
automatically resume or replay prior producer work. To use a different state
location, pre-create an owner-only directory with mode `0700` outside the
selected workspace and replace `$demo_root/state` in the commands below with
that path. Existing data is not migrated.

### First run

Full and Minimal show the same short guided setup when a workspace has no saved
profiles. Choose **General**, **Review**, **Planning**, **Import file**, or
**Blank**. Imports read a UTF-8 portable `sypi-core-profile` version 1 JSON file
(at most 1 MiB). **Import file** shows a preview first; **Confirm import** creates
the independent copy. **Cancel import** writes nothing. The source is never
modified. Invalid imports identify the field and a correction to make in a
separate copy.

**Preview external configuration** accepts an instruction text file, JSON with
the common `mcpServers` object, or a skills directory containing
`<skill>/SKILL.md`. The preview lists mapped fields, unsupported fields and
credential references (never their values). Instruction and skill text become
independent profile instructions; skill scripts, assets and tool permissions
are not imported. Absolute-command and HTTP(S) MCP definitions are copied into
profile-scoped settings **disabled**; review and enable them separately in MCP
Settings. Environment variables, headers, credentials and credential-bearing
URLs are not imported. Common credential assignments (including refresh tokens)
and recognized provider keys are omitted before preview and import. Collected
credentials also block matching MCP transports, server identifiers and setting
proposals after trimming and collapsing whitespace. Values shorter than eight
characters match only exactly; longer credentials also match within a value. External
previews also pass the runtime's selected-credential check, including MCP transport
fields, before display and again before committing the imported profile. Arbitrary
prose cannot be certified secret-free: review before confirming. Other settings, hooks and permissions are reported unsupported,
never executed. No external account or network is needed.

**Discover import candidates** reads fixed standard configuration locations under
the local home and current project root only after you request discovery. Select
a candidate with Tab/Enter or the mouse to open the same neutral preview.
Candidates show shape/version uncertainty and unsupported formats; discovery
never imports automatically. See [settings discovery](docs/import-settings.md)
for supported locations, source documentation and parser limitations.

Blank and starter profiles start without account/model bindings or plugin
configuration, even when the runtime has configured defaults. Choose bindings
explicitly, or explicitly follow/freeze another profile's section in Settings.
Appearance and restrictive permission defaults still apply; profile creation
does not grant permissions.

Next choose **Choose model → Provider login** to add **Claude subscription**,
**ChatGPT**, an **API key**, or **Other providers**. The same model browser is
available in Settings in Full and Minimal. Enter the exact entitled model ID,
open the displayed/copyable URL, and finish browser login or paste its complete
code/callback. API keys and pasted codes use masked inputs. After login, return
to destinations, Refresh, explicitly select the account/model, and Save the
profile. Status distinguishes **subscription** from **API billing**; **Logout**
removes the credential without silently selecting a different billing route.

**Credential-file security:** interactive credentials are stored in
`<runtime-home>/auth/auth.json`, an owner-owned `0600` JSON file in `0700`
directories with atomic rename. This is file-permission protection only:
not encryption, not a keychain, and not protection against the same OS user,
administrators or readable backups. Profiles reference random IDs; exported
profiles, journals and logs do not contain token sets or keys. Existing CLI
`--provider-key-env` bindings remain memory-only. See
[provider coverage](docs/provider-coverage.md#interactive-credentials).

Subscription endpoints, registrations and required vendor headers are
**UNVERIFIED-OFFLINE**. No builder contacted vendors or used real credentials.
Jarod should verify current third-party-use permission, client IDs/scopes,
redirect/token/inference endpoints and identity headers, then optionally check
login, natural refresh, a tiny explicitly approved request and logout using an
existing authorized account. The exact endpoint table and
[live-check list](docs/provider-coverage.md#unverified-offline-endpoints-and-live-checklist)
separate offline fixture evidence from live interoperability.

Review approval mode (Always ask by default) and light/dark theme, then the
starter's requested grants and risk. Grants require **Confirm starter grants**;
skipping creates none. Theme/model edits are saved when you finish. Approval
mode and explicitly confirmed grants apply immediately. Detailed profile editing
remains available in Settings.

Every step offers **Skip this step** and **Jump right in**. Skipping account/model
setup does not authorize a request or invent a credential. The runtime remembers
the last selected valid profile separately for each workspace. If it was deleted,
setup visibly offers profile selection with an unbound fallback instead of
borrowing another profile's credentials. A corrupt/unreadable last profile is an
error to repair, not an intentional deletion.
Duplicate profile names include their durable IDs in recovery choices. If a model
update is unconfirmed, **Review model selection** remains available on later
steps; open **Choose model** and **Read back draft** before finishing.

On startup, the private runtime checks at most the 64 newest journal
submissions for each existing profile and surfaces entries without a saved
terminal view as interrupted/unknown in the private transcript. The transcript
holds at most 32 entries, so older work may not appear. This status-only view
does not expose operation details or approvals, resume work, or establish that
retrying is safe or external effects were rolled back.

To use the installed commands from the private archive, create an isolated
prefix and install the local archive without registry access or lifecycle
scripts. Run this from the repository root after the build above:

```sh
mkdir -m 700 "$demo_root/private-prefix"
npm install --offline --ignore-scripts \
  --prefix "$demo_root/private-prefix" \
  "$PWD/.cache/package/sypi-0.5.0.tgz"
```

The installed `sypi` command starts the client and runtime together. For a
separate runtime, start `sypi-runtime` in one terminal and attach `sypi` from
another. Use the same state and workspace arguments as the checkout commands
below, or these installed equivalents:

```sh
"$demo_root/private-prefix/node_modules/.bin/sypi" \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace"
```

```sh
"$demo_root/private-prefix/node_modules/.bin/sypi-runtime" \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace"
```

```sh
"$demo_root/private-prefix/node_modules/.bin/sypi" \
  --socket-path "$demo_root/state/runtime.sock" \
  --user-credential "$demo_root/state/runtime-user.token"
```

The packaged commands require Node.js 22.23.2 in the Node 22 line. Installed
command verification currently covers macOS arm64 only, not every POSIX or
Windows platform. The development fixture provider is checkout-only and is not
included in the archive; without an explicitly configured provider, the
composer is unavailable.

Choose either launch mode. For a single-process native TUI launch:

```sh
node dist/apps/tui/src/bin.js \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace" \
  --allow-files allowed \
  --fixture-provider
```

Or run the headless runtime in one terminal, then attach the compiled TUI from
another. In the second terminal, set `demo_root` to the printed physical path
before running the attach command:

```sh
node dist/packages/runtime/src/main.js \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace" \
  --allow-files allowed \
  --fixture-provider
```

```sh
node dist/apps/tui/src/bin.js \
  --socket-path "$demo_root/state/runtime.sock" \
  --user-credential "$demo_root/state/runtime-user.token"
```

The runtime acquires an owner-only lifetime lease before creating endpoint tokens
or binding its socket. Restart can reclaim a crashed owner's remaining socket and
tokens only when the lease's recorded PID is provably absent (`ESRCH`), and every
remaining endpoint is same-user, mode `0600`, nonsymlink and of the expected type.
A refused connection or stale heartbeat never proves death. Live/reused PIDs,
unknown or missing ownership records, and unsafe endpoints require inspection;
PID reuse is conservatively refused. Each lease has a fresh random owner token.
Reclamation rotates transport credentials; it does not replay work or effects.

For a configured provider, omit `--fixture-provider`, set the named API-key
environment variable before launch, and pass one complete provider group. The
key itself is never a command-line value:

```sh
node dist/packages/runtime/src/main.js \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace" \
  --provider-kind responses \
  --provider-account personal \
  --provider-model gpt-4.1 \
  --provider-credential-reference openai-personal \
  --provider-model-reference gpt-4.1 \
  --provider-label 'OpenAI personal' \
  --provider-key-env SYPI_OPENAI_API_KEY
```

Repeat the complete group to add bindings to the existing profile selector.
Only the first group initializes a newly created default profile; saved profile
references are not rewritten. Every non-local provider requires its explicitly
selected, non-empty key environment variable. Anonymous local Chat Completions
uses this `--provider-options` value and omits `--provider-key-env`:

```json
{
  "chat-completions": {
    "service": "local",
    "local": { "endpoint": "http://127.0.0.1:11434/v1/chat/completions", "capabilities": "none" }
  }
}
```

The private client peer offers an explicit `listReportedModels(credentialReference,
modelReference)` request for an already configured direct OpenAI Responses, native
Messages, or native GenerateContent binding. It reads the fixed provider models
endpoint using that account's configured key in a header, never a query parameter.
See the [Messages models API](https://platform.claude.com/docs/en/api/models/list)
and [GenerateContent models API](https://ai.google.dev/api/models).
Startup, profile switching, and draft changes never request a catalogue. Other
provider families, service aliases, and unconfigured pairs return unavailable without traffic.
Reported identifiers are metadata only: Responses compatibility, reasoning and
tool support, account access, and selection authority remain unknown. This does
not add arbitrary model selection or change saved profiles. Empty reported lists
are distinct from unavailable results. Catalogues exceeding 1 MiB, 2,048 models,
or the supported 128-character ASCII identifier format are unavailable, not
truncated. Native catalogues retain provider order and native resource identifiers;
all pages share these limits, a four-page maximum, and one ten-second deadline.
Any page failure makes the whole result unavailable. Runtime close/drain aborts reads.
A pending metadata read serializes requests on its private connection; clients
that need responsive controls should use a separate authenticated user connection.
Disconnect alone does not cancel a request, and abort is not proof that a custom
transport has stopped its underlying work.

Local `responseMode` may be `json` or `sse`; omission preserves JSON mode.

Other advanced settings use a provider-namespaced JSON object capped at 16,384
bytes and validated by the selected provider's existing option rules. Supported
kinds are `responses`, `xai-responses`, `meta-responses`, `azure-responses`, `messages`,
`generate-content`, `chat-completions`, and `bedrock-converse`. Chat Completions must explicitly
set its `service`, for example `{"chat-completions":{"service":"mistral"}}`;
Messages and Generate Content require `{"messages":{"maxOutputTokens":8192}}` and
`{"generate-content":{"maxOutputTokens":8192}}`, respectively. Unsupported
options are rejected rather than ignored.

Native Bedrock ConverseStream uses an explicitly selected commercial AWS region,
model ID and the existing named key environment variable. AWS documents bearer
API-key authorization for Bedrock; SyPi does not use SigV4 or ambient AWS
credential chains. `--provider-account` is SyPi's existing account-binding
identifier, not an AWS account selector or identity setup:

```sh
node dist/packages/runtime/src/main.js \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace" \
  --provider-kind bedrock-converse \
  --provider-account aws-personal \
  --provider-model amazon.nova-lite-v1:0 \
  --provider-credential-reference bedrock-personal-key \
  --provider-model-reference nova-lite \
  --provider-label 'Bedrock personal' \
  --provider-key-env AWS_BEARER_TOKEN_BEDROCK \
  --provider-options '{"bedrock-converse":{"region":"us-east-1","maxOutputTokens":8192}}'
```

The provider sends native ConverseStream requests to the selected regional
Bedrock Runtime endpoint, preserves native tool and message history, and does
not generate or refresh keys, persist credentials, or consult ambient AWS
credential chains. Model availability,
content support, permissions and billing are determined by AWS; this
configuration does not verify entitlement or imply live verification. See
[Bedrock API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)
and [ConverseStream](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ConverseStream.html).

Azure OpenAI Responses uses an explicitly selected resource host and API key:

```sh
node dist/packages/runtime/src/main.js \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace" \
  --provider-kind azure-responses \
  --provider-account azure-production \
  --provider-model deployment-name \
  --provider-credential-reference azure-production-key \
  --provider-model-reference deployment-name \
  --provider-label 'Azure production' \
  --provider-key-env SYPI_AZURE_OPENAI_API_KEY \
  --provider-options '{"azure-responses":{"resourceHost":"my-resource.openai.azure.com"}}'
```

`resourceHost` must be only the canonical lowercase
`<resource>.openai.azure.com` hostname; SyPi fixes HTTPS and
`/openai/v1/responses`, and sends the selected deployment in `model`. Azure
requests use only the `api-key` header. The request shape follows the
[Microsoft REST reference](https://learn.microsoft.com/en-us/rest/api/microsoft-foundry/azureopenai/responses)
and [Responses guide](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses);
synthetic offline tests cover the route, but no live Azure request has been
made. SyPi does not acquire Entra tokens, verify a live resource, model
entitlement, tenant configuration, or account access.

The [Meta Responses API](https://dev.meta.ai/docs/protocols/responses) uses an
explicitly selected Meta API key. Its optional settings
are configured through the `meta-responses` namespace:

```json
{
  "meta-responses": {
    "reasoning": { "effort": "high" },
    "maxOutputTokens": 8192,
    "promptCacheRetention": "in_memory"
  }
}
```

`reasoning.effort` accepts `minimal`, `low`, `medium`, `high`, or `xhigh`;
`none` is unsupported. `maxOutputTokens`, when set, must be at least 16. Input
and output share the model context window, so the selected model can still
reject an over-limit request; SyPi does not guess or silently clamp its limits.
`promptCacheRetention` is an optional `in_memory` or `24h` hint, not a
retention or billing guarantee. Without it, SyPi sends no cache hint. Requests
use `store:false` and request encrypted reasoning for client-owned stateless
replay. This path provides the existing workspace file tools only, not Meta's
built-in tools or media input.

The headless runtime defaults to `--last-user-detach continue`, so admitted work
continues under the same runtime owner when the last authenticated user client
disconnects. To stop active work after a reconnect grace period, pass
`--last-user-detach stop --last-user-detach-grace-ms 5000`; the grace defaults
to 5,000 ms, accepts 0–60,000 ms, and is only relevant with `stop`. These
settings apply to that runtime invocation and are not saved. Only authenticated
user clients count; model, plugin, and unauthenticated sockets do not. A
reconnect during the grace period cancels the pending stop. Callers of
`startPrivateRuntimeApplication` can set the same policy with
`lastUserDetach` and `lastUserDetachGraceMs`.

In Full and Minimal, **Quit** or Ctrl+C asks what to do when work is active or
queued: **Keep running in background**, **Stop and quit**, or **Cancel**.
Stop uses the same full-stop behavior as Escape (including pausing the queue)
and waits for runtime confirmation before closing. With no work, quitting is immediate.
**Remember my choice** saves the decision in user settings for this private state
directory. **Quit settings** changes it later, including restoring **Ask each time**.
A second Ctrl+C never bypasses an open dialog; use Tab/Shift+Tab and Enter/Space
or click a choice. Escape selects **Stop and quit** while no decision is pending.

The CLI starts a separate headless runtime and reattaches when reopened with the
same state directory. Keeping work running detaches only the UI; it does not
restart or resume interrupted work. Explicit quit decisions update the runtime's
existing last-user-detach policy rather than introducing a second stop policy.
Launch flags do **not** reconfigure an already-running runtime: its provider,
permissions, and detach policy remain those of its original invocation. Launching
for a different workspace than the running runtime serves is refused with that
workspace named, as is a running runtime that does not report its workspace; a
runtime that fails to start reports its reason instead of only an exit status.
UI presentation flags still apply to the new UI. To change runtime launch flags,
stop its work, close all attached UIs, and wait for the idle runtime to exit before
launching again with the new flags.
After the last authenticated client disconnects, a headless runtime with no active
dispatches or runnable queued work exits after 30 seconds by default. The headless
runtime CLI supports `--idle-timeout-ms <0..2147483647>` (milliseconds), also
available as `idleTimeoutMs` in `PrivateRuntimeApplicationOptions`. Reattaching
resets this idle timeout. `--tool-heartbeat-ms <ms>` (also `toolHeartbeatMs`) sets how
often a running tool reports its elapsed time; `0` turns it off. Paused queue entries remain durable but do not keep an explicitly
stopped runtime alive. Work retained by **Keep running** prevents idle shutdown
until it finishes; an unused runtime is also reclaimed if its terminal disappears.
SIGINT, SIGTERM and SIGHUP received while the UI is usable request the same dialog.
An already-destroyed terminal or SIGKILL cannot display a confirmation.
Uncaught exceptions, unhandled rejections, SIGQUIT, SIGABRT and SIGPIPE bypass
confirmation and restore the terminal before the process's fatal action.

`--allow-files <relative-dir>` grants workspace-relative reads and edits;
`--allow-file-writes <relative-dir>` grants writes separately. Omit either flag
to leave that grant absent. Passing both for the same directory keeps them as
separate grants; attach mode cannot add runtime grants. Managed reads, edits,
creation and replacement also require consent unless a matching remembered
grant you chose covers the operation. Creation refuses an existing target.
Replacement retains explicit overwrite and unchanged-content/revision guards;
a stale replacement is refused. Remembered consent never bypasses those guards.
The model-facing `read` accepts a byte `range` with a non-negative safe-integer
`offset` and a `length` of 1–65,536 bytes, including windows of larger files.
Native tool declarations require `range: null` for a whole-file read; legacy
omission remains accepted. Whole reads retain the 64 KiB limit and full-file
edit revision. Range results report `read-range`, offset, requested and actual
byte counts, EOF, and UTF-8 text or a binary diagnostic; they never provide an
edit revision. Duplicate calls reconcile recorded outcomes without rereading.

These are managed-file checks, not an OS boundary against other software
running as the same account.

An authenticated user connected to the private runtime may revoke one of that
runtime's bootstrap file grants with the private RPC request
`client.file.grant.revoke` and exact parameters `{ "grantId": "<grant-id>" }`.
The CLI grant IDs are `user-selected-workspace-files` for `--allow-files` and
`user-selected-file-writes` for `--allow-file-writes`. Model and plugin
connections cannot revoke grants. Revocation affects only that grant in that
runtime process, immediately denies new and uncommitted in-flight file effects,
and settles its pending file approvals. Completed effects are not undone or
replayed, and revocation does not persist across a runtime restart. It is a
private operator RPC, not a CLI command or a public SDK promise, and does not
protect against other software running as the same account.

In the native client, open **Settings** (palette: `Profiles`), then **Preview composed instructions**.
The read-only view shows the current
draft/configuration snapshot and returned source/revision metadata, not an
admitted task, whole prompt, or guaranteed next request. Preview does not save
the draft, submit work, or contact a provider. Use **Back to instructions** to
return; focus the preview viewport and use Up/Down or the mouse wheel to scroll.
Unavailable, refused, or disconnected reads reveal no preview values. Older
peers without preview support show an unavailable state. The server checks each
read; displayed text does not grant continuing access.

The headless runtime can include explicitly selected Skill instructions with
repeated `--skill <id>` flags. The explicit list replaces saved selections;
`--no-skills` explicitly selects none. With neither flag, selections inherit
from the profile, project, then global settings, defaulting to empty. Availability
is per Skill ID and defaults to enabled; an explicit project `false` overrides
global availability. Disabled Skills are not discovered or injected, and a CLI
request for a disabled Skill is refused rather than silently ignored.

The runtime stores global and project preferences in the owner-only
`skills/settings.json` beneath the private `--state-directory`. To share those
preferences between already-running runtimes for different workspaces, pass the
same owner-only `--skills-settings-root-directory <dir>` at startup. The shared
root must be outside each workspace; each runtime validates it against its own
actual workspace. This shares preferences only: every runtime remains bound to
its bootstrap workspace and state directory, with no in-app project switching.
Project overrides use the canonical real workspace path; profile selections
remain in that runtime's own profile files. No workspace or filesystem root can
be selected through the Skills settings RPCs.

Authenticated-user RPC controls are `client.skills.settings.get` with
`{ "profileId": "...", "discoverSkillIds": ["..."] }` (the discovery list is
optional), `client.skills.settings.set` with a chosen scope, for example
`{ "scope": "global", "expectedRevision": 0, "selectedSkillIds": [],
"enabled": { "reader": false } }`,
and `client.skills.settings.clear` with `{ "scope": "project",
"expectedRevision": 1, "selectedSkillIds": true, "enabledSkillIds": ["reader"] }`.
Omitting an update field leaves it unchanged; clear removes that override and
resumes inheritance. Reads return effective values and their source, plus
metadata only for enabled IDs beneath existing file-read grants. Updates use
revision checks and complete atomic replacement before acknowledgment; this is
not a power-loss durability guarantee. Profile selection is edited
with `client.profile.skills.set`/`clear` and saved through the normal profile
flow; `client.profile.skills.follow`/`freeze`/`detach` use existing profile
inheritance behavior.

Each ID names a `SKILL.md` directory beneath an existing `--allow-files` read
grant. The runtime captures the bounded document at request admission, validates
its metadata, and reuses that body for later provider rounds. A duplicate ID
across read-grant roots, malformed metadata, or an unsafe/unavailable file
refuses the request. Skill text and `allowed-tools` metadata never grant file or
command access. Explicit revocation of the selected read grant refuses further
use of its captured Skill instructions; previously completed effects remain
unchanged. Ordinary settings changes affect future admissions, not admitted
instructions or their authority callback.

### Configure direct command execution

Commands are absent and denied by default; file grants do not grant command
authority. The model receives the command tool only when its admitted profile
has a configured command policy or a current persistent command grant for this
workspace (or all workspaces). Revoking the last persistent command grant removes
the tool on the next admission unless configured authority remains. Exposure does
not authorize unmatched commands: they still require the four-choice consent.
To configure legacy authority, explicitly allow an absolute executable path.
Each `--allow-command <absolute-executable>` grant permits that exact
executable with arguments supplied by the model, from within the selected
workspace directory. You can repeat the flag for separately selected executables. The
runtime does not invoke a shell and passes an empty environment; it does not
provide `PATH`, inherited credentials, environment overrides, an OS sandbox,
or filesystem rollback. Commands can still modify external state, so treat each
grant as authority to run that executable with arbitrary arguments.

The default mode is `always-ask`. The native **Commands** view lets the trusted
user select a mode for future submissions:

- `always-ask` — per-command human approval, except for matching remembered
  grants you explicitly chose.
- `auto-approve` — a separately selected, tool-less reviewer checks the exact
  action and bounded task context. A missing/unavailable backend, malformed or
  uncertain result, reviewer failure/timeout, or hard human gate falls back to
  approval of that exact command. Caller Stop/cancellation cancels the command
  and cannot resume execution through human fallback.
  A remembered grant does not bypass this independent review.
- `approve-all (danger)` — skips only per-command human/model review; it does
  not override command grants, revocation, resource bounds, per-grant human
  gates, or hard denials (including known privilege-elevation executables).

Hard denials, manual-only approval requirements and unavailable enforcement win
over every mode and remembered grant. See [permission records](docs/permissions.md)
for the four consent choices, command granularity and persistent grant revocation.

The selected reviewer provider, credential reference, model, and maximum risk
are configured independently of the coding model. For command-mode and
reviewer selection at startup, both the combined TUI and headless runtime
accept:

```text
--command-approval always-ask|auto-approve|approve-all
--command-reviewer-provider anthropic-messages|google-generate-content|openai-responses
--command-reviewer-model <model-id>
--command-reviewer-credential <credential-reference>
--command-reviewer-maximum-risk low|moderate|high|critical
```

Reviewer options require all three provider, model, and credential-reference
values. The CLI selects a reviewer but does not configure a credential resolver
or live reviewer backend; without a separately configured trusted backend,
Auto-approve safely falls back to human approval. Programmatic runtime startup
can supply `commandPolicy.reviewBackends` and `commandPolicy.limits`; the latter
defaults to a 30-second command deadline, 32 KiB per output stream, and bounded
POSIX process-group cleanup. These limits are not a sandbox. Stop/cancellation
may leave partial external effects, and incomplete/unknown outcomes are not
reported as successful tool results or replayed. Windows and detached-descendant
cleanup are not qualified; only the owned POSIX process group can be reported.
The user can revoke a command grant from the native Commands view; revocation
applies immediately to pending and active command effects.

The Commands view also shows the latest command result: separate stdout and
stderr previews (up to 256 bytes each), exit/signal status, truncation, and the
owned process-group cleanup result. Recognized credential patterns and control
characters are sanitized before command output is journaled, sent back to the
model, or shown in the TUI; this is a bounded heuristic, not universal secret
detection. The model-facing command result is capped at 8 KiB per stream;
the separate sanitized command-output projection has a 384 KiB ceiling. Partial
or unknown outcomes are labeled for reconciliation and are never presented as
successful results or replayed.

Completed command originals are available through the existing user-only
original get/range requests while the matching command grant remains current.
Retrieval validates the stored command and journal receipt and never reruns the
command or its reviewer. Producer executable/working-directory removal does not
invalidate stored output; revoked, mismatched, or incomplete originals are unavailable.

### Original output retention

Inactive original output bytes expire after **7 days** by default. Open **Original
outputs** in the session toolbar to retrieve an original by request/tool-call ID,
pin or unpin the displayed original, or change **Original retention days**
(1–36500). Pins persist across restarts. Queued, running and suspended work protects
its conversation's originals, including predecessor results. Startup acquires
exclusive runtime ownership before reconstructing those durable roots and collecting,
and collection is serialized with new admissions. Transcripts, conversation history,
usage records and replay receipts are never deleted by this policy.

Collection examines at most 32 directory entries at startup and once per minute.
Age starts at capture (existing originals use their file modification time).
Increasing retention does not restore expired bytes; unpinning makes an old
original eligible at the next maintenance boundary. Reads return the distinct
`expired` state, not an empty result or a producer retry. Current grants still apply
to both available and expired original retrieval. Model search-result retrieval
also reports `expired` without rerunning the search.
Collection also expires aged, unpinned original files whose submission or effect
has no durable journal reference. Pins acquired while a candidate is being read
are rechecked before deletion. An interrupted unlink retains its expiration
tombstone and retries on a later collection pass; it never reruns the producer.

Private authenticated-user APIs: `getOriginalRetentionSettings()` and
`setOriginalRetentionSettings(expectedRevision, retentionDays)` use revision-checked
settings in `original-retention.json`. `pinSessionOriginal(submissionId, effectId,
pinned)` and `getSessionOriginalLifetime(submissionId, effectId)` control/read the
original's lifetime. Their RPC methods are `client.originals.settings.get`/`.set`,
`client.session.original.pin` and `client.session.original.lifetime.get`.
Lifetime sidecars retain timestamps, pin/expired flags and operation provenance,
not original result bytes. The SQLite journal schema is unchanged.

### Choose the terminal presentation

Launch mode and presentation are separate choices: the combined command starts
the runtime and TUI together, while attach mode connects a TUI to a separately
running runtime. Add `--ui full` or `--ui minimal` to the TUI command in either
mode. Full is the default, so omitting `--ui` is equivalent to `--ui full`.
Selection applies only to that invocation; SyPi does not save a presentation
preference.

Full and Minimal are native views in the same SyTUI-based installation. They use
the same runtime behavior, profile and session state, and permission checks;
choosing a presentation does not select a separate runtime or grant different
permissions.

Full and Minimal load only their selected presentation modules; both use React.
The selected composer and transcript are prepared before the first frame; the
packed consumer checks that neither mode loads the other mode's implementations.
The headless runtime, client package, and plugin hosts remain React-free.
Optional recorded-library and **Current admission metadata** routes load on
navigation; closing or changing context discards pending loads and preview results
without changing the message draft. **Preview** reads stored metadata only and
never resumes or replays work.

Approvals, consent, the profile editor, model and MCP preferences, provider login,
onboarding and the other workspace destinations are React views in the application's
one React root; typed factories own controllers and asynchronous fencing, and each view
renders once per host frame so measured scroll and the resolved tree are current. Host
task-control slots retain native provenance. The usage and context-compaction dialogs
retain native Dialog surfaces. Compact instructions
keep editing and follow/freeze/detach controls visible; starter creation remains
available from the full settings section.

Performance measurements are workload-, artifact- and host-specific, not a
speed or cost guarantee. See [`bench/README.md`](bench/README.md) for the
measurement protocol. Historical startup figures do not qualify this snapshot;
current Alpha resource and responsiveness qualification remains separate.

Saved sidebar rail widths are rounded and clamped to 16–40 columns on read;
non-numeric or non-finite widths use the 20-column default. New edits and imports
still reject invalid widths. Other invalid saved layouts remain blocked for message
selection, but the guarded sidebar reset can remove the private override without
changing other profile settings.

Presentation polish is still in progress, and physical-terminal qualification
is not complete. Approval layout and composer keyboard focus remain areas of
work, so these selectable presentations should not be treated as finished UI.

### Core file tools

Core provides `read`, `read_skill_resource`, `search` (one byte range),
`workspace_search` (literal text across files), `edit`, and `write`.
`workspace_search` uses the same read grants, consent and live revocation checks
as single-file reads. Symlinks and unsupported files are reported as denied.
Binary NUL and invalid UTF-8 diagnostics replace matches for the scanned file.
Results contain byte offsets, scanned byte/file counts, exclusions and truncation.
Scanning streams bounded chunks; a byte-boundary cutoff can leave a partial UTF-8
character unvalidated. Bytes outside the scanned region are not classified.
Search owns a ten-second cooperative deadline, propagates cancellation through
traversal and chunk scanning, and closes active handles before settling.
Filesystem calls already submitted to the OS must settle before cleanup finishes.
Root and directory device/inode identities are rechecked at traversal and open
boundaries; replaced directories and backslash-containing entry names are refused.
These checks are not an OS sandbox against arbitrary same-account filesystem writers.
Captured workspace results and individual scanned-file originals can be retrieved
without reopening source files; current read authority is still required.

Callers supply `query`, `excludes`, `maxFiles` (1–1,000),
`maxBytes` (1–8,388,608), and `maxResults` (1–1,000).
The file limit also bounds visited directory entries, including excluded entries.
Exclusions are relative literal file/directory paths; bare names match at any depth.
Defaults exclude `.git`, `.hg`, `.svn`, and `node_modules`.
Trusted runtime callers configure additional exclusions through
`ManagedFileUserPolicy.searchExcludes.profile` and `.workspace`; these are frozen
at admission, additive to tool-call exclusions, and disclosed in every result.
This configuration is not yet exposed through the profile editor or CLI.

### Private provider integration

Provider selections and settings are still captured by the trusted runtime. The
runtime imports an adapter only when that selected coding or reviewer work runs;
all adapters remain in the installed artifact, and an unconfigured runtime can
open its profile and session controls without initializing provider transports.

The provider examples and attach steps in [Run an isolated private demo](#run-an-isolated-private-demo)
use provider flags accepted by the headless `sypi-runtime`, not the combined
`sypi` TUI launcher. In attach mode, configure the runtime and connect the TUI
with `--socket-path` and `--user-credential` as shown there. Provider selection
does not grant file or command access or verify account/model entitlement; live
calls require separately authorized account access and may incur charges. The
project does not require buying subscriptions for every provider. Configured
provider groups cannot be combined with `--fixture-provider`.

A trusted in-process caller can supply the private `PrivateRuntimeProvider`
option in `packages/runtime/src/service/application.ts`; its selected account,
key, and model are captured for that runtime. It also accepts `toolDescriptions`
for `read_skill_resource`, `read`, `edit`, `write`, `search`, `workspace_search`, and `command`
(non-empty text, at most 4,096 characters each). Credential-bearing text is
refused. These overrides change descriptions only, not tool availability,
schemas, or permissions, and are not exposed through the CLI or profile editor.

The private
`chat-completions` family keeps OpenAI as the default and may explicitly select
DeepSeek without changing the protocol family or client wire fields:

```ts
{
  kind: "chat-completions",
  service: "deepseek",
  thinking: { enabled: true, effort: "high" },
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

DeepSeek requests use only the fixed official
`https://api.deepseek.com/chat/completions` origin. If `service` is omitted,
the existing OpenAI origin and request behavior remain in effect. DeepSeek
thinking defaults to enabled with `high` effort; a trusted caller may disable
thinking or select `low`, `high`, or `max`. Disabled mode sends `none` effort.
When thinking is enabled, bounded raw `reasoning_content` stays separate from
visible answer text and is retained with its DeepSeek/account-bound assistant
history; it is replayed in later tools-bearing requests. A thinking response
missing that content is incomplete and cannot authorize a tool call. DeepSeek's
beta server-side `strict` mode is not requested; SyPi still locally validates
tool arguments and permissions before effects. Required or named tool choices
are not sent, and DeepSeek does not support them in thinking mode.

Moonshot's global Kimi API uses the fixed
`https://api.moonshot.ai/v1/chat/completions` endpoint through the same private
Chat Completions provider. This is direct API-key access only; it does not
establish support for Kimi Code plans, China-region services, or other account
paths. Select one of the documented models explicitly:

```ts
{
  kind: "chat-completions",
  service: "moonshot",
  moonshot: {
    reasoningEffort: "high", // kimi-k3 only
    maxCompletionTokens: 32_768,
    responseMode: "sse",
    cacheWriteTtl: "1h",
  },
  selection: { accountId, apiKey, model: "kimi-k3" },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

`kimi-k3` requires an explicit `reasoningEffort` of `low`, `high`, or `max`.
`kimi-k2.6` instead requires `thinking: { type: "enabled" | "disabled",
keep: null | "all" }`; disabled thinking requires `keep: null`. `kimi-k2.7-code`
and `kimi-k2.7-code-highspeed` require `thinking: { type: "enabled", keep:
"all" }`. Controls for unknown models or mismatched model families are refused
before sending. The selected output budget is capped at 1,048,576 tokens for
K3 and 256,000 for K2; the prompt plus output must still fit the selected
model's context window. For K2 thinking tasks, the provider recommends at least
16,000 tokens; smaller selected budgets can truncate reasoning or content.
`max_completion_tokens` is used instead of deprecated `max_tokens`.

Choose `responseMode` as `"json"` or `"sse"`. SSE requests ask for final-chunk
usage. Cache writes use the provider's `implicit` mode, which cannot be
disabled through this API; the selected `cacheWriteTtl` is `"5m"` or `"1h"`.
The provider may bill cache writes; the setting is not a billing estimate or
guarantee. The API does not echo the applied cache TTL. Native
`reasoning_content`, tool-call IDs, and paired tool results remain in history
for the same account, model, and settings; incompatible opaque history is
refused rather than retagged or silently dropped. Tools continue through
SyPi's local argument, permission, revocation, and receipt checks. This path
supports selected text and function tools only; it does not claim vision or
structured-output support.

See the current [Kimi Chat Completions API](https://platform.kimi.ai/docs/api/chat),
[model parameter reference](https://platform.kimi.ai/docs/api/models-overview),
[thinking guide](https://platform.kimi.ai/docs/guide/use-thinking-models), and
[tool-calling guide](https://platform.kimi.ai/docs/guide/use-kimi-api-to-complete-tool-calls).
Synthetic fetcher tests qualify the local request and tool loop only, not live
account entitlement, model availability, or vendor interoperability.

Cerebras uses only the fixed official
`https://api.cerebras.ai/v1/chat/completions` origin and may be selected without
changing the Chat Completions protocol family or client wire fields:

```ts
{
  kind: "chat-completions",
  service: "cerebras",
  cerebras: { reasoningEffort: "low", clearThinking: true },
  selection: { accountId, apiKey, model: "qwen-3.8-27b" },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

The private service sends parsed separate reasoning for documented model IDs;
raw and hidden reasoning formats are not selected. Requested reasoning effort
is sent only for documented compatible IDs: Qwen 3.8 accepts `none`, `low`,
`medium`, and `high`; Gemma 4 accepts those values, with active values currently
equivalent; GPT OSS accepts `low`, `medium`, and `high` but cannot disable
reasoning; Kimi K2.7 Code ignores effort, so explicit effort is refused rather
than reported as applied. Omitted effort leaves each model's documented server
default unchanged. `clearThinking` is available only for Qwen 3.8; it affects
how the provider uses earlier reasoning and does not delete canonical history.
An explicitly requested setting for an undocumented model alias is refused.
Kimi is documented as customer-trial-only; this integration does not qualify
account entitlement or live model availability. Qwen 3.8's strict tool schemas
omit provider-unsupported `pattern`, `minLength`, and `maxLength`; local
argument validation and permissions remain authoritative. See Cerebras' [Chat
Completions API](https://inference-docs.cerebras.ai/api-reference/chat-completions),
[reasoning guide](https://inference-docs.cerebras.ai/capabilities/reasoning),
the [tool-calling guide](https://inference-docs.cerebras.ai/capabilities/tool-use),
and [streaming guide](https://inference-docs.cerebras.ai/capabilities/streaming)
for current model-specific behavior.

Cerebras assistant `reasoning` remains separate from visible text, bounded, and
retained with Cerebras/account-bound history across tool and later-turn
requests. Cerebras usage is reported only when present; the adapter does not
send undocumented `stream_options` to request it. OpenAI's existing stream
usage behavior and DeepSeek request semantics remain unchanged.

Groq uses only the fixed official
`https://api.groq.com/openai/v1/chat/completions` origin and may be selected
without changing the Chat Completions protocol family or client wire fields:

```ts
{
  kind: "chat-completions",
  service: "groq",
  groq: { reasoningEffort: "low", reasoningFormat: "parsed" },
  selection: { accountId, apiKey, model: "qwen/qwen3.8-27b" },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

The private Groq service accepts only the documented reasoning models
`qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, and `openai/gpt-oss-120b`; this is a
request-contract boundary, not an availability, entitlement, or account claim.
Qwen accepts `none`, `default`, `low`, `medium`, or `high` effort and optional
`parsed` or `hidden` reasoning format; SyPi explicitly defaults Qwen to `parsed`
so tool-bearing requests do not depend on Groq's format default. `raw` is not
exposed because SyPi sends local function tools. GPT-OSS accepts `low`,
`medium`, or `high` effort and an optional `includeReasoning` boolean; it never
receives `reasoning_format`. Omitted effort and GPT-OSS output preference stay
omitted to preserve Groq's documented defaults. Model-incompatible and unknown
settings or models are rejected before a request is sent.

Groq's bounded `reasoning` stream is kept separate from visible answer text and
retained only in Groq/account-bound opaque assistant history for later Groq
tool and turn requests. The adapter omits `stream_options`; usage remains
unknown when Groq does not report it. Groq's optional tool `strict` flag is not
requested for this streamed local-tool path; SyPi retains the complete local
tool schemas and authoritative argument, permission, and effect checks.
See Groq's [Chat Completions API](https://console.groq.com/docs/api-reference),
[reasoning guide](https://console.groq.com/docs/reasoning), and
[tool-use guide](https://console.groq.com/docs/tool-use) for the current
provider contract.

Fireworks uses only the fixed official
`https://api.fireworks.ai/inference/v1/chat/completions` origin and may be
selected without changing the Chat Completions protocol family or client wire
fields:

```ts
{
  kind: "chat-completions",
  service: "fireworks",
  fireworks: { reasoningEffort: 2048, reasoningHistory: "preserved" },
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

Fireworks settings are sent only when explicitly selected, without mapping,
promotion, or a SyPi model-default table. `reasoningEffort` accepts the
documented names, booleans, or positive safe integers; each model may apply,
reject, or interpret them differently, so a request is not proof of actual
effort. `reasoningHistory` accepts `disabled`, `interleaved`, `preserved`, or
explicit `null`; omission stays omitted and `null` leaves the backend to choose
its model/template default. The documented `thinking` parameter is an
alternative to `reasoning_effort` and is not exposed here. Returned
`reasoning_content` is separately bounded from visible text and retained in
Fireworks/account-bound canonical history, including tool turns and later
requests. `reasoning_history` controls only backend prompt formatting; it does
not erase SyPi's canonical record. Optional usage is reported only when the
provider returns it. This selection does not qualify model availability,
account entitlement, or every combination of tools and reasoning settings.
See Fireworks' [Chat Completions API](https://docs.fireworks.ai/api-reference/post-chatcompletions),
[function-calling guide](https://docs.fireworks.ai/guides/function-calling), and
[reasoning guide](https://docs.fireworks.ai/guides/reasoning) for the current
provider contract.

DeepInfra uses only the fixed official
`https://api.deepinfra.com/v1/openai/chat/completions` origin and may be
selected through the same private Chat Completions boundary:

```ts
{
  kind: "chat-completions",
  service: "deepinfra",
  selection: { accountId, apiKey, model: "tencent/Hy4-preview" },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

The DeepInfra API page documents this bearer-authenticated endpoint and SSE
responses ending with `[DONE]`; its tool-calling guide documents function tools,
tool results, and streaming/parallel tool calling. SyPi removes the optional
tool `strict` flag and does not request usage with `stream_options`; usage stays
unknown unless the provider returns it. The path exposes no reasoning controls
or native reasoning-history round-trip, and it does not claim remote reasoning
is disabled. Unknown reasoning fields and incompatible saved history are
refused rather than silently dropped. The `tencent/Hy4-preview` example is a
documented text/tool fixture, not a model default, live-availability promise,
or account-entitlement claim. SyPi's compatibility qualification uses synthetic
streams; it has not observed a live Hy4 tool response. See DeepInfra's [Hy4-preview API
page](https://deepinfra.com/tencent/Hy4-preview/api), [tool-calling
guide](https://docs.deepinfra.com/chat/tool-calling), and
[streaming guide](https://docs.deepinfra.com/chat/streaming).

The private xAI Responses provider uses only the fixed
`https://api.x.ai/v1/responses` origin:

```ts
{
  kind: "xai-responses",
  selection: { service: "xai", accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

It streams text and client-side function calls through the existing Responses
file/tool loop. Every request sets `store: false` and requests
`reasoning.encrypted_content` so same-account native output can be retained in
later local-history turns; this is a request-level setting, not a guarantee
about all provider retention. The path does not select server-side tools,
modalities, reasoning controls, or stored-response-ID continuation. Its
synthetic fixtures do not qualify live accounts, model availability, or every
xAI response variant. See xAI's [function-calling guide](https://docs.x.ai/developers/tools/function-calling)
for the documented function-tool flow.

The private adapters send text history and local function tools only in this
slice; actual model support remains provider-dependent. Unsupported media and
incompatible provider/account opaque history are refused rather than silently
dropped. There is no arbitrary remote gateway/base-URL support; the explicit
loopback route and bounded reported-model queries described above are separate.
There is no live-account qualification or claim that documented model IDs are
enabled for a given account. Synthetic stream tests do not establish live
access, cost, or compatibility for every model. A configured
provider label may identify the service, while the TUI destination preview
truthfully remains Chat Completions plus the explicitly selected model.

Together uses only the fixed official
`https://api.together.ai/v1/chat/completions` endpoint through that same private
boundary:

```ts
{
  kind: "chat-completions",
  service: "together",
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

The request uses the explicitly captured account, key, and model, and redirects
are not followed. This text/tool slice does not send the optional tool `strict`
flag or `stream_options`; usage remains unknown when Together does not return it.
There are no Together reasoning controls or reasoning-history projection here:
unsupported reasoning fields and incompatible saved history are refused, not
silently dropped or normalized. This does not claim remote reasoning is disabled
or qualify account entitlement, live model access, cost, or every model/tool
combination. See Together's [Chat Completions API](https://docs.together.ai/reference/chat-completions)
and [function-calling overview](https://docs.together.ai/docs/inference/function-calling/overview).

NVIDIA hosted inference uses only the fixed
`https://integrate.api.nvidia.com/v1/chat/completions` endpoint through the same
private boundary:

```ts
{
  kind: "chat-completions",
  service: "nvidia",
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

This slice streams text and local function calls using the captured account,
key, and model; redirects are not followed, and optional usage is unknown unless
returned. NVIDIA documents pending `202` responses, but this slice does not
poll them; a non-SSE response remains unknown. It exposes no reasoning controls
or reasoning-history projection.
Reasoning response fields, including null or empty placeholders, are refused:
the hosted contract documents model-specific reasoning behavior, not common
placeholder semantics. This does not claim remote reasoning is disabled or
qualify model availability, account entitlement, cost, or every model/tool
combination. See NVIDIA's hosted [Muse Glimmer](https://docs.api.nvidia.com/nim/reference/meta-muse-glimmer-30b-infer)
and [Llama 2](https://docs.api.nvidia.com/nim/reference/meta-llama2-70b-infer)
Chat Completions references.

Mistral uses only the fixed official
`https://api.mistral.ai/v1/chat/completions` endpoint through the same private
boundary:

```ts
{
  kind: "chat-completions",
  service: "mistral",
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

The service uses the captured account, key, and model, never follows redirects,
and omits unsupported tool `strict` and stream `stream_options` fields. This
slice supports streamed text and function calls with string arguments; local
JSON-object validation and existing file permissions remain authoritative.
Structured message content, object-valued tool arguments, and non-null
reasoning or other unsupported response fields are refused. Null-only optional
stream fields are treated as absent for Mistral only. Usage remains unknown
unless Mistral returns it. This synthetic compatibility path does not qualify
live access, billing, account entitlement, model availability, or remote
reasoning behavior. See Mistral's [Chat Completions API](https://docs.mistral.ai/api/endpoint/chat)
and [streaming chat completion documentation](https://docs.mistral.ai/studio/conversations/chat-completion).

SiliconFlow CN uses only the fixed
`https://api.siliconflow.cn/v1/chat/completions` endpoint through the same
private boundary and must be selected explicitly:

```ts
{
  kind: "chat-completions",
  service: "siliconflow-cn",
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

This path sends `stream: false` and decodes one bounded `application/json`
completion. It preserves the actual response JSON and server tool-call IDs in
the private result; it does not create synthetic SSE events or claim token
streaming. Complete function calls use the existing local tool loop, and the
assistant call plus matching `tool_call_id` result remain paired in native
history. Reasoning controls and reasoning fields are unsupported and refused;
this does not claim remote thinking is disabled. Media, streaming tool
reconstruction, live account/model availability, and billing are not qualified.
There is no `.com` fallback, credential borrowing, or automatic migration. See
SiliconFlow's [Chat Completions API](https://docs.siliconflow.cn/docs/api/chat-completions-post),
[function-calling guide](https://docs.siliconflow.cn/docs/userguide/guides/function-calling),
and [reasoning guide](https://docs.siliconflow.cn/docs/userguide/capabilities/reasoning)
for the provider contract and its documented limitations.

Venice uses only the fixed official
`https://api.venice.ai/api/v1/chat/completions` endpoint through the same private
boundary and requires an explicit system-prompt choice:

```ts
{
  kind: "chat-completions",
  service: "venice",
  venice: { includeSystemPrompt: false },
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

The runtime captures this boolean with the selected model and account-bound
history. It sends one bounded `application/json` completion with
`stream: false`, preserves the returned JSON and vendor-reported metadata in the
private result, and does not treat those fields as proof of applied settings,
billing, or privacy. `default` and model feature suffixes are rejected before
network access; suffixes can override the system-prompt choice or enable web
search/personas. Web search, scraping, citations, and X search are explicitly
disabled. This slice does not select E2EE, personas, reasoning, server-side
tools, fallback models, or alternate routes, and does not claim those features
or remote reasoning are disabled by omission.

The [Chat Completions reference](https://docs.venice.ai/api-reference/endpoint/chat/completions)
documents the JSON endpoint, system-prompt parameter, and function-tool request
field. Venice's [Model Feature Suffix guide](https://docs.venice.ai/api-reference/endpoint/chat/model_feature_suffix)
shows suffixes that can override the prompt choice or enable web search/personas.
Neither establishes the exact native function-call/result history round-trip or
per-model interoperability. Synthetic fixtures exercise SyPi's
existing local permission checks and pairing only; they do not qualify Venice
tool interoperability, live access, account entitlement, model availability,
billing, or privacy. No live or paid request was made.

CoreWeave Serverless uses only
`https://api.inference.wandb.ai/v1/chat/completions` and requires the trusted
caller to select a Forge team and Weights & Biases project explicitly:

```ts
{
  kind: "chat-completions",
  service: "coreweave",
  coreweave: { team: "your-team", project: "your-project" },
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

Both values must be non-empty ASCII header segments of at most 128 characters
(`A-Z`, `a-z`, digits, `.`, `_`, and `-`, beginning with a letter or digit);
slashes, whitespace, and control characters are rejected. SyPi sends the exact
`OpenAI-Project: team/project` header and never infers either value from the
account or uses CoreWeave's optional default entity/project. Requests use
`stream: false`, `application/json`, and manual redirects through the existing
bounded completion-JSON decoder. Unsupported reasoning, remote-tool, media, or
other request controls are rejected rather than silently dropped.

CoreWeave's [Serverless API reference](https://docs.coreweave.com/products/inference/serverless/api-reference)
documents the fixed base URL and bearer authentication; its [Chat Completions
reference](https://docs.coreweave.com/products/inference/serverless/api-reference/chat-completions)
documents the OpenAI-project header and a complete JSON text response. Those
pages do not establish native function-call history or per-model support.
Synthetic strict-format fixtures exercise only SyPi's existing local tool
permissions, result pairing, and project-bound opaque history; they do not
qualify live tool interoperability, model availability, entitlement, privacy,
retention, or billing. No live or paid request was made.

Novita uses only `https://api.novita.ai/openai/v1/chat/completions` through the
private runtime provider boundary:

```ts
{
  kind: "chat-completions",
  service: "novita",
  novita: { maxOutputTokens },
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

The request requires an explicit positive safe-integer `maxOutputTokens`, sent
as Novita's required `max_tokens`, and uses the explicitly selected bearer
credential and model. It sends `stream: false` and decodes one bounded JSON
completion. This integration is text-only: it omits function tools,
`tool_choice`, and `stream_options`, and refuses reasoning controls, reasoning
output, tool-call output, and incompatible saved tool history. Unsupported
output cannot start file or command effects.
Reasoning omission does not claim that remote reasoning is disabled. Redirects
are refused; there is no model discovery, fallback destination, live account
qualification, or paid request. See Novita's [LLM Chat Completion
reference](https://docs.novita.ai/api-reference/model-apis-llm-create-chat-completion)
for the documented endpoint and JSON text response shape.

An explicitly configured anonymous loopback service is available through the
private runtime provider boundary:

```ts
{
  kind: "chat-completions",
  service: "local",
  local: {
    endpoint: "http://127.0.0.1:1234/v1/chat/completions",
    capabilities: "functions", // or "none"
    responseMode: "sse", // optional; defaults to "json"
  },
  selection: { accountId, apiKey: "", model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

The endpoint must be an explicit HTTP URL using a literal `127.0.0.0/8` or
`[::1]` address, port, and path. DNS names (including `localhost`), LAN or
remote addresses, HTTPS, URL credentials, query strings, fragments, redirects,
and proxy/fallback behavior are not supported. The service sends no
authorization or cookie headers and requires an empty API key; other providers
keep their existing credential rules. `functions` reuses SyPi's local
permission-checked tools. `none` sends no tool schemas and refuses unsolicited
function calls before local tool execution. JSON mode sends and decodes one JSON
completion; SSE mode sends an explicit stream request and publishes bounded text
progress before completion. Both modes reject mismatched response content
types; reasoning controls are unsupported. The selected endpoint, model,
capability, and response modes bind local history, so changing them does not
reuse stale provider-specific history. This declares a supported request
contract, not that a particular local engine implements it; no engine
interoperability, live endpoint, or model availability is qualified. See the
standard [Chat Completions reference](https://developers.openai.com/api/reference/resources/chat)
for the chosen protocol shape.

OpenRouter uses only `https://openrouter.ai/api/v1/chat/completions` and must be
selected by the trusted runtime caller with explicit routing and data choices:

```ts
{
  kind: "chat-completions",
  service: "openrouter",
  openrouter: {
    only: ["anthropic", "google-vertex"],
    dataCollection: "deny",
    allowFallbacks: false,
  },
  selection: { accountId, apiKey, model },
  // label, credentialReference, modelReference, and fetcher are also required
}
```

All three choices are required; `only` must be a non-empty list of provider
slugs. They map to OpenRouter's `provider.only`, `provider.data_collection`,
and `provider.allow_fallbacks` fields. These are request-level choices, not a
claim that an account-wide policy permits the route, that an upstream provider
will honor a data policy, or that any vendor guarantees retention behavior.
Account settings may further narrow routing. Each bounded local tool-loop
request is a non-streaming JSON completion to the fixed gateway origin and
uses manual redirects. This slice does not request streaming, server-side tools, media, router
model aliases, `:online` web-search variants, model-list fallback, or
undocumented controls. Function tools remain local and pass through SyPi's
existing permission and result checks.

OpenRouter's documented `reasoning_details` is retained and sent back unchanged
with the assistant/tool continuation for the same model, account, and captured
routing/data settings. Changing any of these bindings refuses stale opaque
history rather than flattening or reusing it. Returned model and routing
metadata, when present, are vendor-reported evidence; SyPi does not claim a
verified underlying provider identity. Synthetic fixtures only: this does not
qualify live access, account entitlement, billing, retention, model availability,
or every provider/model/tool combination. See OpenRouter's [Chat Completions
API](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion),
[provider routing](https://openrouter.ai/docs/guides/routing/provider-selection),
and [reasoning details](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens).
OpenRouter's [`:online` variant](https://openrouter.ai/docs/guides/routing/model-variants/online)
is intentionally not admitted because it can enable server-side web search.

`--fixture-provider` loads the explicitly labelled `Deterministic private
fixture · no network` from this checkout. The first submission follows a
fixed script that reads `allowed/notes.txt` and requests a scripted edit,
regardless of the text you enter; later fixture responses are scripted too.
Restarting the runtime resets that script. It does not call the write tool or
create files, even when a separate write grant is supplied. This is a local
fixture, not a live or free-form model conversation, and it is not included in
the default runtime artifact or packed consumer. Without the flag, the
composer is unavailable because no live provider is configured. Reads and
edits are limited to the workspace-relative `allowed` directory, and each
requested edit still requires your explicit approval in the TUI. The headless
runtime prints its socket and user-token paths, never token contents. On
shutdown it waits for admitted work to settle before releasing socket and
journal ownership; pending approval is not automatically accepted. The private
socket separates user, model, and plugin principals, but is not a boundary
against malicious software running as the same OS account. Native local sockets
currently require POSIX support.

General, Review, and Planning profiles offer optional workspace starter grants.
Only the authenticated user can fetch or explicitly confirm an offer; creating
a profile alone grants nothing. General offers file reads of `**` and file
write/edit of `src/**`; Review offers only file reads of `**`; Planning offers
none. Starters never grant command, network, MCP, or plugin authority.

Command-tool eligibility is frozen with each durable admission. Enabling command
policy after a restart does not expose `command` to previously queued work on
manual Resume; newly admitted work uses the new policy. Older admissions without
an eligibility snapshot remain command-free. Live grant revocation can still
narrow admitted authority.

MCP approval controls retire when the runtime reports resolution (including a
decision from another client) or the owning request terminates. If a decision
response is lost, the UI reloads runtime consent offers before enabling fresh
controls; it never automatically resubmits the decision.

Stopping after the last-user grace period aborts the existing active request
and denies its pending approvals; it does not roll back completed external
effects or replay unknown outcomes. Explicit runtime shutdown remains a
separate operation that waits for admitted work to settle.

`pnpm run check` runs the root typecheck, lint, and format checks; it is not an
application build. TypeScript uses ES2023 libraries; use explicit deferred
promises rather than ES2024 `Promise.withResolvers` in runtime code and tests.
Run a literal TypeScript test selection through the maintained runner:

```sh
node scripts/test.mjs \
  --files packages/runtime/src/profiles/drafts.test.ts \
  --process-scope group \
  --deadline-ms 120000
```

`--case` optionally selects one exact, fully qualified test name. Ordinary
in-repository TypeScript tests do not need `--external-inputs`; prepared
external compiled inputs need a reviewed closure. See
[CONTRIBUTING.md](CONTRIBUTING.md) for selected tests and native evidence.

Selected Skills can request a supporting file on demand with `read_skill_resource`, using the selected Skill ID and a folder-relative path. The action is absent without selected Skills. Existing read grants and live revocation apply; paths outside the captured Skill folder, aliases and replaced folders are refused. Supporting files are UTF-8 data limited to 64 KiB; links are not automatically followed and scripts are never executed. Ordinary instruction edits preserve admitted instruction bytes. Ordinary workspace reads remain separate.

### Scoped MCP settings and explicit connections

Trusted local clients can use `RemoteProfilePeer.getMcpSettings(profileId)`,
`setMcpSettings(profileId, scope, expectedRevision, server)` and
`clearMcpSettings(profileId, scope, expectedRevision, serverId)`. Their private RPC
methods are `client.mcp.settings.get`, `.set` and `.clear`.
Scopes are `global`, `project` and `profile`; profile overrides project, which
overrides global. Clearing a server override restores inheritance, while an
explicit `enabled: false` remains an override. Empty configuration is the default.
Mutations return `updated`, `unchanged` or `conflict` and a revision. Read again
before retrying a conflict; stale writes do not overwrite current settings.

Each server may set `discovery` through the same trusted settings API (including
profile-scoped overrides). Omit it, or use `{ "strategy": "all" }`, to publish all
eligible tools as before. `{ "strategy": "pinned", "tools": ["lookup"] }` publishes
only exact server tool names; unknown names publish nothing. Use
`{ "strategy": "on-demand" }` to withhold server schemas until the model calls
the single local `search_mcp_tools` search/describe tool. A 1–256-character query
matches one current tool by exact name first, then name/description substring
(catalogue order breaks ties). A successful match returns its stable alias and
schema (at most 16 KiB) and publishes it on the following model request, not in
the search call's batch. Further matches remain available for that admitted turn;
a fresh selection starts undiscovered. Empty/disabled catalogues add no search
tool or instructions. Search makes no remote call and grants no invocation
permission: discovered tools retain the existing consent, identity and live
revocation checks. Unknown strategy fields, duplicate pins and malformed values
are rejected. This setting currently uses the trusted API, not a TUI editor.

A server contains `id`, `name`, `enabled` and `transport`. Server IDs are 1–128
ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. Stdio transport is
`{ kind: "stdio", command: "/absolute/path", argv: [] }`; remote transport is
`{ kind: "remote", url: "https://example.invalid/mcp" }`. These are data only:
saving or enabling a definition does not start a process, connect to an endpoint,
discover capabilities, add model context, or grant permission. HTTPS endpoints may
be remote; plain HTTP remains limited to canonical literal loopback addresses.
Each connection resolves its destination once, validates every answer with the
same address policy as search-fetch, and pins the selected address for all
requests (including refresh), retaining the original Host and TLS identity.
Private, loopback, link-local and other non-public HTTPS answers are refused by
default. For an intentional local/private HTTPS server, explicitly set
`transport.allowPrivateAddresses: true` through the trusted settings API. This
allows that server's private addresses, not plaintext remote HTTP, redirects or
unverified TLS. Disconnect/reconnect resolves again.
Authentication, headers, environment and grant fields in settings, unknown fields
and URL userinfo are refused. Do not put secrets in arguments or URLs.

Settings use a separate private `mcp/settings.json` beneath the runtime state root
(or the trusted host's `mcpSettingsRootDirectory`), with bounded atomic writes and
revision checks. Projects use the service's canonical workspace identity; profiles
use stable IDs, never display names. Deleted IDs cannot be read or changed through
these RPCs; reusing a profile name does not inherit its overrides. Previously read
settings remain independent snapshots, not connected or admitted MCP executions.

To add a remote server to a profile in the TUI, enter a user-owned MCP JSON file
path in **Import file path** during onboarding and choose **Preview external configuration**:

```json
{ "mcpServers": { "example": { "url": "https://example.invalid/mcp" } } }
```

Review the preview and confirm the import. Servers are imported disabled; open the
profile's **MCP Settings**, **Refresh**, select the server, choose **Scope profile**,
then **Enable preference** and **Save**. Existing profiles can also use the trusted
`setMcpSettings` API above to add a definition.

The same preview accepts an explicitly chosen instruction file, skills directory,
or settings JSON. It recognizes structural fields, not a source product/version:
`model`, `provider.<id>.options.baseURL`, `permissions` allow/deny lists,
`permission` rules, `hooks`, and `agent`/`agents` definitions. Provider/model
settings, permission requests, hook events and agent text are **review-only
proposals**, not applied by **Confirm import**. Configure supported settings
separately after review; imported permissions never grant authority and hooks
are never executed. Other fields are listed as unmapped rather than translated.
Named discovery is limited to the paths and shapes in the
[import guide](docs/import-settings.md); unknown explicit versions cannot be
selected for translation.

Credential-bearing values are omitted. **key present: requires explicit import
into the credential store** means open **Provider login → API key**, enter the
key in the masked field, review its provider/account and choose **Save API key**.
Nothing is copied into credential storage by preview or confirmation. For an
MCP token use the separate **Save token** flow below. Never paste credentials
into instruction text. Recognition is bounded, not a guarantee that arbitrary
prose contains no unknown secret. Only independent instruction text and disabled
MCP definitions are copied; skills become instruction text, without scripts,
assets or permission grants. Cancel leaves the current draft untouched.
Structured header, environment and URL credentials are also omitted when their
components appear in another setting or server identifier, including JSON-escaped
transport strings and whitespace-padded authorization headers; malformed-setting
diagnostics are sanitized. Selected files must remain the same regular file
when opened; replacement FIFOs are rejected without waiting for a writer, and
reads are capped at 1 MiB even if the file grows during preview.

For an HTTPS server, enter a bearer token in the masked **HTTPS bearer token**
field and choose **Save token** to set or replace it. Blank input does not remove
a token; choose **Remove token** explicitly. The field clears when submitted,
on server/profile changes and on dismissal, discarding its edit history so Undo
cannot restore a previous token. Only **token stored** / **no token**
is read back; unavailable status is not treated as an absent token. Credential
changes are immediate and separate from profile drafts and **Save**.
Use **Connect** explicitly afterwards. Authentication failures (401/403) and TLS
verification failures appear in the panel without echoing server error bodies.

Trusted clients can also call `setMcpBearerToken(profileId, serverId, token, expectedOrigin)`
(`client.mcp.credential.set`, including the captured normalized `expectedOrigin`),
`clearMcpCredential(profileId, serverId)`
(`client.mcp.credential.clear`) and `getMcpCredentialStatus(profileId, serverId)`
(`client.mcp.credential.status`, boolean-only `{ stored }` reply). Only the user
principal can use these routes. None connects automatically.
The panel displays the token's destination origin. If another client changes that
origin during entry, the runtime refuses the stale token save; refresh and review
the new destination before entering a token again.
Tokens use private credential storage in `mcp/auth/auth.json`, separate from model
accounts and MCP settings: owner-only file permissions, not encryption or a keychain.
They are bound to the stable profile ID, server ID and exact URL origin (scheme,
host, port); neither global settings nor profile exports share them. Tokens are
not added to profile drafts, transcripts or logs. Rotation/revocation fences old
connections and tool bindings.
If credentials expire during a tool/resource request, the result retains a fixed
authentication diagnostic with the 401/403 status, without the server body or
credentials. The remote outcome remains unknown: SyPi does not retry the effect.

#### Explicit connection and tool admission

MCP Settings can **Connect** or **Disconnect** a selected, already configured
server. Refresh only reads settings/status; Save/Enable never connects. The
configuration-only editor can also be embedded without connection authority.
Native connection-panel qualification remains outstanding on the accepted SyTUI
build; the exercised user journey is the private-client API.
The panel edits enablement/inheritance and HTTPS bearer tokens, not transport
definitions. Add definitions through import or the trusted settings API above.
SyPi does not install servers, offer a server catalogue, or provide a browser
integration for Alpha v1.

Trusted clients use `listMcpConnections(profileId)`,
`connectMcpServer(profileId, serverId)` and
`disconnectMcpServer(profileId, serverId)`, corresponding to
`client.mcp.connection.list`, `.connect` and `.disconnect`. Only the private user
principal can call these routes. Legacy connections require a tools-capable server at the explicitly configured revision:
`2024-11-05`, `2025-03-26`, `2025-06-18` or `2025-11-25`. Set optional
`transport.protocolVersion` through the settings API; absence retains `2025-11-25`.
For an existing server, MCP Settings also offers **Protocol** beside the write scopes.
Cycle to the exact revision, then explicitly **Save**. The choice is a draft until
saved; changing server, refreshing or reopening discards it. Editing never connects
or grants a server, and an untouched implicit default stays implicit. The enabled
draft starts from the selected server, so a version-only edit preserves its preference.
Stdio uses the selected wire revision; HTTPS and literal-loopback HTTP use legacy
SSE for `2024-11-05` and the stateless adapter for the other three.
Explicit `2026-07-28` selects the existing current-era HTTP adapter: request-local
metadata and `server/discover`, not initialize, GET sessions or legacy fallback.
Current-era stdio is refused before launch. Unsupported parameter-header tool
schemas are excluded and disclosed in `excludedTools`; valid sibling tools remain
available. Current-era refresh publishes a new immutable generation only after
preparation and refuses busy calls; a failed refresh withdraws stale metadata.
Subscriptions and multi-round-trip input continuation remain unsupported; an
input-required result never causes an automatic retry.

No mismatch is relabelled or negotiated down. MCP OAuth login and a
transport-definition editor remain unsupported on this first-party path; anonymous
HTTP(S) and explicitly stored bearer tokens are supported as described below.
The lower-level wire matrix is not complete protocol support. No additional
service key or paid service is a prerequisite.

Stdio uses the existing exact command grant, WHY/context review, approval mode,
live revocation and owned-process cleanup. Human command approval is separate
from the protocol initialization timeout. Connecting discovers metadata; it does
not approve `tools/call`. Each actual call still passes the existing MCP consent
boundary. Connected schemas enter ordinary model submissions using stable scoped
aliases. The admitted queue receipt retains server/launch and descriptor bindings;
queued work and manual Resume never connect or substitute a different server or
schema. Missing bindings refuse Resume without replay. Changing profiles cannot
borrow another profile's connection. Disable, disconnect and transport replacement
withdraw discovery/new calls and close the captured transport.

Discovery publication applies to extension providers and custom loops too:
unpublished tools are withheld, and discovery never authorizes a call from the
same provider response. A discovered tool becomes callable on a following request
that advertises it. Trusted connection status reports `stalePinnedTools`: exact
configured pin names absent from the current catalogue, `[]` when all pins resolve
(or pinning is not selected), and `null` when a pinned server has no current
catalogue. Pins are retained for correction or a later catalogue refresh; missing
names never broaden publication.

Pending Connect belongs to its initiating private-user connection and is canceled
on client loss or host shutdown. Once connected, the server is profile/runtime
owned rather than owned by that UI socket; this does not change model-run detach
policy.

**Refresh tools** is a separate explicit metadata request, available as
`refreshMcpTools(profileId, serverId)` / `client.mcp.connection.refresh`. It uses
only an already connected current server; it never starts/reconnects one. A busy
tool invocation refuses refresh without stopping that invocation. Changed schemas
withdraw old selection bindings rather than redirecting an admitted call; a fresh
selection must pass the normal per-tool consent. Preference Refresh/Save and
list-changed notifications never fetch discovery automatically.

There are at most eight concurrent runtime connections and one exchange per
connected catalogue. Existing command limits also apply to stdio, including the
default 30-second command deadline; there is no first-party connection-lifetime
editor. Long-lived server qualification remains open. Disconnect closes stdin,
then falls back to owned-process stop after a 150 ms exit grace and awaits the
actual cleanup result. A stopped server's command effects may remain **unknown**
even when its process group is empty: `commandOutcome` reports that separately,
and re-enabling preferences does not replay the command. This is not rollback or
certification of detached descendants. Previously accepted complete protocol
results survive peer exit.

#### Explicit resources and prompts

In **MCP preferences**, choose an existing configured server and explicitly
**Connect**, then **Browse contexts → Load contexts**. Loading reads declared
metadata only. Choose a resource or prompt; prompts accept a JSON object of
string arguments. **Read selected resource / Get selected prompt** is a separate
private-user operation, never a tool grant or model submission. Resource-only
and prompt-only servers need not advertise synthetic tools.

The runtime offers **Deny / Allow Once / Workspace / Always** for the exact
configured server, resource URI or prompt name, arguments, declaration and
protocol version. Tool consent cannot authorize context retrieval. Metadata,
icons, descriptions and server prompt roles are untrusted data, not user
instructions or permission. No link/icon is fetched automatically and nothing
is added to a model conversation or slash list automatically. No paid service,
extra service API key, server installation or browser is required or recommended.

Use **Previous/Next contexts** for bounded declaration pages and
**Previous/Next details** to read all metadata, approval details and stored text.
**Read stored context output** uses its operation UUID, never the remote producer;
**Previous/Next stored chunk** reads bounded UTF-8 ranges. Completed results use
the existing original store/retention and current retained-consent checks.
Revoked, unavailable, expired or unconfirmed output is not an empty success.
An earlier binary without the `mcp-context` selector cannot interpret that grant
record; this is not a downgrade or rollback compatibility promise.

**Cancel context request**, closing or changing the view fences unstarted work;
a dispatched request may still finish and is not rolled back. Unknown outcomes
are not automatically retried. The current workspace remembers the last operation
per source; a known stored UUID can also be entered explicitly. Replies retain
the admitted profile/server/source, not the later UI selection. At most eight
private context operations may be pending at once.

Trusted clients use `pageMcpContexts(profileId, serverId, cursor?)`,
`invokeMcpContext(request)`, `cancelMcpContext(reference)` and
`getMcpContextOriginal(reference, offset?)`. The closed private routes are
`client.mcp.context.page`, `.invoke`, `.cancel` and `.original.get`, user-only.
The requesting connection receives `runtime.mcp.context.approval.pending`;
`getMcpContextApprovalOffers` / `decideMcpContextApproval` reuse runtime-issued
MCP consent routes with a separate selector family. Stored reads still require
current retained permission; an old UUID never grants a fresh remote effect.

To map a prompt, select **profile** scope in MCP preferences and edit
**Prompt commands JSON (profile only)**, for example `{"review-code":"review"}`.
Save the preference, explicitly Connect the server, then invoke
`/review-code {"code":"review this"}` in the composer or command search. Only
explicit mappings enter the slash list; server discovery never creates commands.
Duplicate names use the existing command picker with server provenance. Retrieval
still requires exact context consent. The result is inserted as visible, attributed,
untrusted input for review, never submitted automatically. Outputs that exceed the
composer's capacity remain available in the stored context viewer without truncation.
While prompt mappings are loading or unavailable, slash-command submission keeps
the draft and displays a status instead of sending it as a model message.

Trusted clients set `promptCommands` through `setMcpSettings` in profile scope, then
use `invokeMcpContext` with `reference: "command:review-code"` and string arguments.
The runtime resolves the current configured mapping; a mapping is not a tool grant.
The existing original-output API returns the completed result and its provenance.

Enabled, explicitly connected servers negotiate update listening: legacy transports
receive advertised list changes (HTTP opens its GET SSE channel). Connections
advertising resource subscriptions discover listed resource metadata and register
`resources/subscribe` on legacy transports; explicit `2026-07-28` HTTP uses
capability-filtered `subscriptions/listen` with the listed URIs.
Updates invalidate the affected generation; they do not
refresh catalogs, fetch resource content, alter stored originals or silently replace
admitted declarations. Disable, credential revocation and disconnect retire listeners.
A closed listener invalidates its catalogues and retires its transport, including
a graceful HTTP notification-stream closure. It does not automatically reconnect;
explicitly reconnect or refresh.
Raw catalog entries retain their source `generation` and carry a scoped
`catalogueRevision`; private context references and admitted tool bindings include
both. Treat the resulting private generation strings as opaque.

Concrete resources and prompt retrieval support the selected legacy revisions and
explicit `2026-07-28` HTTP(S). URI-template instantiation, input-required continuation
and automatic model-context inclusion remain unsupported. There is no version fallback.

#### MCP wire compatibility (offline)

The runtime's admitted-source catalogue accepts an explicit `protocolVersion`
(default `2025-11-25`). Initialization offers exactly that revision and refuses a
different server response; it never relabels a connection or silently downgrades.
This is a lower-level wire-client capability, not automatic activation of saved settings. The connection panel selects the revision for the supported transport/tool paths above; the matrix does not imply first-party integration of every protocol feature.
Stdio uses a host-owned newline JSON-RPC transport; HTTP uses the bounded runtime
adapters. Tool listing and calls require the server's `tools` capability.

| Revision   | Initialization           | Transports                                     | Tools/list + tools/call | Cancellation / progress                                  | Structured output      | Elicitation                                | HTTP authorization specification                                           |
| ---------- | ------------------------ | ---------------------------------------------- | ----------------------- | -------------------------------------------------------- | ---------------------- | ------------------------------------------ | -------------------------------------------------------------------------- |
| 2024-11-05 | initialize + initialized | stdio, legacy HTTP+SSE endpoint event and POST | Yes                     | cancelled notification; progress consumed, not displayed | Refused                | Not in revision; refused                   | No standardized OAuth flow                                                 |
| 2025-03-26 | initialize + initialized | stdio, stateless Streamable HTTP               | Yes                     | Same                                                     | Refused                | Not in revision; refused                   | OAuth 2.1 authorization-server model                                       |
| 2025-06-18 | initialize + initialized | stdio, stateless Streamable HTTP               | Yes                     | Same                                                     | Validated and retained | Form elicitation exists; client refuses    | Resource-server OAuth, protected-resource metadata and resource indicators |
| 2025-11-25 | initialize + initialized | stdio, stateless Streamable HTTP               | Yes                     | Same                                                     | Validated and retained | Form/URL elicitation exist; client refuses | Resource-server OAuth with discovery/client-registration extensions        |

Cancellation is best effort: the call becomes **unknown**, not rolled back.
Disabling detaches discovery and new calls and closes the captured transport.
Progress notifications are tolerated within finite exchange budgets; no progress
capability or UI delivery is claimed. No elicitation, sampling, roots or tasks
client capability is advertised; server requests for unsupported methods receive
JSON-RPC `-32601` with the method name. Pre-June structured output is explicitly
rejected rather than interpreted as a newer revision.

HTTP(S) supports anonymous servers or explicitly stored bearer tokens. TLS
verification remains enabled; TLS failures and HTTP 401/403 authentication failures
are reported without retrying anonymously or changing endpoints. All redirects are
refused, so credentials cannot follow a different origin. Ambient cookies and
session-ID Streamable HTTP are unsupported. Legacy SSE may discover a session query
only on the same approved origin. Credential-reflecting JSON responses are refused
before catalogue/context/tool publication. Stdio credentials remain the trusted
launching host's responsibility, never MCP settings.

MCP OAuth 2.1 authorization is **not implemented**: no protected-resource metadata
or authorization-server discovery, issuer/audience validation, dynamic client
registration, authorization-code/PKCE browser flow and callback/state handling,
resource-indicator token requests, refresh/rotation or OAuth revocation flow.
Provider subscription OAuth is separate and does not supply MCP authorization.
The authorization column describes revision requirements, not an MCP OAuth login.

**UNVERIFIED-OFFLINE:** revision semantics are implemented from offline knowledge,
with local stdio/HTTP fixtures, not live specification or server verification.
The explicitly selected `2026-07-28` HTTP tools path was reconciled with the
official versioning, discovery and Streamable HTTP pages (the official latest
redirect resolves to that revision). Controlled real HTTP fixtures cover its
request-local metadata/headers, discovery, tool calls, partial schema exclusion
and generation replacement. The official resource/prompt pages also informed the
explicit context workflow and its controlled permitted/refused HTTP fixtures.
This is not live endpoint/vendor verification or
complete current-spec support: current stdio, subscriptions, MRTR and remote
authorization remain unsupported. Explicit resource/prompt reads use the separate
consent/preview workflow above; no automatic context or command expansion is claimed.
No automatic version retry/fallback or additional newer revision is claimed. Reference specifications for owner verification:
<https://modelcontextprotocol.io/specification/2025-11-25>,
<https://modelcontextprotocol.io/specification/2025-06-18>,
<https://modelcontextprotocol.io/specification/2025-03-26>,
<https://modelcontextprotocol.io/specification/2024-11-05>.

### Independent core profile transfer

Trusted local clients can call `exportProfile(profileId)`,
`previewProfileImport(document)` and `importProfile(document, displayName)` on the
peer returned by `createRemoteProfilePeer`. Their private RPC methods are
`client.profile.export`, `client.profile.import.preview` and `client.profile.import`.
Export resolves the current effective draft through admission, flattening follow
links. The versioned JSON document uses `format: "sypi-core-profile"` and
`version: 1`, with `appearance`, `instructions`, `skills` and optional `context` sections. This is an
internal core transfer format, not the private store format or a frozen public SDK.

Appearance includes the current light/dark theme, nine color roles, contrast,
spacing and text display. Instructions are plain text, limited to 65,536 UTF-16 code units.
Skill names are descriptive references only: import warns and leaves them unbound,
with an explicit empty selection rather than activating same-name local Skills or
inheriting global selections. An absent selection and an explicitly empty selection
remain distinct in the exported document.

Context is an independently inheritable profile section. Its saved fields are
`compaction: "ask" | "auto"` (default `"ask"`), `warningThreshold` in `(0, 100]`
(default `90`), `boundary: "next-request" | "next-run"` (default `"next-request"`),
`method: "summary" | "truncate"` (default `"summary"`), and a nonempty UTF-8
`summaryPrompt` limited to 16 KiB. Portable import preserves explicit auto settings;
an older document without Context uses the defaults. These settings are not effect
grants, and editing or importing them does not mutate an admitted profile snapshot.

The headless request loop evaluates Context after assembling instructions, history,
tools and configured output reserves for each provider family. Trusted binding
metadata may supply `contextLimits` (`contextWindow`, `maxInputTokens`,
`maxOutputTokens`, each a positive integer or `null`, plus an evidence `source`);
unknown limits remain usable. Local input counts are estimates, not provider
counts or billing. The private Context readback includes count status, model
limits, input allowance, ratio (multiply by 100 for percentage), and compaction
state.

Trusted private clients use `client.context.state.get` and
`client.context.consent.decide`; pending decisions are announced by
`runtime.context.consent.pending`. Once, Decline, and Settings never change the
admitted settings snapshot. Estimated overflow additionally offers Send unchanged;
known overflow cannot use that override. Summary preparation uses only the
admitted coding binding, without tools or fallback destinations; truncation makes
no model request. A separate final request cut records the checkpoint actually
used, preserving earlier cuts and canonical history. Provenance links do not pin
original outputs: offers disclose original identities, pins, expiry tombstones
and normal age deadlines; active ownership may delay collection. The private
profile Context routes edit local settings or follow/freeze/detach their source;
Save is still explicit.
Full and Minimal show Context usage and a request-bound compaction consent dialog.
Choose Once, Decline, or Settings (opens the profile Context section); estimated
overflow additionally offers Send unchanged. Known overflow cannot be sent unchanged.
The dialog names the method/model, retained records and referenced originals;
references do not pin original bytes or prevent their normal expiry. Context
settings edit the current draft; use Save ALL profile changes to publish. Follow,
Freeze, Detach and Inherit retain the ordinary profile inheritance semantics.
Appearance's Context usage control hides or shows the usage indicator, including
on cold startup. Short terminals scroll the Context fields with the mouse wheel
or focused Up/Down keys; Save remains explicit. After saving, choose Open profile
editor before making further edits.
A next-run checkpoint is prepared at most once in its creating run, including
tool follow-ups; that run keeps its original projection until the next run.
Compaction refusals and failed preparation close submissions only when all effects
are settled, so the next message can continue. Stop preserves an interrupted
summary request's unknown outcome without inventing a provider result; ordinary
queue pause/resume controls still apply. Contributor receipts describe the final
dispatched projection, not the history omitted by its checkpoint.

Import creates and persists a new independent UUID, even when display names match.
It never overwrites the source, selects the imported profile, binds a provider or
account, installs packages, activates plugins, or changes admitted work. Credentials,
model/account references, grants, approvals, sessions, machine state and source
identity/provenance are not transferable. Auth, plugin and permission sections
are empty snapshots, preventing destination default-account substitution.

Preview warnings describe omissions without exposing discarded values. Export also
warns when deleted follow sources required fallback, without exposing source identities. Unknown
plugin configuration, MCP settings and dependency versions are unsupported and
omitted; this is not a complete configuration round trip. Instructions containing
known configured provider credential bytes or recognized absolute/home/file paths
are omitted whole. Emitted configuration strings are checked against known provider
credentials. These bounded checks cannot detect every unknown secret or private
path; review the document before sharing it. Import rejects unsupported versions,
unknown fields and unsafe documents without echoing their contents. Preview is
read-only and grants no authority; import validates the document again.

Provider-reported request usage is retained separately from known journal outcomes.
Trusted private clients can read a submission with `getSessionUsage(profileId, submissionId)`;
models and plugins cannot use `client.session.usage.get`. Counts retain each provider's
semantics: missing counts are unknown, not zero, and no totals or prices are inferred.
Missing, corrupt or inaccessible receipts never replay a request or replace its outcome.
Journal results and usage files are not one atomic transaction; restart gaps remain
unknown, and receipt-file publication does not promise power-loss durability.
An observed conflicting write makes usage unavailable in that running store instance;
a restart reads the unchanged first receipt. No persistent conflict flag is recorded.
Saved history, request catalogs, usage and contributors belong to the authenticated
owner of the private runtime, not one client instance. Reopening from another
instance includes that owner's legacy `private-user` records, within the same
runtime and history. Existing page limits and cursors still apply. Model/plugin
principals cannot read these user-only records, and callers cannot select another
runtime/history. Ambiguous submission keys across instances are unavailable rather
than selecting an arbitrary owner's record.

Request contributor receipts are separate, immutable, observational sidecars for the
first journal intent of each provider request. They describe that captured request
intent, not proof of provider delivery; a later live revocation may cancel it.
Trusted private clients can use
`getSessionContributors(profileId, submissionId)`; models and plugins cannot use
`client.session.contributors.get`. Included profile instructions, selected Skills,
projected conversation records, and selected tool definitions/descriptions receive
request-local ordinals. Included conversation records from profiles generated by the
current private runtime instance can carry `conversation-v1:<profile UUID>:<sequence>`
identities. These are store-local, non-authorizing provenance, not content fingerprints
or globally unique/restore/completion guarantees. Existing profiles after restart and
generic adapters remain unknown for new requests; saved observations retain their
original identities. Actual included built-in tool definitions and descriptions use fixed
`builtin-tool-v1:<name>` identities for read, edit, write, search, command and
read_skill_resource. Generic or copied definitions remain unknown; this trusted
in-process factory attribution is not OS isolation or authorization. Actual included
permission-captured selected Skill snapshots carry anonymous generated
`selected-skill-snapshot-v1:<UUID>` identities for their final immutable runtime objects.
These identify one capture, not a filesystem source, grant, content fingerprint or stable
cross-run identity. Previews and generic or copied Skill objects remain unknown; current
revocation checks still apply. Nonempty profile instructions included from a registered
private admission carry anonymous generated
`profile-instructions-snapshot-v1:<UUID>` identities. They identify that admitted snapshot,
not a profile, revision, name, path, source, content, grant or stable cross-run identity.
Generic, copied, mismatched and unregistered origins remain unknown, including new requests
after restart; saved observations keep their original identity. This metadata does not alter
provider request bytes, authority or revocation behavior and is not OS or adversarial-module
isolation. Other unattributed contributor kinds remain unknown. Version 1 receipts remain
unchanged; version 2 permits conversation, built-in, selected Skill and profile-instruction
snapshot identities.
Older readers may report unsupported provenance as unavailable without changing journals
or replaying effects.
The versioned `structure-only-v1` redaction discards all free-form contents, keys,
labels, values and source identities before computing a checksum of fixed source-kind
and provider-format fields. Different raw texts with the same redacted structure
intentionally have identical checksums: these are not raw-content change detectors,
secret fingerprints, token allocations, or cost estimates.
Readback joins existing journal scope, effect identity and intent sequence; it never
runs a producer. Missing receipts remain unknown; malformed, inaccessible or observed
conflicting receipts are unavailable. Conflicts preserve the first file, and restart
reads that unchanged observation rather than retaining a persistent conflict flag.
Intent and sidecar publication are not atomic or a power-loss durability guarantee;
sidecar failure does not change effect authorization or the recorded result.

## Packed context workflow baseline

After preparing and qualifying a compiled private package, contributors can run
one offline workload against its extracted root. Prepare a reviewed JSON input
manifest mapping every physical package file's absolute path to its SHA-256,
including the runtime dependency closure. Supply that manifest's digest and a
new report filename outside the checkout and package root. Nothing is built or
installed by this command. Use the prepared Node.js 22.23.2 executable, no
preloads, an existing owner-only short `TMPDIR` outside the checkout, and an
outer 30-second process deadline that includes cleanup. The complete candidate
socket paths are checked before children start; overlong paths fail with an
actionable diagnostic rather than changing global temporary-directory settings:

```sh
NODE_OPTIONS='' TMPDIR=/absolute/owned-short-temp \
SYPI_PACKED_ROOT=/absolute/qualified-package \
SYPI_CONTEXT_INPUTS=/absolute/package-input-hashes.json \
SYPI_CONTEXT_INPUTS_SHA256=<reviewed-manifest-sha256> \
SYPI_CONTEXT_REPORT=/absolute/private-results/context-baseline.json \
/path/to/prepared/node --test \
  --test-name-pattern '^packed context workflow records real samples without inferred costs$' \
  bench/context-workload.test.mjs
```

The maintained `context-read-v1` fixture runs exactly two serial fresh child
processes on a POSIX host with `/bin/ps`. Each boots the real compiled runtime,
authenticates locally, saves profile instructions, selects a Skill, submits a
message, and completes one granted managed note read with an injected Responses
transport. The note must remain unchanged. No ambient credentials, real provider
requests, marketplace activity, or native UI are used. Missing inputs, workflow
failures, and uncertain child/group cleanup fail rather than skip. The external
owner-only report retains both samples, failures, execution identities, actual
request bodies, UTF-8 byte counts, and raw SHA-256 digests. Request identities are
not stripped to force equal hashes. Keep these reports private and untracked.

Select `^packed multi-turn corpus preserves actual history and tool results$`
in the same command to run the maintained `context-multi-turn-v1` corpus instead.
Its fixed seed is 343: three prior human turns are 4096 UTF-8 bytes each, the
current pasted text is 1536 bytes, a synthetic unified diff has 32 added lines,
and the permitted managed note is 8192 bytes. The report declares actual byte
counts, including the diff and combined final message; labels are not size
estimates. The current paste and diff are smaller than 4 KiB each because the
supported submission limit is 4096 characters for the entire combined message.
The ASCII corpus stays within that limit without changing runtime admission. Each of the two serial fresh processes admits and completes the
three prior turns through the real application, refreshes its legitimate
execution identity before each submission, then submits the current paste and
diff and reads the note once. All five provider requests, prior terminals,
execution identities, timings and the final read continuation remain in the
external report. The final two requests must contain the actual prior user and
assistant history, not a pasted imitation. The short case above remains a
separate selectable control; do not select both for a two-sample run.

The first-request duration is monotonic submit-start to injected fetch entry:
it includes local IPC, admission, journal work, context assembly, and request
encoding, not pure context preparation or provider/model latency. This is a
workflow baseline prerequisite, not a discovery-strategy comparison or speedup.
RSS is child-process-wide bytes at the post-close observation; peak RSS is the
child's lifetime high-water mark in KiB (1024 bytes), including bootstrap and
worker threads, not a phase peak or subtree sum. These units follow the
[Node.js 22.23.2 process API](https://nodejs.org/download/release/v22.23.2/docs/api/process.html#processresourceusage).
Event-loop sampling, provider network/inference, tokens, cache behavior, and
prices remain unknown. Fixed transport output is not real model success or
reported usage. Reaping and independent process-group retirement are checked;
this is neither an OS sandbox nor proof against detached descendants. The
reviewed workload has no command-tool grant or subprocess-producing plugin.
