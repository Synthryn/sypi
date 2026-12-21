# Provider routes and evidence

This matrix describes the private runtime routes present in this source
snapshot. It is not a supported public SDK or a full Alpha provider claim.
“Implemented” means a production adapter/configuration path exists; fixture
files show synthetic source coverage only, not a passing run or vendor check.

| Requested route                 | Current configured route                                                                                                                                                                                                                                                                                                                                   | Source and fixture paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI direct Responses API     | Implemented as `responses`; private CLI configuration uses a selected API-key environment variable.                                                                                                                                                                                                                                                        | [Responses adapter](../packages/runtime/src/providers/_dialects/responses.ts), [synthetic tests](../tests/unit/runtime/providers/_dialects/responses.test.ts)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Anthropic direct Messages API   | Implemented as `messages`; private CLI configuration uses a selected API-key environment variable.                                                                                                                                                                                                                                                         | [Messages adapter](../packages/runtime/src/providers/_dialects/messages.ts), [synthetic tests](../tests/unit/runtime/providers/_dialects/messages.test.ts)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| OpenRouter direct API           | Implemented through Chat Completions with explicit `service: "openrouter"` and configured credentials.                                                                                                                                                                                                                                                     | [Chat Completions adapter](../packages/runtime/src/providers/_dialects/chat-completions.ts), [service fixture](../tests/unit/runtime/service/openrouter.test.ts)                                                                                                                                                                                                                                                                                                                                                                                                                |
| DeepSeek direct API             | Implemented through Chat Completions with explicit `service: "deepseek"` and configured credentials.                                                                                                                                                                                                                                                       | [Chat Completions adapter](../packages/runtime/src/providers/_dialects/chat-completions.ts), [service fixture](../tests/unit/runtime/service/deepseek.test.ts)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Local compatible endpoint       | Implemented as explicit `service: "local"`; this route is anonymous and limited to loopback HTTP endpoints. See [endpoint limits](private-provider-selection.md#capability-snapshot).                                                                                                                                                                      | [Chat Completions adapter](../packages/runtime/src/providers/_dialects/chat-completions.ts), [local endpoint fixture](../tests/unit/runtime/service/local-endpoint.test.ts)                                                                                                                                                                                                                                                                                                                                                                                                     |
| Other configured API adapters   | Alternate Responses services (xAI, Meta, Azure), Google GenerateContent, AWS Bedrock Converse, and other Chat Completions services are listed in the [capability snapshot](private-provider-selection.md#capability-snapshot); this guide does not repeat its service/options catalog. These are configured adapter routes, not subscription-login routes. | [Responses](../packages/runtime/src/providers/_dialects/responses.ts), [GenerateContent](../packages/runtime/src/providers/_dialects/generate-content.ts), [Bedrock Converse](../packages/runtime/src/providers/amazon-bedrock/converse.ts), and [Chat Completions](../packages/runtime/src/providers/_dialects/chat-completions.ts); representative offline service fixtures: [Azure](../tests/unit/runtime/service/azure-responses.test.ts), [Meta](../tests/unit/runtime/service/meta-responses.test.ts), [Bedrock](../tests/unit/runtime/service/bedrock-converse.test.ts). |
| ChatGPT-plan subscription route | PKCE browser login, loopback callback on localhost:1455 plus manual callback paste, renewable tokens and a distinct Codex Responses endpoint. UNVERIFIED-OFFLINE.                                                                                                                                                                                          | [OAuth lifecycle](../packages/runtime/src/providers/_shared/provider-auth.ts), [account transport](../packages/runtime/src/service/provider-accounts.ts), [local fixtures](../tests/integration/provider-auth.test.mjs).                                                                                                                                                                                                                                                                                                                                                        |
| Anthropic subscription route    | PKCE browser login with code#state paste, renewable tokens and OAuth Messages headers. UNVERIFIED-OFFLINE; vendor identity requirements remain subject to live verification.                                                                                                                                                                               | [OAuth lifecycle](../packages/runtime/src/providers/_shared/provider-auth.ts), [account transport](../packages/runtime/src/service/provider-accounts.ts), [local fixtures](../tests/integration/provider-auth.test.mjs).                                                                                                                                                                                                                                                                                                                                                        |

For non-local CLI routes, the headless entrypoint accepts an explicit
`--provider-key-env` name plus selected model and binding references; trusted
runtime bootstrap in [`application.ts`](../packages/runtime/src/service/application.ts)
can also supply provider bindings. Interactive **Provider login** in the model
browser adds a separate private account binding. API-key and subscription billing
remain separate; there is no automatic provider/account/API-billing fallback.
Accepting protocol-shaped credentials does not establish vendor entitlement,
eligibility, live conformance or Alpha verification.

Current Alpha runtime/provider qualification is pending and unverified. This
guide does not report a test pass or live verification; absence of current
proof here does not imply that no historical test has ever run.

Saved usage receipts show provider-reported API spend in USD only for OpenRouter
Chat Completions `usage.cost`: [usage accounting](https://openrouter.ai/docs/guides/guides/usage-accounting)
defines it as charged credits, and the [billing FAQ](https://openrouter.ai/docs/faq#credit-and-billing-systems)
establishes US dollars as the credit system's base currency. Other providers'
costs with unspecified or non-USD units, missing or invalid costs, and older
receipts remain unknown: token counts and catalog prices are not billing evidence.
Request totals are partial if any call lacks reported spend; no currency
conversion or whole-account spending total is implied. Subscription observations
show their timestamp and age as stale snapshots. A failed refresh retains the
last structured observation with a stale/error label, not a new observation
timestamp; its age and passed-reset interpretation are recomputed when displayed.

## Interactive credentials

In onboarding choose **Choose model → Provider login**; in either Full or Minimal
open the model browser from Settings. Choose **Claude subscription**, **ChatGPT**,
**API key**, or **Other providers**. Enter the exact entitled model ID. API-key
entry supports every non-local provider in the existing registry; **Other
providers** lists their IDs. Existing provider options use the same namespaced
JSON as the private CLI (Azure resourceHost, Bedrock region, OpenRouter routing,
and model-specific required settings still need explicit values).

### Cloud / enterprise credentials

For the `bedrock-converse`, `generate-content` (Vertex) and `azure-responses`
provider IDs the **API key** field also accepts a JSON credential (text starting
with `{`); any other text is an ordinary API key. Each credential only works with
its own adapter, only sends to the destination configured on the account, and is
bound by the account like any other credential (keychain storage, logout, frozen
bindings, response redaction).

| Cloud                                 | Credential JSON                                                                                                                                   | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AWS Bedrock (`bedrock-converse`)      | `{"accessKeyId","secretAccessKey","sessionToken"?}` or `{"source":"environment"\|"shared-config","profile"?}`                                     | AWS Signature V4 (service `bedrock`) over host `bedrock-runtime.<region>.amazonaws.com`; region comes from the account's `bedrock-converse` options and the request host must match it. Sources: stored (OS keychain), `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`/`AWS_SESSION_TOKEN`, shared `~/.aws/credentials` and `~/.aws/config` (`AWS_PROFILE`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`). SSO, assume-role and `credential_process` are not supported (nothing is executed). The existing region-bound Bedrock API key (plain text) still works.                                                                                                    |
| Google Vertex AI (`generate-content`) | service-account JSON as downloaded, or `{"source":"environment"\|"shared-config"}`, plus `"vertex":{"project","location"}` in the account options | Gemini requests are rerouted to `https://<location>-aiplatform.googleapis.com/v1/projects/<project>/locations/<location>/publishers/google/models/<model>:streamGenerateContent` (`aiplatform.googleapis.com` for `global`) with a bearer from the OAuth token endpoint: RS256 service-account assertion, or the refresh token of an `authorized_user` file. Sources: stored service account (private key held as PKCS#8 in the keychain), `GOOGLE_APPLICATION_CREDENTIALS`, gcloud ADC file (`CLOUDSDK_CONFIG`). Federation (`external_account`) and impersonation are not supported. Tokens are cached until 60 s before expiry; one 401 triggers one re-exchange. |
| Azure Entra (`azure-responses`)       | `{"tenantId","clientId","clientSecret"}` or `{"source":"environment"}`                                                                            | Client-credentials grant against `login.microsoftonline.com/<tenant>` for scope `https://cognitiveservices.azure.com/.default`; the bearer replaces the `api-key` header and is only sent to the account's `resourceHost`. Sources: stored, `AZURE_TENANT_ID`/`AZURE_CLIENT_ID`/`AZURE_CLIENT_SECRET`. Managed identity, certificates and the Azure CLI cache are not supported. Entra audience note: the Cognitive Services audience is used for Azure OpenAI; Foundry-only audiences are not selected.                                                                                                                                                             |

Live verification against real AWS, Google Cloud and Entra tenants needs the
owner's own cloud accounts; the offline fixtures cover request signing against
the published SigV4 vector, token-exchange shapes, routing and redaction.

The authorization URL is displayed and selectable for terminal copy. Open it
yourself; no browser command runs. Paste the complete `code#state` or callback
URL; ChatGPT also accepts its localhost callback followed by **Finish login**.
If the callback port shown by the runtime is busy, use manual paste instead.
Login expires after five minutes; closing the client cancels even an in-flight exchange.
After login, return to destinations, Refresh, explicitly select the new binding,
then Save the profile. Signing in never silently changes an existing destination.
Account status labels **subscription** versus **API billing**. **Logout** removes
the stored credential and prevents further sends, including frozen bindings;
it does not undo an already sent provider request or revoke the vendor account.

Secret bytes live in the OS secret store when one is usable: the macOS login
Keychain (`security`, service `sypi-credentials`; values are split into
sub-4 KB items because `security -i` truncates longer lines) or the Linux
Secret Service (`secret-tool`/libsecret). Secrets never enter command argv.
`<runtime-home>/auth/auth.json` (owner-owned, mode `0600`, inside `0700`
directories, atomic rename) then keeps only metadata, revisions and a `vault`
marker. Availability is proven by a write/read/delete probe at startup, because
a locked or non-interactive keychain (SSH, CI) still answers reads.
When no store is usable (headless Linux, locked keychain, other platforms)
SyPi falls back to the same file holding the secrets inline and reports an
explicit warning (`storage.warning` in the login result, shown in the login view):
that mode is **file-permission protection only**, not encryption; the same OS
user, administrators and backups may read it. Existing inline credentials move
into the OS store on the next start where one is available; a failed move keeps
them in the file and keeps warning. `SYPI_CREDENTIAL_STORE=auto|file|keychain`
overrides selection (`keychain` refuses to fall back). A runtime write failure
of an available OS store fails the login; it never silently downgrades to the
file. Wrong ownership, symlinks and public permissions of the file are refused,
never silently repaired. Atomic publication is not a power-loss durability
promise; an interrupted rotation can leave one orphaned, unreferenced OS-store
item. Profiles contain random credential IDs, not keys/tokens.
Profile export excludes authentication references. Journals and ordinary logs
do not receive token sets, login codes or API keys. CLI environment-key bindings
remain memory-only and are not copied into this file.
Decoded and assembled adapter projections check both access and refresh tokens,
including fragmented text and tool arguments. Chat-service options must match
the selected account provider; conflicting destinations are refused.

Access tokens refresh within 60 seconds of expiry and once on a 401, single-flight
per credential. Rotation is persisted before use; logout fences late refresh.
**Primary subscription paths** are Claude and ChatGPT/Codex above; each is
implemented end to end against local fixtures and remains UNVERIFIED-OFFLINE until
the owner's live checklist below is run with an authorized account. The registry
also carries Copilot device login, Gemini CLI OAuth and other host logins (see
[providers](providers.md)); they too are tested only against recorded protocol.
Copilot and Gemini CLI reuse another vendor application's public client
registration (and Gemini a different Code Assist envelope and project onboarding),
and no owner exception like the Anthropic L04 one is recorded for them, so they are
not verified permitted third-party routes. Their presence does not substitute
another provider or billing route; live-checking them is an owner decision.

## Model controls and subscription usage

The model browser (including the profile editor's Models dialog) offers only
the effort levels, thinking switches and budget range in the centralized
per-provider [model definitions](../packages/protocol/src/model-controls.ts).
Select a configured destination, open **Destination details** on short screens,
stage controls, then **Use destination in draft** and Save the profile.
Selecting an account different from the loaded profile shows a warning before
**Use destination in draft**: the next message carries conversation history to
that account, while admitted work retains its captured account. The warning
compares already loaded user-only account references; it adds no account or
credential fields to the restricted next-destination projection. After an
uncertain selection, **Read back draft** also refreshes this account comparison
from the confirmed current draft before another selection.

Changing destination resets staged controls to provider defaults. Unknown models
and families without a documented control have no editable effort/thinking values.
Forced unsupported controls are rejected before transport, not silently dropped.
An Anthropic thinking budget must also be below the configured output limit.
These conservative definitions are UNVERIFIED-OFFLINE, not entitlement claims.

The session toolbar shows the next message's destination (**Next: family · model**).
After this client sends a message in a conversation, changing to a different
family or model shows **Next message switches from … to …; this conversation's
history is sent to it** until it is sent or the original destination returns.
SyPi never switches destination silently; the comparison covers only messages
this client sent in the current conversation since it started.

Enable **Subscription usage** under profile Appearance and Save to include the
current selected account's last timestamped quota observation when refreshing
Usage. This is explicitly separate from the historical request's saved token
receipts. The model browser's destination details also show this observation. The
line names the profile's account reference. Reset times are UTC; once a window's
reset time has passed, its old percentage is withheld and shown as unknown until
a new observation arrives.
OAuth inference responses capture Anthropic five-hour/seven-day and Codex
primary/secondary reset/utilization headers defined beside each provider's
subscription endpoints. No additional account/usage network calls are made.
Missing/malformed reset headers, API-key routes and a fresh runtime report
**unavailable**. Observations are runtime-local, timestamped and may become stale;
they are not an entitlement, prediction, durable billing ledger or inferred
quota based on token counts. Header contracts remain UNVERIFIED-OFFLINE.

Subscription accounts whose host publishes a usage document are also read on demand
(the same quota windows, plan and reset times, shown beside the Anthropic and Codex
ones): GitHub Copilot and Copilot Enterprise (`copilot_internal/user`: premium, chat
and completions allowances), Kimi Code and Kimi Code (Global) (`/usages`: plan quota
and rolling windows such as `5h`), Z.AI Coding Plan (`monitor/usage/quota/limit`:
token windows, and the monthly tool-call allowance as the scoped window
`tools:30d`) and the MiniMax coding plans (`coding_plan/remains`: window `interval`
for the main model, `interval:<model>` for the others). Scoped windows never pause
the account. These document shapes are UNVERIFIED-OFFLINE.

## UNVERIFIED-OFFLINE endpoints and live checklist

All following vendor registration/protocol values are from offline knowledge,
not fetched or vendor-verified. No live login, billable request or subscription
purchase is required from builders.

| Strategy      | Authorization                             | Token                                          | Inference                                         |
| ------------- | ----------------------------------------- | ---------------------------------------------- | ------------------------------------------------- |
| Anthropic     | `https://claude.ai/oauth/authorize`       | `https://console.anthropic.com/v1/oauth/token` | `https://api.anthropic.com/v1/messages`           |
| ChatGPT/Codex | `https://auth.openai.com/oauth/authorize` | `https://auth.openai.com/oauth/token`          | `https://chatgpt.com/backend-api/codex/responses` |

Jarod's optional live checks, using only separately authorized existing accounts:

1. Verify current vendor permission for third-party subscription use, public-client
   registrations/client IDs, scopes, exact redirects, endpoints and required
   beta/identity headers. Working fixture flows do not establish permission.
2. Complete each browser flow and manual-paste path; verify account identity,
   plan eligibility, exact model entitlement and subscription billing label.
3. With explicit billable-call approval, send one tiny text request and one
   harmless tool round trip; confirm streaming, Stop and no API-billing fallback.
4. Observe natural token refresh and reopen persistence; log out and confirm the
   next send refuses. Do not manufacture live expiry or exhaust quota.
5. Check file ownership/modes and backup protection on each supported host.
   Account permissions protect neither against the same OS user nor root.
6. Record unavailable accounts or unsupported vendor contracts as NOT RUN or
   BLOCKED, never require buying plans or relabel offline fixtures as live proof.

The Anthropic subscription transport adds the required protocol user-agent,
OAuth beta and application headers and prepends the protocol system block while
preserving user system instructions. The owner-approved L04 exception is confined
to its definition/transport module; this identity is never SyPi UI branding.
Offline fixtures do not establish current vendor permission or live conformance.
Logout also cancels pending logins for that provider, because a pending ChatGPT
account claim is not known before token exchange. Secret-free binding identities
are retained after logout so saved profiles remain readable but unavailable;
logging in again does not revive a revoked credential ID.

## Updating provider login values

Vendor changes are one-file edits: update
[`anthropic-subscription.ts`](../packages/runtime/src/providers/anthropic/subscription.ts)
or [`openai-subscription.ts`](../packages/runtime/src/providers/openai/subscription.ts).
Each definition owns authorization/token (including refresh) endpoints, client
registration, redirect/callback port, scopes, authorization parameters, inference
URLs and subscription headers. The Anthropic module also owns the protocol
user-agent version and system preamble under the owner-approved L04 exception;
do not copy those identity literals into other source files or user-visible UI.
The OpenAI definition additionally owns the adapter endpoint and account claim
namespace/header. Keep endpoint and registration changes together; no strategy
logic edit should be needed for a vendor value change.

Run the provider-auth integration fixtures after editing. Their definition-shape
and source-literal guard checks protect centralized maintenance; local HTTP
fixtures check actual headers, system preservation, PKCE, refresh and separation
between subscriptions. Optional live verification remains separate, following
the checklist above; never put real credentials in fixtures.
