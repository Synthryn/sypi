# Private provider selection

`startPrivateRuntimeApplication` accepts one default `provider` and an optional
`additionalProviders` list of trusted in-process provider bindings. The default
continues to seed a new profile. Additional bindings are available for explicit
profile selection; the runtime never picks the first configured alternative.

## Capability snapshot

For a route matrix separating direct APIs, local endpoints, subscription
routes, and evidence limits, see [Provider routes and evidence](provider-coverage.md).

The table describes request/response paths accepted by `PrivateRuntimeProvider`, not vendor support, current official conformance, or live-account verification. Profile selection only chooses a binding supplied by trusted bootstrap. This is a text and function-tool view, not a complete modality or model-limit catalog. For CLI flags and examples, see [Private provider integration](../README.md#private-provider-integration) and [Run an isolated private demo](../README.md#run-an-isolated-private-demo).

| Binding                                                           | Service selection                                                                                                                                                                                                                                           | Implemented path and notable limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `responses`, `xai-responses`, `meta-responses`, `azure-responses` | OpenAI (default), xAI, Meta, or Azure; Azure requires a resource host matching `*.openai.azure.com`.                                                                                                                                                        | Text and function-call handling over SSE. xAI and Meta require text-only input and client function tools. Meta has a typed reasoning-effort option; reasoning controls are not shared across this family.                                                                                                                                                                                                                                                                                                                                             |
| `messages`                                                        | Messages API shape.                                                                                                                                                                                                                                         | Text and tool-use blocks over SSE; a positive `maxOutputTokens` is required.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `generate-content`                                                | GenerateContent API shape.                                                                                                                                                                                                                                  | Text and function-call handling over SSE; a positive `maxOutputTokens` is required.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `bedrock-converse`                                                | Converse API shape.                                                                                                                                                                                                                                         | Text and tool-use blocks over AWS event streams; `region` and a positive `maxOutputTokens` are required.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `chat-completions`                                                | OpenAI (default in-process), OpenRouter, `siliconflow-cn` (SiliconFlow CN), Mistral, NVIDIA, DeepInfra, Together, DeepSeek, Cerebras, Groq, Fireworks, Venice, CoreWeave, Novita, Moonshot, GMI Cloud (`gmi-cloud`), or a caller-supplied `local` endpoint. | Text handling, with function-call handling depending on the selected service. Novita is text-only, uses a bounded JSON response, and requires an explicit positive safe-integer `novita.maxOutputTokens`. `local` explicitly selects `functions` or `none`; only `local` and Moonshot expose selectable `json` or `sse` response mode. Service-specific reasoning controls exist for DeepSeek, Cerebras, Groq, Fireworks, and Moonshot. OpenRouter routing and fallback behavior are explicit options.                                                |
| `chat-completions`                                                | Explicit `service: "stepfun"`; account, model and selected key required.                                                                                                                                                                                    | Overseas `https://api.stepfun.ai/v1/chat/completions` only, not China `.com` or Step Plan. Text and client function tools over bounded SSE; general `reasoning` stays separate and is retained in canonical journal history, but omitted from outbound assistant messages because input support is undocumented. Cumulative coherent token usage exposes the final reported snapshot, not a sum. Alternate reasoning format/effort and modalities are unsupported. No discovery, fallback, context shortening or retry; no live-account verification. |

The `local` endpoint must be an explicit HTTP URL with a literal `127.x.x.x` or `[::1]` loopback address, port, and path. DNS names (including `localhost`), LAN or remote addresses, and HTTPS are not supported. This restriction does not prove an OS sandbox or execution-engine interoperability. Unavailable or mixed binding references still have no destination; selection does not discover an account, substitute credentials, grant file or command access, or choose another binding. Any provider-specific routing options remain explicit. Provider tool-call support is not a permission grant.

Response, event, frame, and tool payload/count limits vary by adapter and response mode. These parser safeguards are not model context-window or output-quota guarantees.

Chat Completions non-completed responses omit raw events and tool calls, including
malformed or rejected fragments. Independently safe partial text, reasoning,
and coherent non-negative safe-integer reported token counts remain available;
this includes validated cached, cache-write, and reasoning token details.
Unvalidated usage and response metadata graphs are omitted. Partial usage is not a
final billing total. Selected-credential reflection returns an unknown protocol
outcome and omits contaminated fields, without retrying or executing tools. This
is not a general secret detector or a sandbox guarantee.

Each provider binding is identified by its exact
`credentialReference`/`modelReference` pair. Those references and the label may
be projected to the authenticated user client; the provider's account data,
fetcher, and credential bytes are not. Do not put a secret in a label or
reference. Duplicate pairs are rejected because a profile could not distinguish
them. A profile containing an unavailable or mixed pair has no configured next
destination and is not sent to any provider.

The private peer returned by `createRemoteProfilePeer` can call
`listProviderBindings()` and
`selectProviderBinding(profileId, credentialReference, modelReference)`. The
selection edits the existing profile draft only. Use `saveDraft` to persist it
or `discardDraft` to restore the saved pair. A submitted request keeps the
binding captured at admission; a later draft change applies only to later
submissions.

The authenticated private submit wire uses `sequenceId`, `payload: { text }`, and
the runtime-issued `selectionRevision`; clients do not choose execution identity.
Admissions are committed before acknowledgment and run FIFO with one global
provider turn at a time. Profile edits and deletion do not rewrite admitted work.
Lifecycle submissions are identified by both `clientId` and `submissionId`.
Reconnect stability requires callers to reuse the same authenticated
`clientInstanceId`; generating a new ID creates a different intent namespace. Equal
sequence IDs from different instances are independent submissions. Snapshot/follow
resynchronization observes committed queue and approval decisions without sending
the original submission again.
Queue snapshots include all queued, running and suspended rows and the latest 64
terminal rows by terminal transition sequence. A bounded recent-terminal index is
updated on each transition; publishing never sorts historical terminal receipts.
Older terminal receipts remain durable and deduplicate retries. On resync, the
client reconciles previously known rows missing from the snapshot through the
user-only `client.queue.read` RPC with the full `{scope}` (history identity,
client ID and submission ID). It reads the journal receipt, even after restart
or expiry of both snapshot and replay windows; it never resubmits work.
Terminal readback receipts merge by full submission identity and increasing row
version even when concurrent notifications have advanced the queue cursor.
They do not replace newer queue order, pause state, or approval state.
Single-profile selection checks read and validate that profile's current private
file, not the whole catalog. Reads are uncached: external edits and deletion are
visible on the next read, while corrupt or unreadable selected files still fail
rather than being treated as deleted. Catalog enumeration remains a separate read.
The acknowledgment does not mean the provider has started or finished. Observe the
matching submission's terminal notification before inspecting its final result;
notifications may include work submitted by other connected clients. Refresh the
selection token after profile changes before submitting new work.
The runtime validates that token against the profile snapshot at admission, after
queue arbitration. Manual Resume also compares the admitted nonsecret account,
provider route and model binding identity, not just their editable reference names.
Settled lifecycle entries are compacted; a full live projection refuses admission
before committing, and removing a waiting row releases capacity.
The native client loads its initial editable draft before enabling submission, so
opening the editor cannot invalidate the first message's selection token.

Revoking a file or command grant durably denies its pending approval before
settling the waiting work. A later approval attempt cannot replace that decision.
Workspace reads remain available when a corrupt profile catalog prevents a new
selection token from being issued; the saved sidebar reports its unavailable state.

After restart, never-started admissions are suspended, not automatically replayed.
Queue discovery includes every authenticated client instance and retained profile
identity, including deleted definitions. Explicit Resume revalidates the frozen
selection and refuses a deleted profile or unavailable bindings. Removing an
unstarted row does not block the causal request cut of later work; running and
unknown-effect predecessors still require reconciliation.
Earlier accepted messages without complete canonical conversation history also
block continuation, including legacy display-only admissions with no queue row.
Start a new session rather than silently omitting that history. Only never-started
queued, suspended or removed entries are exempt; work dispatched before the current
submission's first dispatch remains a predecessor even if admitted later.
Legacy pre-v3 receipts retain their original recovery labels and cannot become
queue rows. A current-wire retry whose fingerprint differs returns `conflict`
without changing the old receipt or recreating execution authority.

Saved selections resolve after restart only when the same reference pair is
provided again by trusted bootstrap configuration. This path does not add CLI
key entry, credential storage, live account discovery, or a native selection
screen.

## GMI Cloud

Explicitly select `chat-completions` with `{ "service": "gmi-cloud" }` in the
provider options, an account, a model, and a selected API-key environment
reference. No model, account, credential, or alternate destination is discovered.
Requests use Bearer authentication at the fixed HTTPS endpoint
`https://api.gmi-serving.com/v1/chat/completions`.

Every request sends `context_length_exceeded_behavior: "error"`, overriding the
provider's native truncation default. Callers cannot override this field; context
overflow is not retried with truncation or another service. Canonical messages
and input are not shortened or rewritten. This is a text and client function-tool
SSE path, including final-chunk usage, not complete vendor/model conformance.
Native reasoning, multimodal input, custom tools, dedicated endpoints, and
organization-header routing are unsupported. No new output-token controls or
limits are inferred from the provider's conflicting token documentation.

See the [GMI Cloud LLM API reference](https://docs.gmicloud.ai/inference-engine/api-reference/llm-api-reference).

## Private captured MCP tools

`prepareModernHttpGeneration` captures explicitly selected `2026-07-28` discovery
and tool schemas over the private loopback HTTP transport. It excludes invalid
header annotations, bounds listing, and fences factories with live authority.
Only schema-valued keywords are inspected for header annotations; literal data
under `default`, `examples`, `enum`, and `const` retains ordinary JSON semantics.
Server-reported identity remains display data, not an authority grant.

`ModernToolCatalogue` adapts that generation to selected-tool dispatch. Tool
provenance comes from the trusted caller. Exact captured entries and live
invocation authorization are required; uncertain effects are not retried.

The private runtime peer optionally accepts a synchronous `selectMcpTools`
callback. It receives only frozen admitted execution and journal scope, captures
selection once per admission, and forwards it across the five provider families.
Rejected, uncertain, and replayed submissions cannot acquire a new selection.
An absent callback selects no MCP tools.

`startPrivateRuntimeApplication` forwards an explicitly supplied process-local
selector and captures its function reference before startup awaits. Wire inputs
cannot supply it. Missing selection performs no MCP discovery or invocation.
This plumbing does not activate servers, expose settings, add grants, or define
a public protocol, authentication, or persistence contract.
