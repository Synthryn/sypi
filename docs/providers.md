# Providers and sign-in

`/model` picks the model, the Presets list of the model page switches to a saved model and effort pair (`model.presets`; type a one-word name there to save the model in use under it, or to update or delete that preset), `/login` (or onboarding) signs in to a provider. Credentials live in the
runtime's private `state/` directory, never in a settings file. A profile binds an account and a
model; a session runs under its profile.

## Ways to sign in

| Method        | What happens                                                                                |
| ------------- | ------------------------------------------------------------------------------------------- |
| API key       | Paste a key, or have it read from the provider's environment variable                       |
| Subscription  | Browser OAuth for a plan: Anthropic (`anthropic`), OpenAI Codex (`openai-codex`)            |
| Device code   | A code and a URL to approve elsewhere: GitHub Copilot, GitHub Copilot Enterprise, Kimi Code |
| Browser login | Gemini CLI, Z.AI, GitLab Duo, GitLab Duo Agent, Devin, Cursor                               |
| Own agent     | Google Antigravity: Google's own agent program signs you in itself (see below)              |
| Cloud         | Cloud credentials of the machine: Google Vertex AI, Amazon Bedrock                          |
| None          | Local servers that need no key: Ollama, LM Studio (vLLM and LiteLLM take one optionally)    |

### Key check

A pasted key is checked with the provider before it is stored: OpenRouter through
`GET https://openrouter.ai/api/v1/key`, Anthropic through `GET /v1/models` with `x-api-key`, and
OpenAI-compatible providers (custom endpoints included) through `GET {base}/models` with the key as a
bearer token. A refused key shows the provider and HTTP status (`OpenRouter rejected the key (HTTP
401)`), an unreachable host says it could not be reached; neither stores the key. `sypi --login
<provider>` runs the same check and exits 1 on a refusal. Keyless local servers and cloud credentials
are not checked.

The sign-in sheet names the new account after the provider (rename it in Settings; the CLI keeps
`--account <name>`). Once the key is accepted the sheet lists the models it can reach, so you pick
the model in the same sheet; with none picked the account starts on the first listed model.

## The catalogue

The runtime registry (`packages/runtime/src/providers/registry.ts`) defines these providers; the
id is the credential provider id.

**OpenAI Responses family:** `responses` OpenAI API, `xai-responses` xAI, `azure-responses` Azure
OpenAI, `meta-responses` Meta Model API, `muse-code` Muse Code ([below](#muse-code)), `sakana` Sakana AI, `gitlab-duo-openai` GitLab Duo
(OpenAI).

**Anthropic Messages family:** `messages` Anthropic API, `minimax-anthropic` MiniMax,
`minimax-code` / `minimax-code-cn` MiniMax Token Plan, `zai-anthropic` Z.AI Coding Plan,
`vercel-ai-gateway` Vercel AI Gateway, `cloudflare-ai-gateway` Cloudflare AI Gateway, `gitlab-duo`
GitLab Duo (Claude).

**Google family:** `generate-content` Google Gemini API, `google-vertex` Vertex AI,
`google-gemini-cli` Gemini CLI (Code Assist).

**Provider's own agent:** `antigravity` Google Antigravity, described [below](#google-antigravity).

**Chat Completions family (66 providers):** `xai` xAI, `deepseek` DeepSeek, `groq` Groq,
`cerebras` Cerebras, `fireworks` Fireworks, `together` Together AI, `mistral` Mistral, `nvidia`
NVIDIA, `novita` Novita, `moonshot` Moonshot (Kimi), `siliconflow` and `siliconflow-cn`
SiliconFlow, `venice` Venice, `baseten` Baseten, `huggingface` Hugging Face Inference,
`minimax` MiniMax, `qianfan` Baidu Qianfan, `aimlapi` AIML API, `nanogpt` NanoGPT, `coreweave`
CoreWeave Serverless Inference, `aiand` ai&, `wafer-serverless` Wafer Serverless, `ollama` Ollama,
`ollama-cloud` Ollama Cloud, `lm-studio` LM Studio, `vllm` vLLM, `llama-cpp` llama.cpp server,
`chutes` Chutes, `inception` Inception Mercury, `zenmux` ZenMux, `xiaomi` Xiaomi MiMo,
`zhipu-coding-plan` Zhipu Coding Plan, `synthetic` Synthetic, `sambanova` SambaNova, `hyperbolic`
Hyperbolic, `nebius` Nebius Token Factory, `parasail` Parasail, `cloudflare-workers-ai`
Cloudflare Workers AI, `snowflake-cortex` Snowflake Cortex, `modal` Modal, `bedrock-mantle` Amazon
Bedrock Mantle, `kilo` Kilo Gateway,
`opencode-zen` OpenCode Zen, `opencode-go` OpenCode Go, `litellm` LiteLLM proxy, `custom-endpoint`
Custom endpoint (any OpenAI-compatible server, see below),
`github-copilot` GitHub Copilot, `github-copilot-enterprise` GitHub Copilot Enterprise,
`kimi-code` Kimi Code, `devin` Devin, `cursor` Cursor, `gitlab-duo-agent` GitLab Duo Agent Platform, `kiro` Kiro, `qwen-portal` Qwen Portal,
`alibaba-coding-plan` and `alibaba-coding-plan-cn` Alibaba Coding Plan, `alibaba-token-plan`
Alibaba Token Plan (QwenCloud), `scaleway` Scaleway Generative APIs, `minimax-cn` MiniMax (China
platform), `kimi-code-global` Kimi Code (overseas, API key), `xiaomi-token-plan-sgp` /
`xiaomi-token-plan-ams` / `xiaomi-token-plan-cn` Xiaomi MiMo Token Plan (Singapore, Europe, China),
`liquid` Liquid AI, `modular` Modular Cloud, `umans` Umans, `verda` Verda Inference, `cline-pass`
ClinePass.

Cursor cannot receive images; the text is sent with a note.

### Custom endpoint

`custom-endpoint` signs in to an OpenAI-compatible server you name. It is set in your own sign-in
sheet, or started from your settings file; no model or plugin can set or change it.

| Setting         | What it is                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `route.url`     | The full chat route, e.g. `http://127.0.0.1:8080/v1/chat/completions`                          |
| `route.confirm` | Set by the sheet when you allow a remote `https` host: that host's origin (empty for loopback) |
| Account         | The display name of the account                                                                |
| Model           | The default model id (`signInModels` in the settings sets the one offered per provider)        |
| Key             | Optional; a bearer token                                                                       |

A loopback address (`127.x.x.x`, `[::1]`) may use plain `http`. Any other host must be `https`;
plain `http` to it is refused. A remote host receives your prompts and the code in them, so after
you press Sign in the sheet shows a card naming the exact origin and the warning, with Allow and
Cancel. Allow records that origin for the account; Cancel stores nothing. Signing in again to an
origin the account already allowed asks nothing. The runtime refuses any remote origin that was not
confirmed this way.
The key belongs to that one address: a request for any other URL is refused, a redirect is an error
and is never followed, so the key never reaches another origin. The model list is read from
`/models` beside the chat route.

To start the sheet from your settings file (hot reloaded; the key is never read from a file):

```toml
[models]
signInUrls = "custom-endpoint=https://llm.example.com/v1/chat/completions"
signInAccounts = "custom-endpoint=work"
signInModels = "custom-endpoint=my-model"
```

The sheet opens with that address and model filled in, and names the account `work`. A remote origin set this way
is not trusted: the file cannot confirm it, so Allow in the sheet is still required before the
account exists or the host is used.

### Your own providers file

Besides the sign-in sheet, you can list your own endpoints in one JSON file. The default is
`providers.json` in your SyPi config folder (`~/.sypi/config/providers.json`, or under
`SYPI_HOME`); `providers.customFile` (on by default) turns the file on and off, and
`providers.customFilePath` names another absolute path. Only your own settings can set the path: a
project file cannot, because the file decides which hosts receive your prompts and which
environment variables are read as keys. Turning the setting off removes the providers and their
accounts and keeps the file.

The file is read when SyPi starts, so `sypi --models` and `sypi --print` know its providers too, and
`sypi --debug auth` lists every entry it had to skip and why.

A small hosted gateway needs only `{ "preset": "helmcode" }`: the preset fills in the id, label,
kind, address, key variable and a starting model, and any field you write beside it wins. Presets:
`abliteration`, `arkanecloud`, `bifrost` (a local gateway on `127.0.0.1:8080`, no key),
`charm-hyper`, `commandcode`, `coralbricks`, `firepass`, `helmcode`, `otari`, `perplexity`, `refuseless`,
`singularityapi-dev`, `singularityapi-tech` and `yolo-auto`. Anthropic through Azure Foundry or
another gateway is an `anthropic-compatible` entry with your own `url` and
`"key": { "env": "ANTHROPIC_FOUNDRY_API_KEY" }`.

```json
{
  "providers": [
    {
      "id": "my-lab",
      "label": "My Lab",
      "kind": "openai-compatible",
      "url": "https://llm.example.com/v1/chat/completions",
      "key": { "env": "MY_LAB_KEY" },
      "models": [
        {
          "id": "big",
          "name": "Big",
          "contextWindow": 200000,
          "maxOutputTokens": 16000,
          "vision": true,
          "pricing": { "input": 1, "output": 3 }
        },
        { "id": "small" }
      ]
    },
    {
      "id": "claude-proxy",
      "kind": "anthropic-compatible",
      "url": "http://127.0.0.1:4000/v1/messages",
      "key": { "credential": "openrouter/work" },
      "models": [{ "id": "proxy-model" }]
    }
  ]
}
```

| Field    | Meaning                                                                                                                                                                                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`     | Lowercase letters, digits and dashes. Never a built-in provider id (that is refused, not shadowed) and unique in the file                                                                                                                                                  |
| `label`  | Name shown in the pickers; defaults to the id                                                                                                                                                                                                                              |
| `kind`   | `openai-compatible` (Chat Completions), `anthropic-compatible` (Messages) or `responses-compatible` (Responses)                                                                                                                                                            |
| `url`    | The full route, e.g. `.../v1/chat/completions`, `.../v1/messages` or `.../v1/responses`                                                                                                                                                                                    |
| `key`    | A reference, never the key: `{"env": "NAME"}` or `{"credential": "<provider>/<account>"}`. Omit it for a keyless local server                                                                                                                                              |
| `models` | 1 to 256 models: `id`, and optionally `name`, `contextWindow`, `maxOutputTokens`, `vision`, `pricing` (USD per million tokens: `input`, `output`, optional `cacheRead`, `cacheWrite`, `cacheWrite1h` and `above`: `{"tokens", "input", "output", ...}` for longer prompts) |

The models are the ones the file lists; SyPi does not ask the host for a list. The address follows
the same rule as every other provider: `https`, or plain `http` only on loopback with a port. The
file is yours, so naming a host in it is the confirmation the sign-in sheet would otherwise ask for.

`cacheMarkers: true` (`anthropic-compatible` only) is for a gateway that takes Anthropic cache
markers: Claude models listed there then get the same markers as Anthropic's own account, so the
prompt is cached. Leave it off if the gateway refuses them.

Where a provider states no cost, one billed per token is shown a cost estimated from these or the
model catalogue's prices, marked as estimated. Plan and sign-in accounts show none.
Requests go only to that exact address, a redirect is an error, and the key goes nowhere else.
`anthropic-compatible` and `responses-compatible` endpoints need a key reference.

**Company certificates.** A host behind a company CA works when the process starts with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`; SyPi adds no certificate settings of its own and does not send client certificates (mutual TLS).

**No inline secrets.** A `key` that is a string, a field such as `apiKey` or `token`, or an `env`
that is not a variable name is refused with a message, and nothing from it is read. An `env` key
must be set in the environment SyPi runs in. A `credential` key copies the API key of an account
you already signed in with; a subscription (OAuth) account is never usable this way.

**One bad entry never blocks the rest.** Each entry that fails (bad id, address, kind, model, key
reference, a missing variable) is skipped with a sentence naming its position and id; the valid
ones load. A file that is unreadable, not JSON or not the right shape changes nothing: the providers and
accounts already loaded stay, and the problem is reported. Each loaded provider
appears in the sign-in catalogue and gets one account named `custom-file`; picking another of its
models keeps that choice across reloads while the model is still listed.

The runtime reads the file when settings are applied and on request, through the provider
sign-in call `client.provider.auth` with `{ "action": "custom-file", "operation": ... }`:

| Operation | Does                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------- |
| `status`  | Reports `{ enabled, path, loaded, problems }`; every `client.provider.auth` answer carries it too |
| `reload`  | Reads the file again: edits, added and removed entries, and changed keys take effect              |
| `open`    | Creates the file with an empty list when missing and reports its `path` for an editor to open     |

In SyPi, the provider list (the sign-in sheet) has a "Your providers file" group while
`providers.customFile` is on. It asks for `status` as the list opens and shows how many providers the
file defines, its path, and each problem the runtime reported as its own line; the entries that loaded keep
working. "Reload the file" runs `reload`; "Open the file" runs `open` and shows the path to open in
your editor. If the runtime cannot answer, the group shows its reason and keeps the last state. The
words are settings under Interface, Models.

A key is copied from its variable at load time, so change it and reload to pick it up. A key
copied from a stored account follows that account: rotating it updates the copy and logging it out
removes the provider's account until the file loads again.

### Google Antigravity

`antigravity` runs Google's own, unmodified Antigravity agent (`antigravity-acp`, from the ACP
Registry) as a program on your machine and talks to it over the Agent Client Protocol. SyPi sends
nothing to Google itself, holds no Google credential, presents itself honestly to the agent as
`sypi`, and reads no usage or quota from Google. Google has stated in writing that running this
binary, signed in through its own `oauth-personal` flow, is permitted for single-user interactive
development; the terms still forbid token extraction, proxying and multi-account rotation, which
SyPi does none of ([Google's clarification][google-acp]). The agent is Google's proprietary
software under [its terms](https://antigravity.google/terms).

[google-acp]: https://discuss.ai.google.dev/t/tos-clarification-is-t3-code-official-antigravity-acp-agent-permitted-under-the-antigravity-terms-of-service/192027

**Installing.** Choose Google Antigravity in the sign-in sheet. If the agent is not installed, the
sheet shows what would be installed and nothing is downloaded until you approve exactly that
release:

| Disclosed         | What it says                                                                       |
| ----------------- | ---------------------------------------------------------------------------------- |
| Version, platform | The release the ACP Registry lists for this machine (macOS on Apple silicon first) |
| Downloaded from   | The archive address, always on `dl.google.com`                                     |
| Size              | From the archive's `content-length`, when Google's host reports it                 |
| SHA-256           | The checksum published in the registry, checked before anything is unpacked        |
| Verification      | The checksum is the only check: SyPi cannot verify a signature on the archive      |
| Installed to      | `agents/antigravity/<version>/` in the runtime's state directory                   |
| Runs              | The program and arguments the registry names                                       |
| What it does      | It edits files and runs commands itself in your working directory                  |

If the registry lists a different release by the time you approve, nothing is downloaded and the
new release is shown instead. Unpacking uses the operating system's `unzip` (`tar` on Windows). The
runtime also answers `client.provider.auth` actions `agent` with `status`, `disclose`, `install`,
`update` (the same approval, for a newer release) and `remove` (deletes the install; the SyPi
account stays until you sign out). Nothing installs, updates or runs by itself, and a model or
plugin cannot trigger an install. macOS on Apple silicon is the first platform; the registry lists
Intel macOS, Linux and Windows builds too, which are untested here. Google's agent does not
currently run on some ARM kernels with 39-bit address space, as Google's thread notes.

**Signing in.** SyPi starts the agent and asks it to run its own `oauth-personal` sign-in; the
agent opens your browser (the sheet shows the address when the agent prints one) and keeps the
Google credential itself. SyPi stores only an unused placeholder, so the account holds no Google
token. The agent's sign-in lives with the agent, not with a SyPi profile: signing out of SyPi
removes the SyPi account and does not erase the agent's own sign-in. The account takes the first
model of your plan, and the model picker lists the Gemini models the plan includes.

**Working.** Replies and thinking stream. What the agent does by itself appears as ordinary tool
cards, marked with who ran them (the `tools.ranBy` setting changes or hides the label): an edit
card with its diff (a diff the agent only attached to its permission request is linked to the edit
by kind and file), a command card with its output and exit code, and a card still open when the
message ends is settled then. Everything the agent asks of SyPi goes through your settings:

- A permission request is decided by the run's command approval mode: Always ask shows the
  request to you, Auto-approve has the independent reviewer decide, Approve all skips the
  question. It is never answered with the agent's own "always allow" choice.
- The agent's file reads and writes go through the same grants and approvals as the model's, and
  its terminal calls through the command grants.
- A read-only or unattended run cannot use this provider, because the agent acts by itself.

SyPi cannot make an agent ask before acting: the agent decides when to ask, and a request it never
makes is never decided. Plugin loops and plugin providers cannot drive this provider, side
questions and handoff summaries are unavailable on it, and SyPi reports no token usage for it.
A restarted agent starts a fresh session; SyPi does not replay earlier history into it.

**Moving from the earlier provider.** The earlier `google-antigravity` provider kept Google
credentials inside SyPi. Its accounts are removed at start, those credentials with them, and the
Antigravity sign-in says so until you sign in again; nothing is switched to the new provider for
you, and profiles that used the old account have no model until you choose one.

Not exercised: this provider was tested against a scripted agent speaking ACP, not against Google's
live binary.

### Muse Code

`muse-code` signs in with Meta's device code: open the shown link, enter the code, and SyPi then
asks the host for the subscription key that requests use. The account token is not kept and there
is no refresh; the key lasts until its own expiry (a key without one is treated as lasting), and
you sign in again after that. An inactive subscription or one that needs payment fails the
sign-in with a message that never includes a token. Requests go over the Responses wire to
`api.meta.ai/v1`; the model list is the host's own and its first model is the default. The plan
refuses a few plain tool names (`bash` among them), so function tools are sent with a leading
underscore and the reply is mapped back.

`providers.museCodeStoreResponses` (off) asks Meta to store each response (`store: true`) so a
turn whose connection dropped can still be recovered on the host; stored responses keep prompts and
outputs on Meta's side. Off sends `store: false`; the host does not require storage. It applies to
the next request, and only to `muse-code`.

Not exercised: tested against scripted answers, not Meta's live service or a real subscription.

### Kiro

`kiro` talks Amazon Kiro's streaming service and offers two ways in:

- An API key (`ksk_...`), pasted or set as `KIRO_API_KEY`. The key's region is `KIRO_API_REGION`
  when set; otherwise SyPi asks `us-east-1` and `eu-central-1` which one accepts the key, and fails
  with a message if none or both do.
- A subscription sign-in: Builder ID, Google, GitHub or IAM Identity Center. The sign-in keeps its
  own region and, for an organisation profile, the profile it was bound to.

Models are discovered from the signed-in account; nothing is bundled, and the first one listed is
the default. Thinking effort is not sent.

Not exercised: tested against scripted answers, not Kiro's live service.

### Providers with per-account settings

Some hosts have an address that belongs to the account. The sign-in sheet shows one field per
setting beside the key, the runtime checks each against a strict pattern before anything is
stored, and the settings are stored with the credential under `route`:

| Provider                | Setting         | Looks like                               | Requests go to                                                |
| ----------------------- | --------------- | ---------------------------------------- | ------------------------------------------------------------- |
| `cloudflare-workers-ai` | `route.account` | 32 lowercase hex characters (account id) | `api.cloudflare.com/client/v4/accounts/<id>/ai/v1`            |
| `snowflake-cortex`      | `route.host`    | `myorg-acct.snowflakecomputing.com`      | `<host>/api/v2/cortex/v1`                                     |
| `modal`                 | `route.host`    | `workspace--app-serve.modal.run`         | `<host>/v1` (the models listing too)                          |
| `bedrock-mantle`        | `route.region`  | `us-east-1`                              | `bedrock-mantle.<region>.api.aws/v1` (the models listing too) |

The key is the host's bearer token: a Workers AI API token, a Snowflake programmatic access token,
the API key your own Modal server checks, a Bedrock API key (`AWS_BEARER_TOKEN_BEDROCK`). Requests
are always HTTPS, never follow a redirect, and only leave for the address built from the checked
setting; the dialect's own placeholder address is the only request the transport rewrites. Bedrock
Converse (IAM, SigV4) is a separate provider. These routes are `offline-tested`.

**Other native services:** `bedrock-converse` Amazon Bedrock, `openai`, `deepinfra`, `openrouter`
OpenRouter, `gmi-cloud` GMI Cloud, `stepfun`.

Each descriptor carries its endpoint, models (with context window, tool support, vision, reasoning
efforts and pricing where the provider says), the environment variables a key can come from and
a status; all registered Chat Completions, Responses, Messages and Google descriptors are
`offline-tested`, that is tested against recorded protocol, not against the live service. See
[provider coverage](provider-coverage.md) for what that does and does not claim.

## Subscriptions pause and resume

A subscription account (Anthropic, OpenAI Codex) has usage windows. When a window is used up the
runtime does not fail the run: it pauses the waiting requests and resumes by itself after the
window's reset time plus a random delay of up to `subscription.resumeJitterSeconds` (15 s). The
client mirrors the wait:

- the status line `subscription` segment shows `paused {window} · {countdown}`
  (`subscription.segment`), then `resuming…` once the reset time passed;
- a banner above the composer says `{provider} account {account}: {window} limit reached. Resuming in {countdown}.`
  (`subscription.bannerText`, `subscription.banner`);
- `/resume-waiting` resumes now and `/stop-waiting` cancels the waiting requests.

`subscription.countdownFormat` is `compact` (`1h 05m`), `clock` (`01:05:00`) or `long`
(`1 hour 5 minutes`). When a subscription's rate limit states neither a reset time nor a Retry-After, the runtime
pauses for each step of `subscription.unstatedBackoffSeconds` (default `[30, 120, 600]`, the last
step repeating until a request succeeds; an empty list never pauses on such a reply). On an API key such a
limit pauses nothing: only the request that met it is sent again, under the retry settings below. A
notification fires on pause and resume (`notifications.onSubscription`).

`usage.refreshInterval` (`30s`, `1m`, `5m` default, or `off`) makes the runtime re-read each signed-in
Anthropic, OpenAI Codex or OpenRouter account's usage and limits from the provider on that cadence, so a
limit is known before a request meets it; the limits that replies carry keep arriving either way. A
waiting request already resumes by itself at the reset time, so anything you submit or schedule
while an account is paused runs when it resets. SyPi spends a saved reset only when you confirm it in `/usage reset`, or when you turn on one of the automatic settings below.

`subscription.autoWait` (on by default) is the switch for all of this. Turn it off and a usage limit
is not waited out: the request fails with the provider's rejection and you decide whether to retry.
With it on, the wait ends at the provider's stated reset time plus the jitter, after a `Retry-After`,
or after the backoff step, and the stopped requests then run again without a new message from you.

## Failed requests and concurrency

A model request that fails before any reply arrives is sent again: a dropped connection, a 5xx
or 529 status, or a 429 that states a short Retry-After. Waits start at
`providers.retryBaseDelayMs` (1 s), double with jitter up to `providers.retryMaxDelayMs` (30 s),
and a stated Retry-After is used as given; one longer than `providers.retryMaxDelayMs` is not waited for.
`providers.retryMaxAttempts` (3, 0 never retries) bounds the retries. A rate limit that states no
wait is not retried here: the subscription pause above and subagent fallbacks handle it. Nothing
is sent again once a reply has started, so text and tool effects are never replayed. A Messages
request body larger than `context.maxRequestBytes` (0 sets no limit) is not sent again after a
dropped connection, because the size, not the network, is the likely cause; a 5xx, 529 or 429 is
still retried at any size, and so is any other format.
Replies arrive piece by piece, except on SiliconFlow (China), Venice, CoreWeave and Novita, which show
the whole reply when it is finished.
`providers.streamFirstEventTimeoutSeconds` cancels a reply that has not started within that many
seconds of being sent (time queued for a slot does not count), and the request is retried like
any other that failed before a reply.
`providers.streamIdleTimeoutSeconds` cancels a reply that goes silent after starting; it is
reported as an error and is never sent again. The first-event wait defaults to 0 and the idle wait to
120 seconds; 0 waits for ever.
`providers.openaiResponsesWebsockets` (off) sends OpenAI API-key Responses turns over one reused
WebSocket per session, chaining each turn from the last when the history only grew; the conversation
is not stored at OpenAI. A second request in the session, plan sign-in and other providers use the
usual way. Unlike other requests, this connection does not go through the network proxy.
`providers.maxInFlight` (2) limits model requests in flight at once; it never drops below
`subagents.parallel`.

## Network proxy

Model requests, sign-in calls, MCP servers, plugin network requests, the plugin index, the version
check and notification webhooks go through an HTTP or HTTPS proxy when one is set. `network.proxy` (Settings, Runtime tab, read when
the runtime starts; a project file cannot set it, because it reroutes all traffic) is:

- empty (default): use `HTTPS_PROXY` for https and `HTTP_PROXY` for http, in either case (the lower
  case variable wins), and `NO_PROXY`; an address without a scheme means `http://`;
- `off`: never use a proxy, whatever the environment says;
- a proxy address such as `http://proxy.example:3128` or `https://user:password@proxy.example`:
  used instead of the variables. `NO_PROXY` still applies to it.

`NO_PROXY` is a comma or space separated list of `*` (everything), host names (the host and its
subdomains), `.suffix` or `*.suffix` (subdomains only), IPv4 ranges (`10.1.0.0/16`) and IP
addresses, each with an optional `:port` that then matches only that port. Loopback destinations
(`localhost`, `127.0.0.0/8`, `::1`, and any destination whose checked address is loopback) never use
a proxy.

https travels through a CONNECT tunnel, so the proxy sees the host and port but not the content.
Requests that pin a checked address (plugin network destinations, MCP servers, the plugin index)
still resolve the target on this machine and refuse a private or reserved address first; the tunnel
is then opened to that checked address, not to the name, so a proxy cannot be used to reach a
private host or to rebind the name. This means the target name must resolve locally. Redirects of
a proxied model or web request are returned to the caller, not followed. A user name and password
in the proxy address are sent only to the proxy as `Proxy-Authorization`; messages show the proxy
host at most, never the credentials. A refused tunnel or unreachable proxy fails the request
with a short message; it never falls back to a direct connection.

## Models, effort and fallbacks

The model picker lists the models of the signed-in accounts and shows the controls a model supports
(effort, thinking); values it does not support are refused. Each row also says what the provider
reports for the model: context window (`1M context`, `200k context`), `vision`, `reasoning`,
`intelligence <level>` (the highest effort it takes, or `thinking` when it only switches thinking)
and `tools`. A fact the provider does not report stays blank. The words are in
Settings → Models. A newly added key or keyless account starts on the first model its provider
lists, not on a built-in default; DeepSeek models show a 1M context window. Edit formats for the file tool follow
the model family (`whole`, `patch`, `hashline`, `replace` or `patchset`, which adds and updates several files in one
call and asks about each file); override them per profile or model with `edits.profileFormats` and
`edits.modelFormats`. An edit that changes nothing is answered without asking you. Fuzzy matching,
reading before editing and generated-file handling are the `edits.*` settings in
[configuration](configuration.md#command-and-tool-limits). For models a subagent role falls back to
when its own errors or is rate limited, see [agents and work](agent-work.md#subagents-and-fallback-chains).

Model roles (`modelRoles.*`, bound in Settings → Models → Roles or with `/model`) name a model for a
kind of work: `fast` (quick jobs such as side questions, session titles and handoff summaries), `slow`, `plan`,
`vision`, `task` (sub-agents), `memory` and `commit`. A role with no binding uses the model of
the session, except that `memory` and `commit` first use `fast` when it is bound, which is what
those helpers used before they had roles of their own. `memory` is the model the memory
package's reflection runs on; `commit` writes commit messages and commit splits in the git package.
`plan.useModelRole` (default off) runs your messages on the `plan` role while plan mode is planning
or waiting for your decision; with no `plan` model bound the session's own model answers.

Roles `fast` (titles, auto-effort judging, prompt suggestions) and `memory` can stay on your own machine.
Sign in with the Custom endpoint provider using the address of an Ollama, LM Studio or llama.cpp server
(the "Detect local model servers" action probes `127.0.0.1` ports 11434, 1234 and 8080 only when you run
it, and lists their models), bind the role to that model, and list the role in `modelRoles.localRoles`
(default empty). A listed role only ever uses its own bound server: never the session's model and never the
shared `models.fallbackChains` chain, so with the server down the job is skipped (title stays default, no
effort judging, no suggestion) and one notice says so. A chain you set for that role in
`models.fallbackChains` is still followed. The server must be on loopback (`http://127.0.0.1`, `localhost`,
`[::1]`) unless `modelRoles.allowRemoteLocal` (default off) allows another confirmed address.

`models.providerOrder` lists providers first in the picker, `models.hidden` keeps models out of
it and the cycle key (the model in use always shows), and `models.cycleOrder` makes the cycle key
walk the models bound to the named roles. A role binding may also pin an effort (a third key,
`effort`, beside the references); it applies when that role's model answers and is left out if the
model no longer takes it. `effort.default` (default `auto`) is the level a
model starts with when chosen or cycled to, if it takes that level; `default` leaves the model's own.
With `auto` each prompt is rated by one extra short request to the `fast` model role (the prompt's
first 2000 characters go to that role's provider and account, billed there) and goes out on the
level it names, held to `effort.autoCeiling` (default `high`) and to a level the model takes (the
nearest lower one otherwise). The request waits at most 4 seconds; a timeout, an error, an unreadable
answer or no `fast` role (then no request is made) leaves the level in use: the one last chosen, else
the model's own. The prompt is never held longer than that. The level is set before the prompt is
admitted, so each message keeps the level chosen for it, and the status line shows it as `auto→high`.
A level you set with `/effort <level>` or the model page, and a prompt on another role, make no
request; `/effort default` hands the session back to `auto`; `effort.budgets` gives the
thinking-token budget per level for models that take a budget instead of effort words, clamped to
the model's range, and is what `/effort <level>` uses for them.

A provider that refuses an effort level with a 400 ("must be one of low, medium, high", "Unsupported value: xhigh") teaches SyPi
which levels that provider and model take. The request is sent once more with the nearest level the
provider named (or, when it named none, the nearest lower level) before any output is shown, and the
answer is kept in `effort-support.json` in the state directory so later requests, also after a
restart, send the accepted level at once; when no level is left the effort field is left out.

Sampling is sent only where a provider takes it, and never unless set: `models.temperature`,
`models.topP`, `models.minP`, `models.presencePenalty`, `models.repetitionPenalty` (empty sends
nothing), `models.topK` (0 sends nothing) and `models.textVerbosity` (`unset`). Anthropic, Google
and Bedrock take temperature, top-p and top-k as they allow; chat completions take temperature,
top-p and the presence penalty, and Fireworks and OpenRouter also top-k, min-p and the repetition
penalty; OpenAI's Responses take only the answer length. Anthropic requests that think keep
their own sampling. `models.tierOpenai` and `models.tierAnthropic` set the service tier (the model page shows the
control beside a model of the provider that has one; Enter steps to the next value), and
`models.openrouterVariant` adds a routing suffix (`nitro`, `floor`, `online`, `exacto`) to
OpenRouter ids that name none; these change cost or routing, so the assistant cannot change them.
These apply to the main session and side questions, not to subagents.

`models.openaiNativeSearch` (Models tab, Routing; `auto` by default, or `off`) lets OpenAI's own
Responses service search the web itself on models that have it built in (GPT-5 and GPT-6 models,
gpt-4o, gpt-4.1 except nano). With `auto`, such a request carries OpenAI's `web_search` tool
and leaves out the Web search extension's `web.search` for that request, unless your latest prompt
names a tool or engine in the form `search ... using|with|via <name>` or `use <name> to search`
(for example "search for it using tavily"); then the extension's tool stays and OpenAI's is not
added. `off` always uses the extension's tool. Custom endpoints, xAI and Meta are unchanged, and
other tools are never removed. The searches OpenAI runs are not drawn as search cards.

OpenRouter lists every model the account may use, Claude and GPT included; the list is kept for ten
minutes, and when it cannot be fetched the picker offers the last list it had or a short
built-in one. When the account's provider settings (openrouter.ai/settings/privacy) leave models
out, the picker and `sypi models` say how many the account allows, and asking for a left-out
model by id names that setting. A model the router will not serve shows the router's own reason. A reply is capped at 32768 tokens (`maxOutputTokens` in the account's routing options changes it); when the key's credit covers less, the request is sent once more asking for what it covers, and a key that covers nothing says to add credit. A model whose listing names `reasoning` takes the effort levels `minimal`, `low`,
`medium` and `high`; the reasoning summary the router returns shows with the reply.

### Service tier per model

`models.tierAnthropic` also takes `fast` provider-wide (Anthropic's faster-output mode); only the
models that offer it are sent it, any other model is sent nothing. The model page steps through the
tier values of the provider in use (OpenAI, Anthropic, Gemini, Fireworks). `models.fastCommand`
(off by default) adds `/fast [on|off]`: it turns the fast tier of the model in use's provider on
(OpenAI, Gemini and Fireworks `priority`, Anthropic `fast`) or back to unset, and says so instead of
saving when that provider or that model has no fast tier. With the setting off `/fast` does not exist.

`models.modelTiers` maps a model id to a service tier and wins over `models.tierOpenai` /
`models.tierAnthropic` for that model (set it in the profile to keep it per profile; it changes
cost, so a project file cannot set it): OpenAI takes `auto`, `default`, `flex` (slower, half the
price) and `priority` (faster, 1.67 to 2.5 times the price, by model); Anthropic takes `auto`, `standard_only`
and `fast`, the faster-output mode sent as `speed` (Opus 5 also gets Anthropic's
`fast-mode-2026-02-01` beta header), which only some models have and which costs twice the price. A tier a model does not take is never sent (a provider-wide choice is simply left out
for that model), and the OpenAI tier goes on Responses requests of the `openai` account as well as chat completions (never a custom `responses-compatible` endpoint, and the ChatGPT plan endpoint drops it). The
model list's data carries `tiers` (what the model takes, with `multiplier`, the price against
standard, where known), `chosenTier` (what a request uses) and `tierRefused` (why a choice is not
used), so a picker can offer only valid tiers.

The model page uses that data. Each model that takes tiers shows how many (`tiers: 3`; the words
can list them with their price against standard, `auto/default/flex 0.5x/priority 2x`), the tier a request uses (`tier fast`) and, said
calmly, `chosen tier not offered` when the tier you chose is not one it takes. While such a model
is in use the page has a `Tier for <model>` entry: Enter steps through the tiers the model takes
and then clears the choice, saving it in `models.modelTiers` (your profile, else global; the
settings page shows it as `model tier` pairs). The provider-wide `Service tier` entry stays beside
it. The words are settings under Interface > Models (Service tiers badge, Chosen tier badge, Tier
refused note, Model tier entry); the badges follow `models.showCost`.

### Prompt caching

Anthropic and OpenAI keep the start of a request cached, so the next request that begins the same
way costs less. SyPi keeps requests append-only so the start stays the same, and asks for the cache
where the provider takes it: Anthropic's own account gets a breakpoint on the instructions, on the
last tool and on the newest message (never more than the four Anthropic allows, counting any a
request already has); OpenAI's Responses get a retention and a cache key that is the same for one
set of instructions. GPT-6.2 and later cache instructions only as the first message, so on an OpenAI
API key SyPi sends them there. `models.cacheRetention` chooses how long: `short` (default; about five
minutes on Anthropic, 30 minutes on OpenAI, in memory on OpenAI models before GPT-5.5), `long` (one
hour on Anthropic, where writing it costs more; 12 hours on OpenAI, 24 hours on GPT-5.5 and earlier
models that offer it; GPT-5.5 always keeps 24 hours) or `off` (no caching fields are sent). Gateways that only speak
Anthropic's format get nothing. It changes cost, so a project file cannot set it.

The model picker shows it beside the model: `500k window (chosen)` replaces the standard window,
`$1.5 to fill it` is the input cost of one request that fills it (when the provider published a
price), and a model whose chosen window is too large says `chosen window too large` and keeps its
standard window. Settings > Models > Routing lists the table as `model window` pairs; Enter edits it
as TOML. Settings > Interface > Models holds the wording of these notes, and the "Show context
window" and "Show cost" switches hide them.

### Context window per model

`models.contextWindows` maps a model id to the context window in tokens you want for it, for
example `"claude-sonnet-4-5" = 1000000` under `[models.contextWindows]`; it is kept in the profile.
Nothing larger than the standard window is ever turned on for you. The standard window is what a
request uses when nothing is chosen: the provider's own limit, except for Claude models before 4.6
on Anthropic's own account, where it is 200,000 tokens and the model's larger window (one million
where it has the long-context beta) is the extended one, billed differently. Any value up to the standard window is taken, for
earlier compaction or a smaller bill; for those Claude models any value above 200,000 up
to the model's maximum is the extended window. A value above the model's maximum is refused; so is one
above the standard window where the route cannot turn on a larger one (Bedrock, Vertex, a provider
that reports no maximum), and a model whose limit is unreported accepts no choice (except values up
to 200,000 on Anthropic's own account). A refused choice is not silent: the turn opens with a
`[SyPi warning]` line giving the reason, and the summary carries it. The model
list's data carries the model's maximum (`contextWindow`), the offered windows
(`contextWindowOptions`: `tokens`, `inputPricePerMTok`, `outputPricePerMTok`, `standard`, `note`,
`verified`, and a `warning` on a larger window), the window that applies (`chosenContextWindow`),
its warning (`contextWindowWarning`), the reason a choice was refused (`contextWindowRefused`) and
what one request that fills the window costs in input tokens at that window's price
(`fullWindowInputUsd`), so a picker can show size and price before you choose. The extended
window is priced at 2x input and 1.5x output from vendor documentation, marked `verified: false`;
other models offer only their standard window at its listed price, with a note on Haiku 5.5, which
bills a prompt over 100,000 tokens higher.
The chosen window is what compaction plans against, and an extended window sends the
long-context beta header. It changes cost, so a project file cannot set it.

In the model picker, a model that offers windows shows a `Context window for <model>` group while it
is the model in use: one row per window with its exact token count (`1,048,576 tokens`, never
rounded), the price per million input and output tokens, `standard` on the window used when nothing is
chosen, the window's note, and its warning on its own line below. A warning about the model's
chosen window shows at the end of the group. Enter on a row chooses that window and saves its tokens
in `models.contextWindows` (your profile, else global); choosing the standard window removes the
model's entry instead of writing the standard value, so other models' entries stay. The badges then
follow the runtime's answer. A model without windows shows no group. The words are settings under
Interface > Models (Context window group title, Context window entry, Chosen window text, Standard
window text, Window price text, Window without price text).

### Turning providers off

`models.disabledProviders` lists provider ids (`anthropic`, `openai`, ...) separated by commas. The
models of those providers are left out of the model lists and of the sign-in starting models, and
SyPi does not ask them for their model lists. Accounts stay signed in; remove the id to bring the
models back.

### Account routing

`models.accountRouting = "on"` (default `off`) makes a failed turn try the same model on your other
signed-in accounts of that provider before the fallback chain. `models.accountPolicies` is a list of
`{ credential, priority, reserve, disabled }` (lower priority first; a disabled account is never used).
Accounts, and chain steps, whose subscription usage window (not yet reset) is within `models.accountReservePct`
(default 10) of its limit are skipped. Usage is what the provider's own response headers last reported.

`models.accountSelection = "headroom"` (default `pinned`, which keeps each profile on the account it is
bound to) picks the account before each turn instead of after a failure. A turn runs on the signed-in
account serving the profile's own model with, in this order: a short usage window (five-hour or primary)
under 85% used, the lowest `priority`, measured usage before unmeasured, then the lowest weekly usage
(seven-day or secondary), then the lowest short-window usage. Disabled accounts and accounts within the
reserve are never picked. A conversation stays on its account while that account is allowed and under 85%
short-window use, so the prompt cache stays warm; it moves only when the account fails that. The account
is remembered in memory per conversation, so two conversations of a profile can sit on different
accounts, and a restart picks again. A role-pinned turn (for example `plan` bound to its own model) is not moved, and the profile's model
controls travel with the new account. `headroom` also turns on the reserve and priority skipping used after
a failed turn, as `models.accountRouting` does.

### Fallback chain for the main session

`models.fallbackChain` is an ordered list of `{ credential, model }` runtime references (at most 8,
empty by default, which leaves it off; the assistant cannot change it). When a message's request
fails before any reply, after the retries above are used up, the runtime sends the message again on
the first model of the chain not yet tried, and the transcript notes it: the failed turn says
which model it was sent again on, and the answer says which model replied. `models.fallbackOn`
picks the failures: `rate-limit` (429 or an exhausted quota), `unavailable` (a server error, an
unreachable provider or a model that is not available) or `all` (default). A refused credential, a
bad request, a stalled or reset stream and any failure after a reply began never move on, so a
turn that may have acted is not repeated, even when it was only a tool that ran before a later request
failed. The chain, `fallbackOn` and `fallbackRevert` that count are those in force when the message
was sent. A message with images never moves on, since the chain does not say which models read
them; and nothing is sent again if the profile changed meanwhile. Subagent turns and unattended
runs do not use the chain. All three settings change which account answers, so a project file
cannot set them.
`models.fallbackRevert` is `next-turn` (default: the next message tries your chosen model again) or
`stay` (the fallback keeps answering until you switch models or remove it from the chain).

`models.fallbackChains` gives a model role (`fast`, `slow`, `plan`, `vision`, `task`, `memory`, `commit`) a chain of its
own, for example `[[models.fallbackChains.fast]]` with a `credential` and a `model`. When a side
question, a handoff summary or a background call from a package on that role's model fails, the
role's chain is tried in order, and a role without an entry uses `models.fallbackChain`. `memory` and `commit` answer from their own model, else from `fast`; when they have no chain of their own they use `models.fallbackChain`, not the `fast` chain. These
requests have no reply to repeat, so any failure moves on, and each starts again from the role's
own model (there is nothing to return to). It is sensitive like the chain.

The same table takes a model key: `[[models.fallbackChains."openai-codex/gpt-5"]]` (provider and model) or
`"openai-codex/*"` (every model of that provider). A main-session turn on that model follows that
chain when it fails, the exact model before the wildcard, the wildcard before `models.fallbackChain`;
an empty list for a model turns failover off for it. The failure kinds, account routing and
`models.fallbackRevert` apply as for the shared chain.

### Saved resets

`usage.savedResets` (off) shows the saved rate-limit resets of each Anthropic and OpenAI Codex
subscription account in `/usage`; `/usage reset` spends one after you confirm. This uses the
providers' unofficial endpoints. On top of it, these settings spend or announce resets for you.
They apply to every account that has saved resets, and all spending is off by default. A project
file cannot turn on saved resets or a spend:

| Setting                              | Default | Meaning                                                                                          |
| ------------------------------------ | ------- | ------------------------------------------------------------------------------------------------ |
| `savedResets.autoSpendAfterMinutes`  | 0 (off) | Spend one reset of an account whose usage limit has blocked it this many minutes, once per block |
| `savedResets.keepInReserve`          | 0       | Resets per account that the automatic spend after a block leaves alone (a notice says so)        |
| `savedResets.salvageExpiring`        | false   | Spend a reset that expires within `spendBeforeExpiryHours`, ignoring the reserve                 |
| `savedResets.spendBeforeExpiryHours` | 6       | How close to expiry, in hours, expiry salvage spends a reset                                     |
| `savedResets.notifyBeforeExpiry`     | true    | Post a notice, once per reset, before it expires                                                 |
| `savedResets.expiryNoticeHours`      | 24      | How many hours before expiry the notice appears                                                  |

An automatic spend picks the reset for the blocked window that expires first. Resets are read
every 30 minutes while `usage.savedResets` is on, so the expiry notice and salvage are only as
timely as that; a failed spend is reported and not retried for the same block. The words of the
notices are on the Labels page (`savedResets.expiring`, `savedResets.reserve`,
`savedResets.autoSpent`).
