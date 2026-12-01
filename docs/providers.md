# Providers and sign-in

`/model` picks the model, `/login` (or onboarding) signs in to a provider. Credentials live in the
runtime's private `state/` directory, never in a settings file. A profile binds an account and a
model; a session runs under its profile.

## Ways to sign in

| Method        | What happens                                                                                |
| ------------- | ------------------------------------------------------------------------------------------- |
| API key       | Paste a key, or have it read from the provider's environment variable                       |
| Subscription  | Browser OAuth for a plan: Anthropic (`anthropic`), OpenAI Codex (`openai-codex`)            |
| Device code   | A code and a URL to approve elsewhere: GitHub Copilot, GitHub Copilot Enterprise, Kimi Code |
| Browser login | Gemini CLI, Antigravity, Z.AI, GitLab Duo, Devin, Cursor                                    |
| Cloud         | Cloud credentials of the machine: Google Vertex AI, Amazon Bedrock                          |
| None          | Local servers that need no key: Ollama, LM Studio (vLLM and LiteLLM take one optionally)    |

## The catalogue

The runtime registry (`packages/runtime/src/providers/registry.ts`) defines these providers; the
id is the credential provider id.

**OpenAI Responses family:** `responses` OpenAI API, `xai-responses` xAI, `azure-responses` Azure
OpenAI, `meta-responses` Meta Model API, `sakana` Sakana AI, `gitlab-duo-openai` GitLab Duo
(OpenAI).

**Anthropic Messages family:** `messages` Anthropic API, `minimax-anthropic` MiniMax,
`minimax-code` / `minimax-code-cn` MiniMax Token Plan, `zai-anthropic` Z.AI Coding Plan,
`vercel-ai-gateway` Vercel AI Gateway, `cloudflare-ai-gateway` Cloudflare AI Gateway, `gitlab-duo`
GitLab Duo (Claude).

**Google family:** `generate-content` Google Gemini API, `google-vertex` Vertex AI,
`google-gemini-cli` Gemini CLI (Code Assist), `google-antigravity` Antigravity (Google's terms do
not allow third-party sign-in to it and accounts have been suspended for it; the registry says to
use a Gemini API key or Vertex AI instead).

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
`kimi-code` Kimi Code, `devin` Devin, `cursor` Cursor, `qwen-portal` Qwen Portal,
`alibaba-coding-plan` and `alibaba-coding-plan-cn` Alibaba Coding Plan, `alibaba-token-plan`
Alibaba Token Plan (QwenCloud), `scaleway` Scaleway Generative APIs, `minimax-cn` MiniMax (China
platform), `kimi-code-global` Kimi Code (overseas, API key), `xiaomi-token-plan-sgp` /
`xiaomi-token-plan-ams` / `xiaomi-token-plan-cn` Xiaomi MiMo Token Plan (Singapore, Europe, China),
`liquid` Liquid AI, `modular` Modular Cloud, `umans` Umans, `verda` Verda Inference, `cline-pass`
ClinePass.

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

The sheet opens with that address, account name and model filled in. A remote origin set this way
is not trusted: the file cannot confirm it, so Allow in the sheet is still required before the
account exists or the host is used.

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
- a banner above the composer says `{provider} {window} limit reached. Resuming in {countdown}.`
  (`subscription.bannerText`, `subscription.banner`);
- `/resume-subscription` resumes now and `/cancel-subscription` cancels the waiting requests.

`subscription.countdownFormat` is `compact` (`1h 05m`), `clock` (`01:05:00`) or `long`
(`1 hour 5 minutes`). When a rate limit states neither a reset time nor a Retry-After, the runtime
pauses for each step of `subscription.unstatedBackoffSeconds` (default `[30, 120, 600]`, the last
step repeating until a request succeeds; an empty list never pauses on such a reply). A
notification fires on pause and resume (`notifications.onSubscription`).

## Models, effort and fallbacks

The model picker lists the models of the signed-in accounts and shows the controls a model supports
(effort, thinking); values it does not support are refused. Edit formats for the file tool follow
the model family (`whole`, `patch`, `hashline` or `replace`); override them per profile or model
with `edits.profileFormats` and `edits.modelFormats`. For models a subagent role falls back to
when its own errors or is rate limited, see [agents and work](agent-work.md#subagents-and-fallback-chains).
