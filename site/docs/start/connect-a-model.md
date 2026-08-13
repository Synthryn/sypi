# Connect a model provider

SyPi answers nothing until one provider holds a credential. Sign in to a provider here, and see exactly where SyPi writes the credential.

```bash
sypi auth login anthropic --api-key sk-ant-...
```

```
configured anthropic
```

Confirm it took:

```bash
sypi auth list
```

```
anthropic	api_key
```

## Sign in from a session

Type `/login`.

SyPi asks which method to use first:

```
select authentication method:
→ sign in with an account
  sign in with an API key
```

Pick one. SyPi opens a full-screen provider list. Type to filter it, press `enter` to start that provider's sign-in, press `esc` to close it.

```
↑↓ move · type to filter · enter configure · esc close
```

Skip both steps by naming the provider. `/login` takes the `id` or the display name:

```
/login anthropic
```

An API-key provider opens a `login to <provider>` box with a prompt and a text field. Type the key and press `enter`.

The session sign-in box does not mask what you type, and it echoes the submitted value back into the box. First-run setup does mask it. Sign in through `sypi auth login` or through first-run setup when someone can see your screen.

A subscription provider opens your browser and prints the sign-in URL. Hold `cmd` on macOS or `ctrl` elsewhere and click the URL to open it again. A device-code provider prints the URL and the code:

```
enter code: <code>
```

Press `esc` to cancel a sign-in.

After a successful sign-in SyPi picks that provider's default model when no model is selected yet. Use `/model` to change it.

## Sign in during first-run setup

On a first run SyPi opens setup. The third screen is model access:

```
setup · model access
choose a provider, a known model, or an offline start; /model and /login stay available

> use configured provider
  connect a provider
  choose a known model
  continue offline

up/down move  enter choose  r retry catalog  o offline  esc setup options
```

Choose **connect a provider** to sign in. Choose **use configured provider** when an environment variable already holds a key. Choose **continue offline** to start with no provider and sign in later with `/login`.

Replay setup at any time:

```bash
sypi setup
```

SyPi asks for confirmation before it replays a setup you already finished.

## Sign in from the command line

`sypi auth` handles sign-ins without opening a session:

```bash
sypi auth --help
```

```
sypi auth - Manage sign-ins

Usage:
  sypi auth <command>

Commands:
  print-api-key Show API key
  print-bearer-token Show sign-in token
  login        Sign in
  list         List sign-ins
  logout       Sign out

Output: text, json
```

`sypi auth login` takes one API key and nothing else:

```bash
sypi auth login openai --api-key sk-...
```

```
configured openai
```

`sypi auth list` and `sypi auth logout` also accept `--mode json`:

```bash
sypi auth list --mode json
```

```json
{ "schemaVersion": 1, "credentials": [{ "provider": "openai", "type": "api_key" }] }
```

Subscription sign-in needs a browser or a device code, so `sypi auth login` cannot do it. Use `/login` in a session, or first-run setup.

## Where SyPi keeps your credentials

Credentials belong to the active profile. With the shipped default profile,
the store is:

```
~/.sypi/profiles/trusted/auth.json
```

Each profile has a separate `auth.json` and `models.json`, both created with
owner-only permissions. Switching profiles therefore changes the credentials
and model configuration available to the session. Use `--profile <name>` on a
noninteractive auth command when you want to target a profile explicitly.

Credential values are stored as JSON text and are protected by filesystem
permissions. Environment credentials are not copied into the profile and do
not appear in `sypi auth list`. `SYPI_CODING_AGENT_DIR` moves all profile
stores with the state root.

The profile-aware CLI uses the profile `auth.json` path above. SDK callers that
do not provide an explicit profile path use the state-root protected store at
`~/.sypi/credentials.sqlite` when SQLite is available; the file is mode `0600`.

The legacy root `~/.sypi/auth.json` and `~/.sypi/models.json` are caller-owned
compatibility paths. They are used only when an SDK or migration caller
explicitly supplies them; normal sessions and logins do not fall back to
another profile or to those files.

## Providers and how each one signs in

SyPi ships 38 providers. `id` is the name you pass to `sypi auth login` and `/login`.

| Provider              | `id`                     | API key from                                | Subscription sign-in      |
| --------------------- | ------------------------ | ------------------------------------------- | ------------------------- |
| Amazon Bedrock        | `amazon-bedrock`         | AWS credentials — see below                 | —                         |
| Ant Ling              | `ant-ling`               | `ANT_LING_API_KEY`                          | —                         |
| Anthropic             | `anthropic`              | `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` | Claude Pro/Max            |
| Azure OpenAI          | `azure-openai-responses` | `AZURE_OPENAI_API_KEY`                      | —                         |
| Cerebras              | `cerebras`               | `CEREBRAS_API_KEY`                          | —                         |
| Cloudflare AI Gateway | `cloudflare-ai-gateway`  | `CLOUDFLARE_API_KEY` — see below            | —                         |
| Cloudflare Workers AI | `cloudflare-workers-ai`  | `CLOUDFLARE_API_KEY` — see below            | —                         |
| DeepSeek              | `deepseek`               | `DEEPSEEK_API_KEY`                          | —                         |
| Fireworks             | `fireworks`              | `FIREWORKS_API_KEY`                         | —                         |
| GitHub Copilot        | `github-copilot`         | `COPILOT_GITHUB_TOKEN`                      | GitHub Copilot            |
| Google                | `google`                 | `GEMINI_API_KEY`                            | —                         |
| Google Vertex AI      | `google-vertex`          | `GOOGLE_CLOUD_API_KEY` — see below          | —                         |
| Groq                  | `groq`                   | `GROQ_API_KEY`                              | —                         |
| Hugging Face          | `huggingface`            | `HF_TOKEN`                                  | —                         |
| Kimi For Coding       | `kimi-coding`            | `KIMI_API_KEY`                              | Kimi Code (subscription)  |
| MiniMax               | `minimax`                | `MINIMAX_API_KEY`                           | —                         |
| MiniMax CN            | `minimax-cn`             | `MINIMAX_CN_API_KEY`                        | —                         |
| Mistral               | `mistral`                | `MISTRAL_API_KEY`                           | —                         |
| Moonshot AI           | `moonshotai`             | `MOONSHOT_API_KEY`                          | —                         |
| Moonshot AI CN        | `moonshotai-cn`          | `MOONSHOT_CN_API_KEY`                       | —                         |
| NVIDIA                | `nvidia`                 | `NVIDIA_API_KEY`                            | —                         |
| OpenAI                | `openai`                 | `OPENAI_API_KEY`                            | —                         |
| OpenAI Codex          | `openai-codex`           | no API key                                  | OpenAI (ChatGPT Plus/Pro) |
| OpenCode Zen          | `opencode`               | `OPENCODE_API_KEY`                          | —                         |
| OpenCode Zen Go       | `opencode-go`            | `OPENCODE_API_KEY`                          | —                         |
| OpenRouter            | `openrouter`             | `OPENROUTER_API_KEY`                        | OpenRouter OAuth          |
| Qwen Token Plan       | `qwen-token-plan`        | `QWEN_TOKEN_PLAN_API_KEY`                   | —                         |
| Qwen Token Plan CN    | `qwen-token-plan-cn`     | `QWEN_TOKEN_PLAN_CN_API_KEY`                | —                         |
| Radius                | `radius`                 | `RADIUS_API_KEY`                            | Radius                    |
| Together              | `together`               | `TOGETHER_API_KEY`                          | —                         |
| Vercel AI Gateway     | `vercel-ai-gateway`      | `AI_GATEWAY_API_KEY`                        | —                         |
| xAI                   | `xai`                    | `XAI_API_KEY`                               | xAI (Grok/X subscription) |
| Xiaomi                | `xiaomi`                 | `XIAOMI_API_KEY`                            | —                         |
| Xiaomi Token Plan AMS | `xiaomi-token-plan-ams`  | `XIAOMI_TOKEN_PLAN_AMS_API_KEY`             | —                         |
| Xiaomi Token Plan CN  | `xiaomi-token-plan-cn`   | `XIAOMI_TOKEN_PLAN_CN_API_KEY`              | —                         |
| Xiaomi Token Plan SGP | `xiaomi-token-plan-sgp`  | `XIAOMI_TOKEN_PLAN_SGP_API_KEY`             | —                         |
| Z.AI                  | `zai`                    | `ZAI_API_KEY`                               | —                         |
| Z.AI Coding CN        | `zai-coding-cn`          | `ZAI_CODING_CN_API_KEY`                     | —                         |

Seven providers offer a subscription sign-in. Anthropic, OpenRouter, and OpenAI Codex use browser flows; GitHub Copilot, Kimi For Coding, and xAI use device codes; Radius signs in against its gateway.

The built-in Google provider adds Gemini CLI and Antigravity. Its credentials go to the same store as the other built-in providers.

### Anthropic

`ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_API_KEY` do different things. SyPi reads `ANTHROPIC_AUTH_TOKEN` first and sends it as `Authorization: Bearer <token>`. It sends `ANTHROPIC_API_KEY` as an API key.

Choose **Sign in with Claude Pro/Max** from `/login anthropic` to use a Claude subscription. SyPi opens the browser authorization flow and accepts the final redirect URL or code when the loopback callback is unavailable.

### Amazon Bedrock

Bedrock reads AWS credentials rather than one key. `/login amazon-bedrock` offers three routes: a bearer token, a named AWS profile, or the AWS credential chain you already have.

SyPi checks these in order, and uses the first that is set:

1. `AWS_BEARER_TOKEN_BEDROCK`
2. `AWS_PROFILE`
3. `AWS_ACCESS_KEY_ID` with `AWS_SECRET_ACCESS_KEY`
4. `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`
5. `AWS_CONTAINER_CREDENTIALS_FULL_URI`
6. `AWS_WEB_IDENTITY_TOKEN_FILE`

### Google Vertex AI

Vertex takes `GOOGLE_CLOUD_API_KEY`, or Application Default Credentials. `/login google-vertex` offers an API key, Application Default Credentials, or a service account file.

Application Default Credentials need all three of a credentials file, a project and a location. SyPi looks for the file at `GOOGLE_APPLICATION_CREDENTIALS`, and at `~/.config/gcloud/application_default_credentials.json` when that variable is unset. It reads the project from `GOOGLE_CLOUD_PROJECT` or `GCLOUD_PROJECT`, and the location from `GOOGLE_CLOUD_LOCATION`.

### Cloudflare

Both Cloudflare providers need `CLOUDFLARE_API_KEY` and `CLOUDFLARE_ACCOUNT_ID`. AI Gateway also needs `CLOUDFLARE_GATEWAY_ID`. `/login` prompts for each one and stores them together.

## Sign in with an environment variable

Set the variable listed in the table and start SyPi. No sign-in step is needed:

```bash
export OPENAI_API_KEY=sk-...
sypi models list
```

```
provider  model     context  max-out  thinking  images
openai    gpt-5.5   272K     128K     yes       yes
openai    gpt-4.1   1M       32.8K    no        yes
openai    gpt-4o    128K     16K      no        yes
```

A stored credential owns its provider. SyPi reads the environment variable for a provider only when the credential store holds nothing for it. Sign out of a provider to make its environment variable take effect again.

`sypi auth list` reports stored credentials only. A provider configured by an environment variable does not appear there.

## Set a key in models.json

`~/.sypi/profiles/<name>/models.json` can carry a key per provider. SyPi reads
this active-profile file and never writes it.

```json
{
  "providers": {
    "openai": { "apiKey": "!cat /run/secrets/openai_api_key" }
  }
}
```

Three forms work:

| Form                  | Example                                    | What SyPi does                                                          |
| --------------------- | ------------------------------------------ | ----------------------------------------------------------------------- |
| literal               | `"sk-..."`                                 | uses the text                                                           |
| environment reference | `"$MY_OPENAI_KEY"` or `"${MY_OPENAI_KEY}"` | reads the named variable; the provider is unconfigured when it is unset |
| shell command         | `"!cat /run/secrets/openai_api_key"`       | runs the rest of the line and uses its output, cached for the run       |

A stored credential still wins over `models.json`. SyPi does not restrict the permissions of `models.json` — set them yourself before you put a key in it.

## Change a credential

Sign in again. The new credential replaces the old one for that provider:

```bash
sypi auth login openai --api-key sk-new
```

```
configured openai
```

```bash
sypi auth list
```

```
openai	api_key
```

## Remove a credential

```bash
sypi auth logout openai
```

```
removed openai
```

Inside a session, `/logout` lists the providers that have a stored credential and removes the one you pick.

Signing out removes the stored credential and nothing else. Environment variables and `models.json` stay as they are, so a provider configured that way still works after a sign-out.

## Check which credential a provider uses

`sypi auth list` shows what is stored:

```bash
sypi auth list
```

```
No stored credentials
```

`sypi models list` shows which models a configured provider serves, which is the practical test:

```bash
sypi models list
```

```
No models available. Use /login to log into a provider via OAuth or API key, then use /model to select a model.
```

Inside a session, the `/login` provider list marks each provider that is already configured, and names where its credential comes from.

## Work offline

Start a session that makes no startup network calls:

```bash
sypi --offline
```

`--offline` sets `SYPI_OFFLINE=1`. Exporting that variable yourself has the same effect:

```bash
SYPI_OFFLINE=1 sypi models list
```

```
provider  model     context  max-out  thinking  images
openai    gpt-5.5   272K     128K     yes       yes
openai    gpt-4.1   1M       32.8K    no        yes
```

Offline SyPi does not refresh the model catalog over the network at startup or during a session. It uses the catalog it ships with, plus anything it has already saved.

`sypi auth login <provider> --api-key <key>` still works offline. SyPi writes the key to the credential store without calling the provider, so nothing tells you the key is wrong until a model request fails.

A subscription sign-in talks to the provider, so it needs a network whether or not `--offline` is set.

`--offline` does not stop the agent from calling a model. A configured provider still answers.

Put `--offline` after the subcommand, not before it. `sypi models list --offline` runs the command. `sypi --offline models list` sends `models list` to the model as a prompt.

## If sign-in fails

**If the provider name is wrong,** `sypi auth login` says so and exits with status 1:

```
Error: Unknown provider: nosuchprovider
```

Check the `id` column in the table above. `sypi auth login` takes the `id`, not the display name.

**If the provider has no API key at all,** SyPi names the limit:

```
Error: OpenAI Codex does not support api_key login
```

Use `/login openai-codex` in a session instead.

**If the provider needs more than one value,** `sypi auth login` refuses:

```
Error: auth login only supports API-key providers with one secret prompt
```

Amazon Bedrock, Google Vertex AI and both Cloudflare providers ask several questions. Use `/login <provider>` in a session for those.

**If a subscription sign-in stalls in the browser,** open the printed URL yourself. In a session, hold `cmd` on macOS or `ctrl` elsewhere and click it. In first-run setup, press `b` to open a browser, `c` to copy the URL, and `m` for a manual code when the provider asks for one. Press `esc` to cancel and choose another route.

**If an OAuth token expires mid-session,** SyPi refreshes it. SyPi refreshes when less than five minutes of validity remain, and takes a lock so two requests cannot refresh the same token twice. A failed refresh fails the request; SyPi does not fall back to an environment variable behind your back. Run `/login <provider>` again.

**If the active profile's `auth.json` is unreadable,** SyPi reports it rather
than showing an empty credential list. Repair the file or remove it, then sign
in again.

## Next

- [Change the model](../session/change-the-model.md) — pick which model answers, and search the catalog by name
- [The model will not answer](../fix/the-model-will-not-answer.md) — expired tokens, rate limits, and retries
- [Where SyPi keeps your files](../configure/where-sypi-keeps-your-files.md) — every path SyPi reads and writes
