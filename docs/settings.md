# Settings reference

Generated from the settings registry; do not edit. After changing a setting, run
`node_modules/.bin/vitest run -c apps/sypi/vitest.config.ts tests/unit/sypi/config/settings-reference.test.ts -u`.
See [configuration](configuration.md) for the files and layers. A key `group.name` is the key
`name` in the table `[group]`.

## Behaviour

### General: Quit

- `ui.printOnExit` (boolean, default `true`): When the app closes, print the last 10 turns of the conversation (your messages, the replies and one line per tool call) to the terminal so they stay in the scrollback. Off leaves only the resume hint. Nothing is printed for a private session or when output is not a terminal.
- `quit.runtimeWaitMs` (integer, default `1500`; 200 to 60000): Milliseconds quitting waits for the runtime to answer before it gives up on the answer: a quit the runtime cannot answer leaves anyway; a stop it cannot confirm reports that.
- `quit.rememberDefault` (boolean, default `false`): Start the quit dialog with "remember my choice" ticked.
- `quit.printResume` (boolean, default `true`): After SyPi closes, print the command that continues the session. Empty and private sessions print nothing.

### General: Launch

- `launch.resumeLast` (boolean, default `false`): Start in the most recent session of this workspace instead of a new one. Off opens a new session on every launch.
- `launch.quiet` (boolean, default `false`): Start without ceremony: no landing artwork, no intro and no startup chatter on the home page (the folder line and the tip). Overrides the landing, the intro and the home tips.

### General: Updates

- `update.check` (boolean, default `true`): At most once a day, ask the npm registry which version is newest and show a toast when yours is older. Nothing is downloaded or installed; the toast names the command to upgrade yourself. Off makes no request. Offline mode also skips it.
- `startup.changelog` (enum, default `"once"`; one of `"off"`, `"once"`): once shows one toast with the release notes address after SyPi was updated to a different version; off never does.

### General: Project config

- `config.projectWalkUp` (boolean, default `true`; not in project files): Also read `.sypi/*.toml` from the folders above the workspace, up to the repository root (up to your home folder when there is no repository); the nearest folder wins for each key. Files read this way follow the same rules as the workspace's: a setting a project file may not set is ignored there too. Off, only the workspace's own `.sypi` is read.
- `workspace.requireTrust` (boolean, default `false`; not in project files): Ask before SyPi opens a folder for the first time. Until you answer yes, nothing starts there: no git command, no rule file, no plugin. A run with no terminal to ask in stops instead. Each folder is trusted by its own real path (a subfolder asks again); answers are kept in trust/folders.json in the SyPi home.

### General: Reload

- `reload.auto` (boolean, default `true`): Read rule files, skills, saved prompts and their commands, and the plugin list again as soon as they change on disk or in the runtime. Off, nothing is watched and /reload does it when you ask.

### Model: Reasoning effort

- `effort.default` (enum, default `"auto"`; one of `"auto"`, `"default"`, `"low"`, `"medium"`, `"high"`, `"max"`): Reasoning effort a model starts with when it is chosen or cycled to and takes that level; default leaves the model's own. auto rates each prompt with one extra short request to the fast model role (the prompt text goes to that role's provider; waits at most effort.autoTimeoutMs, then the level in use stays) and uses the level it names, up to effort.autoCeiling; without a fast role it makes no request and leaves the level alone. A level you set with /effort or the model page is used as it is, with no extra request.
- `effort.autoCeiling` (enum, default `"high"`; one of `"low"`, `"medium"`, `"high"`, `"max"`): The highest level auto effort may choose, however hard the fast model rates a prompt. Only used while effort.default is auto.
- `effort.autoTimeoutMs` (integer, default `4000`; 500 to 60000): How long auto effort waits for the fast model's rating, in milliseconds, before the prompt goes out on the level already in use. Only used while effort.default is auto.
- `effort.budgets` (object, default `{}`): Thinking budget in tokens per level (low, medium, high, max) for models that take a budget instead of levels; clamped to the model's range.
- `models.omitThinking` (boolean, default `false`): Ask Anthropic's own account not to send thinking text at all (thinking.display omitted), so replies start sooner when you never read it. Only applies while a thinking setting is sent for the model; other providers have no such switch and are unchanged. Pair with Hide thinking. Off by default.

### Model: Fallback

- `models.accountRouting` (enum, default `"off"`; one of `"off"`, `"on"`; not in project files): on: when a model fails on one account, the same model on your other signed-in accounts is tried first (best priority first), skipping disabled accounts and accounts whose subscription usage is within the reserve of its limit, then the fallback chain follows the same skipping. off: only the fallback chain is used.
- `models.accountSelection` (enum, default `"pinned"`; one of `"pinned"`, `"headroom"`; not in project files): pinned: each profile's turns run on the account it is bound to. headroom: each turn runs on the best signed-in account serving the same model (cool short usage window first, then your account priority, measured usage before unmeasured, then the lowest weekly usage), skipping disabled accounts and accounts within the reserve. A conversation stays on its account while that account is healthy. Also applies the same skipping when a turn fails and other accounts are tried.
- `models.accountReservePct` (integer, default `10`; 0 to 99; not in project files): With account routing on, an account whose subscription usage window is this percent or less from its limit (and not yet reset) is skipped as a fallback; 0 skips only an exhausted window.
- `models.accountPolicies` (object, default `[]`; not in project files): Per-account routing rules, used with account routing on: a list of { credential, priority (lower first, default 0), reserve (percent, optional), disabled (default false) }. A disabled account is never used as a fallback.
- `models.contextPromotion` (enum, default `"off"`; one of `"off"`, `"on"`; not in project files): on: when the provider refuses a request because the context is too large, the turn is sent again on the larger-context model named in Context promotion targets instead of compacting the conversation, and the notice names both models. Only a turn that got no reply yet is moved, and never twice. A target that is not signed in or admitted, or whose window is not larger, is skipped and the conversation is compacted as before. The request goes to the target's own account and is billed there. off: the conversation is compacted.
- `models.contextPromotionTargets` (object, default `{}`; not in project files): The model each chosen model is promoted to on a context overflow, with Context promotion on. A key like "codex/gpt-5" or "codex/\*" (provider family and model, or every model of the family): the exact model wins over the wildcard. Value: one { credential, model } runtime reference, the same form as the fallback chain; the request uses that credential.
- `models.fallbackChain` (object, default `[]`; not in project files): Models a turn moves to, in order, when its own model fails before replying: rate limited, out of quota, a server error, unreachable or not available. The message is then sent again on the next model, and the notice says which answered. A turn that already got a reply is never sent again. Each step is { credential, model } runtime references; empty turns this off. After a fallback answered, "Return to chosen model" decides whether the next message tries the chosen model again (next-turn) or stays on the fallback (stay).
- `models.fallbackChains` (object, default `{}`; not in project files): Chains used instead of the fallback chain. A role key (fast, slow, plan, vision, task, memory, commit) covers a side question, handoff summary or background call on that role's model; a role without an entry uses the fallback chain (memory and commit use their own model, else the fast one, but never the fast role's chain). A key like "codex/gpt-5" or "codex/\*" (provider family and model, or every model of the family) covers a main-session turn whose chosen model is that one: the exact model wins over the wildcard, and a model with neither uses the fallback chain. Value: a list of { credential, model } runtime references.
- `models.fallbackRevert` (enum, default `"next-turn"`; one of `"next-turn"`, `"stay"`; not in project files): After a fallback model answered: next-turn tries your chosen model again with the next message; stay keeps the fallback until you switch models or the chain changes.
- `models.fallbackOn` (enum, default `"all"`; one of `"all"`, `"rate-limit"`, `"unavailable"`; not in project files): Which failures move to the next model: rate-limit is a rate limit or exhausted quota; unavailable is a server error, an unreachable provider or a model that is not available; all is both.

### Model: Presets

- `model.presets` (object, default `{}`; not in project files): Named model and reasoning-effort pairs. The Presets list of the model page switches to one, saves and deletes them.

### Model: Model picker

- `models.setAsDefault` (boolean, default `false`): Choosing a model also saves it to the profile, so new sessions start on it.
- `models.confirmDestination` (boolean, default `true`; not in project files): Before the history is sent to a different provider or account after a model switch, say so and ask.
- `models.askReasoning` (boolean, default `true`): After choosing a model that takes reasoning levels, ask which level to use.
- `models.favourites` (string, default `""`): Model ids listed first under Favourites, separated by commas.
- `models.recentCount` (integer, default `3`; 0 to 20): How many recently chosen models are listed under Recent; 0 hides the group.
- `models.signInModels` (string, default `""`): Model the sign-in form starts with per provider, as provider=model pairs separated by commas.
- `models.signInUrls` (string, default `""`; not in project files): Address the sign-in form starts with per provider that asks for one, as provider=address pairs separated by commas (a comma inside an address is written %2C). A remote address still needs your confirmation in the sign-in sheet; the key is never read from here.
- `models.signInAccounts` (string, default `""`; not in project files): Account name the sign-in form starts with per provider, as provider=name pairs separated by commas; others use the starting account name.
- `models.cycleFavourites` (boolean, default `true`): Cycling models by key goes through the favourites when some are set; off cycles through every model.
- `models.recent` (string, default `""`; not in project files): Keys of the models chosen lately, latest first, separated by commas. Kept by the picker.
- `models.providerOrder` (string, default `""`): Providers listed first in the model picker, by name or id, separated by commas; the rest follow in the runtime's order.
- `models.hidden` (string, default `""`): Models kept out of the picker and the cycle key, by id or name, separated by commas. The model in use is always listed.
- `models.cycleOrder` (string, default `""`): Roles whose models the cycle key walks, in this order, instead of the favourites; a role without a model is skipped.

### Model: Picker display

- `models.groupByProvider` (boolean, default `true`): Group the model list by provider.
- `models.showContext` (boolean, default `true`): Show each model's context window.
- `models.showReasoning` (boolean, default `true`): Show the reasoning levels each model takes.
- `models.showVision` (boolean, default `true`): Mark models that read images.
- `models.showCost` (boolean, default `true`): Show each model's price per million tokens when the provider published one.
- `models.pickerWidth` (integer, default `75`; 40 to 240): Width of the model picker in cells; wide enough for a model's name and badges on one line.
- `models.pickerRows` (integer, default `25`; 8 to 60): Rows of the model picker's body, as far as the window allows; the list scrolls inside it.
- `models.detailsWidth` (integer, default `56`; 12 to 120): Width of the details column of the model picker in cells; longer details are cut.
- `models.signInRows` (integer, default `3`; 1 to 100): Providers offered for sign-in in the model picker before anything is typed; typing a name finds the others.
- `models.keyMask` (string, default `"*"`): Character drawn in place of each character of a typed key; pick one that keys never contain.
- `models.maxResults` (integer, default `60`; 5 to 500): Most models the picker lists at once.
- `models.loginDetailsWidth` (integer, default `18`; 8 to 60): Width of the column that names how each provider signs in (browser, API key) in the sign-in list, in cells.

### Model: Routing

- `models.openrouterVariant` (enum, default `"none"`; one of `"none"`, `"nitro"`, `"floor"`, `"online"`, `"exacto"`; not in project files): Routing suffix added to OpenRouter model ids that name none: nitro (fastest), floor (cheapest), online (with web search) or exacto.
- `models.tierOpenai` (enum, default `"unset"`; one of `"unset"`, `"auto"`, `"default"`, `"flex"`, `"priority"`; not in project files): Service tier of OpenAI requests (flex is cheaper and slower, priority is faster and costs more). A model that does not take the tier is sent nothing. Unset sends nothing.
- `models.tierAnthropic` (enum, default `"unset"`; one of `"unset"`, `"auto"`, `"standard_only"`, `"fast"`; not in project files): Service tier of Anthropic requests. fast is the faster-output mode (premium price), sent only to the models that offer it; any other model is sent nothing. Unset sends nothing.
- `models.tierFireworks` (enum, default `"unset"`; one of `"unset"`, `"priority"`; not in project files): Serving path of Fireworks requests. priority sends service\_tier priority: steadier at peak traffic, at a higher price. Fireworks' -fast models are their own path and are sent nothing. Unset sends nothing.
- `models.tierGoogle` (enum, default `"unset"`; one of `"unset"`, `"auto"`, `"default"`, `"flex"`, `"priority"`; not in project files): Service tier of Gemini API requests (flex is cheaper and slower, priority is faster and costs more). Vertex AI ignores it and gets nothing, as does a model that does not take the tier. Unset sends nothing.
- `models.modelTiers` (object, default `{}`; not in project files): Service tier per model id (OpenAI and Gemini: auto, default, flex, priority; Fireworks: priority; Anthropic: auto, standard\_only, fast for the models that offer the faster mode at premium prices), over the provider-wide tier. The model list shows which tiers each model takes; a tier the model does not take is refused and nothing is sent for it.
- `models.fastCommand` (boolean, default `false`): Offer the /fast command, which turns the fast service tier of the model in use on or off (OpenAI, Gemini and Fireworks priority, Anthropic fast mode). Fast tiers cost more. Off by default: with it off /fast does not exist.
- `models.cacheRetention` (enum, default `"short"`; one of `"short"`, `"long"`, `"off"`; not in project files): How long Anthropic and OpenAI keep the start of a request (instructions, tools, earlier messages) cached so a repeat costs less: short is about 5 minutes on Anthropic and 30 minutes on OpenAI (in memory on models before GPT-5.5); long is 1 hour on Anthropic, which costs more to write, and 12 hours on OpenAI (24 hours on GPT-5.5 and earlier models that offer it); off sends no caching fields.
- `models.cacheKeepalive` (boolean, default `false`; not in project files): Keep the Anthropic prompt cache alive with Anthropic's cache\_touch keepalive: a subscription request on the 1-hour cache asks for the keepalive beta and, when the server holds a record for it, the runtime renews that record every 30 seconds while the window is open and the session was active in the last 10 minutes. A refused touch (400/403) or three failures in a row pause it for an hour. The cost of a touch is unconfirmed, so it is off by default. Only Anthropic's subscription account, and only with models.cacheRetention long. The idle re-send ping (models.cacheWarming) stands down while touches run.
- `models.connectionPrewarm` (boolean, default `true`): When a session opens, or you pick a model, open the connection to Anthropic's API host ahead of your first message so that turn skips the DNS, TCP and TLS setup. It sends one HEAD request to https://api.anthropic.com/api/hello with no headers and no credentials (the network.proxy setting applies), at most once every 30 seconds; nothing is billed, and a failure is ignored. Only for Anthropic's Messages and subscription accounts.
- `models.cacheWarming` (boolean, default `false`; not in project files): While you are idle, keep the Anthropic prompt cache of the last request alive by re-sending it shortly before the cache would expire (every ~4.5 minutes on short, ~54 minutes on long) and cutting the reply off at once. Each ping costs a cached read of the whole prompt, about a tenth of its normal price; the next turn then reads the cache instead of rewriting it at 1.25x or 2x. Stops when the session closes, after models.cacheWarmingMaxIdleMinutes without a turn, when a ping misses the cache or fails, or (strategy auto) when the prompt is large. Only Anthropic's own account, and only with models.cacheRetention not off. A note on your next turn says how many pings were sent. Off by default.
- `models.cacheWarmingStrategy` (enum, default `"auto"`; one of `"auto"`, `"keepalive"`): auto stops pinging once the prompt reaches the smaller of models.cacheWarmingCompactPercent of the window and models.cacheWarmingCompactTokens, since a prompt that large is cheaper to compact than to keep paying for; keepalive pings whatever the size. Only used while models.cacheWarming is on.
- `models.cacheWarmingCompactPercent` (integer, default `60`; 1 to 100): Share of the context window, in percent, from which strategy auto stops pinging; the smaller of this and models.cacheWarmingCompactTokens applies.
- `models.cacheWarmingCompactTokens` (integer, default `150000`; 1000 to 10000000): Prompt tokens from which strategy auto stops pinging; the smaller of this and models.cacheWarmingCompactPercent of the window applies.
- `models.cacheWarmingMaxIdleMinutes` (integer, default `30`; 1 to 1440): How long after your last turn pings keep going before the cache is left to expire. With the short cache this is the cap on how many pings an idle session can cost (about one per 4.5 minutes).
- `models.openaiNativeSearch` (enum, default `"auto"`; one of `"auto"`, `"off"`): OpenAI's own Responses service can search the web itself on models that have it built in (GPT-5 and GPT-6 models, gpt-4o, gpt-4.1 except nano). auto: such a request carries OpenAI's web search and leaves out the Web search extension's tool, unless your prompt names a tool ("search for X using tavily"), which keeps that tool. off: the extension's tool is always used. Custom endpoints, xAI and Meta are never changed.
- `models.contextWindows` (object, default `{}`; not in project files): Context window in tokens per model id. A model not listed uses its standard window: the provider's own limit, or 200000 on Anthropic's own account, where a larger one (up to the model's maximum, for example 1000000) is a paid long-context beta that is only turned on when you choose it. Any value up to the standard window is taken (earlier compaction, a smaller bill). A value above the model's maximum, above the standard window on a route that cannot turn on a larger one (Bedrock, Vertex, no reported maximum), or for a model whose limit is unreported is refused, and the turn says so. Kept in the profile.

### Model: Sampling

- `models.temperature` (string, default `""`): Sampling temperature. Not sent to OpenAI reasoning models, which refuse it. Empty sends nothing; only hosts that take it get it.
- `models.topP` (string, default `""`): Nucleus sampling mass. Not sent to OpenAI reasoning models, which refuse it. Empty sends nothing; only hosts that take it get it.
- `models.topK` (integer, default `0`; 0 to 1000): Sample from the K likeliest tokens. 0 sends nothing; only hosts that take it get it.
- `models.minP` (string, default `""`): Least probability, relative to the likeliest token, a token needs. Empty sends nothing; only hosts that take it get it.
- `models.presencePenalty` (string, default `""`): Penalty on tokens already used. Not sent to OpenAI reasoning models, which refuse it. Empty sends nothing; only hosts that take it get it.
- `models.repetitionPenalty` (string, default `""`): Multiplier against repeated tokens. Empty sends nothing; only hosts that take it get it.
- `models.textVerbosity` (enum, default `"unset"`; one of `"unset"`, `"low"`, `"medium"`, `"high"`): How long OpenAI's Responses answers are. Unset sends nothing.

### Model: Providers

- `models.disabledProviders` (string, default `""`): Providers turned off, by id (anthropic, openai, ...), separated by commas. None of their models is listed or offered in a picker, and SyPi stops asking them for their model lists. Accounts stay signed in.
- `models.catalogHintDismissed` (boolean, default `false`): The model picker's hint about the public catalogs is hidden. The note about a provider that lists only its default model stays.
- `models.providerNames` (object, default `{"responses":"OpenAI","generate-content":"Google","messages":"Anthropic","ollama":"Ollama"}`): Provider id to the short name the model picker shows for it (responses: OpenAI). A provider not listed shows its full name.

### Model: Model roles

- `modelRoles.fast` (object, default `{"credential":"","model":"","label":"","effort":""}`; not in project files): Model for quick jobs: side questions, session titles, auto-effort judging and prompt suggestions; also memory and commit work until they have a model of their own. Enter chooses one; an effort in the file pins its reasoning level.
- `modelRoles.slow` (object, default `{"credential":"","model":"","label":"","effort":""}`; not in project files): Model for hard tasks. Enter chooses one; an effort in the file pins its reasoning level.
- `modelRoles.plan` (object, default `{"credential":"","model":"","label":"","effort":""}`; not in project files): Model for plans. Enter chooses one; an effort in the file pins its reasoning level.
- `modelRoles.vision` (object, default `{"credential":"","model":"","label":"","effort":""}`; not in project files): Model for images. Enter chooses one; an effort in the file pins its reasoning level.
- `modelRoles.task` (object, default `{"credential":"","model":"","label":"","effort":""}`; not in project files): Model for subagents. Enter chooses one; an effort in the file pins its reasoning level.
- `modelRoles.memory` (object, default `{"credential":"","model":"","label":"","effort":""}`; not in project files): Model for memory reflection. Enter chooses one; an effort in the file pins its reasoning level.
- `modelRoles.commit` (object, default `{"credential":"","model":"","label":"","effort":""}`; not in project files): Model for commit messages and commit splitting. Enter chooses one; an effort in the file pins its reasoning level.
- `modelRoles.localRoles` (object, default `[]`; not in project files): Roles that stay on a local OpenAI-compatible server (Ollama, LM Studio, llama.cpp) bound to them as a Custom endpoint account. Such a role never uses the profile's own model or the shared fallback chain: when its server is down the job is skipped with one notice, unless a fallback chain for that role is set in models.fallbackChains. Use fast for titles, auto-effort judging and prompt suggestions, memory for reflection.
- `modelRoles.allowRemoteLocal` (boolean, default `false`; not in project files): Let a local-only role use a Custom endpoint that is not on this machine (a confirmed https host). Off keeps local-only roles on loopback addresses.
- `subagents.rolesDirs` (object, default `[]`; not in project files): More folders of agent role files (\*.md with a --- header: name, label, tools, model; the text after it is the role's instructions), by absolute path. Read after the project's .sypi/agents; a role there with the same name wins. A role file never adds a tool or a model beyond what the profile's roles and subagents.allowedModels give. At most 16.

### Model: Provider requests

- `providers.retryMaxAttempts` (integer, default `3`; 0 to 10): Times a model request is sent again after it failed before any reply arrived: a dropped connection, a server error, an overloaded provider, or a rate limit that states a short wait. Nothing is sent again once a reply has started, so no text or tool effect is replayed. 0 never retries.
- `providers.retryBaseDelayMs` (integer, default `1000`; 100 to 60000): Wait before the first retry, in milliseconds; each further retry waits twice as long, with random jitter. A wait the provider states (Retry-After) is used instead.
- `providers.retryMaxDelayMs` (integer, default `30000`; 1000 to 600000): Longest wait before a retry, in milliseconds. A provider that asks for a longer wait is not retried; the request fails, or the subscription pause holds it.
- `providers.streamFirstEventTimeoutSeconds` (integer, default `0`; 0 to 600): Seconds to wait for a model's reply to start before the request is cancelled. A request that never started is sent again like any other failed request. 0 waits for ever.
- `providers.streamIdleTimeoutSeconds` (integer, default `120`; 0 to 600): Seconds a model's reply may go silent once it has started before the request is cancelled with an error. It is not sent again, so no text or tool effect is replayed. Keep-alive lines from the host count as sound. 0 waits for ever.
- `providers.maxInFlight` (integer, default `2`; 1 to 16): Model requests that may be in flight at once; the rest wait their turn. It is never below the number of agents allowed to run at once.
- `providers.maxInFlightByProvider` (object, default `{}`): Requests in flight at once for one provider, as provider id to number (for example ollama-cloud = 1), on top of providers.maxInFlight: a slow or metered provider waits for its own slot while the others go on. A provider not listed has no cap of its own; a cap never raises the overall limit.
- `providers.customFile` (boolean, default `true`): Read your own providers file (providers.json in your SyPi config folder): custom OpenAI-, Anthropic- or Responses-compatible endpoints with their models. The file names where each key comes from (an environment variable or a stored account), never the key itself. Turning this off removes those providers and their accounts; the file is kept.
- `providers.customFilePath` (string, default `""`; not in project files): Absolute path of the providers file; empty uses providers.json in your SyPi config folder. Only your own settings can change it, because the file decides which hosts receive your prompts and which environment variables are read as keys.
- `providers.openaiResponsesWebsockets` (boolean, default `false`): Send turns to the official OpenAI Responses endpoint over one reused WebSocket, chaining each turn from the last when the history only grew. Applies only to an OpenAI API key; the conversation is not stored at OpenAI. Unlike other requests, it does not go through the network proxy. A second request in the session goes the usual way.
- `providers.museCodeStoreResponses` (boolean, default `false`): Ask Meta to store Muse Code responses, so a turn whose connection dropped can be recovered on the host. Stored responses keep prompts and outputs on Meta's side; off sends store:false.

### Model: Package model calls

- `runtime.backgroundModelTokens` (integer, default `256`; 0 to 4096; not in project files): Most tokens one background model call from a package may answer with. 0 refuses every such call. Read when the runtime starts.
- `runtime.backgroundModelSeconds` (integer, default `20`; 1 to 120; not in project files): Seconds one background model call from a package may take before it is stopped. Read when the runtime starts.

### Model: Subscription limits

- `subscription.resumeJitterSeconds` (integer, default `15`; 0 to 600): Largest random delay after the provider's reset time before the runtime resumes by itself.
- `subscription.unstatedBackoffSeconds` (object, default `[30,120,600]`): Seconds to pause a subscription account after each consecutive rate limit whose reply states no reset time or Retry-After; the last step repeats until a request succeeds. An empty list never pauses on such a reply.
- `usage.refreshInterval` (enum, default `"5m"`; one of `"30s"`, `"1m"`, `"5m"`, `"off"`): How often the runtime re-reads each signed-in account's usage and limits from the provider, so a limit is known before a request meets it. Off relies on the limits that replies carry.
- `subscription.autoWait` (boolean, default `true`; not in project files): Pause requests until a subscription usage window or rate limit resets, then resume by itself. Off, the request fails with the provider's rejection instead; you can still retry by hand. Read when the runtime starts.

### Model: Subscription display

- `subscription.enabled` (boolean, default `true`): Show the subscription status segment and the pause banner.
- `subscription.banner` (boolean, default `true`): Show the banner above the composer while a subscription is paused.
- `subscription.countdownFormat` (enum, default `"compact"`; one of `"compact"`, `"clock"`, `"long"`): How the time until resume reads: compact (1h 05m), clock (01:05:00) or long (1 hour 5 minutes).
- `subscription.tickMs` (integer, default `1000`; 250 to 60000): Milliseconds between countdown updates.

### Agent: Turn guards

- `model.loopGuard` (boolean, default `true`; not in project files): Stop a reply that repeats the same block of text over and over, drop it, and tell the model to move on. Read when the runtime starts.
- `model.loopGuardReasoning` (boolean, default `true`; not in project files): Apply the repeating-reply check to the model's reasoning text too, so a reasoning stream stuck on one block is cut off the same way. Needs the repeating-replies setting on. Read when the runtime starts.
- `model.toolLoopGuard` (boolean, default `true`; not in project files): Tell the model when it makes the same tool call with the same arguments several times in a row. Read when the runtime starts.
- `model.toolLoopThreshold` (integer, default `5`; 2 to 100; not in project files): Identical tool calls in a row before the model is told it is looping. Read when the runtime starts.
- `model.streamAbortRetries` (integer, default `1`; 0 to 5; not in project files): How many times a plugin's stream rule may stop a reply mid-stream and have the request made again with the rule told to the model, per turn. 0 stops the reply and ends the turn with a notice instead of retrying. Only matters with a plugin that stops replies, such as stream-rules abort rules. Read when the runtime starts.
- `model.autoRecover` (boolean, default `true`; not in project files): When a reply is empty or its stream is cut off, tell the model to carry on, up to 2 times in a turn, then ask you what to do. Read when the runtime starts.

### Agent: Instructions

- `instructions.append` (string, default `""`; not in project files): Text added to the agent's instructions after the base ones; it never replaces or removes them. Also set by --append-instructions. Read when the runtime starts.
- `prompt.personality` (enum, default `"default"`; one of `"default"`, `"concise"`, `"friendly"`, `"direct"`, `"custom"`; not in project files): One style sentence added to the agent's instructions: concise, friendly or direct, or custom to add your own text from Personality text. Default adds nothing. Read when the runtime starts.
- `prompt.personalityText` (string, default `""`; not in project files): Your own style text (an output style: tone, length, format), added after the base instructions when Personality is custom. It never replaces them. Read when the runtime starts.

### Agent: Todos

- `todos.reminders` (boolean, default `true`; not in project files): When the model stops while todos are still open, remind it to finish them or mark them done or dropped. Each reminder also counts against the profile's continuations per turn. Read when the runtime starts.
- `todos.remindersMax` (integer, default `3`; 0 to 20; not in project files): Most todo reminders sent in one turn. Read when the runtime starts.
- `todos.usage` (enum, default `"balanced"`; one of `"low"`, `"balanced"`, `"high"`; not in project files): How readily the model uses the todo list: low keeps it for long work, balanced is the standard guidance, high plans with it and updates it after every step. Read when the runtime starts.

### Agent: Runtime

- `runtime.toolHeartbeatMs` (integer, default `2000`; 0 to 3600000; not in project files): Interval between elapsed-time updates of a running tool, in milliseconds; 0 turns them off. Read when the runtime starts.
- `runtime.confirmInterrupt` (boolean, default `false`): Esc (or Stop) while an answer is being written first asks for a second press within three seconds, so a stray key does not cut a long turn short.
- `runtime.continueWords` (string, default `""`): Comma-separated words (for example go, continue) that, sent alone after a stop, resume the run with the continue message instead of being sent as typed. Empty sends them as typed.

### Agent: Memory

- `memory.confirmForget` (boolean, default `true`; not in project files): Ask before a memory is forgotten.

### Agent: Memory display

- `memory.showProvenance` (boolean, default `true`): Show where and when each memory was learned.
- `memory.previewLines` (integer, default `3`; 1 to 50): Lines of a memory's text shown in the list.
- `memory.whenFormat` (enum, default `"relative"`; one of `"relative"`, `"absolute"`): Show when a memory was learned as 'two hours ago' or as a date and time.

### Agent: Questions from the agent

- `ask.enabled` (boolean, default `true`): Let the agent stop and ask you a question (a choice or free text) when it cannot go on without a decision. Off: the agent is not offered the tool and decides alone.
- `ask.timeoutSeconds` (integer, default `0`; 0 to 3600): Seconds a question waits before it answers itself with the agent's recommended option. 0 waits until you answer. A question that names its own timeout keeps it.
- `ask.maxTimeoutSeconds` (integer, default `3600`; 0 to 3600): Longest time limit a question of the agent may have, whoever set it; a longer one is lowered to this. 0 turns time limits off: every question waits until you answer.
- `ask.unattendedMinutes` (integer, default `10`; 0 to 1440): Minutes a question that never times out keeps waiting while no SyPi window is attached before it is skipped, so an unattended run does not hang for ever. 0 waits until a window returns.
- `ask.maxRows` (integer, default `24`; 6 to 100): Tallest the question card grows above the composer before it scrolls.
- `ask.maxHeightPercent` (integer, default `60`; 20 to 100): Tallest the question card grows as a share of the terminal height; the options scroll inside it so the question and the buttons stay in view.
- `ask.minRows` (integer, default `11`; 6 to 100): Rows the question card keeps on a short screen, so its question, a few options and its buttons stay in reach even when the share of the screen is smaller.
- `ask.hideComposer` (boolean, default `true`): Hide the message box while a question waits, so the card has the room on a short screen. The draft is kept and the box returns when the question is answered.
- `ask.settingGuardMillis` (integer, default `1000`; 200 to 5000; not in project files): Milliseconds a settings-change card ignores presses after it appears, so keys typed for the message box approve nothing. The card itself is always required.
- `ask.compactBelowRows` (integer, default `30`; 4 to 200): Below this many screen rows the buttons of every card docked above the message box (approval, question, permission, settings change) are one row tall, so the words keep their room.
- `ask.permissionGuardMillis` (integer, default `1000`; 0 to 10000; not in project files): Milliseconds a permission, approval or question card ignores answers after it appears, so keys typed for the message box answer nothing.
- `ask.showDescriptions` (boolean, default `true`): Show the one-line description under each option.
- `ask.showCountdown` (boolean, default `true`): Show the time left on a question that answers itself.
- `ask.showKeys` (boolean, default `true`): Show the key hints under the options.

### Agent: Meta addresses

- `addresses.modelWrites` (enum, default `"read-only"`; one of `"read-only"`, `"allowed"`; not in project files): Whether the model may write through meta addresses. read-only: it only reads them. allowed: it may also message its own agents and same-profile sessions (@agents/\<id\>, @agents/peers/\<id\>), stop its own subagents (@agents/\<id\>/stop), write its own scratch files (@out is a scratch folder for the run) and stop its own background jobs (@jobs/\<id\>). A package's kind is writable only when that package declares address-write and is enabled for the profile. Other profiles' sessions are never writable; settings changes have their own switch below. A run takes this when it starts.
- `addresses.settingsWrites` (enum, default `"ask"`; one of `"ask"`, `"off"`; not in project files): Whether the model may propose changes to your settings by writing @settings/\<key\>, even with model writes off. ask: every change waits for your approval card showing the exact setting and value (decline, until SyPi restarts, or save). off: it can read settings but not propose changes. It can never change credentials, approvals, permissions, redaction, programs or this setting. A run takes this when it starts.
- `addresses.settingApprovalSeconds` (integer, default `600`; 30 to 3600; not in project files): Seconds a settings-change card waits for you before it counts as a refusal and the agent is told nothing changed.
- `addresses.settingMaxValueChars` (integer, default `512`; 64 to 4096; not in project files): Longest new value, in characters, the agent may propose for a setting. A longer proposal is refused before you are asked; structured settings are one line of JSON.
- `addresses.sessionSearchSessions` (integer, default `400`; 1 to 2000): How many of the newest saved sessions an agent's @session search looks through. A search that hits this limit says so.
- `addresses.sessionSearchRecords` (integer, default `4000`; 100 to 20000): How many saved records of each session an agent's @session search reads. A longer session is searched only up to this point, and the search says so.
- `addresses.sessionSearchBudget` (integer, default `16384`; 256 to 65536): Bytes an @session search result may take unless the agent asks for another budget with ?budget=; anything longer is cut.
- `addresses.replyPerMinute` (integer, default `6`; 0 to 60): How many mid-task replies (@reply) the agent may post to you a minute without ending its turn. 0 turns them off. A subagent or an unattended run can never post one.
- `addresses.links` (boolean, default `true`): Draw the meta addresses (@session/\<id\>, @out/\<name\>, @docs/...) in the model's replies as links that open what they name, read-only. Off: they stay plain text.
- `addresses.linkStyle` (enum, default `"underline"`; one of `"underline"`, `"accent"`, `"quiet"`): How links in replies look (addresses and web links). underline: the default. accent: accent colour. quiet: normal text colour until hovered.

### Agent: Background jobs

- `jobs.enabled` (boolean, default `true`): Show the jobs tray and its status segment, and open job output; commands the agent runs in the background keep running when off.
- `jobs.maxRows` (integer, default `6`; 1 to 50): Jobs the tray lists before it summarises the rest.
- `jobs.hideFinishedSeconds` (integer, default `300`; 0 to 86400): Seconds a finished job stays in the tray; 0 keeps it until the session ends.
- `jobs.showTail` (boolean, default `true`): Show the newest lines of each job's output under it.
- `jobs.tailLines` (integer, default `2`; 1 to 10): Lines of output the preview under each job shows.
- `jobs.showElapsed` (boolean, default `true`): Show how long each job has run.
- `jobs.tickMs` (integer, default `1000`; 100 to 60000): Milliseconds between redraws of the running time of active jobs.
- `jobs.segmentWhenIdle` (boolean, default `false`): Keep the status segment with nothing running (it reads 0) instead of hiding it.
- `jobs.stopWithRun` (boolean, default `true`; not in project files): Stopping a run also stops the background commands it started; off lets them keep running until they end or SyPi closes. Applies at once.
- `jobs.autoDeliver` (boolean, default `true`; not in project files): Tell the agent when a background command ends, and pass on output lines it asked to watch for, without a wait call; off leaves the agent to call wait. Applies at once.
- `jobs.autoBackgroundSeconds` (integer, default `20`; 0 to 3600; not in project files): A command the agent runs in the foreground that is still going after this many seconds moves to the background as a job, and the agent is told its job id; 0 keeps every command in front. Applies at once.
- `jobs.watchMaxLines` (integer, default `20`; 1 to 200; not in project files): Most output lines of one job that are sent to the agent because they matched the pattern it asked to watch; after that the job stays silent. Applies at once.
- `jobs.watchIntervalSeconds` (integer, default `10`; 1 to 300; not in project files): Least seconds between two messages of watched output lines from one job; lines in between are sent together. Applies at once.

### Agent: Job colours

- `jobs.colorRunning` (enum, default `"accent"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a job that is running.
- `jobs.colorDone` (enum, default `"success"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a job that is done.
- `jobs.colorFailed` (enum, default `"danger"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a job that is failed.
- `jobs.colorCancelled` (enum, default `"subtle"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a job that is cancelled.
- `jobs.colorTimedOut` (enum, default `"warning"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a job that is timed\_out.
- `subagents.colorQueued` (enum, default `"subtle"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of an agent that is queued.
- `subagents.colorRunning` (enum, default `"accent"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of an agent that is running.
- `subagents.colorStopping` (enum, default `"warning"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of an agent that is stopping.
- `subagents.colorCompleted` (enum, default `"success"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of an agent that is completed.
- `subagents.colorFailed` (enum, default `"danger"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of an agent that is failed.
- `subagents.colorStopped` (enum, default `"subtle"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of an agent that is stopped.
- `subagents.colorUnknown` (enum, default `"warning"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of an agent that is unknown.

### Agent: Job viewer

- `jobs.viewBytes` (integer, default `16384`; 1024 to 262144): Bytes of a job's newest output its viewer loads.
- `jobs.viewMaxRows` (integer, default `14`; 3 to 100): Lines of output the viewer shows at once; it follows the end while the job runs.
- `subagents.viewMessages` (integer, default `40`; 1 to 200): Newest messages of an agent its live view shows (it scrolls).

### Agent: Interrupted work

- `leftovers.enabled` (boolean, default `true`): Show a card for isolated child worktrees an interrupted runtime left with unsettled changes.

### Agent: Isolation

- `subagents.worktreeBase` (string, default `""`; not in project files): Absolute folder that holds isolated agents' repository copies. Empty uses SyPi's own state folder. At start, copies there that an earlier SyPi run left behind for this repository are removed if unchanged or offered to apply or discard; nothing else in the folder is touched.
- `subagents.worktreeOnExit` (enum, default `"settled-removed"`; one of `"settled-removed"`, `"keep-all"`): Remove when the run ends: an isolated copy nobody applied is deleted when the run that started it ends. Keep all: it is kept; the next start offers one that holds changes to apply or discard and leaves unchanged ones in place.
- `subagents.isolatedCommands` (enum, default `"deny"`; one of `"deny"`, `"ask"`; not in project files): ask: an isolated agent may run commands in its own copy of the repository; each command asks you first, the card says it runs in the agent's copy, and no remembered approval covers it. deny: isolated agents run no commands.
- `subagents.isolationBackend` (enum, default `"git-worktree"`; one of `"git-worktree"`, `"copy-on-write"`; not in project files): How an isolated agent's copy is made. git-worktree: a git worktree and branch. copy-on-write: a copy-on-write checkout made by the ovnfs tool, which also works outside git and opens without copying; it must be installed (SyPi never installs it) and is recommended when it is found on your PATH.
- `ovnfs.path` (string, default `""`; not in project files): The ovnfs executable used when subagents.isolationBackend is copy-on-write. Empty looks for ovnfs on your PATH. A path that is not an executable file makes copy-on-write unavailable (no other ovnfs is tried).

### Agent: Fallbacks

- `subagents.fallbacks` (object, default `{}`; not in project files): Models an agent role falls back to, in order, when its own model errors or is rate limited. Key: role id; value: a list of { credential, model } runtime references.

### Agent: Hub

- `subagents.hubTree` (boolean, default `true`): List an agent's own helpers indented beneath it in the agents list.
- `subagents.hubFilter` (boolean, default `true`): Show a filter box in the agents list (matches name, state and model).
- `subagents.hubInbox` (boolean, default `true`): Count the messages other agents left for the session (@agents/inbox) in the agents list; the count clears when the list closes.
- `subagents.hubSteering` (boolean, default `true`): Show a steering box on a running agent's view. What you type is sent to the main agent as a request to pass it on to that agent (needs the model's address writes to be allowed).
- `subagents.directSteer` (boolean, default `false`): Send what you type in an agent's Steer box straight to that agent, as a message from you that it reads at its next step, instead of asking the main agent to pass it on. It never interrupts a request in progress; a finished agent is revived with its Revive button, not by a message.

### Agent: Models

- `subagents.allowedModels` (object, default `[]`; not in project files): Models an agent may pick when it delegates, by credential and model reference, each with the efforts it may ask for, e.g. \[{ credential = "work", model = "small", efforts = \["low"\] }\]. Empty means agents never choose a model. A choice above subagents.maxEffort is refused.
- `subagents.maxEffort` (enum, default `"high"`; one of `"none"`, `"minimal"`, `"low"`, `"medium"`, `"high"`, `"xhigh"`, `"max"`; not in project files): Highest reasoning effort an agent may ask for when it delegates to one of the approved models; a higher request is refused.

### Agent: Pool

- `subagents.parallel` (integer, default `4`; 1 to 16): Agents that run at once; a call that starts more queues the rest.
- `subagents.isolation` (boolean, default `true`): Let an agent work in its own copy of the repository when its task asks for isolation. Off refuses such a task.
- `subagents.autoApply` (boolean, default `false`; not in project files): Merge an isolated agent's changes into your files, left uncommitted, as soon as it completes, without waiting for the apply request you would approve. A change that does not fit the current files stays in its copy.
- `subagents.maxRuntimeSeconds` (integer, default `0`; 0 to 86400): Seconds an agent may run before it is stopped; 0 sets no limit.
- `subagents.maxBackground` (integer, default `3`; 0 to 16): Agents the model may start in the background at once (it carries on while they work and their results arrive as messages). 0 turns background agents off.
- `subagents.maxDetached` (integer, default `0`; 0 to 16): Agents the model may start detached at once: they keep working after the turn that started them ends, until the session stops or you stop them, and their result arrives later as a message. Revived agents count too (revive always allows one). 0 turns detached agents off.
- `subagents.revive` (boolean, default `true`): Let a finished or stopped agent be revived from its saved transcript with the Revive button or the model's agent-revive and agent-message tools (the tools go through your usual tool approval). A revived agent keeps its own role, model and permissions and never gains more. Never happens by itself after a crash.
- `subagents.directorMode` (boolean, default `false`): The model coordinates several detached agents instead of doing the work itself: it assigns tasks, messages workers and collects their results. Adds that instruction to the delegate tool; needs subagents.maxDetached above 0.
- `subagents.structured` (boolean, default `true`): Let the model ask an agent for a structured answer (an output schema). The answer is checked and the agent gets one retry. Off ignores the schema.
- `subagents.delegation` (enum, default `"balanced"`; one of `"low"`, `"balanced"`, `"high"`): How readily the model hands work to agents: low only for large separate work, balanced adds no guidance, high for every separable piece.
- `subagents.autoApprove` (boolean, default `false`): Skip the approval prompt when the model delegates, messages, revives or collects agents (delegate-tool, agent-message, agent-revive, agent-collect). Each helper is model-billed. Applying a helper's changes (delegate-apply) and anything that asks on every call still ask. Agents' own file, command and MCP approvals still ask. Read on each request, so turning it off prompts again at once; an "allow for the session" answer already given lasts until that session ends.

### Agent: Tray

- `subagents.enabled` (boolean, default `true`): Show the agents tray and its status segment.
- `subagents.maxRows` (integer, default `6`; 1 to 50): Agents the tray lists before it summarises the rest.
- `subagents.hideFinishedSeconds` (integer, default `120`; 0 to 86400): Seconds a finished agent stays in the tray; 0 keeps it until the session ends.
- `subagents.showModel` (boolean, default `true`): Show the model that serves each agent.
- `subagents.showIntent` (boolean, default `true`): Show what each running agent says it is doing.
- `subagents.showElapsed` (boolean, default `true`): Show how long each agent has run.
- `subagents.tickMs` (integer, default `1000`; 100 to 60000): Milliseconds between redraws of the running time of active agents.

### Tools and permissions: Permissions

- `grants.listLimit` (integer, default `50`; 1 to 1000): Most permissions listed before "and more".
- `grants.showRevoked` (boolean, default `false`): List revoked permissions too, with their status; off, a revoked permission leaves the list.
- `grants.allowForgetAll` (boolean, default `true`): Show "Forget all remembered approvals" in Permissions; it always asks first.

### Tools and permissions: Command rules

- `grants.commandDeny` (string, default `""`; not in project files): Commands the agent is always refused, even where a permission or Approve all would allow them. Each entry is the start of a command: a program and its first arguments, such as "git push" or "rm -rf"; there are no wildcards or regular expressions. A bare program name matches it from any folder. A script run with sh, bash or zsh -c is checked piece by piece. Add " =\> reason" after an entry, such as "git push =\> open a pull request instead", and the agent is shown that reason when the entry refuses a command; a reason cannot contain a comma. Read when the runtime starts.
- `grants.commandAsk` (string, default `""`; not in project files): Commands that always go to a person, even where a remembered permission or Approve all would allow them (a critical command, shown as such). Each entry is the start of a command: a program and its first arguments, such as "git push" or "kubectl apply"; there are no wildcards or regular expressions. A bare program name matches it from any folder. A script run with sh, bash or zsh -c is checked piece by piece. A command that also matches Commands always refused is refused. Read when the runtime starts.

### Tools and permissions: Path rules

- `permissions.deniedPaths` (string, default `"~/.ssh,~/.aws,~/.gnupg"`; not in project files): Folders and globs the agent can never read, change or run a command in, whatever a permission or approval mode says. A relative entry is under the workspace, ~ is your home folder, an absolute path is used as it is; a folder covers everything below it, \* ? \[a-z\] and \*\* work in globs, and a name with no / matches at any depth. Links are followed first, so a link into a denied folder is refused too. Denied files are left out of listings and searches. Entries are separated by commas, so a glob cannot use {a,b}. Read when the runtime starts.
- `permissions.envFiles` (enum, default `"ask"`; one of `"ask"`, `"allow"`, `"deny"`; not in project files): What happens when the agent reads, edits or writes a secret file (.env, .env.\<name\>, \<name\>.env, .envrc, .netrc, .npmrc, .pypirc, .git-credentials, Docker config, kubeconfig, private keys and \*.pem, \*.key, \*.p12, \*.pfx; names ending .example, .sample, .template or .dist are templates and are left alone) with the file tools. "ask" asks you each time with Yes, No, Always and Never; Always and Never are remembered by the runtime and stop the question (delete settings/env-files.json in the runtime state folder to be asked again). "allow" and "deny" never ask and win over a remembered answer. With no one to ask, the file is refused. Commands that read such a file are not covered. Read when the runtime starts.
- `tools.approval` (string, default `""`; not in project files): Per-tool rule: a tool-name glob set to allow, ask or deny. deny refuses the call and tells the model why; ask has you approve each call, even for a tool that would not ask; allow changes nothing, so a safety refusal or an approval the call already needs still applies. Names: a built-in tool by its name (command, read, write), an MCP tool as mcp.\<server\>.\<tool\>, a plugin tool as \<package\>.\<tool\>. \* and ? are wildcards; the rule with the most literal characters wins, and a tie goes to the later entry. Entries are separated by commas. Read when the runtime starts.

### Tools and permissions: Tools

- `runtime.parallelReads` (boolean, default `true`; not in project files): Run the read-only tool calls of one turn (read, search, workspace search, glob, skill resources) at the same time; results keep the order of the calls. Edits, writes, commands and approvals always run one after another. Read when the runtime starts.
- `tools.listMaxEntries` (integer, default `200`; 10 to 2000; not in project files): Most entries a read of a directory lists; the rest are counted and marked cut. Read when the runtime starts.
- `read.imageMaxBytes` (integer, default `600000`; 16384 to 675000; not in project files): Largest png, jpg or webp image file a read returns to the model; a larger file is refused (a tool result must fit one 1 MiB conversation record, so the limit tops out at 675000). Images are returned only when the profile does not withhold images. Read when the runtime starts.
- `pdf.pageImages` (enum, default `"auto"`; one of `"off"`, `"auto"`, `"always"`; not in project files): Whether reading a PDF also returns its pages as images (needs pdftoppm from poppler; the text is always read). off: text only. auto: images only for pages with no text layer, such as scans. always: the first pdf.maxImagePages pages. Images reach the model only when the provider takes images in tool results and the profile does not withhold them. Read when the runtime starts.
- `pdf.maxImagePages` (integer, default `4`; 1 to 10; not in project files): Most page images one PDF read returns. The images also share the read.imageMaxBytes limit; pages that do not fit are left out and the result says so. Read when the runtime starts.
- `pdf.imageScale` (integer, default `150`; 25 to 300; not in project files): Size of a PDF page image as a percentage of 72 dpi (150 renders at 108 dpi). A page that exceeds the image size limit is retried at half this size. Read when the runtime starts.
- `search.regex` (boolean, default `true`; not in project files): Let workspace search take a regular expression as well as literal text. Off refuses a regular-expression search. Read when the runtime starts.
- `search.gitignore` (boolean, default `true`; not in project files): Whether workspace search and glob leave out files git ignores when the call does not say. Outside a git repository nothing is ignored. Read when the runtime starts.
- `tools.globMaxResults` (integer, default `200`; 1 to 1000; not in project files): Most paths one glob call returns; the call may ask for fewer. Read when the runtime starts.
- `tools.globTimeoutSeconds` (integer, default `10`; 1 to 60; not in project files): Seconds one glob call may spend walking the workspace before it returns what it has, marked cut. Read when the runtime starts.
- `tools.maxLineChars` (integer, default `2000`; 80 to 100000; not in project files): Longest line, in characters, shown in file reads, search results and command output; a longer line is cut and marked with how many characters were left out. Read when the runtime starts.
- `tools.outputInlineBytes` (integer, default `51200`; 4096 to 1048576; not in project files): Bytes of one command output stream shown to the agent; a longer one keeps its start and end, and the whole output stays readable through its @out address. Read when the runtime starts.
- `tools.outputInlineLines` (integer, default `3000`; 10 to 100000; not in project files): Lines of one command output stream shown to the agent before its middle is left out and the rest is read through its @out address. Read when the runtime starts.
- `tools.outputMaxBytes` (integer, default `16777216`; 65536 to 67108864; not in project files): Bytes of one command output stream kept to be read back through its @out address; a larger one keeps its start and end. Read when the runtime starts.
- `runtime.readMaxBytes` (integer, default `65536`; 4096 to 262144; not in project files): Largest slice of a file one read returns, and the largest file the agent may edit. Read when the runtime starts.
- `runtime.withholdTools` (string, default `""`; not in project files): Tools the agent is never offered, whatever it is allowed; hiding command also hides wait. Read when the runtime starts.
- `runtime.toolIntent` (boolean, default `true`; not in project files): Let the agent add a short sentence on why it calls a tool, shown with the call. Read when the runtime starts.
- `runtime.toolDescriptionOverrides` (object, default `{}`; not in project files): Replaces what the model is told a tool does, by tool name (read, edit, write, search, workspace\_search, command, read\_skill\_resource), up to 4096 characters each. A description that contains your credential is refused. Read when the runtime starts.
- `runtime.originalRetentionDays` (integer, default `7`; 1 to 365; not in project files): Days stored originals of command output and edits are kept before the first time a client saves its own retention; that saved value then wins. Read when the runtime starts.
- `tools.allowed` (string, default `""`; not in project files): The only tools the agent is offered; empty offers all of them. Tools left out are withheld, and leaving out command also withholds wait. Also set by the permissions page and --tools. Read when the runtime starts.
- `runtime.allowFiles` (string, default `"."`; not in project files): The workspace directory the agent may ask to read and edit files in; each use still asks you first. Empty gives the agent no file tools. Read when the runtime starts.
- `runtime.allowFileWrites` (string, default `"."`; not in project files): The workspace directory the agent may ask to create or replace files in; each use still asks you first. Empty offers no file creation. Read when the runtime starts.
- `runtime.allowCommands` (string, default `"/bin/sh"`; not in project files): Turns the agent's command tool on: empty gives it none, and a listed program that does not exist is skipped. This does not limit what runs: the agent may ask for any other program, and a shell such as /bin/sh (Git for Windows' bash on Windows) runs whatever its script names. To refuse a command, add a deny pattern. Read when the runtime starts.
- `runtime.commandApproval` (enum, default `"always-ask"`; one of `"always-ask"`, `"auto-approve"`, `"approve-all"`; not in project files): A command runs unasked only when you have saved a permission for it (Always allow); every other command waits for you, in all three modes. With a saved permission, Always ask and Approve all run it, and Auto-approve lets the runtime's reviewer check it first. Approve all also answers the permission requests of a provider's own agent without asking. Critical commands (deleting a system or home folder, wiping a disk, force-pushing, deleting remote branches, shutting down) always ask. Read when the runtime starts.

### Tools and permissions: Commands

- `command.timeoutMax` (integer, default `300`; 1 to 300; not in project files): Longest time limit, in seconds, the agent may ask for on one command (timeoutSeconds); a larger request is lowered to this. A command that names no time uses the command time limit. Read when the runtime starts.
- `runtime.commandTimeoutSeconds` (integer, default `30`; 1 to 300; not in project files): Seconds a command may run before it is stopped. Read when the runtime starts.
- `runtime.commandIdleSeconds` (integer, default `0`; 0 to 300; not in project files): Seconds a foreground command may write nothing before it is stopped with "stopped: no output for N s". 0 turns the limit off. Background commands are not stopped for silence. Read when the runtime starts.
- `runtime.commandPrefix` (string, default `""`; not in project files): A program, with any arguments, that every command the agent runs is started behind, for example `nice -n 10`. Found on the PATH when the runtime starts; there is no quoting. Personal settings only: a project file cannot set it. Read when the runtime starts.
- `runtime.commandEnvPass` (string, default `""`; not in project files): Names of SyPi's own environment variables (such as HOME) that commands the agent runs start with, besides PATH; PATH leaves out directories inside the workspace unless you list it here. Names containing KEY, TOKEN, SECRET, PASSWORD, CREDENTIAL, AUTH or COOKIE are refused. The variables are not part of what an approval shows. Read when the runtime starts.
- `runtime.backgroundCommands` (boolean, default `true`; not in project files): Let the agent start commands that keep running while it works, and wait for them. Off removes background mode and the wait tool. Read when the runtime starts.
- `runtime.maxRunningJobs` (integer, default `8`; 1 to 64; not in project files): Background commands that may run at once; the agent is refused another until one ends. Read when a background command starts.
- `runtime.jobOutputBytes` (integer, default `1048576`; 4096 to 8388608; not in project files): Bytes of output kept per background command; the oldest bytes leave first. Read when a background command starts.
- `runtime.jobDeadlineMinutes` (integer, default `60`; 1 to 1440; not in project files): Minutes a background command may run before it is stopped. Read when a background command starts.
- `runtime.waitDefaultSeconds` (integer, default `60`; 1 to 3600; not in project files): Seconds the wait tool waits when the agent names no time; never above the wait limit. Read when the runtime starts.
- `runtime.waitMaxSeconds` (integer, default `600`; 10 to 3600; not in project files): Longest wait the agent may ask the wait tool for. Read when the runtime starts.
- `runtime.sandbox` (enum, default `"off"`; one of `"off"`, `"workspace"`, `"readonly"`, `"auto"`; not in project files): Run commands in an operating-system sandbox; it uses sandbox-exec on macOS and bubblewrap (bwrap) on Linux. "workspace" lets commands read broadly but write only in the workspace (the copy, for an isolated subagent), temp folders and cache folders (~/.cache, ~/.npm, ~/Library/Caches); when the tool is missing, commands are refused rather than run unsandboxed. "readonly" lets commands read broadly but write only in temp and cache folders: not in the workspace and not in git directories (so git cannot commit); a missing tool refuses commands too. The sandbox is tried once when the runtime starts; a tool that is installed but cannot work counts as missing. "auto" is "workspace" where the sandbox works and runs commands unsandboxed, with a notice, where it does not (or on another platform); with runtime.sandboxNetwork "block" it refuses them instead. A sandboxed command cannot read SyPi's own folder and state (scratch files, skills and installed plugins stay readable) or runtime.sandboxHiddenFolders. With "workspace", git can commit, but .git/hooks and .git/config stay read-only. Plain folder and file entries of permissions.deniedPaths are hidden from commands; globs are not. Reads are not restricted, nor is the network unless runtime.sandboxNetwork says so, and services reachable by socket or Mach lookup can still act for a command. Background jobs are sandboxed too. Read when the runtime starts.
- `runtime.sandboxNetwork` (enum, default `"allow"`; one of `"allow"`, `"block"`; not in project files): Whether sandboxed commands may use the network. "block" gives them none: sandbox-exec denies network access, bubblewrap unshares the network namespace. The SSH agent is hidden too. Sockets of services that could act for a command (Docker, Podman, and on Linux D-Bus and systemd) are hidden whatever this says; other Unix sockets may stay reachable. It has no effect when runtime.sandbox is off; with "auto" and no working sandbox, commands are refused. Read when the runtime starts.
- `runtime.sandboxGitOverSsh` (boolean, default `false`; not in project files): Lets sandboxed commands read ~/.ssh, so git can push and fetch over ssh with your key files. Read when the runtime starts.
- `plugins.sandbox` (boolean, default `true`; not in project files): Run plugins other than the official ones in an operating-system sandbox (sandbox-exec on macOS, bubblewrap on Linux), each in a process of its own. One that declares no direct use of this computer gets no network and no files but its own package and state; a declaration opens only its kind. Such a plugin does not start when the sandbox cannot. Has no effect on Windows, which has no sandbox. Read when the runtime starts.
- `runtime.commandSplitAnd` (boolean, default `false`; not in project files): Check "sh -c 'a && b'" (also bash and zsh) piece by piece: it runs without asking when a remembered permission covers every piece. Any piece without one, and any script with ;, |, a redirection, $( ), a backtick, a variable or a wildcard, asks as one command. Read when the runtime starts.
- `runtime.commandNonInteractive` (boolean, default `true`; not in project files): Start the agent's commands with no pager, no editor, no git or ssh password prompt, no colour and TERM=dumb, so none can wait for input that never comes. Variables you pass (runtime.commandEnvPass) win. The command tool's nonInteractive field overrides this per call. Read when the runtime starts.
- `runtime.commandDirenv` (boolean, default `false`; not in project files): Load the .envrc nearest a command's directory through direnv (installed, and approved with "direnv allow") before the agent's command runs there. You are asked once per .envrc; a blocked file is reported and not loaded. Values of credential-named variables are masked in everything shown or stored. Read when the runtime starts.

### Tools and permissions: Command review

- `runtime.commandReviewerProvider` (enum, default `"off"`; one of `"off"`, `"anthropic-messages"`, `"google-generate-content"`, `"openai-responses"`; not in project files): A model that rates each command's risk before the approval runs; needs a model and a credential below. Read when the runtime starts.
- `runtime.commandReviewerModel` (string, default `""`; not in project files): Reference of the model that reviews commands. Read when the runtime starts.
- `runtime.commandReviewerCredential` (string, default `""`; not in project files): Reference of the stored credential the reviewer uses; never the secret itself. Read when the runtime starts.
- `runtime.commandReviewerMaximumRisk` (enum, default `"moderate"`; one of `"low"`, `"moderate"`, `"high"`, `"critical"`; not in project files): Highest risk the reviewer may clear without asking you. Read when the runtime starts.

### Tools and permissions: Git guard

- `runtime.gitGuard` (boolean, default `false`; not in project files): Refuse git stash, reset --hard, clean, restore and checkout over uncommitted changes in a main checkout; a linked worktree is not guarded. Commands on the allow list below pass; commands on the deny list are refused in a main checkout even when it is clean. Read when the runtime starts.
- `runtime.gitGuardAllow` (string, default `""`; not in project files): Git commands the guard lets through, written without "git" (such as "stash list" or "checkout -b"). Read when the runtime starts.
- `runtime.gitGuardDeny` (string, default `""`; not in project files): Git commands the guard always refuses in a main checkout, written without "git" (such as "rebase" or "branch -D"). The deny list wins over the allow list. Read when the runtime starts.

### Tools and permissions: Network

- `network.proxy` (string, default `""`; not in project files): Send provider, web, plugin and MCP requests through this HTTP or HTTPS proxy (https goes through a CONNECT tunnel). Empty uses HTTPS\_PROXY, HTTP\_PROXY and NO\_PROXY from the environment (lower case wins); "off" ignores them. NO\_PROXY applies to a proxy set here too, and loopback addresses never use a proxy. A user name and password in the address are sent to the proxy only and never shown in messages. Read when the runtime starts.

### Tools and permissions: Edit formats

- `edits.profileFormats` (object, default `{}`): Edit format a profile's models use, by profile id: whole, patch, hashline or replace. A model entry below wins over this.
- `edits.modelFormats` (object, default `{}`): Edit format by model id fragment (case-insensitive, the longest match wins), e.g. gpt = "patch". Models not listed here or on the profile use the built-in table.
- `edits.readLineNumbers` (boolean, default `false`): Number the lines of every file the agent reads under the whole, patch and replace formats (hashline always shows anchored line numbers). The numbers are display only: the agent is told to leave them out of what it writes. Applies from the next run.
- `edits.fuzzy` (boolean, default `true`; not in project files): When a patch, patchset or replace edit finds no exact match, accept a single place whose lines match ignoring whitespace (see the threshold). Several such places still refuse the edit. Applies from the next run.
- `edits.fuzzyThreshold` (integer, default `95`; 50 to 100; not in project files): Percent of an edit's lines that must match, ignoring whitespace, for fuzzy matching to accept a place. At the default every line must match in blocks up to 19 lines; longer blocks may differ by a few lines.
- `edits.requireRead` (boolean, default `true`; not in project files): Refuse a patch, patchset, hashline or replace edit of lines the agent has not read this session, or that changed since it read them. Whole-file edits and writes are not checked. Applies from the next run.
- `edits.generatedNudge` (enum, default `"both"`; one of `"none"`, `"lockfiles"`, `"headers"`, `"both"`; not in project files): Generated files the agent is warned about when it edits or writes them: none, lockfiles (package-lock.json, Cargo.lock and the like), headers (a header such as @generated or DO NOT EDIT in the first lines) or both. The edit still asks for approval and the agent is told to change the source or generator instead. A kind blocked by edits.generatedBlock is refused instead. Applies from the next run.
- `edits.generatedBlock` (enum, default `"none"`; one of `"none"`, `"lockfiles"`, `"headers"`, `"both"`; not in project files): Generated files whose edits and writes are refused outright: none, lockfiles, headers or both (see edits.generatedNudge for what each means). Applies from the next run.

### Tools and permissions: Unattended approvals

- `approvals.unattendedMinutes` (integer, default `60`; 0 to 1440; not in project files): Minutes a run that waits for an approval keeps waiting while no SyPi window is attached (after you quit and keep it running) before the approval is cancelled and the runtime exits. 0 waits until a window returns.

### Tools and permissions: Change-by-change approval

- `approvals.reviewEnabled` (boolean, default `true`): Offer keeping or dropping each change of an edit approval on its own when the edit has several.
- `approvals.reviewDefault` (enum, default `"all"`; one of `"all"`, `"none"`): Which changes start out kept when a review opens: all of them or none.
- `approvals.reviewMinHunks` (integer, default `2`; 2 to 50): Fewest separate changes an edit needs before it is offered change by change.
- `approvals.reviewEdit` (boolean, default `true`): Let a kept change's new text be rewritten before it is applied.

### Input and completion: Behaviour

- `composer.autoFocus` (boolean, default `true`): Put the cursor in the composer when SyPi starts, so typing goes straight to the message.
- `composer.bareExit` (boolean, default `true`): Sending exit, quit or q as the very first message of a session quits instead of messaging the model.

### Input and completion: Completion

- `composer.completionRows` (integer, default `6`; 1 to 20): Most rows a completion popover shows at once.
- `composer.minimalCompletionRows` (integer, default `9`; 1 to 20): Most rows the Minimal slash menu shows at once; it scrolls around the chosen row and draws a scroll bar when there are more.
- `composer.completionMatch` (enum, default `"fuzzy"`; one of `"fuzzy"`, `"prefix"`): How typed text filters slash commands (/).
- `composer.slashEnabled` (boolean, default `true`): Complete commands while typing the command prefix.
- `composer.slashMaxResults` (integer, default `50`; 1 to 500): Most commands the popover collects; it shows Popover rows of them at once.
- `composer.argEnabled` (boolean, default `true`): Complete the argument of a command as you type it: models, themes, folders, reasoning levels and MCP servers.
- `composer.argMaxResults` (integer, default `50`; 1 to 500): Most values the argument popover collects.
- `composer.modelEnabled` (boolean, default `true`): Typing the model prefix in a prompt completes to a model; picking one approves it for helpers and sub-agents of this session only. It never changes the model, provider or billing of the main conversation.

### Input and completion: History

- `composer.historySize` (integer, default `100`; 0 to 10000): Sent prompts remembered per session for Up/Down recall; 0 turns recall off.
- `composer.keepClearedDraft` (boolean, default `true`): After one edit wipes a draft (select all, then delete or cut), Up in the empty composer brings the text back before it recalls sent prompts.

### Input and completion: Files

- `composer.maxMentions` (integer, default `16`; 1 to 200): Most files one prompt attaches through mentions; further mentions stay as typed text only.
- `composer.fileEnabled` (boolean, default `true`): Complete file and folder mentions while typing the mention prefix.
- `composer.fileMaxResults` (integer, default `50`; 1 to 500): Most files and folders the mention popover collects.
- `composer.fileMatch` (enum, default `"fuzzy"`; one of `"fuzzy"`, `"prefix"`): How typed text filters workspace paths.

### Input and completion: References

- `composer.refEnabled` (boolean, default `true`): Typing the reference prefix and a number completes to an issue or pull request of the repository and attaches its text when you send. Needs a package that provides them.
- `composer.refAddress` (string, default `""`): The address kind that lists issues and pull requests. Empty finds the enabled kind that offers both.
- `composer.refMaxResults` (integer, default `30`; 1 to 200): Most issues and pull requests each list is asked for.
- `composer.maxAttachedRefs` (integer, default `5`; 1 to 50): Most issues and pull requests whose text one prompt attaches.

### Input and completion: Skills

- `composer.skillEnabled` (boolean, default `true`): Complete skill names while typing the skill prefix.
- `composer.skillMaxResults` (integer, default `50`; 1 to 500): Most skills the popover collects.
- `composer.skillMatch` (enum, default `"fuzzy"`; one of `"fuzzy"`, `"prefix"`): How typed text filters skill names.
- `composer.skillRoots` (string, default `".agents/skills"`): Comma-separated skill folders, each holding one folder per skill with a SKILL.md; relative paths start at the workspace.

### Input and completion: Paste

- `composer.pasteLines` (integer, default `10`; 2 to 10000): A paste of at least this many lines collapses into a chip.
- `composer.pasteChars` (integer, default `2000`; 2 to 10000000): A paste of at least this many characters collapses into a chip.
- `composer.pasteMenuLines` (integer, default `10`; 0 to 10000): A paste of at least this many lines offers a menu: keep the chip, a code block, a tagged block or a file in the session's scratch folder. 0 turns the menu off.
- `composer.pasteMenuWidth` (integer, default `48`; 20 to 120): Columns wide the paste menu is, never wider than the window.
- `composer.rawPasteKey` (string, default `"alt+u"`): Press before pasting: the next paste is inserted as plain text, never collapsed.

### Input and completion: Shell

- `composer.shellEnabled` (boolean, default `true`): Run a prompt that starts with the shell prefix as a shell command.
- `composer.shellAddToContext` (boolean, default `true`): Share the output of a shell command with the model on the next prompt; a doubled shell prefix does the opposite for that one command.

### Input and completion: Suggestions

- `composer.ghostText` (boolean, default `true`): Let a package offer one suggested message in the empty message box, shown dimmed, or finish the word you are typing. Tab accepts it; typing anything dismisses it.

### Input and completion: Prompt history

- `promptHistory.scope` (enum, default `"session"`; one of `"session"`, `"all"`): Where the prompt search starts: this session's prompts, or the prompts of every session. The search key switches between them.
- `promptHistory.walk` (enum, default `"edge"`; one of `"edge"`, `"empty"`): When Up and Down walk through earlier prompts: on the first or last line of the composer, or only while the composer is empty (or already walking).
- `promptHistory.insert` (enum, default `"replace"`; one of `"replace"`, `"append"`): What choosing a prompt in the search does to the composer text: replace it, or add the prompt after it.
- `promptHistory.maxResults` (integer, default `8`; 1 to 50): Prompts listed at once in the search.
- `promptHistory.previewRows` (integer, default `5`; 0 to 30): Lines of the highlighted prompt shown under the list; 0 hides the preview.
- `promptHistory.width` (integer, default `88`; 40 to 200): Width of the prompt search in columns; a narrower terminal shrinks it to fit.
- `promptHistory.searchSaved` (boolean, default `true`): Search the saved messages of other sessions when the search covers every session. Off searches only the sessions loaded now.
- `promptHistory.editButton` (enum, default `"always"`; one of `"always"`, `"last"`, `"off"`): Where the Edit button shows on your messages: every message, only the latest, or nowhere (the edit command and key still work).
- `promptHistory.cancelKey` (string, default `"escape"`): The key that stops editing a past message from inside the composer (e.g. escape or ctrl+g). Empty leaves only the Cancel button and command.

### Input and completion: Prompt templates

- `prompts.enabled` (boolean, default `true`): The saved prompts plugin: each prompt as a /command, the /prompts manager and its palette entry. Off removes them.
- `prompts.directory` (string, default `""`; not in project files): Folder of your own saved prompts (\*.md); empty means prompts/ in the SyPi home.
- `prompts.extraDirectories` (object, default `[]`; not in project files): More folders of saved prompts (\*.md), by absolute path, read after your own folder: a prompt there is a /command too, but one with the same name in your folder wins. At most 8.
- `commands.foreignDirs` (object, default `{".claude/commands":true,".codex/prompts":true,".opencode/commands":true,".agents/commands":true}`): Saved prompts kept in these folders, in the workspace and in your home folder, also become /commands, each folder switched on or off. They are read as plain prompt text (\*.md): front matter and $ARGUMENTS work as in your own prompts; a prompt in your own folders wins a name clash.
- `prompts.width` (integer, default `100`; 40 to 240): Width of the prompts manager, in cells; it never exceeds the window.
- `prompts.previewLines` (integer, default `4`; 1 to 50): Lines of a prompt's text the manager's preview shows before it cuts with an ellipsis.

### Sessions: Session commands

- `session.cdConfirm` (enum, default `"dirty"`; one of `"always"`, `"dirty"`, `"never"`; not in project files): When /cd asks before moving: always, only when the session has messages or a draft, or never.
- `context.idleCompactMinutes` (integer, default `0`; 0 to 10080): Minutes without activity after which a conversation the runtime reports at or above its compaction threshold (or at `context.idleCompactTokens`, when set) is compacted. Runs only with no run active and no approval waiting, and may cost tokens for the summary. 0 turns it off.
- `context.idleCompactTokens` (integer, default `0`; 0 to 10000000): Tokens of context at which an idle conversation is compacted. 0 compacts once the runtime reports the context at or above the profile's own compaction threshold. Needs context.idleCompactMinutes above 0.
- `context.idleCompactMethod` (enum, default `"summary"`; one of `"summary"`, `"shake"`): How an idle conversation is compacted. summary: the profile's usual compaction, which asks the model for a summary. shake: trim old tool results locally with no model call (the originals stay readable). Needs context.idleCompactMinutes above 0.
- `session.recapOnResume` (boolean, default `false`): When you return to a session after the time below, add a short note to the transcript with how long you were away and the last request and reply. Built from the saved conversation; no model call, no tokens.
- `session.recapAfterMinutes` (integer, default `30`; 1 to 10080): Minutes away after which returning to a session shows the recap.

### Sessions: Session library

- `library.order` (enum, default `"recent"`; one of `"recent"`, `"title"`): Order of the library when it opens; pinned sessions always come first.
- `library.view` (enum, default `"active"`; one of `"active"`, `"archived"`, `"all"`): Which sessions the library lists when it opens.
- `library.groupByRepository` (boolean, default `false`): Group the library's sessions under a header per git worktree, worktrees of one repository together. A session is placed by the folder it was recorded in; sessions with no recorded folder, such as imported ones, stand under their own header. Off lists them in one run.
- `library.scope` (enum, default `"profile"`; one of `"profile"`, `"all"`): Which profiles' sessions the library lists when it opens: the open profile's, or every profile's. A key in the library switches between them.
- `library.titles` (enum, default `"model"`; one of `"model"`, `"local"`, `"off"`): How a session you did not name gets its name. model: after its first reply the fast model role (the profile's own model and account unless you bound that role) is asked for a short title (one small extra request per session; it sends your first message and the start of the reply to that provider). local: cut from your first message on this computer, nothing is sent. off: leave it untitled. A name you set always wins, and a failed or slow model request falls back to local.
- `library.autoTitleLength` (integer, default `48`; 10 to 60): Longest automatic session title, in characters; a longer first message is cut with an ellipsis.
- `library.titleRefreshAfterPrompts` (integer, default `0`; 0 to 100): After this many further prompts in a session the model named, the fast role is asked whether the title still fits the recent exchange (one small extra request, sending the last message and reply to that provider); the title is replaced only when it has drifted. 0 never asks. A name you set or cleared is never touched. Needs Name sessions on model.
- `library.width` (integer, default `80`; 40 to 240): Width, in columns, of the session library's column.
- `library.minimalWidth` (integer, default `75`; 40 to 240): Width, in columns, of the session library's column in the minimal layout.
- `library.preview` (boolean, default `false`): Show a preview of the selected session beside the list when the screen is wide enough. On a narrow screen the preview key shows it below the list.
- `library.previewWidth` (integer, default `100`; 40 to 400): Screen width, in columns, from which the preview sits beside the list instead of below it.
- `library.previewMessages` (integer, default `6`; 1 to 50): How many of the session's last messages the preview shows.
- `library.previewChars` (integer, default `200`; 20 to 2000): How much of each message the preview shows before cutting it with an ellipsis.
- `library.allowDelete` (boolean, default `true`): Show the delete buttons and keys in the session library. Off, sessions can only be archived.
- `library.confirmDelete` (boolean, default `true`): Ask before deleting the selected or marked sessions. Deleting every listed session always asks.

### Sessions: Forking sessions

- `fork.excerptChars` (integer, default `80`; 10 to 500): How much of the message a session was forked from is kept as its 'forked from' line, and shown for each message in the fork picker.
- `fork.nest` (boolean, default `true`): List a forked session under the session it was forked from in the library, with its 'forked from' line. Off lists every session on its own.
- `fork.summarize` (enum, default `"ask"`; one of `"never"`, `"ask"`, `"always"`): When you fork from an earlier message, the conversation after it stays behind. never says nothing; ask opens a question offering to summarize it (also /fork-summary); always summarizes it at once and sends the summary as the new session's first message. The summary is written by the handoff summary model (handoff.modelRole).
- `fork.treeFilter` (enum, default `"all"`; one of `"all"`, `"path"`, `"forks"`): Which sessions the session tree lists: all of the family, path (the sessions this one came from and was forked into), or forks (no handoff continuations).
- `fork.summarizeOnSwitch` (enum, default `"never"`; one of `"never"`, `"ask"`, `"always"`): When you move to another branch (previous/next branch), the one you left can be summarized for this one the way a fork does: never says nothing, ask offers it, always sends the summary at once. It uses the handoff summary model (handoff.modelRole), so it spends tokens.

### Sessions: Handoff

- `handoff.includeTodos` (boolean, default `true`): Give the summary the session's open to-do list, so it can name what is left.
- `handoff.includeFiles` (boolean, default `true`): Give the summary the list of files the session changed.
- `handoff.maxChars` (integer, default `40000`; 2000 to 56000): Most conversation text sent to the model for the summary, in characters. The oldest messages are left out first.
- `handoff.timeoutSeconds` (integer, default `0`; 0 to 3600): Seconds the model has to write the handoff summary before the attempt is cancelled and the sheet says so. 0 waits as long as it takes.
- `handoff.saveToDisk` (boolean, default `false`; not in project files): Also write the reviewed summary to a Markdown file in the workspace when the new session starts. The file is never overwritten.
- `handoff.directory` (string, default `".sypi/handoffs"`; not in project files): The workspace folder that saved handoff summaries go in, relative to the workspace root.

### Sessions: Older history

- `history.pageSize` (integer, default `8`; 1 to 8): Messages asked for per page of older history (the runtime allows at most 8).
- `history.maxPages` (integer, default `4`; 1 to 64): Pages of older history kept at once; pages further away are dropped and reloaded.
- `history.trigger` (integer, default `1`; 0 to 50): Messages from the top (or bottom) edge of loaded history at which the next page loads.

### Sessions: Projects

- `projects.listSize` (integer, default `12`; 1 to 100): How many projects the switcher lists and remembers; pinned ones always stay.
- `projects.card` (boolean, default `true`): Show the projects card on the home dashboard.
- `projects.cardSize` (integer, default `3`; 1 to 8): How many projects the home card lists.
- `projects.width` (integer, default `90`; 40 to 240): Width of the switcher, in cells; it never exceeds the window.

### Sessions: Context

- `contextView.confirmClear` (boolean, default `true`): Ask before /clear empties the context of a session that has messages. Off, /clear runs at once.
- `contextView.confirmDrop` (boolean, default `true`): Ask before a turn is dropped from future context in the context viewer. Off, Drop acts at once.
- `contextView.pruneKeepLast` (integer, default `20`; 0 to 10000): Tool results kept whole when the context viewer previews leaving old tool results out of requests.

### Sessions: Saved requests

- `receipts.showAllowance` (boolean, default `true`): Show the profile's subscription allowance under a request's receipts.

### Sessions: Original outputs

- `originals.windowBytes` (integer, default `8192`; 256 to 8192): Bytes of a long original shown at a time; the runtime serves at most 8192.
- `originals.showOnCards` (boolean, default `false`): Offer a button on a tool card whose output has a stored original.
- `originals.valueChars` (integer, default `160`; 20 to 2000): Characters of one request value shown before it is cut; Raw shows it whole.

### Sessions: Instruction preview

- `instructions.showSources` (boolean, default `true`): List the sources and profile revisions under the composed instructions.

### Sessions: Session commands display

- `session.contextShow` (boolean, default `true`): Show how much of the model's context window the conversation uses.
- `session.compactShowSummary` (boolean, default `true`): Show the summary the compaction installed under its marker in the transcript.
- `session.compactMaxSummaryLines` (integer, default `12`; 1 to 400): Longest summary drawn under the marker, in lines; the rest is cut.
- `session.sideMaxLines` (integer, default `14`; 3 to 200): Longest answer drawn in the side panel, in lines; the rest is cut.
- `session.sideContextChars` (integer, default `12000`; 0 to 60000): How much of the conversation (newest first, in characters) a side question can read. The side thread only reads it and changes nothing. 0 asks without any conversation.

### Notifications: Notifications

- `notifications.enabled` (boolean, default `true`): Master switch for every notification channel.
- `notifications.onRunFinished` (boolean, default `true`): Notify when a run finishes.
- `notifications.onApproval` (boolean, default `true`): Notify when a tool needs approval.
- `notifications.onSubscription` (boolean, default `true`): Notify when a subscription pauses or resumes.
- `notifications.onError` (boolean, default `true`): Notify when a run fails.
- `notifications.onJobFinished` (boolean, default `true`): Notify when a background job ends.
- `notifications.onQuestion` (boolean, default `true`): Notify when the agent asks you a question.
- `notifications.onPaneFinished` (boolean, default `true`): Notify when a lazygit or Neovim pane program exits.
- `notifications.onPlanReady` (boolean, default `false`): Notify when a plan is ready for your approval.
- `notifications.channelTerminal` (boolean, default `true`): Notify through the terminal (OSC 9, 99 or 777, whichever it reads); works over SSH and tmux.
- `notifications.channelNative` (boolean, default `true`): Notify through the operating system (osascript or notify-send); only used when running locally.
- `notifications.channelNtfy` (boolean, default `false`; not in project files): Send a push message to the ntfy topic below.
- `notifications.channelBell` (boolean, default `false`): Ring the terminal bell for an approval, a question, a finished run or a failed one.
- `notifications.nativeAlways` (boolean, default `false`): Raise the system and multiplexer messages even when the terminal already raised a notification.
- `notifications.whileFocused` (boolean, default `false`): Announce approvals, questions, finished and failed runs through the terminal also while it has the focus, for a screen reader.
- `notifications.minRunSeconds` (integer, default `10`; 0 to 86400): Runs shorter than this many seconds do not notify when they finish.
- `notifications.quietEnabled` (boolean, default `false`): Hold every notification during the quiet hours.
- `notifications.ntfyUrl` (string, default `""`; not in project files): The ntfy topic URL.
- `notifications.ntfyPriority` (enum, default `"default"`; one of `"min"`, `"low"`, `"default"`, `"high"`, `"max"`): ntfy message priority.

### Notifications: Notification center

- `center.enabled` (boolean, default `true`): Keep every toast and notification in a history you can open with /inbox; off keeps nothing and hides the unread badge.
- `center.limit` (integer, default `200`; 10 to 5000): Notifications the history keeps; the oldest go first.
- `center.showBadge` (boolean, default `true`): Show the number of unread notifications in the status line.
- `center.readOnClose` (boolean, default `true`): Mark everything read when the panel closes; off leaves that to Mark all read.
- `center.rows` (integer, default `60`; 5 to 500): Newest notifications the panel lists at once; older ones stay in the history.
- `center.width` (integer, default `90`; 40 to 200): Width of the notification panel, in cells.
- `center.dndOnStart` (boolean, default `false`): Start with do-not-disturb on: toasts stay out of the way, the history still fills.
- `center.scheduleEnabled` (boolean, default `false`): Turn do-not-disturb on by itself between the two times below, every day.

### Notifications: Toasts

- `toasts.enabled` (boolean, default `true`): Show short notifications (copied, saved, a job finished) over the conversation.
- `toasts.placement` (enum, default `"top end"`; one of `"top end"`, `"top start"`, `"top center"`, `"bottom end"`, `"bottom start"`, `"bottom center"`): The corner or edge the stack of toasts sits in.
- `toasts.max` (integer, default `4`; 1 to 10): Most toasts on screen at once; a new one pushes the oldest out.
- `toasts.maxNarrow` (integer, default `2`; 1 to 10): Most toasts on screen at once in a narrow window, so they leave the sheet beneath readable.
- `toasts.durationMs` (integer, default `4000`; 0 to 120000): Milliseconds a toast stays before it goes away; 0 keeps it until it is dismissed. Hovering holds it.
- `toasts.stickyErrors` (boolean, default `true`): A toast that reports a failure stays until it is dismissed or clicked.
- `toasts.width` (integer, default `44`; 20 to 120): Width of a toast in columns (never wider than the window).
- `toasts.slide` (boolean, default `true`): A toast slides in from the edge it is stacked against. Reduce motion makes it instant.
- `toasts.countdown` (boolean, default `false`): A thin bar along the bottom of a toast shrinks as its time runs out.

### Media: Attaching

- `images.chipColumns` (integer, default `8`; 2 to 40): Width of the thumbnail on an attached image's chip, in cells.
- `images.chipRows` (integer, default `4`; 1 to 20): Height of the thumbnail on an attached image's chip, in rows.
- `images.maxBytes` (integer, default `600000`; 1000 to 700000): Largest image file that can be attached, in bytes. All images of a prompt travel in one message of about 1 MiB, so the runtime refuses more than 675 000 bytes in total.
- `images.maxPerPrompt` (integer, default `4`; 1 to 8): Most images one prompt takes.
- `images.autoResize` (boolean, default `true`; not in project files): Shrink an attached image whose longest side is over the maximum dimension, or whose file is over the largest image, to a JPEG before it is attached, using the machine's sips, magick or convert program. Off, or no such program, refuses an image over the limit; an animated GIF keeps only its first frame. Files up to 25 MB, and images sent by the terminal up to 8 MiB, are read for shrinking.
- `images.resizeMaxDimension` (integer, default `1568`; 64 to 8000): Longest side, in pixels, an image keeps when it is shrunk; larger sides gain nothing for a model and cost request size.
- `images.resizeQuality` (integer, default `80`; 20 to 95): JPEG quality, from 20 to 95, of a shrunk image.
- `images.attachOnPaste` (boolean, default `true`): A pasted or dropped path to an image file attaches the image instead of inserting the path.
- `images.attachMentions` (boolean, default `true`): An @path to an image file in a prompt attaches the image when the prompt is sent.
- `images.unknownVision` (enum, default `"send"`; one of `"send"`, `"refuse"`): What to do when the provider does not say whether the model reads images: send them anyway or refuse.
- `images.block` (boolean, default `false`): Refuse every prompt that carries an image, whatever the model. Attached images stay attached until removed.

### Media: Images

- `images.enabled` (boolean, default `true`): Draw images in tool results inline; off always shows the placeholder card.
- `images.startOpen` (boolean, default `true`): A tool card that returned pictures starts open even where its kind starts collapsed.
- `images.maxColumns` (integer, default `48`; 4 to 200): Widest an image in the transcript is drawn, in cells; it shrinks to fit the bubble.
- `images.maxRows` (integer, default `16`; 2 to 80): Tallest an image in the transcript is drawn, in rows.
- `images.maxInline` (integer, default `0`; 0 to 64): Most pictures drawn inline from one tool result; the rest show as placeholder cards. 0 draws them all.
- `images.cellRatio` (integer, default `2`; 1 to 4): How many times taller than wide a terminal cell is; sizes an image's box from its pixels.

### Media: Diagrams

- `diagrams.mermaid` (boolean, default `true`): Draw \`\`\`mermaid blocks in replies as pictures; off keeps them as code.
- `diagrams.dot` (boolean, default `true`): Draw \`\`\`dot and \`\`\`graphviz blocks as pictures (needs Graphviz); off keeps them as code.
- `diagrams.plantuml` (boolean, default `true`): Draw \`\`\`plantuml blocks as pictures (needs PlantUML); off keeps them as code.
- `diagrams.svg` (boolean, default `false`): Draw \`\`\`svg blocks in replies as pictures (needs librsvg's rsvg-convert) and invite the agent to use them; off keeps them as code and adds nothing to the agent's instructions. The invitation is read when the runtime starts.
- `diagrams.tableCharts` (boolean, default `false`): Draw a bar chart under a table in a reply when it has a column of numbers: the first numeric column, labelled by the first column. Terminals without graphics get a text plot.
- `diagrams.tableChartRows` (integer, default `12`; 2 to 60): Most table rows that still get a chart; longer tables stay a table.
- `diagrams.tableChartHeight` (integer, default `8`; 2 to 40): Height of a chart under a table, in rows.
- `diagrams.showSource` (boolean, default `false`): Start every diagram showing its source instead of the picture.
- `diagrams.columns` (integer, default `90`; 4 to 200): Widest a diagram is drawn in the transcript, in cells; it shrinks to fit.
- `diagrams.rows` (integer, default `30`; 2 to 80): Tallest a diagram is drawn in the transcript, in rows.

### Media: Diagram renderers

- `diagrams.mermaidEngine` (enum, default `"auto"`; one of `"auto"`, `"builtin"`, `"mmdc"`; not in project files): Which program draws Mermaid: auto uses the built-in renderer for flowcharts, state and sequence diagrams and mermaid-cli (mmdc) for the rest; builtin never starts mmdc; mmdc always does.
- `diagrams.mmdcPath` (string, default `"mmdc"`; not in project files): mermaid-cli program name (looked up on PATH) or absolute path.
- `diagrams.dotPath` (string, default `"dot"`; not in project files): Graphviz program name (looked up on PATH) or absolute path.
- `diagrams.plantumlPath` (string, default `"plantuml"`; not in project files): PlantUML program name (looked up on PATH) or absolute path.
- `diagrams.svgPath` (string, default `"rsvg-convert"`; not in project files): librsvg program name (looked up on PATH) or absolute path.
- `diagrams.mmdcBrowserConfig` (string, default `""`; not in project files): Puppeteer config file given to mermaid-cli (-p), for browsers that need flags.
- `diagrams.mmdcSandbox` (boolean, default `true`; not in project files): macOS: run mermaid-cli in a sandbox with no network and no access to your files; turn off only if your mermaid-cli install cannot start in it.

### Media: Diagram limits

- `diagrams.maxWidth` (integer, default `1600`; 200 to 8000): A picture is shrunk to fit this many pixels wide.
- `diagrams.maxHeight` (integer, default `1600`; 200 to 8000): A picture is shrunk to fit this many pixels tall.
- `diagrams.maxSourceChars` (integer, default `20000`; 100 to 40000): Longest diagram source that is drawn; a longer block stays code.
- `diagrams.scale` (integer, default `2`; 1 to 4): Pixels per drawing unit: sharper pictures cost more to draw and store.
- `diagrams.timeoutSeconds` (integer, default `30`; 5 to 120): Seconds an external renderer may take before it is stopped.
- `diagrams.cacheMegabytes` (integer, default `64`; 1 to 1024): Megabytes of drawn pictures kept for reuse; the least recently used go first.

### Media: HAR captures

- `har.attachOnPaste` (boolean, default `true`): A pasted or dropped path to a .har file attaches it as a HAR capture the model can query, instead of inserting the path.
- `har.maxEntries` (integer, default `20`; 1 to 500): Most entries a HAR card lists before it offers to show the rest.
- `har.maxPerPrompt` (integer, default `4`; 1 to 16): Most HAR files attached to one prompt.

### Media: Annotations

- `annotate.enabled` (boolean, default `true`): Offer Annotate on messages and on the changes of the review page: pin a note to lines, collect the notes in a tray over the prompt and send them with it. Off hides every entry and discards the notes already pinned.
- `annotate.excerptLines` (integer, default `3`; 1 to 50): Most lines of the noted text quoted with a note in the block sent with the prompt.
- `annotate.editorMaxRows` (integer, default `10`; 3 to 60): Most rows of the noted text the note editor shows before it scrolls.

### Environment and editors: Environment

- `environment.copyOnSelect` (enum, default `"auto"`; one of `"auto"`, `"on"`, `"off"`): Copy the mouse selection to the clipboard when it ends (OSC 52, tmux and SSH aware). auto leaves it to hosts that copy themselves, such as tmux. Applies after the client remounts, which happens on change.
- `environment.mouse` (enum, default `"auto"`; one of `"auto"`, `"capture"`, `"passthrough"`): Whether the app takes the mouse (clicks, wheel, selection in the transcript) or leaves it to the terminal for its own selection. auto decides from the terminal. Applies after the client remounts, which happens on change.
- `environment.hyperlinks` (enum, default `"auto"`; one of `"auto"`, `"on"`, `"off"`): Write links as clickable terminal hyperlinks (OSC 8). auto enables them for terminals known to support them. Applies after the client remounts, which happens on change.
- `environment.textSizing` (boolean, default `false`): Draw top-level headings in replies at twice the size with Kitty's text sizing (OSC 66), when Headings is sized. Kitty only, outside tmux and Mosh; elsewhere headings keep their size. Applies after the client remounts, which happens on change.
- `environment.textFont` (enum, default `"terminal"`; one of `"terminal"`, `"proportional"`): Where Kitty graphics draw, proportional sets prose, sidebar and headers in the bundled sans face and keeps code monospace. It sends about four times the bytes of terminal text. Applies after the client remounts, which happens on change.
- `environment.frameBudgetMs` (integer, default `16`; 4 to 100): Target milliseconds per frame: a higher value repaints less often and saves CPU. Applies after the client remounts, which happens on change.
- `environment.renderer` (enum, default `"auto"`; one of `"auto"`, `"kitty"`, `"cell"`): How frames are drawn: cell always uses terminal cells, kitty also opts in to Kitty graphics behind tmux, auto detects. Applies after the client remounts, which happens on change.
- `environment.colorDepth` (enum, default `"auto"`; one of `"auto"`, `"monochrome"`, `"ansi16"`, `"ansi256"`, `"truecolor"`): Caps the colours the terminal reports; auto uses what it reports. NO\_COLOR always wins. Applies after the client remounts, which happens on change.
- `environment.locale` (string, default `""`): BCP 47 locale (such as de-DE) that components format and navigate for; empty follows the terminal environment. Applies after the client remounts, which happens on change.
- `environment.notificationSequence` (enum, default `"auto"`; one of `"auto"`, `"off"`): The terminal notification sequence: auto follows the detected terminal, off sends none. Applies after the client remounts, which happens on change.
- `environment.busyIndicator` (boolean, default `false`): Show the terminal's busy indicator (OSC 9;4, a tab or taskbar spinner in terminals known to draw one) while a turn runs, paused while it waits on you.
- `environment.programStatus` (enum, default `"auto"`; one of `"auto"`, `"on"`, `"off"`): Report whether the agent is working, waiting on you, done or failed over OSC 7501 (the Program Status Protocol), with its message, model, tokens and one record per child agent, for terminal tab indicators and agent inboxes. auto reports only in a terminal that reads it: Rex, or one that says so when asked.

### Environment and editors: Multiplexers

- `multiplexers.panes` (enum, default `"auto"`; one of `"auto"`, `"on"`, `"off"`): Open lazygit, Neovim and a shell as a pane or tab of the multiplexer instead of the embedded pane. auto uses the multiplexer SyPi runs inside (tmux, zellij, herdr, cmux or rex) when its command is installed and falls back to the built-in way; on never falls back and says why it cannot; off always uses the built-in way.
- `multiplexers.jobs` (enum, default `"auto"`; one of `"auto"`, `"on"`, `"off"`): Open a background job's live output as a pane of the multiplexer. auto uses the multiplexer SyPi runs inside (tmux, zellij, herdr, cmux or rex) when its command is installed and falls back to the built-in way; on never falls back and says why it cannot; off always uses the built-in way.
- `multiplexers.agents` (enum, default `"auto"`; one of `"auto"`, `"on"`, `"off"`): Open a child agent's live transcript as a pane of the multiplexer. auto uses the multiplexer SyPi runs inside (tmux, zellij, herdr, cmux or rex) when its command is installed and falls back to the built-in way; on never falls back and says why it cannot; off always uses the built-in way.
- `multiplexers.titles` (enum, default `"auto"`; one of `"auto"`, `"on"`, `"off"`): Name this pane or tab after the session and its state, and restore the name on exit. auto uses the multiplexer SyPi runs inside (tmux, zellij, herdr, cmux or rex) when its command is installed and falls back to the built-in way; on never falls back and says why it cannot; off always uses the built-in way.
- `multiplexers.notices` (enum, default `"auto"`; one of `"auto"`, `"on"`, `"off"`): Also show notices through the multiplexer's own message line or notification (tmux, herdr, cmux). auto uses the multiplexer SyPi runs inside (tmux, zellij, herdr, cmux or rex) when its command is installed and falls back to the built-in way; on never falls back and says why it cannot; off always uses the built-in way.
- `multiplexers.placement` (enum, default `"split"`; one of `"split"`, `"tab"`): Whether a native pane is a split next to this one or a new tab (tmux: window).
- `multiplexers.direction` (enum, default `"right"`; one of `"right"`, `"down"`): Which side of this pane a native split opens on.
- `multiplexers.splitPercent` (integer, default `50`; 10 to 90): Share of the space a native split takes (tmux, herdr, rex).
- `multiplexers.focusNew` (boolean, default `true`): Move focus to a native pane when it opens.
- `multiplexers.titleTarget` (enum, default `"pane"`; one of `"pane"`, `"tab"`): Whether the title names this pane or its tab (tmux: window).
- `multiplexers.terminalTitle` (boolean, default `true`): When no multiplexer takes the title, name the terminal window or tab the same way; the old title returns on exit where the terminal keeps one.
- `multiplexers.titleSpinner` (boolean, default `false`): While the agent works, a spinner leads the terminal window title; with reduced motion it stays still.
- `multiplexers.shellCommand` (string, default `""`; not in project files): Program of the shell pane; empty is your login shell.
- `multiplexers.layoutEditor` (boolean, default `true`): The workspace layout opens the editor pane.
- `multiplexers.layoutGit` (boolean, default `true`): The workspace layout opens the git pane.

### Environment and editors: Panes

- `panes.placement` (enum, default `"right"`; one of `"right"`, `"bottom"`): Where the pane area sits next to the conversation.
- `panes.rightColumns` (integer, default `90`; 20 to 400): Columns of the pane area when it sits on the right.
- `panes.bottomRows` (integer, default `20`; 4 to 200): Rows of the pane area when it sits at the bottom.
- `panes.minMainColumns` (integer, default `40`; 10 to 200): Columns left to the conversation; a right pane gives way to keep them.
- `panes.minMainRows` (integer, default `14`; 4 to 100): Rows left to the conversation; a bottom pane gives way to keep them.
- `panes.fullscreen` (boolean, default `false`): A pane opens over the whole conversation area; Esc chord or the toggle restores it.
- `panes.onExit` (enum, default `"closeOnSuccess"`; one of `"keep"`, `"close"`, `"closeOnSuccess"`): What happens to a pane whose program ended: keep its tab with the exit state, close it, or close it only when the exit code is 0.
- `panes.programs` (string, default `""`; not in project files): Programs for terminals that installed packages declare, as `kind=command arguments`, entries separated by a lone `;` (quote an argument that holds spaces). A package can open only a kind listed here.

### Environment and editors: Lazygit pane

- `panes.lazygitCommand` (string, default `"lazygit"`; not in project files): Executable of the lazygit pane, found on PATH when it has no slash.
- `panes.lazygitArgs` (string, default `""`; not in project files): Arguments of the lazygit pane, separated by spaces.
- `panes.lazygitCwd` (string, default `""`; not in project files): Working directory of the lazygit pane; empty is the session's workspace.

### Environment and editors: Neovim pane

- `panes.nvimCommand` (string, default `"nvim"`; not in project files): Executable of the nvim pane, found on PATH when it has no slash.
- `panes.nvimArgs` (string, default `""`; not in project files): Arguments of the nvim pane, separated by spaces.
- `panes.nvimCwd` (string, default `""`; not in project files): Working directory of the nvim pane; empty is the session's workspace.

### Environment and editors: Editor server (sypi --acp)

- `acp.enabled` (boolean, default `true`): Allow `sypi --acp`, which runs SyPi as an Agent Client Protocol server on stdin/stdout so an editor can drive it. Approvals still come from SyPi's own gate.
- `acp.editorFiles` (boolean, default `true`): When the editor offers to read files, read the files a prompt links through it (so unsaved edits are seen) instead of from disk. Only files inside the workspace are read either way.
- `acp.thoughts` (boolean, default `true`): Send the model's reasoning to the editor as thought updates.
- `acp.editorWrites` (boolean, default `true`): When the editor offers to write files, show the files SyPi writes or edits in it: after the runtime has written a file (behind its own approval), the new text is sent to the editor so an open buffer matches. A buffer holding unsaved edits of its own is not overwritten, but text typed in the instant between SyPi's last check and the write can still be lost. Needs the editor to offer reading files too.
- `acp.askQuestions` (boolean, default `true`): Put the questions the agent asks to the editor as choices you pick (single choice; multiple choice one option at a time). Dismissing one skips it. Off, or for free-text questions, they are answered as skipped. Choices are sent as permission requests (allow\_once), so an editor set to auto-approve permissions will pick for you: turn this off there.
- `acp.mcpPassthrough` (enum, default `"off"`; one of `"off"`, `"remote"`, `"all"`): Connect the MCP servers an editor lists when it opens a session, for that session only (never saved to the profile). remote: http and sse servers. all: also stdio servers, each started only after you allow its exact command and arguments in the editor. Tool calls still ask for MCP consent.

### Environment and editors: Editor

- `pluginEditor.enabled` (boolean, default `true`): Open a file in the editor pane when a package asks to show it (a review's Open).
- `pluginEditor.line` (boolean, default `true`): Put the editor's cursor on the line the package names, when it names one.

### Git and destinations: Git

- `git.enabled` (boolean, default `true`): Let the client read git: the branch and changes in the status line, home and project list, the file tree's git markers and ignore rules, the composer's `@` file list and the pull request segment. Off, none of these runs a git command or shows git data.

### Git and destinations: Network destinations

- `destinations.defaultMethod` (enum, default `"POST"`; one of `"POST"`, `"GET"`, `"PATCH"`, `"PUT"`, `"DELETE"`): Method a new destination starts with.
- `destinations.showRevision` (boolean, default `false`): Show each destination's internal revision id.

### Git and destinations: Plugin tokens

- `pluginCredentials.defaultScheme` (enum, default `"token"`; one of `"token"`, `"Bearer"`, `"Bot"`, `"Token token="`, `"plain"`, `"X-API-Key"`, `"X-Subscription-Token"`, `"basic"`): How a new token is sent: in the authorization header with a prefix, as the bare authorization value (plain), bare in an X-API-Key or X-Subscription-Token header, or basic (user and token).

### Git and destinations: Git host setup

- `forgeSetup.directoryWrites` (boolean, default `true`; not in project files): Whether the API setup starts with the repository's directory write destination turned on (offered only when the package takes it).
- `forgeSetup.maxResponseBytes` (integer, default `32768`; 1024 to 49152): Largest response the setup's read destination accepts, in bytes.

### Git and destinations: Work tracker setup

- `trackerSetup.maxResponseBytes` (integer, default `32768`; 1024 to 49152): Largest response the setup's read destination accepts, in bytes.

### Git and destinations: HTTP API setup

- `httpSetup.maxResponseBytes` (integer, default `32768`; 1024 to 49152): Largest response the setup's GET destination accepts, in bytes.
- `httpSetup.defaultScheme` (enum, default `"Bearer"`; one of `"token"`, `"Bearer"`, `"Bot"`, `"Token token="`, `"plain"`, `"X-API-Key"`, `"X-Subscription-Token"`, `"basic"`): How the token is sent until the person switches it in the form.

### MCP: MCP servers

- `mcp.confirmRemove` (boolean, default `true`; not in project files): Ask before a server is removed.
- `mcp.maxTools` (integer, default `20`; 1 to 500): Tools of a server listed before 'and N more'.
- `mcp.newScope` (enum, default `"global"`; one of `"global"`, `"project"`, `"profile"`): Where a new server is saved: for every project, this project, or this profile.
- `mcp.renderMarkdownResults` (boolean, default `true`): Draw a server's plain-text tool result as Markdown in its card. A result that is JSON stays as formatted JSON.

### MCP: Sign-in

- `mcp.signInPollMs` (integer, default `1000`; 100 to 10000): How often a waiting sign-in asks the runtime whether the browser came back (ms).
- `mcp.showScopes` (boolean, default `true`): List the access a sign-in requests before the person continues.

### MCP: Connection

- `mcp.connectTimeoutSeconds` (integer, default `10`; 1 to 30): Seconds a server has to start, list its tools and answer a request before it is given up on. Read when a server connects.
- `mcp.sessionMinutes` (integer, default `30`; 1 to 240): Minutes a connection to a remote server lives before it is closed and must be connected again. Read when a server connects.
- `mcp.idleStopMinutes` (integer, default `5`; 0 to 1440): Minutes a connected server may go unused before its connection is stopped; it starts again by itself when a message needs it. 0 never stops one. A server is never stopped while a call is running or a message is working. Read when a server connects.
- `mcp.notifications` (boolean, default `true`): Whether a connected current-protocol server's notices that its tools, prompts or resources changed are acted on: the lists are refreshed on next use. Off: the server is not asked to send them. Read when a server connects.
- `mcp.notificationDebounceMs` (integer, default `500`; 0 to 10000): Milliseconds to wait for more server notifications before acting on a burst of them once. 0 acts on each. Read when a server connects.
- `mcp.shared` (boolean, default `true`): Share one server process between windows and clients of this runtime that use the same profile, workspace, server configuration and credentials, instead of starting one each. A changed configuration starts a new process while the old one stays for those still using it; the last user stops it after the idle window. Read when a server connects.
- `mcp.namespaceThreshold` (integer, default `0`; 0 to 500): A server that offers more tools than this is shown to the model as one tool: it lists the server's tool names, describes one, or calls one by name with its arguments. Each underlying tool still asks for approval and is granted on its own. 0 shows every tool separately. Read when a message is sent.

### MCP: Server access

- `mcp.injectInstructions` (boolean, default `false`; not in project files): Add the usage notes a connected server sends about itself to the model's instructions. They are untrusted text written by the server, cut to 2 KiB each, and labelled with the server's name. Read when a message is sent.
- `mcp.roots` (enum, default `"ask"`; one of `"off"`, `"ask"`, `"on"`; not in project files): Whether a server may learn which workspace folders you work in. off: never, and servers are not told this is possible. ask: you are shown the folders and decide once per server. on: every server that asks is told. Read when a server connects.
- `mcp.readProjectFile` (enum, default `"off"`; one of `"off"`, `"ask"`, `"on"`; not in project files): Whether the workspace's .mcp.json lists servers. off: it is not read. ask and on: its servers appear disabled; each exact command needs your approval once before it can start, and environment and header values in the file are ignored.
- `mcp.elicitation` (boolean, default `true`; not in project files): Whether a connected server may ask you for input in a form. Each question names the server and can be dismissed; links to other pages are always refused. Read when a server connects.
- `mcp.elicitationSeconds` (integer, default `120`; 10 to 600): Seconds a question from a server (a request for your folders, a form field) waits for your answer before it counts as dismissed.

### MCP: MCP context

- `mcpContext.hold` (boolean, default `true`; not in project files): Keep an unknown slash command from reaching the model while MCP prompt mappings load or failed to load.
- `mcpContext.insertPrompts` (boolean, default `true`): Put the result of a prompt command in the composer for review instead of sending it.
- `mcpContext.slashPrefix` (string, default `""`): Text put before a prompt's slash name, to keep it apart from other commands.

### Skills: Skills

- `skills.writeScope` (enum, default `"project"`; one of `"project"`, `"global"`): Where turning a skill on or off is saved: for this project or for every project.
- `skills.showPath` (boolean, default `true`): Show the path of each skill's file.
- `skills.previewLines` (integer, default `20`; 1 to 500): Lines of a skill's file shown when it is opened.
- `skills.sources` (object, default `{".claude/skills":false,".codex/skills":false,".opencode/skills":false,"~/.claude/skills":false,"~/.agents/skills":false}`): Extra skill folders the composer's $ list reads, switched on or off each: .claude/skills, .codex/skills, .opencode/skills (this workspace), ~/.claude/skills and ~/.agents/skills (your home folder). Chosen folders come after composer.skillRoots; skills you imported, kept in SyPi's own home, come last. The model is told about the skills in the chosen folders of this workspace too.

### Plugins: Plugin manager

- `extensions.confirmRemove` (boolean, default `true`; not in project files): Ask before a plugin is removed.
- `extensions.heavyMemoryMb` (integer, default `256`; 1 to 65536): Resident memory, in MB, above which a running plugin is flagged as heavy.
- `extensions.heavyCpuPercent` (integer, default `50`; 1 to 6400): Recent CPU use, in percent of one core, above which a running plugin is flagged as heavy.
- `extensions.resourcePollMs` (integer, default `2000`; 0 to 60000): Milliseconds between readings of each plugin's memory and CPU while the manager is open; 0 reads once. Nothing is read while it is closed.
- `extensions.showCatalog` (boolean, default `true`): List the catalog's plugins that are not installed yet.
- `extensions.fieldMaxLines` (integer, default `4`; 1 to 20): Rows a text field here grows to as its value wraps; past them it shows the end.
- `extensions.reviewWidth` (integer, default `80`; 40 to 300): Width of the review sheet, in cells; it never grows past the screen.
- `extensions.enableScope` (enum, default `"project"`; one of `"project"`, `"global"`, `"profile"`): Where turning a plugin on or off applies: this project, every project, or this profile.
- `extensions.settleMode` (enum, default `"drain"`; one of `"drain"`, `"cancel"`): What happens to work still running under an old version or a removed plugin: wait for it to finish, or cancel it.
- `extensions.purgeOnRemove` (boolean, default `false`): Delete the data a plugin stored when it is removed.
- `extensions.upgradeNoticeDone` (boolean, default `false`; not in project files): The one-time offer to install the usage-insights and panes packages (they were part of the client before) was answered or dismissed. It is not shown again once true.

### Plugins: Catalog sources

- `extensionSources.list` (object, default `[]`; not in project files): Catalog sources you added in the plugin manager: the https address of each community index (a JSON document). Add and remove them there; every source is reviewed before it is kept, and a listed package still goes through the normal package review.

### Plugins: Plugin bundles

- `pluginBundles.directories` (object, default `[]`; not in project files): Folders to read plugin bundles from, by absolute path (at most 16). A bundle is a folder with .claude-plugin/plugin.json, or a folder whose marketplace.json lists them. Reading a folder runs nothing: every bundle starts disabled, and its skills, prompts, hooks and MCP servers are used only after you review and enable it. `--plugin-dir` adds a folder for one run.
- `pluginBundles.consent` (object, default `{}`; not in project files): The bundles you enabled, each with the fingerprint of what you reviewed. Written by the Enable and Disable buttons; a bundle whose contents changed is disabled until reviewed again.

### Plugins: Plugin updates and removal

- `extensionOps.pollMs` (integer, default `1500`; 0 to 60000): How often an update in progress is read again, in milliseconds; 0 reads only on demand.

### Plugins: Plan mode

- `planMode.enabled` (boolean, default `true`): Show the plan-mode chip and send the follow-up messages when plan mode changes.
- `planMode.sendObjective` (boolean, default `true`): Send what follows /plan (for example `/plan fix the login bug`) to the agent as your message.
- `planMode.startOn` (boolean, default `false`): Start SyPi in plan mode: when it opens, plan mode is turned on once, as /plan does. Off by default; `--plan` does the same for one run.
- `plan.useModelRole` (boolean, default `false`): While plan mode is on, run your messages on the model bound to the Plan role (Models → Roles). With no Plan model bound the session's own model answers.
- `plan.freshSession` (enum, default `"never"`; one of `"never"`, `"ask"`, `"always"`): The default way a plan is carried out when you approve it. never stays in this session (the approval question still appears when an Execution model is set and not switched automatically); ask opens a question: Start fresh begins a new session seeded with the approved plan and, with plan.freshSummary, a recap of the planning, Stay here continues in this session, Run on \<model\> switches to plan.executeModel first; always starts the fresh session at once.
- `plan.executeModel` (string, default `""`): The model that carries out an approved plan: its name or id as the model list shows it (for example a cheaper one than the model that planned). Empty keeps the session's current model. The approval question offers it as a button; with Switch automatically it is used without asking. A model of another provider or account asks first while Confirm account change (models.confirmDestination) is on.
- `plan.freshSummary` (boolean, default `true`): When a plan is carried out in a fresh session, also send the recap of the planning conversation written by the handoff summary model (handoff.modelRole), not the transcript. Off sends only the approved plan. The recap request goes to that model's provider.
- `prewalk.auto` (boolean, default `false`): Plan on a strong model, run on a cheaper one: when a plan is approved and an Execution model (plan.executeModel) is set, switch to it automatically, with a notice naming it, instead of offering the button. Never changes provider or account unannounced: another account asks first while models.confirmDestination is on.

### Plugins: Plugin tools

- `tools.pluginDeadlineSeconds` (integer, default `0`; 0 to 1800): Longest any single plugin tool call may run, in seconds, whatever the plugin asks for. 0 keeps the built-in limit of 30 minutes.
- `plugins.idleStopMinutes` (integer, default `5`; 0 to 1440): Minutes a plugin may go unused before it is stopped to free memory; it starts again by itself the next time something needs it. 0 never stops one. A plugin is never stopped while a call is running or a panel is open, and anything it kept only in memory is lost when it stops.
- `extensions.toolTimeoutSeconds` (integer, default `60`; 1 to 1800): Seconds a plugin's tool call may run before it is cancelled, unless the plugin or the tool has a longer budget of its own.
- `extensions.consentWaitMinutes` (integer, default `10`; 1 to 30): Minutes a tool call that waits on you (its consent prompt, or a staged write) may wait before it is cancelled.

### Plugins: Package buttons

- `pluginViews.clipboardRead` (enum, default `"ask"`; one of `"ask"`, `"allow"`, `"never"`; not in project files): Whether a package button may hand the text on your clipboard to its own command: ask first (press again), always allow, or never.
- `pluginViews.selectionRead` (enum, default `"ask"`; one of `"ask"`, `"allow"`, `"never"`; not in project files): Whether a package button may hand your selected text (the terminal's primary selection, where it has one) to its own command: ask first, always allow, or never.
- `pluginViews.maxPayloads` (integer, default `8`; 0 to 64): Most long texts one package view may hold for its copy and insert buttons; further ones are ignored. 0 turns long texts off.
- `pluginViews.maxPayloadBytes` (integer, default `32768`; 256 to 65536): Longest text, in bytes, a package button may copy or insert from a view.

### Plugins: Package text areas

- `pluginViews.submitKey` (enum, default `"ctrl+enter"`; one of `"ctrl+enter"`, `"alt+enter"`, `"shift+enter"`, `"ctrl+s"`, `"never"`): The key that sends a package's multi-line text field (Enter always starts a new line); The Enter chords need a terminal that reports modified Enter (Kitty, Ghostty, WezTerm); Ctrl+S works in every terminal. With ctrl+enter, Alt+Enter sends too. Never leaves only the Apply button.
- `pluginViews.textAreaMaxRows` (integer, default `12`; 2 to 16): Most lines a package's multi-line text field shows at once; longer text scrolls.

### Plugins: Plugin panel

- `pluginViews.maxRows` (integer, default `100`; 3 to 100): Tallest the plugin panel above the composer grows before it scrolls (rows). The default lets it use the room the window gives it.
- `pluginViews.maxShare` (integer, default `50`; 10 to 100): Tallest the plugin panel grows as a percentage of the window's rows, so the conversation keeps its room on a short window.
- `pluginViews.maxSharePhone` (integer, default `40`; 10 to 100): Tallest the plugin panel grows, as a percentage of the window's rows, on a narrow window (a phone), where the composer and keyboard already take much of the screen.
- `pluginViews.focusShare` (integer, default `75`; 10 to 100): Tallest the plugin panel grows, as a percentage of the window's rows, while the keyboard is inside it: a form needs room to be filled in.
- `pluginViews.focusSharePhone` (integer, default `70`; 10 to 100): Tallest the plugin panel grows, as a percentage of the window's rows, while the keyboard is inside it on a narrow window (a phone).
- `pluginViews.homeShare` (integer, default `80`; 10 to 100): Tallest the plugin panel grows, as a percentage of the window's rows, on the empty home screen, where no conversation needs the room. The larger of this and the panel's other shares applies.
- `pluginViews.confirmDestructive` (boolean, default `true`; not in project files): A package button that deletes, removes or discards (see the destructive words) asks for a second tap before it sends.

### Plugins: Plugin surfaces

- `pluginViews.show` (boolean, default `true`): Draw the forms, lists and notices installed packages publish.
- `pluginViews.commands` (boolean, default `true`): Offer the commands installed packages declare as slash commands.
- `pluginViews.intents` (boolean, default `true`): Let a package's buttons put text in your message, copy it or open a file in the editor pane (nothing is sent; you still press the button).
- `pluginViews.hiddenCommands` (string, default `"memory-list, memory-update, memory-delete, wt, green, browser"`): Package commands (comma separated) that have their own surface and no slash command.
- `pluginViews.sidebar` (string, default `""`): JSON list of sidebar module choices, each {"key":"\<origin\>/\<package\>/\<id\>","visible":true,"side":"left","position":0,"expanded":true}; empty keeps every module where its package put it.
- `pluginViews.defaultSide` (enum, default `"right"`; one of `"left"`, `"right"`): Sidebar a plugin module uses when its package names none.
- `pluginViews.defaultExpanded` (boolean, default `true`): Whether a plugin sidebar module starts unfolded.
- `pluginViews.dockedPanels` (string, default `""`): Packages (comma separated, by package id) whose panel stays in a sidebar, with live buttons and fields, instead of above the composer.
- `pluginViews.dockSide` (enum, default `"left"`; one of `"left"`, `"right"`): Sidebar the docked package panels use.
- `pluginViews.resultRows` (integer, default `12`; 1 to 500): Rows a structured plugin result shows before offering the rest.
- `pluginViews.progressWidth` (integer, default `20`; 4 to 80): Cells wide a package's progress bar is drawn.
- `pluginViews.progressPercent` (boolean, default `true`): Show the percentage after a package's progress bar.
- `pluginViews.imageMaxColumns` (integer, default `0`; 0 to 400): Widest a picture in a plugin panel is drawn (cells); 0 fills the panel width. Independent of the transcript image width.
- `pluginViews.imageCellPixels` (integer, default `32`; 8 to 64): Widest a terminal cell is in pixels. A panel picture is never drawn larger than the renderer's 4096-pixel limit allows at this cell size; lower it on a terminal with small cells to draw wider.

### Plugins: Bundles

- `extensions.bundleSplitColumns` (integer, default `76`; 20 to 400): From this width in columns the bundle browser shows what the chosen plugins may do beside the cards; below it that moves underneath.
- `extensions.bundlePreviewWidth` (integer, default `32`; 16 to 120): Width in cells of the permission preview beside the bundle cards.
- `extensions.bundleGridMinWidth` (integer, default `36`; 10 to 200): Narrowest the bundle cards are drawn beside the preview.

### Profiles: Profile editor

- `profileEditor.instructionLines` (integer, default `3`; 1 to 50): Lines of the instructions shown in their row.
- `profileEditor.listLimit` (integer, default `12`; 1 to 200): Most items of a list (skills, warnings, mapped settings) shown at once; Load more shows as many again.
- `profileEditor.visibleRows` (integer, default `40`; 3 to 100): Most rows of the selected profile shown at once; the list scrolls with the selected row.
- `profileEditor.labelWidth` (integer, default `32`; 4 to 60): Width, in columns, of the label column of the selected profile's rows.

### Profiles: Import sheet

- `importSheet.previewLines` (integer, default `8`; 1 to 100): Lines of the highlighted item's preview the sheet shows.
- `importSheet.folderRows` (integer, default `8`; 3 to 40): Most entries a folder of the sheet's tree lists before its Load more button.

### Profiles: Profiles

- `profiles.active` (string, default `""`; not in project files): The profile whose settings layer is active; empty uses none. Switching applies live and never touches a run already in flight.

### Privacy and storage: Privacy

- `session.private` (boolean, default `false`; not in project files): Do not keep this session. Its saved messages are erased when SyPi closes, and no resume line is printed. While SyPi runs they are on disk, as in any session; a crash can leave them until you delete the session. Starts a fresh session instead of resuming the last one. `--private` sets it for one run.
- `privacy.offline` (boolean, default `false`; not in project files): Block every network destination a plugin may reach, plugins' own model calls and the version check. Your conversation's model requests and sign-in still work. `--offline` sets it for one run.

### Privacy and storage: Storage

- `gc.blobs` (boolean, default `true`): `sypi --gc` removes stored original outputs that are past their retention. Pinned originals and those of unfinished work are kept; history and receipts stay.
- `gc.archive` (boolean, default `true`): `sypi --gc` archives sessions untouched for the cold-archive days. Nothing is deleted: archived sessions stay in the library, and pinned sessions are never archived.
- `gc.coldArchiveAfterDays` (integer, default `30`; 1 to 36500): Days without a message after which `sypi --gc` archives a session.
- `gc.retentionDays` (integer, default `0`; 0 to 36500): Days `sypi --gc` keeps a stored original. 0 uses the retention saved from the original output view (7 days until changed there).
- `gc.deleteSessionsAfterDays` (integer, default `0`; 0 to 36500): Days without a message after which `sypi --gc --apply` deletes a session for good, with its stored files. 0 (the default) never deletes one. Pinned sessions and unfinished work are kept.
- `sessions.packIncludeFiles` (boolean, default `true`): A session pack also holds the files the session read or edited, as they are now. Credential files are never packed, whatever this says.
- `sessions.packMaxMegabytes` (integer, default `50`; 1 to 4096): Largest session pack, in megabytes, that is written or opened. Files that would not fit are left out of a pack.

### Privacy and storage: Secret masking

- `redaction.transcript` (boolean, default `true`; not in project files): Mask secrets in the activity and tool results the runtime sends to the transcript.
- `redaction.log` (boolean, default `true`; not in project files): Mask secrets in runtime logs and failure messages.
- `redaction.display` (boolean, default `true`; not in project files): Mask secrets in this client's panels, such as permission arguments.
- `redaction.patterns` (object, default `[]`; not in project files): Extra regular expressions whose matches are masked, beside the built-in key, token and password shapes.
- `redaction.secretFiles` (object, default `[".env*","*.env",".netrc","_netrc",".npmrc",".pypirc",".docker/config.json",".kube/config"]`; not in project files): Globs of files whose every value is masked in permission panels, diffs and tool cards (keys stay visible). A glob without a slash matches the file name in any folder.
- `redaction.heldMinLength` (integer, default `8`; 4 to 64; not in project files): Once a secret has been masked in a conversation, later bare occurrences of it are masked too when it is at least this many characters; shorter ones are left alone because they would match ordinary text.
- `redaction.storedSecrets` (boolean, default `true`; not in project files): Mask every secret SyPi holds (provider accounts, plugin secrets, network and MCP credentials) wherever its text appears in tool output, transcripts and model text, even when no pattern recognizes it. Secrets shorter than the shortest remembered secret are left alone. Turning this off lets a stored secret that matches no pattern through.

### Panels and menus: Find in conversation

- `find.enabled` (boolean, default `true`): Offer the find bar over the conversation (/find and its key).
- `find.caseSensitive` (boolean, default `false`): Start each search matching upper and lower case apart.
- `find.regex` (boolean, default `false`): Start each search reading the query as a regular expression.
- `find.wholeWord` (boolean, default `false`): Start each search matching whole words only.
- `find.includeTools` (boolean, default `true`): Search the arguments and output of tool calls as well as the messages.
- `find.expandTools` (boolean, default `true`): Open a tool card when the match being shown is inside it.
- `find.restoreOnClose` (boolean, default `true`): Closing the bar puts the conversation back where it was when the bar opened.
- `find.minChars` (integer, default `1`; 1 to 20): Characters the query needs before anything is searched.
- `find.maxMatches` (integer, default `10000`; 100 to 1000000): Matches counted before the search stops and the count shows a plus.
- `find.olderPages` (integer, default `20`; 0 to 500): Pages of saved history one jump may load while looking for an earlier match; 0 searches only what is loaded.
- `find.matchTone` (enum, default `"warning"`; one of `"warning"`, `"info"`, `"success"`, `"danger"`, `"accent"`): Colour of every match in the conversation.
- `find.currentTone` (enum, default `"accent"`; one of `"warning"`, `"info"`, `"success"`, `"danger"`, `"accent"`): Colour of the match the bar is on.

### Panels and menus: File explorer

- `explorer.enabled` (boolean, default `true`): Offer /files, the file tree with git markers.
- `explorer.showHidden` (boolean, default `false`): List names that start with a dot (git's own folder is never listed).
- `explorer.respectGitignore` (boolean, default `true`): Leave out what git ignores, inside a git repository.
- `explorer.sort` (enum, default `"name"`; one of `"name"`, `"modified"`, `"size"`): Order of entries: name, modified (newest first) or size (largest first).
- `explorer.foldersFirst` (boolean, default `true`): List folders before files.
- `explorer.maxDepth` (integer, default `8`; 1 to 16): How deep folders open.
- `explorer.maxEntries` (integer, default `500`; 50 to 5000): Entries listed per folder; the rest are counted.
- `explorer.width` (integer, default `80`; 30 to 200): Columns the /files sheet takes on a window that has room (a phone gets a full-width sheet).
- `explorer.markers` (boolean, default `true`): Draw git status markers (a closed folder with a change inside shows a dot).
- `explorer.markerStyle` (enum, default `"letters"`; one of `"letters"`, `"symbols"`): Letters (M A ?) or symbols for the git markers.
- `explorer.highlightAgent` (boolean, default `true`): Mark the files the agent edited in this session, and the folders above them.

### Panels and menus: Command palette

- `palette.recents` (boolean, default `true`): Remember what you choose in the palette and list the recent and frequent entries first (kept per profile).
- `palette.recentsShown` (integer, default `5`; 1 to 30): Most recent or frequent entries listed ahead of the rest.
- `palette.recentsKept` (integer, default `50`; 1 to 500): Entries remembered per profile; the least used and oldest are forgotten first.
- `palette.recentsHalfLife` (integer, default `14`; 1 to 365): Days after which a past use counts half as much as a use today.
- `palette.profiles` (boolean, default `true`): List profiles in the palette; choosing one switches to it.
- `palette.messages` (boolean, default `true`): Let the palette search the assistant's messages of the open session.
- `palette.messageExcerpt` (integer, default `80`; 10 to 400): Characters of a matching assistant message the palette shows.
- `palette.labelLength` (integer, default `120`; 20 to 240): Longest entry name the palette lists; a longer one is cut with an ellipsis.
- `palette.maxResults` (integer, default `15`; 1 to 500): Results the palette lists before a Load more row; each press adds as many.
- `palette.totalLimit` (integer, default `50`; 1 to 5000): Results the palette lists in all, over every Load more press.
- `palette.sessions` (boolean, default `true`): List open sessions in the palette.
- `palette.settings` (boolean, default `true`): List settings in the palette; choosing one opens it in Settings.
- `palette.width` (integer, default `70`; 30 to 200): Columns wide the command palette is, as far as the window allows.
- `palette.top` (integer, default `25`; 0 to 60): Percent of the window's height between its top edge and the command palette.
- `palette.rows` (integer, default `24`; 10 to 60): Rows the command palette is tall on a window with room, as far as the window allows.
- `palette.rowsNarrow` (integer, default `18`; 10 to 60): Rows the command palette is tall on a phone or narrow window, as far as the window allows.

### Panels and menus: Hotkey sheet

- `cheatsheet.questionMark` (boolean, default `true`): Open the shortcut sheet when ? is typed into an empty composer.
- `cheatsheet.listQuestionMark` (boolean, default `false`): Name ? beside F1 in the sheet when ? opens it.
- `cheatsheet.listUnbound` (boolean, default `false`): List every command without a key in the shortcut sheet, not only those its table names.
- `cheatsheet.width` (integer, default `80`; 40 to 240): Width of the shortcut sheet, in cells; it never exceeds the window.
- `cheatsheet.maxKeys` (integer, default `2`; 1 to 10): Most key chords listed for one action; the rest stay in Settings.

### Panels and menus: Message actions

- `messageActions.enabled` (boolean, default `true`): Show a small bar of actions under each message (copy, retry, fork, quote, pin). Off removes the bar; the right-click menu stays.
- `messageActions.show` (enum, default `"hover"`; one of `"hover"`, `"focus"`, `"always"`): When the bar shows: hover (while the pointer is over the message, it has keyboard focus, or it was tapped), focus (only while the message has keyboard focus) or always. Unless always, Tab stops on each message.
- `messageActions.latest` (boolean, default `false`): Keep the bar of the newest reply showing, whatever else is hovered, so the usual action is one tap away. Older replies still show theirs on hover, focus or a tap.
- `messageActions.align` (enum, default `"message"`; one of `"message"`, `"start"`, `"end"`): Which side the bar sits on: message (under a message of yours on the right, under a reply on the left), start (always left) or end (always right).
- `messageActions.reserveRow` (boolean, default `true`): Keep the bar's row free while it is hidden so the transcript does not jump when it appears. Off uses no space until the bar shows.

### Panels and menus: Context menu

- `contextMenu.enabled` (boolean, default `true`): Right-click (or the context menu key) on a message, tool card or file path opens a menu of actions. Off removes the menu and its key.
- `contextMenu.focusMessages` (boolean, default `false`): Let Tab stop on each message so the context menu key can open its menu without the pointer. Off keeps Tab for the composer and cards.
- `contextMenu.rightClick` (boolean, default `true`): Open the menu with the secondary mouse button. Off leaves only the key, for terminals where the secondary button is taken by the terminal itself.
- `contextMenu.hiddenItems` (string, default `""`): Menu items to leave out, as a comma-separated list of item ids (message.copyText, message.copyMarkdown, message.quote, message.edit, message.fork, message.retry, message.pin, tool.copyInput, tool.copyOutput, tool.original, tool.rerun, code.copy, code.save, code.open, path.open, path.copy, path.attach, link.open, link.copy, composer.cut, composer.copy, composer.paste, composer.clear, composer.newline). Items added by plugins are listed by their own ids.
- `contextMenu.width` (integer, default `34`; 16 to 80): Width of the menu in columns.
- `contextMenu.maxLinks` (integer, default `4`; 0 to 20): How many links found in a message get their own open and copy items. 0 leaves link items out.
- `contextMenu.maxPaths` (integer, default `4`; 0 to 20): How many file paths found in a message that exist in the workspace get their own open, copy and attach items. 0 leaves path items out.
- `contextMenu.maxCodeBlocks` (integer, default `6`; 0 to 30): How many code blocks in a message get Copy, Save and Open in its right-click menu, counted from the top. 0 leaves them out.
- `contextMenu.pluginItems` (boolean, default `true`): Show the menu items that installed packages add (such as reviewing a file). Off leaves the menu to the built-in items.
- `contextMenu.persistPins` (boolean, default `true`): Keep pinned messages in a file in the SyPi home so /pins lists them after a restart. Off keeps pins only while the client runs and writes nothing.

### Panels and menus: Code block toolbar

- `copy.toolbar` (enum, default `"hover"`; one of `"hover"`, `"focus"`, `"always"`, `"off"`): When a code block in a reply shows its toolbar: hover (while the pointer is over the block, or it has keyboard focus), focus (only while the block has keyboard focus), always, or off. Unless always or off, Tab stops on each block.
- `copy.toolbarAlign` (enum, default `"end"`; one of `"start"`, `"end"`): Which side of the block the toolbar sits on.
- `copy.toolbarReserveRow` (boolean, default `true`): Keep the row above a code block free while the toolbar is hidden (and no language is named there) so the reply does not jump when it appears. Off uses no space until the toolbar shows.
- `copy.showLanguage` (boolean, default `true`): Name the fence's language at the start of the row above each code block. Off leaves the row to the toolbar.
- `copy.runMode` (enum, default `"insert"`; one of `"insert"`, `"run"`; not in project files): What Run does: insert puts the command in the prompt behind the shell prefix for you to check and send; run starts it at once as your own shell command, under the same approvals as any command.

### Panels and menus: Quit dialog

- `quit.dialogWidth` (integer, default `68`; 30 to 200): Columns the quit dialog takes (less on a narrower window).

### Dashboards and review: Home dashboard

- `home.enabled` (boolean, default `true`): Show the home dashboard while a conversation has no messages; off keeps the plain welcome card.
- `home.sessions` (boolean, default `true`): Show the recent sessions card.
- `home.pinned` (boolean, default `true`): Show the pinned sessions card.
- `home.workspace` (boolean, default `true`): Show the workspace card: git branch, changes and project type.
- `home.usage` (boolean, default `true`): Show today's usage summary when it is known.
- `home.tips` (boolean, default `true`): Show a tip that changes each time the dashboard opens.
- `home.pluginCards` (boolean, default `true`): Show the cards installed packages place at the top of the home dashboard.
- `home.sessionCount` (integer, default `4`; 1 to 12): How many recent sessions the dashboard lists.
- `home.width` (integer, default `112`; 40 to 240): Widest the dashboard grows, in terminal columns.
- `home.stackBelow` (integer, default `96`; 20 to 400): Terminal width in columns below which the cards stack in one column.

### Dashboards and review: Stats

- `stats.defaultMetric` (enum, default `"tokens"`; one of `"tokens"`, `"cost"`, `"sessions"`, `"messages"`): What the chart shows when the page opens.
- `stats.rangeShort` (integer, default `7`; 1 to 365): Days of the first time range.
- `stats.rangeMedium` (integer, default `30`; 1 to 365): Days of the second time range.
- `stats.rangeLong` (integer, default `90`; 1 to 365): Days of the third time range.
- `stats.defaultRange` (enum, default `"medium"`; one of `"short"`, `"medium"`, `"long"`): Which time range the page opens on.
- `stats.chartHeight` (integer, default `5`; 2 to 24): Rows of the chart plot.
- `stats.chartMode` (enum, default `"blocks"`; one of `"blocks"`, `"braille"`, `"text"`, `"table"`, `"rows"`): How the chart is drawn.
- `stats.topModels` (integer, default `5`; 1 to 50): Rows of the models table.
- `stats.topTools` (integer, default `5`; 1 to 50): Rows of the tools table.
- `stats.sideBySide` (integer, default `160`; 20 to 400): Width of the page from which the two tables sit side by side.
- `stats.autoRead` (boolean, default `true`): Read saved history when the page opens.
- `stats.readBudget` (integer, default `200`; 10 to 5000): Saved requests read per pass; older history is read on the next pass.
- `stats.trackLive` (boolean, default `true`): Count tool calls, messages and the dates of new requests as they happen.
- `stats.retainDays` (integer, default `400`; 7 to 3650): Days of daily totals and per-model rollups kept on disk.
- `stats.traceLimit` (integer, default `200`; 10 to 5000): Recent requests kept for the Speed, Errors and Traces tabs; older ones drop out.
- `stats.cacheReadPercent` (integer, default `10`; 0 to 100): What a cache read costs as a share of the model's input price, for models without a published cache-read price; the rest of the price is counted as saved. Models with a published cache-read price use it instead.

### Dashboards and review: Stats numbers

- `stats.dayBoundary` (enum, default `"local"`; one of `"local"`, `"utc"`): Whether a day starts at local midnight or at UTC midnight.
- `stats.symbolPosition` (enum, default `"before"`; one of `"before"`, `"after"`): Whether the currency symbol comes before or after the amount.
- `stats.costDecimals` (integer, default `2`; 0 to 8): Decimals of a cost.
- `stats.tokenFormat` (enum, default `"grouped"`; one of `"grouped"`, `"compact"`, `"plain"`): 12,345 (grouped), 12.3k (compact) or 12345 (plain).

### Dashboards and review: Review changes

- `changesReview.enabled` (boolean, default `true`): Offer the Review changes page (/changes and the sidebar list).
- `changesReview.layout` (enum, default `"auto"`; one of `"auto"`, `"unified"`, `"split"`): How a change is drawn: one column, old and new side by side, or side by side only when wide enough.
- `changesReview.splitMinColumns` (integer, default `120`; 40 to 400): Terminal width from which the automatic layout draws old and new side by side.
- `changesReview.context` (integer, default `3`; 0 to 50): Unchanged lines shown around each change; longer runs fold.
- `changesReview.showFileList` (boolean, default `true`): Show the list of changed files beside the changes.
- `changesReview.fileListWidth` (integer, default `34`; 16 to 100): Columns the file list takes.
- `changesReview.stackedListRows` (integer, default `6`; 2 to 40): Rows the file list takes above the changes on a narrow window, heading included, before it scrolls.
- `changesReview.foldKept` (boolean, default `false`): Fold a kept change to one line so what is left to review stands out.
- `changesReview.openAtLine` (boolean, default `true`): Open the editor at the first line of the change instead of the top of the file.
- `changesReview.compactActionsBelow` (integer, default `80`; 0 to 400): Width in columns of the changes below which the action buttons show their key instead of words, so they stay on one line. 0 never.
- `changesReview.allowKeep` (boolean, default `true`): Offer keeping a change.
- `changesReview.allowRevert` (boolean, default `true`): Offer reverting a change.
- `changesReview.allowCopy` (boolean, default `true`): Offer copying a change.
- `changesReview.allowOpen` (boolean, default `true`): Offer opening a change in the editor.
- `changesReview.allowRework` (boolean, default `true`): Offer asking the agent to rework a change.
- `changesReview.allowAnnotate` (boolean, default `true`): Offer pinning a note to a change (also needs annotate.enabled).

### Dashboards and review: Session timeline page

- `replay.enabled` (boolean, default `true`): Offer the session timeline page (/timeline).
- `replay.layout` (enum, default `"auto"`; one of `"auto"`, `"side"`, `"stacked"`): Where the event detail goes: beside the list, under it, or beside it only when wide enough.
- `replay.sideMinColumns` (integer, default `110`; 40 to 400): Terminal width from which the automatic layout puts the detail beside the list.
- `replay.detailWidth` (integer, default `56`; 20 to 200): Columns of the detail panel beside the list.
- `replay.listRows` (integer, default `10`; 3 to 60): Rows of the event list when the detail goes under it.
- `replay.scrubberCells` (integer, default `60`; 0 to 120): Cells of the scrubber strip over the list; 0 hides it.
- `replay.barWidth` (integer, default `8`; 0 to 40): Cells of the duration bar at the end of a tool row; 0 hides the bars.
- `replay.previewChars` (integer, default `80`; 8 to 400): Characters of a message shown in its row.
- `replay.detailChars` (integer, default `4000`; 100 to 100000): Characters of a message shown in the detail panel.
- `replay.maxFiles` (integer, default `12`; 1 to 200): Files the statistics list before it cuts.
- `replay.showSummary` (boolean, default `true`): Show the totals line under the title.
- `replay.showDurations` (boolean, default `true`): Show how long a tool call took at the end of its row.
- `replay.showMessages` (boolean, default `true`): Start with message events shown.
- `replay.showTools` (boolean, default `true`): Start with tool call events shown.
- `replay.showEdits` (boolean, default `true`): Start with file change events shown.
- `replay.showApprovals` (boolean, default `true`): Start with approval events shown.
- `replay.showErrors` (boolean, default `true`): Start with failure events shown.
- `replay.startOnStats` (boolean, default `false`): Open the detail panel on the statistics.

### Onboarding and tips: Onboarding

- `onboarding.done` (boolean, default `false`; not in project files): The first-run flow was finished or skipped. It is not shown again once true; the palette can run it again.
- `onboarding.keyActions` (string, default `"session.send,composer.newline,run.stop;palette.open,settings.open,cheatsheet.open,session.new"`): Actions the key basics step lists with their current keys, in groups split by semicolons (titled by the key groups text).

### Onboarding and tips: Guided tour

- `tour.done` (boolean, default `false`; not in project files): The guided tour was finished or skipped. It is not offered again once true; /tour runs it again.

### Onboarding and tips: Tips

- `tour.tipsEnabled` (boolean, default `true`): Show a tip on the welcome card of an empty conversation.
- `tour.tipMode` (enum, default `"daily"`; one of `"daily"`, `"launch"`, `"first"`): Which tip shows: one per day (the same all day), a different one at each launch, or always the first.

### Onboarding and tips: Plugin bundles

- `onboarding.bundleWideFrom` (integer, default `80`; 20 to 400): Bundle cards sit in two columns when the card is at least this many columns wide.
- `onboarding.bundleCompactBelow` (integer, default `32`; 0 to 400): Bundle cards shrink to one row each when the screen is fewer rows tall than this.

### Keys: Global

- `keys.themeNext` (string, default `"ctrl+t"`): Switch to the next theme.
- `keys.quit` (string, default `"ctrl+q"`): Quit the client.
- `keys.agents` (string, default `"alt+a"`): Open the live view of a subagent (the running one, else the newest).
- `keys.agentsStop` (string, default `"alt+x"`): Stop the subagent open in the live view (else the running one); the others keep going.
- `keys.cheatsheet` (string, default `"f1"`): Open the keyboard shortcut sheet.
- `keys.lazygit` (string, default `"alt+g"`): Open the lazygit pane.
- `keys.nvim` (string, default `"alt+v"`): Open the Neovim pane on the latest file touched.
- `keys.paneFullscreen` (string, default `"alt+shift+f"`): Make the open pane fill the conversation area, or put it back.
- `keys.focus` (string, default `"alt+z"`): Focus mode: hide the chrome and centre the conversation.
- `keys.split` (string, default `"alt+s"`): Show or hide a second session beside the conversation.
- `keys.splitWider` (string, default `"alt+."`): Give the split view's second pane more room.
- `keys.splitNarrower` (string, default `"alt+,"`): Give the split view's second pane less room.
- `center.key` (string, default `"alt+n"`): Opens the notification center.
- `keys.contextMenu` (string, default `"shift+f10"`): Open the context menu of the focused or hovered message, card or path.

### Keys: Find in conversation

- `find.key` (string, default `"ctrl+f"`): Opens the find bar over the conversation.
- `find.caseKey` (string, default `"alt+c"`): Switches case-sensitive matching while the find bar is focused.
- `find.regexKey` (string, default `"alt+r"`): Switches regular-expression matching while the find bar is focused.
- `find.wordKey` (string, default `"alt+d"`): Switches whole-word matching while the find bar is focused.

### Keys: Key presets

- `keys.preset` (enum, default `"default"`; one of `"default"`, `"vim"`, `"emacs"`, `"lean"`): Key binding preset: default, vim (Esc on an empty composer enters a normal mode with j/k/g/G/Ctrl+D/Ctrl+U scrolling, / find and : palette) or emacs (Ctrl+N/Ctrl+P, Ctrl+V/Alt+V scrolling, Ctrl+S find) or lean (Ctrl+O expands the last tool card, Ctrl+T shows or hides thinking, shift-tab picks the reasoning effort). Your own key bindings always win over the preset.
- `keys.vimNormal` (string, default `"escape"`): The key that leaves insert mode (vim preset), pressed on an empty composer.
- `keys.vimStartMode` (enum, default `"insert"`; one of `"insert"`, `"normal"`): Mode the vim preset starts in, and returns to after each message is sent: insert (type at once) or normal (press i to type).
- `vim.yankToClipboard` (boolean, default `false`): Vim preset: y, yy and the deleting commands also copy what they took to the system clipboard.
- `vim.pendingHint` (boolean, default `true`): Vim preset: show the keys typed so far for a command that is not finished, such as d or 2d, next to the mode badge.
- `keys.scrollLines` (integer, default `1`; 1 to 50): Rows a one-line scroll key moves the conversation.
- `keys.halfPagePercent` (integer, default `50`; 5 to 100): Share of the conversation's height a half-page scroll key moves, in percent.
- `keys.pagePercent` (integer, default `90`; 10 to 100): Share of the conversation's height a page scroll key moves, in percent.

### Keys: Actions

- `keys.planToggle` (string, default `"alt+shift+p"`): Turn plan mode on, or off again.
- `keys.thinkingToggle` (string, default `""`): Show or hide the model's thinking in the conversation (the Hide thinking setting). Unbound by default.
- `keys.toolActivity` (string, default `""`): Cycle how much of each tool call the conversation shows: detailed, short, hidden. Unbound by default.
- `keys.suspend` (string, default `"ctrl+z"`): Suspend the client to the shell; fg brings it back. In the composer it suspends only with nothing typed: with a draft, Ctrl+Z undoes. Not on Windows.
- `keys.editDraft` (string, default `"alt+e"`): Edit the draft in the program $VISUAL or $EDITOR names; the text comes back when it closes.
- `actions.keymap` (object, default `{}`; not in project files): Rebinds an action: \[actions.keymap."run.stop"\] keys = \["ctrl+x"\]; an empty list unbinds it.
- `actions.commands` (object, default `{}`; not in project files): Renames, aliases or hides an action: \[actions.commands."session.new"\] rename = "fresh".

### Keys: Scrolling

- `keys.scrollTop` (string, default `"ctrl+home"`): Scroll the conversation to the first message.
- `keys.scrollLineUp` (string, default `"alt+shift+up"`): Scroll the conversation up by one step (Scroll step in the key presets).
- `keys.scrollLineDown` (string, default `"alt+shift+down"`): Scroll the conversation down by one step (Scroll step in the key presets).
- `keys.scrollPageUp` (string, default `"pageup"`): Scroll the conversation up by a page, also while typing.
- `keys.scrollPageDown` (string, default `"pagedown"`): Scroll the conversation down by a page, also while typing.
- `keys.scrollHalfPageUp` (string, default `"alt+shift+pageup"`): Scroll the conversation up by half a page.
- `keys.scrollHalfPageDown` (string, default `"alt+shift+pagedown"`): Scroll the conversation down by half a page.

### Keys: Keys

- `composer.newlineKey` (string, default `"alt+enter"`): Extra chord that inserts a newline; Shift+Enter always does.
- `composer.doubleEscape` (enum, default `"none"`; one of `"none"`, `"rewind"`, `"tree"`): What pressing Escape twice quickly does on an empty composer while nothing runs: nothing, open /rewind (needs the checkpoints package), or open the session tree.
- `composer.doubleEscapeMs` (integer, default `500`; 150 to 2000): Longest gap between two Escape presses that count as a double press, in milliseconds.

### Keys: Key sequences

- `keys.chordTimeoutMs` (integer, default `1000`; 0 to 60000): Milliseconds a key sequence waits for its next key; 0 waits for it.
- `keys.chordHint` (string, default `"{keys} … waiting for the next key"`): Shown while a key sequence waits; {keys} is what was pressed. Needs a SyTUI that reports it.

### Theme: Theme

- `theme.directory` (string, default `""`; not in project files): Folder of user themes, one .json file per theme; empty means \<home\>/themes.
- `theme.overrides` (object, default `{}`): Token overrides laid over the active theme: colours, fonts, spacing, icons.
- `theme.auto` (boolean, default `false`): Follow the light or dark appearance: the dark theme in dark mode, the light theme in light mode, switching while the app runs. A terminal that reports its own background decides; otherwise macOS's system appearance is read every few seconds, and elsewhere the terminal's COLORFGBG variable once at start. Off keeps the theme you chose.

### Theme: Brand mark

- `gem.mark` (enum, default `"gem"`; one of `"gem"`, `"none"`, `"glyph"`, `"image"`): The mark drawn in the header, on the landing, in onboarding and in empty states: the brand gem, nothing, your own glyph text (gem.glyph) or a picture of your own (gem.image).
- `gem.rows` (integer, default `2`; 1 to 24): Height of the header mark in terminal rows; larger places use their own size.
- `gem.glyph` (string, default `""`): Glyph text of the mark when it is `glyph`; with the gem, what the cell route shows. Empty uses the theme's gem icon.
- `gem.image` (string, default `""`): Path of a PNG or JPEG for the mark when it is `image`; the cell route shows the glyph.
- `gem.seam` (string, default `""`): Seam colour between gem facets, #rrggbb; empty keeps the brand paper colour.

### Theme: Theme studio

- `studio.nudge` (integer, default `5`; 1 to 50): Percent of lightness one Lighter or Darker press moves the colour in the theme studio.
- `studio.hueStep` (integer, default `15`; 1 to 180): Degrees one Hue press turns the colour around the colour wheel in the theme studio.
- `studio.applyLive` (boolean, default `false`): Draw the whole app in the colours being edited as they change. Off keeps the app as it is and shows the edit in the preview only; saving always switches to the saved theme.
- `studio.exportDirectory` (string, default `""`; not in project files): Folder a shareable theme file is exported to; empty means \<home\>/theme-exports. Keep it apart from the user themes folder, which loads every file in it.

### Theme: Theme studio look

- `studio.width` (integer, default `116`; 60 to 300): Width of the theme studio in columns (never wider than the window).
- `studio.stackBelow` (integer, default `100`; 40 to 300): Studios narrower than this draw the preview under the editor instead of beside it.

### Chat: Transcript

- `transcript.thinkingHidden` (boolean, default `false`): Leave thinking blocks out of the transcript entirely; they are still kept in the session.
- `transcript.bubblePaddingY` (integer, default `1`; 0 to 3): Empty rows above and below the text inside a chat bubble.
- `transcript.bubbleWidth` (enum, default `"auto"`; one of `"auto"`, `"1/2"`, `"2/3"`, `"3/4"`, `"4/5"`, `"full"`): Widest a chat bubble grows, as a share of the transcript width. auto: full width in Minimal, 4/5 in Full and Zen.
- `transcript.codeLineNumbers` (boolean, default `false`): Number the lines of fenced code in messages.
- `transcript.commitChips` (boolean, default `true`): Show commit ids in replies (7 to 40 hex digits) as chips, like inline code, so they stand out and can be copied.
- `transcript.packageRequestCollapsed` (boolean, default `true`): Package requests start folded to one line; unfold one to read the question the package sent.
- `transcript.foldCompacted` (boolean, default `true`): After a compaction, fold the messages above its marker into one row you can open; the session keeps them and a reopened session shows them again.
- `transcript.groupReplies` (boolean, default `true`): Draw an assistant turn's text, thinking and tool calls in one bubble under a single label; off gives each its own bubble.
- `transcript.groupChunk` (integer, default `50`; 2 to 1000): Most messages drawn in one piece of a long assistant turn; a longer turn continues in further pieces under the same label so only the visible ones are laid out.
- `transcript.roleLabels` (boolean, default `true`): Show the role marker and name above each message of the flat and compact styles; a bubble is told apart by its side and the assistant's mark.
- `transcript.spacing` (integer, default `1`; 0 to 3): Empty rows between messages.
- `transcript.style` (enum, default `"chat"`; one of `"chat"`, `"flat"`, `"compact"`): How messages are drawn: chat bubbles, flat full-width blocks, or compact single-gap lines.
- `transcript.thinkingCollapsed` (boolean, default `true`): Thinking blocks start collapsed to one summary line.

### Chat: Messages

- `chat.userAlign` (enum, default `"auto"`; one of `"auto"`, `"right"`, `"left"`): Which side your own messages sit on in the bubble style. auto: left in Minimal, right in Full and Zen.
- `chat.avatar` (enum, default `"gem"`; one of `"gem"`, `"initial"`, `"none"`): The small mark beside each author: the theme's mark, the first letter of the author's name, or nothing.

### Chat: Turn headers

- `turns.timestamps` (enum, default `"absolute"`; one of `"off"`, `"relative"`, `"absolute"`): When a message was sent, in its header: the clock time, how long ago (refreshed whenever the screen redraws), or nothing.
- `turns.clock` (enum, default `"12h"`; one of `"12h"`, `"24h"`): How times of day are written everywhere (messages, status line clock, stats, memory, notifications): 12-hour (2:05 PM) or 24-hour (14:05).
- `turns.model` (boolean, default `true`): Show the model that answered in the reply's header.
- `turns.duration` (boolean, default `true`): Show how long the reply took in its header (counting while it streams).
- `turns.tokens` (boolean, default `true`): Show the tokens the provider reported for the reply, once its receipt is read.
- `turns.checkpointCard` (boolean, default `true`): Draw a checkpoint card after a reply that changed files, saying they are saved.
- `transcript.replyFootnote` (boolean, default `false`): A line under each finished reply with the turn's time, its tokens and a marker when the provider read nothing from its cache.

### Chat: Timestamps

- `chat.timestampWhen` (enum, default `"always"`; one of `"always"`, `"hover"`): Show a message's time all the time, or only while the pointer is over it (a tap on a touch screen). Turn times off under Timestamps.
- `chat.timestampFormat` (enum, default `"time"`; one of `"time"`, `"date-time"`): Clock time alone, or the date before it (clock times only, not 'how long ago').

### Chat: Markdown

- `chat.markdownSpacing` (enum, default `"normal"`; one of `"tight"`, `"normal"`, `"loose"`): Empty rows between the paragraphs, lists and code blocks of a reply.
- `chat.headingStyle` (enum, default `"sized"`; one of `"sized"`, `"bold"`, `"accent"`): Headings in a reply: graded sizes where the terminal can draw them, bold text at the body size, or bold in the accent colour.
- `chat.markdownColors` (boolean, default `true`): Colour links and inline code in replies; off draws them in the body colour (links stay underlined, code stays monospaced) and ignores the accent heading style.
- `chat.showLinkUrl` (enum, default `"auto"`; one of `"auto"`, `"always"`, `"never"`): Write the address in parentheses after a named web link in a reply. auto does it only when terminal hyperlinks are off, since then the link cannot be clicked.

### Chat: Code blocks

- `chat.codeBorder` (enum, default `"none"`; one of `"none"`, `"line"`): A thin outline around fenced code.
- `chat.codeBackground` (enum, default `"card"`; one of `"card"`, `"sunk"`, `"none"`): Fill behind fenced code: the card colour, the darker page colour, or none (code sits on the bubble).
- `chat.codeWrap` (boolean, default `true`): Fold long code lines onto further rows instead of clipping them at the edge.

### Chat: Activity line

- `intent.enabled` (boolean, default `true`): Show what the agent is doing above the composer.
- `intent.spinnerStyle` (enum, default `"frames"`; one of `"frames"`, `"dots"`, `"line"`, `"pulse"`, `"gem"`): The spinner's look: a ready-made style, or frames to draw the characters of Spinner frames.
- `intent.spinnerMs` (integer, default `100`; 40 to 2000): Milliseconds between spinner frames, for the activity line and tool cards alike.

### Chat: Progress

- `progress.reduceMotion` (boolean, default `false`): Hold every progress animation still: the spinner shows one frame and the live reply neither pulses nor shimmers. Unset, it follows the system's reduced-motion setting.
- `progress.livePulse` (enum, default `"shimmer"`; one of `"off"`, `"pulse"`, `"shimmer"`): How the reply that is still streaming shows life: a light sweeping over its name, its bubble breathing, or nothing.
- `progress.pulseMs` (integer, default `400`; 100 to 4000): Milliseconds between steps of the live reply's pulse or shimmer.
- `progress.smoothElapsed` (boolean, default `true`): Keep a running tool's elapsed time counting between the runtime's reports instead of jumping.
- `progress.tickMs` (integer, default `100`; 50 to 2000): Milliseconds between redraws of a running counter. Nothing ticks while idle.
- `progress.waitingTickMs` (integer, default `1000`; 50 to 10000): Milliseconds between redraws of a counter and spinner while the tool waits for your approval, so a remote screen goes quiet.
- `progress.typingMark` (boolean, default `true`): While a reply streams, its small mark breathes with the live reply's step. Follows Live reply: off holds it still.
- `progress.messageFade` (boolean, default `true`): A message that arrives while you watch fades in. Only on terminals that draw text as cells: pixel text cannot be dimmed, so it appears at once there.
- `progress.cardMotion` (boolean, default `true`): A tool card opens and closes with a short height animation and a turning marker.
- `progress.smoothJump` (boolean, default `true`): Jump to live glides to the end of the conversation instead of cutting there.
- `transcript.smoothStreaming` (boolean, default `false`): Reveal a streaming reply at an even pace instead of in the bursts it arrives in. Only the view is paced; the text is complete as received. Skipped under Reduce motion or a motion length of 0.

### Chat: Todos

- `todos.enabled` (boolean, default `true`): Show the plan the agent keeps while it works.
- `todos.colorPending` (enum, default `"subtle"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of pending items.
- `todos.colorInProgress` (enum, default `"accent"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of in progress items.
- `todos.colorDone` (enum, default `"success"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of done items.
- `todos.colorDropped` (enum, default `"subtle"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of dropped items.
- `todos.collapseOtherPhases` (boolean, default `true`): Draw every phase except the current one as its heading with progress; the current phase stays open.
- `todos.clearAfterSeconds` (integer, default `0`; 0 to 86400): Seconds a finished task stays in the todo list before it is cleared from view; 0 never clears it. The agent's own list is untouched.

### Chat: Todo card

- `todos.cardEnabled` (boolean, default `true`): Show a compact card in the transcript for each todo update.
- `todos.cardMaxTasks` (integer, default `6`; 1 to 50): Tasks a todo update card lists before it says how many more there are.

### Chat: Todo board

- `todoBoard.enabled` (boolean, default `true`): Offer /board, a kanban view of the agent's todo list.
- `todoBoard.showDropped` (boolean, default `true`): Give dropped and skipped tasks a column of their own.
- `todoBoard.collapseDone` (boolean, default `false`): Start with the done column folded to its heading and count.
- `todoBoard.showElapsed` (boolean, default `true`): Show how long a task has been, or was, in progress on its card.
- `todoBoard.density` (enum, default `"auto"`; one of `"auto"`, `"compact"`, `"comfortable"`): Compact cards are one line; comfortable cards add the phase and elapsed time. Auto follows the layout density.
- `todoBoard.minColumns` (integer, default `90`; 20 to 400): Below this terminal width the board falls back to one stacked list.
- `todoBoard.clearDoneSeconds` (integer, default `0`; 0 to 3600): Seconds a finished task stays in the done column before it leaves the board; 0 keeps it. The agent's own list is untouched.

### Chat: Goal

- `goal.enabled` (boolean, default `true`): Show the goal card while the session has a goal.
- `goal.autoStart` (boolean, default `true`): Send the kick-off message right after a goal starts or resumes, so the agent begins at once.
- `goal.showNote` (boolean, default `true`): Show the latest progress note under the objective.
- `goal.barWidth` (integer, default `12`; 0 to 60): Cells of the progress bar when the goal knows its total; 0 hides the bar.
- `goal.colorActive` (enum, default `"accent"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a active goal.
- `goal.colorPaused` (enum, default `"warning"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a paused goal.
- `goal.colorLimited` (enum, default `"warning"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a limited goal.
- `goal.colorBlocked` (enum, default `"danger"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a blocked goal.
- `goal.colorComplete` (enum, default `"success"`; one of `"ink"`, `"subtle"`, `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`): Theme colour of a complete goal.

### Chat: Outline

- `outline.enabled` (boolean, default `true`): Offer /outline and the turn-jump keys.
- `outline.previewChars` (integer, default `60`; 4 to 400): Characters of a user message shown as its outline entry.

### Chat: Message queue

- `queue.enabled` (boolean, default `true`): Show the messages waiting for the provider above the composer.
- `queue.collapseBelowColumns` (integer, default `60`; 20 to 400): Below this many columns the queue shows only its count until expanded; 20 never collapses it on a normal terminal.
- `queue.textMaxChars` (integer, default `80`; 10 to 200): Characters of a queued message shown on its row; the rest is cut with an ellipsis.
- `queue.sendMode` (enum, default `"queue"`; one of `"queue"`, `"interrupt"`, `"steer"`): What Enter does with a message typed while the model is still answering: queue it to go after the answer, interrupt, which stops the answer and sends it now, or steer, which hands it to the running answer at its next step without stopping it.

### Chat: Empty state

- `emptyState.width` (integer, default `64`; 24 to 200): Widest the welcome card grows, in terminal columns.

### Chat: Headless

- `headless.hostTools` (boolean, default `false`): Let the program driving `sypi --mode ndjson` offer tools of its own with `set_host_tools`. The model's calls to them go to that program, and each still asks for approval.

### Composer: Look

- `composer.marker` (enum, default `"chevron"`; one of `"chevron"`, `"elbow"`, `"none"`): The mark in front of what you type: chevron (❯, or \> in ASCII mode), elbow (└, as Oh My Pi draws it) or none. Used in Minimal and Zen.
- `composer.border` (enum, default `"none"`; one of `"none"`, `"line"`, `"accent"`): Outline of the composer card: none, a thin line, or the accent colour.

### Composer: Size

- `composer.minRows` (integer, default `1`; 1 to 20): Height of the empty composer, in text rows.
- `composer.maxRows` (integer, default `8`; 1 to 40): The composer grows with its text up to this many rows, then scrolls.

### Composer: Hint

- `ui.hints` (boolean, default `true`): Show a single quiet hint line (keys, tips) under the composer; off hides it.

### Tool cards: Tool cards

- `chat.toolDensity` (enum, default `"auto"`; one of `"auto"`, `"compact"`, `"normal"`): Padding of tool cards: compact keeps the header to one row; normal pads it. Auto follows the layout density (normal when comfortable, else compact).
- `chat.toolsOpen` (enum, default `"per-tool"`; one of `"per-tool"`, `"expanded"`, `"collapsed"`): Whether tool cards start open: as each tool's own setting says, all open, or all folded to their header line.
- `chat.toolActivity` (enum, default `"detailed"`; one of `"detailed"`, `"concise"`, `"hidden"`): Tool calls in the transcript: detailed cards that open to their output, concise header rows that stay folded, or hidden. A failed call always shows, and approvals still appear in the approval panel.
- `tools.collapsedRead` (boolean, default `true`): Read cards start collapsed to their header line.
- `tools.collapsedSearch` (boolean, default `true`): Search cards start collapsed to their header line.
- `tools.collapsedEdit` (boolean, default `false`): Edit cards start collapsed to their header line.
- `tools.collapsedWrite` (boolean, default `true`): Write cards start collapsed to their header line.
- `tools.collapsedBash` (boolean, default `false`): Command cards start collapsed to their header line.
- `tools.collapsedMcp` (boolean, default `true`): MCP cards start collapsed to their header line.
- `tools.collapsedWeb` (boolean, default `true`): Web cards start collapsed to their header line.
- `tools.collapsedSkill` (boolean, default `true`): Skill cards start collapsed to their header line.
- `tools.collapsedHar` (boolean, default `true`): HAR cards start collapsed to their header line.
- `tools.collapsedPlugin` (boolean, default `true`): Plugin cards start collapsed to their header line.
- `tools.collapsedWait` (boolean, default `false`): Wait cards start collapsed to their header line.
- `tools.collapsedAsk` (boolean, default `false`): Ask cards start collapsed to their header line.
- `tools.collapsedOther` (boolean, default `true`): Other tool cards start collapsed to their header line.
- `tools.iconRead` (string, default `""`): Marker of a read card, drawn before its title; empty shows none.
- `tools.iconSearch` (string, default `""`): Marker of a search card, drawn before its title; empty shows none.
- `tools.iconEdit` (string, default `""`): Marker of a edit card, drawn before its title; empty shows none.
- `tools.iconWrite` (string, default `""`): Marker of a write card, drawn before its title; empty shows none.
- `tools.iconBash` (string, default `""`): Marker of a command card, drawn before its title; empty shows none.
- `tools.iconMcp` (string, default `""`): Marker of a mcp card, drawn before its title; empty shows none.
- `tools.iconWeb` (string, default `""`): Marker of a web card, drawn before its title; empty shows none.
- `tools.iconSkill` (string, default `""`): Marker of a skill card, drawn before its title; empty shows none.
- `tools.iconHar` (string, default `""`): Marker of a har card, drawn before its title; empty shows none.
- `tools.iconPlugin` (string, default `""`): Marker of a plugin card, drawn before its title; empty shows none.
- `tools.iconWait` (string, default `""`): Marker of a wait card, drawn before its title; empty shows none.
- `tools.iconAsk` (string, default `""`): Marker of a ask card, drawn before its title; empty shows none.
- `tools.iconOther` (string, default `""`): Marker of a other tool card, drawn before its title; empty shows none.
- `tools.bodyRows` (integer, default `12`; 1 to 500): Most rows of a tool card body before 'show more'.
- `tools.previewRows` (integer, default `3`; 1 to 500): Rows of a read card's output shown when it opens, before 'show more'.
- `tools.diffMode` (enum, default `"unified"`; one of `"unified"`, `"split"`): How edit cards draw a change: one column, or old and new side by side when wide enough.
- `tools.diffContext` (integer, default `3`; 0 to 50): Unchanged lines kept around each change in an edit card; longer runs fold.
- `tools.box` (enum, default `"tint"`; one of `"tint"`, `"rounded"`, `"square"`, `"bar"`, `"none"`): How a tool's output is framed: tint (a soft surface in Minimal, no frame in Full and Zen), rounded (a line with rounded corners, as Oh My Pi draws it), square (a line with square corners), bar (a coloured bar at the left) or none (no frame at all).
- `tools.showElapsed` (boolean, default `true`): Show how long each tool call took.
- `tools.shellColors` (boolean, default `true`): Draw the colours a command printed (the 16 standard colours, bold, dim and underline) in the bash card; off shows its output as plain text with the colour codes removed.
- `tools.summaryKeys` (string, default `"path, file, query, pattern, command, url, host, name, id, title"`): Arguments (comma separated, first match wins) a package or other tool's collapsed card names; the full arguments show once when it opens.
- `tools.pluginNamed` (boolean, default `true`): Title a package's tool card with the package's own name instead of the Plugin title.

### Tool cards: Approval panel

- `approvals.enabled` (boolean, default `true`; not in project files): Show the approval panel above the composer when the agent asks for permission.
- `approvals.showArguments` (boolean, default `true`; not in project files): Show the exact arguments of the request; off shows only the tool and its scope, and "Show all" has to be opened before anything is allowed.
- `approvals.maxArgumentLines` (integer, default `8`; 1 to 200; not in project files): Longest list of argument lines drawn; the rest is summarised by the overflow label.
- `approvals.codeRows` (integer, default `5`; 1 to 100; not in project files): Rows the arguments box shows before a long command is cut; a button then shows all of it.
- `approvals.showDiff` (boolean, default `true`; not in project files): Show the change a file edit would make as a diff; off, "Show all" has to be opened before it is allowed.
- `approvals.diffLines` (integer, default `400`; 1 to 2000; not in project files): Longest diff drawn before the rest is cut; a button then shows all of it.
- `approvals.inlineColumns` (integer, default `80`; 20 to 400): From this width in columns every answer (once, session, always, deny) sits on the card; below it only once and deny do and the rest fold into the menu.
- `approvals.smoothScroll` (boolean, default `true`): Glide the panel to where its scroll keys point instead of jumping there.
- `approvals.showKeys` (boolean, default `true`): Show the key of each answer next to its button.
- `approvals.widePatterns` (boolean, default `false`): Offer wide pattern permissions (any arguments, positions) from the command card's menu.

### Tool cards: Large diffs

- `diff.modalLines` (integer, default `40`; 0 to 100000): An edit card whose diff has more lines than this shows a summary and an 'open diff' button instead; 0 always draws the diff in the card.
- `diff.longLines` (enum, default `"ellipsis"`; one of `"ellipsis"`, `"wrap"`): A diff line wider than its view ends in an ellipsis, or wraps onto the rows below it.

### Tool cards: Web search card

- `search.showUrl` (boolean, default `true`): Show each web search result's address under its title.
- `search.numbered` (boolean, default `true`): Number the web search results.
- `search.showEngine` (boolean, default `true`): Name the search engine that found each result.
- `search.snippetLines` (integer, default `2`; 0 to 20): Lines of each result's excerpt; 0 hides the excerpt.
- `search.maxResults` (integer, default `10`; 1 to 100): Most web search results a card lists.

### Tool cards: Web fetch card

- `search.fetchShowUrl` (boolean, default `true`): Show the address of a fetched page.
- `search.fetchMarkdown` (boolean, default `true`): Draw a fetched page's preview as Markdown; off shows it as plain text.
- `search.fetchPreviewRows` (integer, default `8`; 1 to 500): Lines of a fetched page shown before 'show more'.

### Tool cards: File cards

- `search.showNotice` (boolean, default `true`): Show the caution an edit or write result carries, such as a file that looks generated.

### Tool cards: Session timeline look

- `replay.toneMessage` (enum, default `"subtle"`; one of `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`, `"subtle"`, `"ink"`): Colour of message events in the timeline.
- `replay.toneTool` (enum, default `"accent"`; one of `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`, `"subtle"`, `"ink"`): Colour of tool call events in the timeline.
- `replay.toneEdit` (enum, default `"success"`; one of `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`, `"subtle"`, `"ink"`): Colour of edit events in the timeline.
- `replay.toneApproval` (enum, default `"warning"`; one of `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`, `"subtle"`, `"ink"`): Colour of approval events in the timeline.
- `replay.toneError` (enum, default `"danger"`; one of `"accent"`, `"success"`, `"warning"`, `"danger"`, `"info"`, `"subtle"`, `"ink"`): Colour of error events in the timeline.

### Status line: Status line

- `statusline.preset` (enum, default `"custom"`; one of `"custom"`, `"minimal"`, `"developer"`, `"full"`, `"chips"`, `"omp"`): A whole bar in one choice: minimal, developer, full, chips, omp (Oh My Pi's bar: profile, model, folder, git and context joined by thin chevrons, a line across the gap) replace the left, centre and right segments, the separator and chips with that preset's; custom uses your own settings below.
- `statusline.pluginStatus` (boolean, default `true`): Show the status segments that installed packages publish (for example hook or job status).
- `statusline.transparent` (boolean, default `false`): Draw the status line with no background of its own, so the page colour behind it shows through.
- `statusline.priority` (string, default `"runtime,privacy,mode,context,plan,subscription,run,host,agents,jobs,notifications,model,clock,profile,workspace,git,diff,cost,theme,versions,load,battery"`): Segments from most to least important; on a narrow terminal the last ones drop first. The private and offline notice ranks high so it stays on a phone, and the host segment (empty on a local terminal) ranks high so a remote session keeps naming its machine, though a long machine name is cut short, or goes, before the folder, branch, context use or model does. The branch, line counts and cost are read after the bar is drawn, so they rank under the folder and take only room left over.
- `statusline.unlisted` (enum, default `"right"`; one of `"right"`, `"left"`, `"hidden"`): Where segments that plugins add, and that neither group lists, appear: the end of the right or left group, or nowhere.
- `statusline.chips` (boolean, default `false`): Draw each segment as a small filled chip instead of text joined by the separator.
- `statusline.tones` (boolean, default `true`): Colour a segment a package marked info, success, warning or danger with that theme colour.
- `statusline.workspaceMax` (integer, default `28`; 4 to 200): Longest workspace path, in cells, before its leading folders are dropped.
- `statusline.machineName` (enum, default `"full"`; one of `"full"`, `"short"`, `"hidden"`): How the host segment shows machine names, which often hold your account name: in full, cut to the first letter, or not at all. ssh, mosh and the multiplexer still show.
- `statusline.gitBranch` (boolean, default `true`): Name the branch in the git segment; off leaves only the change and sync marks.
- `statusline.gitDetail` (enum, default `"count"`; one of `"count"`, `"split"`, `"none"`): How the git segment counts changed paths: count (one ±n total), split (+staged ~unstaged ?untracked, as Oh My Pi shows them) or none.
- `statusline.clockSeconds` (boolean, default `false`): Show seconds in the clock segment.
- `statusline.workspaceStyle` (enum, default `"path"`; one of `"path"`, `"name"`, `"short"`): How the workspace segment names the folder: path (home as ~, cut to Workspace width), name (the folder alone) or short (leading folders as their first letter, as Oh My Pi abbreviates).
- `statusline.center` (string, default `""`): Segments in the centre group, in order, drawn between the left and right groups.
- `statusline.narrowBelow` (integer, default `60`; 10 to 400): Below this many columns (a phone) the narrow lists below replace the left, centre and right lists, when any of them is set.
- `statusline.narrowLeft` (string, default `""`): Left group on a narrow terminal. The three narrow lists are all empty to keep the wide layout.
- `statusline.narrowCenter` (string, default `""`): Centre group on a narrow terminal.
- `statusline.narrowRight` (string, default `""`): Right group on a narrow terminal.
- `statusline.density` (enum, default `"auto"`; one of `"auto"`, `"compact"`, `"comfortable"`, `"spacious"`): Cells of padding at each end of the bar: 1, 2 or 3. Auto follows the layout density (1 when compact, else 2).
- `statusline.segmentTones` (string, default `""`): Colour of a segment, as `id=tone` or `id=#rrggbb` pairs. Tones are neutral, info, success, warning, danger and accent; a pair wins over the colour a segment asks for.
- `statusline.segmentIcons` (string, default `""`): A glyph drawn before a segment's text, as `id=glyph` pairs.
- `statusline.focusMinutes` (integer, default `25`; 1 to 180): Length of a focus session started without a number of minutes.
- `statusline.position` (enum, default `"bottom"`; one of `"top"`, `"bottom"`, `"side"`): Where the status line sits: a bar above the conversation, a bar below the composer, or a column at the right edge listing one segment per row.
- `statusline.sideWidth` (integer, default `28`; 16 to 60): Columns of the side status line; text longer than the column is cut with an ellipsis.
- `statusline.foreground` (string, default `""`): Text colour of the whole bar, as #rrggbb. Empty uses the theme.
- `statusline.background` (string, default `""`): Fill of the whole bar, as #rrggbb. Empty uses the theme; Transparent wins over it.
- `statusline.segmentFills` (string, default `""`): Fill behind a segment, as `id=#rrggbb` pairs.
- `statusline.gap` (enum, default `"blank"`; one of `"blank"`, `"rule"`): What fills the space between the left and the right segments: blank, or a thin line across it as Oh My Pi draws its bar. The omp preset always draws the line.
- `statusline.separatorStyle` (enum, default `"custom"`; one of `"custom"`, `"pipe"`, `"slash"`, `"powerline"`, `"powerline-thin"`, `"block"`, `"ascii"`, `"none"`): What sits between segments: pipe, slash, powerline (needs a symbol font), powerline-thin, block, ascii (a plain \> in any mode), none, or custom (the Separator text). ASCII mode draws plain stand-ins.
- `statusline.modelFormat` (enum, default `"name"`; one of `"name"`, `"id"`, `"id+effort"`, `"short"`, `"short+effort"`, `"short+provider"`): How the model segment reads: name (the model with its effort, as the Effort format words it), id (the model id alone), id+effort, short (provider prefix and date or version suffix dropped), short+effort, short+provider (short with the provider after it).
- `statusline.providerIcon` (boolean, default `false`): Draw the provider's icon (from the icon pack) before the model's name in the model segment.
- `goal.statusSegment` (boolean, default `false`): Show the goal in the status line while the session has one. The segment is named `goal`; list it in a status line group to place it.
- `tokenRate.statusSegment` (boolean, default `false`): Show the live answer speed (for example `live ~42 tok/s`) in the status line while a reply streams. The segment is named `tokrate`; list it in a status line group to place it. It estimates from the answer text the client receives (about three bytes a token), so reasoning that is not streamed to the client is not counted and shows nothing until the answer starts.
- `tokenRate.idle` (enum, default `"last"`; one of `"last"`, `"hidden"`): What the live token rate segment shows between turns: the last turn's figure, or nothing.

### Layout: Spacing

- `layout.density` (enum, default `"default"`; one of `"comfortable"`, `"compact"`, `"default"`): Spacing and row heights: comfortable is roomiest; default gives one-row lists and controls on a character grid; compact gives one-row lists everywhere.
- `layout.hintsOneRow` (boolean, default `true`): Keep the key hints of a page on one row: when they do not fit, the least important are left out (Esc and Enter stay). Off: they wrap onto more rows.

### Layout: Sidebars

- `layout.leftSidebarMinColumns` (integer, default `110`; 20 to 400): Terminal width from which the left sidebar shows (Full interface).
- `layout.rightSidebarMinColumns` (integer, default `100`; 20 to 400): Terminal width from which the right sidebar shows (Full interface).
- `layout.leftSidebarWidth` (integer, default `30`; 8 to 80): Columns taken by the left sidebar.
- `layout.rightSidebarWidth` (integer, default `32`; 8 to 80): Columns taken by the right sidebar.
- `layout.todosInSidebar` (boolean, default `true`): Show the todo stack in the right sidebar when it is wide enough to show.
- `outline.sidebar` (boolean, default `false`): List the turns in the right sidebar (when it is wide enough to show).
- `outline.minTurns` (integer, default `2`; 1 to 100): Turns the session needs before the sidebar outline appears.
- `outline.sidebarMax` (integer, default `30`; 5 to 200): Most recent turns the sidebar lists; earlier ones stay reachable through /outline.
- `explorer.sidebar` (boolean, default `false`): Keep the file tree in the left sidebar (where it is wide enough to show).
- `explorer.rowsShown` (integer, default `40`; 5 to 200): Rows the sidebar tree shows before it scrolls.
- `changes.inSidebar` (boolean, default `true`): List the changed files in the right sidebar while there are some and it shows.
- `changes.maxRows` (integer, default `12`; 1 to 200): Most changed files the sidebar module lists; the rest are counted.

### Layout: Narrow and short windows

- `layout.compactHeaderColumns` (integer, default `60`; 10 to 400): Below this terminal width the header drops its padding to a single tight row.
- `layout.condenseRows` (integer, default `24`; 4 to 200): Below this terminal height the todo stack and intent line are not drawn.
- `layout.todoSummaryBelowColumns` (integer, default `44`; 10 to 400): Below this terminal width the todo stack collapses to a one-line summary.

### Layout: Heights

- `layout.dockMaxRows` (integer, default `16`; 3 to 100): Tallest the approval panel grows before it scrolls; opened with Show all, it may take half the window.
- `layout.dockMinRows` (integer, default `6`; 1 to 100): Rows the approval panel always keeps (it scrolls inside), so its answers stay reachable.
- `layout.minTranscriptRows` (integer, default `4`; 1 to 100): Rows the transcript always keeps; the todo stack and the approval panel shrink (and scroll) first.
- `layout.todoMaxRows` (integer, default `12`; 1 to 100): Tallest the todo stack above the composer grows before it scrolls.

### Layout: Header

- `ui.headerSize` (enum, default `"auto"`; one of `"auto"`, `"regular"`, `"compact"`): Height of the header: regular is as tall as the mark (gem.rows), compact one row. Auto is regular and falls back to compact in a short or small window.
- `header.showSession` (boolean, default `true`): Show the session name as a chip at the right of the header.
- `header.showModel` (boolean, default `true`): Show the model in use as a chip at the right of the header.
- `header.showTitle` (boolean, default `false`): Show the app title beside the mark.
- `header.showMark` (boolean, default `true`): Show the mark at the left of the header.
- `header.showSettings` (boolean, default `true`): Show the settings icon button at the right of the header.
- `header.showGear` (boolean, default `false`): Show a gear icon button at the far right edge of the header, after Commands.

### Layout: Small screens

- `responsive.autoCompact` (boolean, default `true`): Use the compact density automatically while the window is small, so a phone terminal keeps its rows; a short window also keeps one row for an empty composer.
- `responsive.compactBelowColumns` (integer, default `64`; 10 to 400): Below this width in columns the window counts as small.
- `responsive.compactBelowRows` (integer, default `24`; 4 to 200): Below this height in rows the window counts as small.
- `responsive.narrowColumns` (integer, default `60`; 10 to 400): Below this width, pages stack their rows (names above their details) and drop hints for keys a phone keyboard lacks.
- `responsive.touchColumns` (integer, default `80`; 0 to 400): At this width in columns or fewer the composer's controls are two rows tall, a finger's reach.
- `responsive.composerHintColumns` (integer, default `76`; 10 to 400): The composer shows its quiet key hint beside Send from this width in columns.
- `responsive.composerKeyColumns` (integer, default `56`; 10 to 400): The composer draws the key cap next to Send and Stop from this width in columns.
- `responsive.menuButton` (enum, default `"always"`; one of `"narrow"`, `"always"`, `"never"`): A button in the header that opens the command palette: a way in without a key chord. Narrow shows it below the stacking width.
- `responsive.panelsButton` (boolean, default `true`): While a sidebar has no room beside the conversation, a header button opens it as a drawer over it.

### Layout: Split view

- `split.minColumns` (integer, default `100`; 40 to 400): Columns the conversation area needs (the terminal's width less the sidebars) before the second session shows beside it; with less, the choice is kept and one pane is drawn.
- `split.share` (integer, default `45`; 10 to 90): Share of the conversation area the second pane takes, in percent, when it opens.
- `split.minShare` (integer, default `20`; 5 to 50): Smallest share the divider lets the second pane have, in percent.
- `split.maxShare` (integer, default `75`; 50 to 95): Largest share the divider lets the second pane have, in percent.
- `split.step` (integer, default `5`; 1 to 25): Percent the divider moves for each press of an arrow key or a resize key.
- `split.listLimit` (integer, default `50`; 5 to 500): Most saved sessions the chooser lists besides the ones already loaded.

### Layout: Focus mode

- `focus.width` (integer, default `100`; 40 to 300): Width in columns of the centred conversation and composer in focus mode (never wider than the window).
- `focus.statusline` (boolean, default `false`): Keep the status line in focus mode.
- `focus.todos` (boolean, default `true`): Keep the todo list and intent line above the composer in focus mode.
- `focus.startOn` (boolean, default `false`): Start the client in focus mode (read when the client starts).

### Layout: Minimal layout

- `minimal.paletteWidth` (integer, default `67`; 30 to 200): Columns wide the command palette is in the minimal layout, as far as the window allows.
- `minimal.paletteRows` (integer, default `22`; 10 to 60): Rows the command palette is tall in the minimal layout, as far as the window allows.
- `minimal.paletteTop` (integer, default `26`; 0 to 60): Percent of the window's height between its top edge and the command palette in the minimal layout.
- `minimal.pickerWidth` (integer, default `71`; 40 to 240): Width of the model picker in cells in the minimal layout.
- `minimal.pickerRows` (integer, default `25`; 8 to 60): Rows of the model picker's body in the minimal layout, as far as the window allows.

### Layout: Dock

- `layout.dockPills` (boolean, default `false`): Show a row of pills above the composer: the jobs, agents and todo counts and any package's status segment, each only while it has something to say.

### Interface: Interface

- `ui.mode` (enum, default `"full"`; one of `"full"`, `"minimal"`, `"zen"`, `"inline"`): Full: the windowed app with header, sidebars, panes and palette. Minimal: still a full-screen app, drawn like a classic CLI coding agent with a plain scrolling transcript with a statusline above the prompt and a slash menu below it. Zen: Full without the sidebars, so the conversation and composer take the width. Inline: runs under the shell prompt; finished conversation stays in the terminal's own scrollback and only a footer (live reply, approvals, message box, status) is redrawn, so find, outline, tour, sidebars, split view and transcript scrolling are off. All four have the same commands, keys and plugins.

### Interface: Controls

- `ui.buttonSize` (enum, default `"regular"`; one of `"regular"`, `"compact"`): Height of buttons: regular is three rows (a row of padding above and below the label), compact one row for dense desktop use.
- `ui.iconSize` (enum, default `"regular"`; one of `"compact"`, `"regular"`, `"large"`): Size of icon-only buttons: compact hugs the glyph, regular gives it the padding of a button, large is three rows tall and wider for easy clicking.
- `ui.touch` (boolean, default `false`): For tapping, as on a phone or tablet: keeps every tap target large (as ui.minTarget always) and always shows the newest reply's action bar (as messageActions.latest). Off leaves both settings in charge.
- `ui.minTarget` (enum, default `"auto"`; one of `"auto"`, `"always"`, `"never"`): Keep every tap target at least ui.minTargetRows tall and ui.minTargetColumns wide: always, never, or auto (in a narrow window, as on a phone). Buttons on and around a waiting card are one row tall where its request needs the room.
- `ui.minTargetRows` (integer, default `3`; 1 to 5): Rows a tap target keeps while the minimum tap target applies.
- `ui.minTargetColumns` (integer, default `6`; 3 to 20): Columns a tap target keeps while the minimum tap target applies.
- `ui.labels` (enum, default `"primary"`; one of `"primary"`, `"all"`, `"none"`): Which buttons carry words next to their icon: only the primary action of a view, every button, or none (icons alone).
- `ui.pageHints` (boolean, default `true`): Show the one quiet line of key hints at the foot of a page or dialog (Settings, onboarding, library); off hides it. A narrow window never shows it.
- `ui.motionScale` (integer, default `100`; 0 to 400): Speed of transitions in percent of the theme's durations: 200 takes twice as long, 0 makes them instant.

### Interface: Intro

- `launch.mode` (enum, default `"first"`; one of `"first"`, `"every"`, `"off"`): The short intro (mark and title fading in) after the app opens: on the first launch only, on every launch, or never. Reduced motion skips it.
- `launch.played` (boolean, default `false`; not in project files): The first-launch intro has played. It is set by the app; clear it to see it again.
- `launch.durationMs` (integer, default `1600`; 200 to 6000): How long the intro takes, in milliseconds.

### Interface: Landing

- `hero.enabled` (boolean, default `true`): Open an empty conversation on the landing: the artwork above a centred composer. Off keeps the composer docked at the bottom with the dashboard above it.
- `hero.art` (enum, default `"mountain"`; one of `"mountain"`, `"file"`, `"none"`): The artwork on the landing: the built-in mountains, a file of your own (hero.file), or nothing.
- `hero.file` (string, default `""`; not in project files): Path of your own artwork: a PNG or JPEG picture on graphics terminals, or a text file (braille or blocks, optionally with truecolor escapes) elsewhere. Used when the artwork is `file`.
- `hero.render` (enum, default `"auto"`; one of `"auto"`, `"image"`, `"cells"`): How the artwork is drawn: auto uses pixels on a graphics terminal and braille cells elsewhere; image or cells force one.
- `hero.tint` (enum, default `"theme"`; one of `"theme"`, `"original"`, `"mono"`): Colours of the built-in artwork: recoloured from the theme (sun in the accent, lines in the text colours), as drawn, or in the text colour alone.
- `hero.fill` (boolean, default `true`): Fill the mountains with the raised surface colour in the picture; off draws lines only.
- `hero.maxColumns` (integer, default `96`; 10 to 240): Widest the artwork grows, in terminal columns.
- `hero.maxRows` (integer, default `20`; 2 to 80): Tallest the artwork grows, in rows.
- `hero.minRows` (integer, default `6`; 1 to 80): Rows the artwork needs; with less room above the composer it is left out.
- `hero.detail` (integer, default `30`; 5 to 90): How much of a braille dot's patch the drawing must cover to raise it, in percent: lower is denser. Applies when the braille art is scaled.
- `hero.composerWidth` (integer, default `84`; 30 to 240): Width of the composer on the landing, in columns; it widens to the window once the conversation starts.
- `hero.below` (enum, default `"dashboard"`; one of `"dashboard"`, `"none"`): What sits under the composer on the landing: the home dashboard (its cards follow the Home dashboard settings) or nothing.
- `hero.belowShare` (integer, default `40`; 0 to 70): Share of the window height, in percent, left under the composer on the landing.
- `hero.transition` (boolean, default `true`): Animate the first message: the artwork fades out, the composer glides to the bottom and the conversation fades in. Off switches at once; reduced motion does the same.
- `hero.durationMs` (integer, default `420`; 50 to 3000): How long the move from the landing to the conversation takes, in milliseconds.
- `hero.easing` (enum, default `"ease-in-out"`; one of `"even"`, `"ease-in"`, `"ease-out"`, `"ease-in-out"`): The curve of the move: even speed, or easing in, out, or both.
- `hero.reverse` (boolean, default `true`): Animate back to the landing when a new, empty conversation opens.

### Interface: Settings page

- `settingsUi.descriptions` (boolean, default `true`): Show each setting's description under it.
- `settingsUi.defaults` (boolean, default `true`): Show each setting's built-in default.

### Interface: Onboarding look

- `onboarding.cardWidth` (integer, default `69`; 30 to 240): Widest the onboarding card grows, in terminal columns.
- `onboarding.cardRows` (integer, default `36`; 12 to 100): Height of the onboarding card in terminal rows, the same on every step; a shorter window shrinks it.
- `onboarding.introMs` (integer, default `1000`; 0 to 5000): How long the animated welcome plays, in milliseconds; any key skips it, 0 turns it off and reduced motion skips it.
- `onboarding.foundRows` (integer, default `8`; 3 to 40): Most entries a folder of the import tree lists before its Load more button.

### Interface: Guided tour look

- `tour.width` (integer, default `54`; 24 to 120): Width of a callout in columns (never wider than the window).
- `tour.centerBelowColumns` (integer, default `80`; 20 to 400): Windows narrower than this draw every callout as a centred card instead of beside its region.
- `tour.centerBelowRows` (integer, default `30`; 8 to 200): Windows shorter than this draw every callout as a centred card, so none is cut off.
- `tour.composerRows` (integer, default `8`; 1 to 20): Rows the composer takes at the bottom, so its callout sits just above it.
- `tour.highlight` (boolean, default `true`): Outline the part of the screen a callout is about, measured from where it is drawn right now. Off shows the callout card only.

### Interface: Saved resets

- `usage.savedResets` (boolean, default `false`; not in project files): Show the saved rate-limit resets of each subscription account in /usage and offer /usage reset to spend one. Uses unofficial provider endpoints; a reset is only ever spent after you confirm.

### Interface: Saved resets (automatic)

- `savedResets.autoSpendAfterMinutes` (integer, default `0`; 0 to 1440; not in project files): Spend one saved reset of a subscription account that has been blocked by a usage limit for this many minutes (any vendor with saved resets). 0 never spends automatically. Needs usage.savedResets.
- `savedResets.keepInReserve` (integer, default `0`; 0 to 20; not in project files): How many saved resets per account an automatic spend after a block leaves unspent. Expiry salvage may still spend a reset that is about to be lost.
- `savedResets.salvageExpiring` (boolean, default `false`; not in project files): Spend a saved reset that would otherwise expire within savedResets.spendBeforeExpiryHours, ignoring the reserve. Needs usage.savedResets.
- `savedResets.spendBeforeExpiryHours` (integer, default `6`; 1 to 720; not in project files): How close to its expiry, in hours, a saved reset is spent by expiry salvage.
- `savedResets.notifyBeforeExpiry` (boolean, default `true`): Post a notice, once per reset, when a saved reset is about to expire. Needs usage.savedResets.
- `savedResets.expiryNoticeHours` (integer, default `24`; 1 to 720): How many hours before its expiry a saved reset is announced.

### Accessibility: Accessibility

- `appearance.ascii` (boolean, default `false`): Draw every glyph (icons, markers, separators, spinners) with plain ASCII, for terminals and fonts without symbols.
- `appearance.linear` (boolean, default `false`): Linear mode for screen readers: nothing is drawn; the focused control and new replies, tool calls, approvals and questions are written as plain lines, and animations, spinners and the intro stay still. `--linear` does the same for one run, as does SYTUI\_LINEAR=1. Needs a newer SyTUI than 0.1.0-alpha.1. Applies after the client remounts, which happens on change.
- `appearance.highContrast` (boolean, default `false`): Raise the contrast of text, accent and status colours over the active theme.
- `appearance.contrastRatio` (integer, default `7`; 4 to 21): Contrast ratio (WCAG) text reaches against its surfaces in high contrast mode.
- `appearance.colorVision` (enum, default `"off"`; one of `"off"`, `"deuteranopia"`, `"protanopia"`, `"tritanopia"`): Shift the status colours (success, danger, warning, info) of any theme to hues that stay apart for this kind of colour vision: deuteranopia and protanopia (red-green) use blue and orange; tritanopia (blue-yellow) keeps green and red and moves warning and info.
- `appearance.asciiMap` (object, default `{"◆":"*","○":"o","›":">","◇":"o","▸":">","▾":"v","►":">","✓":"+","▲":"^","✗":"x","✕":"x","×":"x","❯":">","◐":"o","◑":"o","↑":"^","⏎":"enter","☰":"=","◧":"|","⚙":"*","⌕":"?","●":"*","■":"#","·":"|","…":"...","—":"-","−":"-","“":"\"","”":"\"","⠋":"|","⠙":"/","⠹":"-","⠸":"\\","⠼":"|","⠴":"/","⠦":"-","⠧":"\\","⠇":"|","⠏":"/"}`): ASCII replacement per character, in ASCII mode; a character not listed becomes the fallback.

### Accessibility: Icons

- `appearance.iconOverrides` (object, default `{}`): One glyph over the icon pack, by name: a theme icon (success), a setting path (todos.glyphs.done, tools.icons.bash) or a file glyph (file, folder, fileCode).

### Chat and tool text: Tool cards

- `tools.titleOther` (string, default `""`): Title of a other tool card; empty shows the tool's own name.
- `tools.commandTruncated` (string, default `"output truncated"`): Note under a package command's output that was cut short.
- `tools.commandTimedOut` (string, default `"timed out"`): Chip on a package command's card when it ran out of time.
- `tools.commandSignal` (string, default `"signal {signal}"`): Chip on a package command's card when a signal ended it; {signal} is its name.
- `tools.commandRefused` (string, default `"refused"`): Chip on a package command's card when the package refused to run it.

### Chat and tool text: Large diffs

- `diff.copyLabel` (string, default `""`): Button under an edit's diff that copies the whole patch to the clipboard; empty leaves the button out.

### Chat and tool text: Copy

- `copy.hunk` (string, default `""`): Button under an edit's diff that copies the new text of one hunk, without markers; {n} counts from 1. Empty leaves the buttons out.

### Status and notification text: Status line

- `statusline.localHost` (string, default `""`): Name of this machine in the host segment. Empty uses the machine's own short host name.
- `statusline.runtimeHost` (string, default `""`): Name of the machine the runtime runs on when it is not this one; the host segment joins it after this machine's name. Empty names none.

### Status and notification text: Quit

- `quit.backgroundLabel` (string, default `"Keep running in background"`): Button that leaves the work running in the runtime and closes this UI.

### Model text: Models

- `models.flowApiKey` (string, default `"API key"`): Names a sign-in with a pasted key.
- `models.flowKeyless` (string, default `"no key"`): Names a provider that needs no key.
- `models.keyLabel` (string, default `"API key"`): Label of the masked key field.
- `models.keyOptionalHint` (string, default `"Leave empty to use the environment or a keyless server."`): Shown when the provider takes a key but does not need one.
- `models.keySavedDone` (string, default `"Signed in to {provider}. The key is saved."`): Shown when a key was stored; {provider}.
- `models.keyRequired` (string, default `"Enter the key."`): Shown when a required key is empty.
- `models.checkingKey` (string, default `"Checking the key with {provider}..."`): Shown while the provider is asked whether a pasted key works; {provider} is its name.
- `models.tiersBadge` (string, default `""`): Shown when a model takes service tiers (left out by default); {count} is how many, {tiers} lists them each with its price against standard where known, for example tiers: {count}.
- `models.urlLabel` (string, default `"Endpoint URL"`): Label of the address field of an endpoint sign-in.
- `models.catalogHintKeys` (string, default `"Alt+L Turn on catalogs  Alt+Q Hide"`): Key hints under the catalog hint: the first word of each is the key; Turn on enables every catalog, Hide dismisses the hint for good.
- `models.intelligenceBadge` (string, default `""`): Said of a model that reasons, e.g. "intelligence {level}"; {level} is the highest reasoning level it takes, or the thinking text when it only switches thinking. Empty leaves it out.

### Approval and permission text: Approvals

- `approvals.commandTitle` (string, default `"Run this command?"`): Heading of a command's approval in the Minimal interface.
- `approvals.fullCommandTitle` (string, default `"Run command"`): Heading of a command's approval card in the Full interface.

### Approval and permission text: Change-by-change approval

- `approvals.reviewKeyNext` (string, default `"j"`): Moves to the next change.
- `approvals.reviewKeyPrev` (string, default `"k"`): Moves to the previous change.
- `approvals.reviewKeyToggle` (string, default `"space"`): Keeps or drops the change under the cursor; write a space as space.
- `approvals.reviewKeyAll` (string, default `"a"`): Keeps every change.
- `approvals.reviewKeyNone` (string, default `"r"`): Drops every change.
- `approvals.reviewKeyEdit` (string, default `"e"`): Rewrites the new text of the change under the cursor.
- `approvals.reviewKeyReset` (string, default `"u"`): Pressed with Ctrl while rewriting: puts back the model's new text of the change.

### Approval and permission text: Questions from the agent

- `ask.settingKey` (string, default `"Setting"`): Row naming the setting the agent wants to change.
- `ask.cliChord` (string, default `"alt+{n}"`): Key shown before an option in the Minimal interface; {n} is the option's number.

### Approval and permission text: Permissions

- `grants.commandLine` (string, default `"run {executable} in {cwd}: {mode}"`; not in project files): How a command permission is written; {executable}, {cwd} and {mode}.
- `grants.unattendedDefaultPackages` (string, default `""`; not in project files): Comma-separated origin/id of the packages preselected when you switch to pre-approved, e.g. local:sypi-example/tool.

### Approval and permission text: Network destinations

- `destinations.urlPlaceholder` (string, default `"Destination URL"`): Hint in the URL field.

### Approval and permission text: Git host setup

- `forgeSetup.apiUrlPlaceholder` (string, default `"API address, e.g. https://api.github.com"`): Hint in the server field of the API setup.
- `forgeSetup.urlLabel` (string, default `"Server"`): Caption above the server field.
- `forgeSetup.urlPlaceholder` (string, default `"Server address, e.g. https://git.example.org"`): Hint in the server field.
- `forgeSetup.badUrl` (string, default `"The server address must be an http(s) URL without a user name, query or fragment"`): Shown for an unusable server address.

### Approval and permission text: Work tracker setup

- `trackerSetup.urlLabel` (string, default `"Server"`): Caption above the server field.
- `trackerSetup.keyLabel` (string, default `"API key"`): Caption above the API key field.
- `trackerSetup.urlPlaceholder` (string, default `"Server address, e.g. https://plane.example.org"`): Hint in the server field.
- `trackerSetup.keyPlaceholder` (string, default `"API key"`): Hint in the API key field.
- `trackerSetup.keyRisk` (string, default `"Answers from the server are handed to the plugin, private data included. The key itself is never shown to it."`): Shown under the API key field.
- `trackerSetup.badUrl` (string, default `"The server address must be an http(s) URL without a user name, query or fragment"`): Shown for an unusable server address.
- `trackerSetup.noKey` (string, default `"Paste an API key"`): Shown when the API key field is empty.

### Approval and permission text: HTTP API setup

- `httpSetup.urlLabel` (string, default `"API address"`): Caption above the address field.
- `httpSetup.urlPlaceholder` (string, default `"API root, e.g. https://api.example.com/v1"`): Hint in the address field.
- `httpSetup.badUrl` (string, default `"The address must be an http(s) URL without a user name, query or fragment"`): Shown for an unusable address.

### Session text: Session commands

- `session.contextUnavailableLabel` (string, default `""`): Status line text when the model's window or the request's size is unknown (for example "ctx ?"); empty hides it.

### Session text: Session library

- `library.keyScope` (string, default `"alt+shift+s"`): Switches between this profile's sessions and every profile's.
- `library.keyPin` (string, default `"ctrl+t"`): Pins or unpins the selected session.
- `library.keyArchive` (string, default `"ctrl+d"`): Archives or restores the selected session.
- `library.keyRename` (string, default `"ctrl+r"`): Starts renaming the selected session.
- `library.keySort` (string, default `"ctrl+s"`): Switches between most recent first and by title.
- `library.keyMark` (string, default `"ctrl+b"`): Marks or unmarks the selected session for a change to several.
- `library.keyMarkAll` (string, default `"alt+shift+a"`): Marks every listed session, or clears the marks.
- `library.keyAdmissions` (string, default `"ctrl+o"`): Browses the saved admissions of the selected session.
- `library.keySearch` (string, default `"ctrl+f"`): Searches the saved messages of every session.
- `library.keyPreview` (string, default `"alt+p"`): Shows or hides the preview of the selected session; in the saved lists, the metadata of the selected admission.
- `library.keyDelete` (string, default `"ctrl+x"`): Deletes the selected session, or every marked one, after asking.
- `library.keyDeleteAll` (string, default `"alt+x"`): Deletes every listed session after asking; pinned sessions and the open one are kept.
- `library.keyPack` (string, default `"ctrl+k"`): Writes the selected session to a pack file (`sypi-session-<id>.tar`) in the folder SyPi started in. Import it with `sypi --unpack`.
- `library.deleteAllKeyed` (string, default `"Delete all ({key})"`): The delete-all button on a keyboard, naming the key that presses it; {key} is that key.

### Session text: Session timeline

- `replay.durationNone` (string, default `""`): Shown where a tool call has no measured time.
- `replay.moreFiles` (string, default `"… {n} more files"`): Line after the files list when it is cut; {n}.
- `replay.keyPrev` (string, default `"arrowleft,arrowup,h,k"`): Steps to the previous event; several keys separated by commas.
- `replay.keyNext` (string, default `"arrowright,arrowdown,l,j"`): Steps to the next event; several keys separated by commas.
- `replay.keyPrevTurn` (string, default `"["`): Jumps to the first event of the previous turn.
- `replay.keyNextTurn` (string, default `"]"`): Jumps to the first event of the next turn.
- `replay.keyFirst` (string, default `"home,g"`): Selects the first event.
- `replay.keyLast` (string, default `"end,shift+g"`): Selects the last event.
- `replay.keyPageUp` (string, default `"pageup"`): Steps back by a page of events.
- `replay.keyPageDown` (string, default `"pagedown"`): Steps on by a page of events.
- `replay.keyJump` (string, default `"enter"`): Closes the timeline and shows the selected event in the conversation.
- `replay.keyStats` (string, default `"s"`): Switches the side panel between the event and the statistics.
- `replay.keyMessages` (string, default `"1"`): Shows or hides message events.
- `replay.keyTools` (string, default `"2"`): Shows or hides tool call events.
- `replay.keyEdits` (string, default `"3"`): Shows or hides file change events.
- `replay.keyApprovals` (string, default `"4"`): Shows or hides approval events.
- `replay.keyErrors` (string, default `"5"`): Shows or hides failure events.

### Session text: Prompt templates

- `prompts.projectDirectory` (string, default `".sypi/prompts"`; not in project files): Folder of the project's prompts, relative to the workspace; empty reads none.
- `prompts.newCommand` (string, default `"new"`): `/prompts new <name>` starts a prompt in the editor.
- `prompts.editCommand` (string, default `"edit"`): `/prompts edit <name>` opens a prompt in the editor.
- `prompts.openCommand` (string, default `""`; not in project files): Program that opens a prompt file from the manager; empty uses the system opener (open or xdg-open).

### Session text: Stats

- `stats.keyShort` (string, default `"1"`): Selects the first time range.
- `stats.keyMedium` (string, default `"2"`): Selects the second time range.
- `stats.keyLong` (string, default `"3"`): Selects the third time range.
- `stats.keyMetric` (string, default `"m"`): Switches the chart between tokens, cost, sessions and messages.
- `stats.keySync` (string, default `"r"`): Reads more saved history.
- `stats.keyTab` (string, default `"t"`): Switches between Overview, Speed, Cache, Errors and Traces.

### Session text: Review changes

- `changesReview.keyNextFile` (string, default `"n"`): Selects the next changed file.
- `changesReview.keyPrevFile` (string, default `"p"`): Selects the previous changed file.
- `changesReview.keyNextHunk` (string, default `"j"`): Selects the next change; at the end of a file, the next file.
- `changesReview.keyPrevHunk` (string, default `"k"`): Selects the previous change.
- `changesReview.keyKeep` (string, default `"y"`): Keeps or un-keeps the selected change.
- `changesReview.keyRevert` (string, default `"r"`): Asks to revert the selected change.
- `changesReview.keyCopy` (string, default `"c"`): Copies the selected change.
- `changesReview.keyOpen` (string, default `"o"`): Opens the selected change's file in the editor.
- `changesReview.keyAnnotate` (string, default `"m"`): Opens the note editor on the selected change.
- `changesReview.keyRework` (string, default `"a"`): Puts the selected change into the prompt to be reworked.

### Session text: Saved requests

- `receipts.keyRefresh` (string, default `"r"`): Reads the saved requests or the open request's receipts.
- `receipts.keyInspect` (string, default `"i"`): Reads the open request's contributors.
- `receipts.keyMore` (string, default `"m"`): Reads the next older page of saved requests.
- `receipts.keyPrevious` (string, default `"arrowleft"`): Shows the previous call or contributor request.
- `receipts.keyNext` (string, default `"arrowright"`): Shows the next call or contributor request.
- `receipts.keyUp` (string, default `"arrowup"`): Selects the previous request or contributor.
- `receipts.keyDown` (string, default `"arrowdown"`): Selects the next request or contributor.
- `receipts.keyFirst` (string, default `"home"`): Shows the first contributor.
- `receipts.keyLast` (string, default `"end"`): Shows the last contributor.

### Session text: Original outputs

- `originals.keyRaw` (string, default `"r"`): Switches between the cards and the raw stored JSON.
- `originals.keyDetails` (string, default `"i"`): Shows or hides the runtime's ids and permissions.
- `originals.keyPrevious` (string, default `"arrowleft"`): Shows the byte window before this one.
- `originals.keyNext` (string, default `"arrowright"`): Shows the byte window after this one.
- `originals.keyPin` (string, default `"p"`): Pins or unpins the displayed original.
- `originals.keyRetention` (string, default `"d"`): Starts editing the retention days.

### Session text: Instruction preview

- `instructions.keyRefresh` (string, default `"r"`): Reads the preview again.
- `instructions.keyUseUnread` (string, default `"u"`): Shows the text of the files that are not read and asks whether to turn them on.
- `instructions.keyUp` (string, default `"arrowup"`): Scrolls the preview up a line.
- `instructions.keyDown` (string, default `"arrowdown"`): Scrolls the preview down a line.
- `instructions.keyPageUp` (string, default `"pageup"`): Scrolls the preview up a page.
- `instructions.keyPageDown` (string, default `"pagedown"`): Scrolls the preview down a page.

### Plugin, MCP and skill text: Plugin manager

- `extensions.pathPlaceholder` (string, default `"Plugin folder path"`): Hint in the field that takes a local plugin folder.
- `extensions.commandsLabel` (string, default `"Commands"`): Heading over the commands a package adds.
- `extensions.hostValueUserThemesDirectory` (string, default `"Your themes folder"`): Shown for a package that receives the location of your user themes folder.
- `extensions.hostValueDataDirectory` (string, default `"A private folder for its own files"`): Shown for a package that receives a private folder to keep its own files in.
- `extensions.hostValueHomeDirectory` (string, default `"Your home folder (to read its own per-user files)"`): Shown for a package that receives the location of your home folder.

### Plugin, MCP and skill text: MCP servers

- `mcp.commandPlaceholder` (string, default `"Absolute path of the program"`): Hint in the command field.
- `mcp.urlPlaceholder` (string, default `"https://host/mcp"`): Hint in the URL field.

### Plugin, MCP and skill text: Plugin surfaces

- `pluginViews.frameStart` (string, default `""`): Extra host label after the view's title in a package's frame; empty shows none.
- `pluginViews.commandHint` (string, default `"{description}"`): The line under a package's slash command in the palette; {description} is its own text.
- `pluginViews.commandTaken` (string, default `"{name} is another command · {description}"`): The line under a package's command whose {name} another command already has; {description} is the usual description line.

### Plugin, MCP and skill text: Plan mode

- `planMode.chipApproved` (string, default `""`): Status-line text after a plan is approved and until it is cleared; empty shows nothing.

### Plugin, MCP and skill text: Plugin bundles

- `pluginBundles.commandsLine` (string, default `"Commands: {names}"`; not in project files): Names of the saved prompts a bundle's commands would become; {names} lists them.

### Panel and dialog text: Command palette

- `palette.scopeCommands` (string, default `"@commands"`): Typed first, narrows the search to commands.
- `palette.scopeProfiles` (string, default `"@profiles"`): Typed first, narrows the search to profiles.

### Panel and dialog text: Hotkeys

- `cheatsheet.helpCommands` (string, default `"Commands"`): Help row for the slash command menu.
- `cheatsheet.helpKeys` (string, default `"Every key"`): Help row for the shortcut sheet.

### Panel and dialog text: Key presets

- `keys.modeNormal` (string, default `"NORMAL"`): Status line text while the vim preset is in normal mode; empty hides it.
- `keys.modeInsert` (string, default `"INSERT"`): Status line text while the vim preset is in insert mode; empty hides it.
- `keys.modeOther` (string, default `"edit"`): Status line text under the default, emacs and lean presets, which have no modes; empty hides it.

### Panel and dialog text: Context menu

- `contextMenu.pathOpen` (string, default `"Open {path}"`): Opens a file path in the editor pane; {path} is the path.
- `contextMenu.pathCopy` (string, default `"Copy path {path}"`): Copies a file path; {path} is the path.
- `contextMenu.pathAttach` (string, default `"Attach {path}"`): Adds the file to the next prompt as a mention; {path} is the path.

### Panel and dialog text: Slash commands

- `slashCommands.copyNone` (string, default `"There is no assistant reply to copy yet."`): Said when /copy finds no assistant reply in the session.
- `slashCommands.copyNoPrompt` (string, default `"There is no message of yours to copy yet."`): Said when Copy last prompt finds no message from you in the session.
- `slashCommands.copyNoCode` (string, default `"The last reply has no code block."`): Said when /copy code finds no code block in the last assistant reply.
- `slashCommands.copyNoBlock` (string, default `"There is no code block {n}; the last reply has {count}."`): Said when /copy names a code block the last assistant reply does not have. {n} is the number asked for, {count} how many blocks there are.
- `slashCommands.copyNoReply` (string, default `"There is no reply {n}; this session has {count}."`): Said when /copy names a reply number the session does not have. {n} is the number asked for, {count} how many replies there are.
- `slashCommands.copyTitle` (string, default `"Copy a reply"`): Heading of the /copy sheet that lists the replies.
- `slashCommands.copyReply` (string, default `"Reply {n}"`): Title of a row of the /copy sheet. {n} is the reply's number, counted from the first reply of the session.
- `slashCommands.retryNone` (string, default `"There is no earlier message to retry."`): Said when /retry finds no message of yours in the session.
- `slashCommands.pinNone` (string, default `"There is no session to pin yet."`): Said when /pin or /unpin runs before the session has any saved state.
- `slashCommands.pinned` (string, default `"Session pinned."`): Shown after /pin.
- `slashCommands.unpinned` (string, default `"Session unpinned."`): Shown after /unpin.
- `slashCommands.fastOn` (string, default `"Fast mode on: {provider} requests use the {tier} tier."`): Shown after /fast turns a fast tier on. {provider} is the provider id, {tier} the tier.
- `slashCommands.fastOff` (string, default `"Fast mode off: {provider} requests send no tier."`): Shown after /fast turns a fast tier off. {provider} is the provider id.
- `slashCommands.fastNone` (string, default `"{provider} has no fast tier."`): Shown when /fast is used while the model's provider has no fast tier. {provider} is the provider id.
- `slashCommands.fastRefused` (string, default `"{model} does not take the {tier} tier, so fast mode would do nothing."`): Shown when /fast is used with a model that does not take its provider's fast tier. {model} is the model, {tier} the tier.
- `slashCommands.fastNoModel` (string, default `"No model is in use, so /fast cannot tell which provider to change."`): Shown when /fast is used while no model is selected.
- `slashCommands.statusTitle` (string, default `"Status"`): Title of the /status sheet.
- `slashCommands.statusVersion` (string, default `"Version"`): Label of the version row of /status.
- `slashCommands.statusRuntime` (string, default `"Runtime"`): Label of the runtime row of /status.
- `slashCommands.statusModel` (string, default `"Model"`): Label of the model row of /status.
- `slashCommands.statusProvider` (string, default `"Provider"`): Label of the provider row of /status.
- `slashCommands.statusProfile` (string, default `"Profile"`): Label of the profile row of /status.
- `slashCommands.statusWorkspace` (string, default `"Workspace"`): Label of the workspace row of /status.
- `slashCommands.statusConnections` (string, default `"Connections"`): Label of the row of /status that counts signed-in accounts and connected MCP servers.
- `slashCommands.statusConnectionsValue` (string, default `"{accounts} accounts, {servers} MCP servers"`): The connections row of /status; {accounts} and {servers} are counts.
- `slashCommands.statusNone` (string, default `"none"`): Shown in /status for a value the runtime does not report.
- `slashCommands.bugTitle` (string, default `"Bug report"`): Heading of the /bug sheet.
- `slashCommands.bugHappened` (string, default `"What happened"`): Label of the first field of /bug.
- `slashCommands.bugExpected` (string, default `"What I expected"`): Label of the second field of /bug.
- `slashCommands.bugEnvironment` (string, default `"SyPi {version}, {platform}, node {node}\nModel {model}, profile {profile}\nWorkspace {workspace}"`): The environment lines of /bug, filled in for you. {version}, {platform}, {node}, {model}, {profile} and {workspace} are filled in.
- `slashCommands.bugTemplate` (string, default `"Bug report\n\nWhat happened:\n{happened}\n\nWhat I expected:\n{expected}\n\n{environment}\n"`): What Copy report puts on the clipboard to send wherever you report bugs; nothing is sent. {happened}, {expected} and {environment} are what the sheet holds.
- `slashCommands.unknownNotice` (string, default `"Unknown command {command}"`): Shown under the prompt when a typed command is not one of the commands; nothing is sent. {command} is what was typed, with its prefix.
- `slashCommands.bugCopy` (string, default `"Copy report"`): Copies the report to the clipboard.
- `slashCommands.bugClose` (string, default `"Close"`): Closes /bug without copying.

### Panel and dialog text: Theme studio text

- `studio.colourLabel` (string, default `"Colour"`): Label of the colour field of the selected token.
- `studio.noteKeywords` (string, default `"keywords, types"`): Says what the accent colour paints in code.

### Panel and dialog text: Focus mode

- `focus.leaveToast` (string, default `""`): Toast shown on leaving focus mode. Empty shows none.

### Panel and dialog text: Editors

- `editors.keyStatusline` (string, default `"alt+s"`): Opens the status line editor.
- `editors.keyThemes` (string, default `"alt+t"`): Opens the themes and appearance editor.
- `editors.keyKeymap` (string, default `"alt+shift+k"`): Opens the key binding editor.
- `editors.titleKeymap` (string, default `"Key bindings"`): Heading of the key binding editor.
- `editors.priority` (string, default `"priority"`): Names a segment's truncation priority.
- `editors.keyMoveLeft` (string, default `"shift+left"`): Moves a segment toward Left.
- `editors.keyMoveRight` (string, default `"shift+right"`): Moves a segment toward Hidden.
- `editors.keyMoveUp` (string, default `"shift+up"`): Moves a segment earlier in its group.
- `editors.keyMoveDown` (string, default `"shift+down"`): Moves a segment later in its group.
- `editors.keyPriorityUp` (string, default `"alt+up"`): Makes a segment survive longer.
- `editors.keyPriorityDown` (string, default `"alt+down"`): Makes a segment drop sooner.
- `editors.hintKeymap` (string, default `"Up/Down choose  Enter rebind  {reset} restores the default  Esc back"`): Key hints of the key binding editor; {reset} becomes the settings page's reset key.
- `editors.keySwap` (string, default `"ctrl+w"`): Confirms taking a chord from another action.
- `editors.lostKeys` (string, default `"conflict: {keys}"`): Shown on an action that asked for keys another action holds; {keys} stands for them.
- `editors.keyEditTheme` (string, default `"alt+shift+i"`): Edits the theme under the cursor in the theme studio.
- `editors.keyNewTheme` (string, default `"ctrl+n"`): Starts a new theme from the one under the cursor in the theme studio.

### Interface text: Command palette

- `palette.commandsTitle` (string, default `"Commands"`): Group heading of commands.

### Interface text: Global

- `keys.contextMenuAlt` (string, default `"menu"`): A second key for the context menu (the menu key of full keyboards).

### Interface text: Settings page keys

- `settingsUi.keySave` (string, default `"ctrl+s"`): Writes staged changes.
- `settingsUi.keyReset` (string, default `"ctrl+r"`): Stages the selected setting's default.
- `settingsUi.keyRevert` (string, default `"ctrl+u"`): Drops every staged change. A line edit in the search field stays the field's, so this key acts outside it.
- `settingsUi.keyScope` (string, default `"ctrl+l"`): Switches the selected setting between the global and project file.

### Interface text: Empty state

- `emptyState.suggestions` (string, default `""`): Suggestion chips on the welcome card, separated by |; choosing one fills the composer. Empty (the default) shows none.

### Interface text: Hint

- `ui.hintText` (string, default `""`): A quiet hint beside Send; {send} and {newline} become the keys bound to those actions, for example "{newline} newline". Empty shows none.

### Interface text: Settings page

- `settingsUi.parentFiles` (string, default `"read from parent folders:"`): Introduces the config files read from folders above the workspace.
- `settingsUi.contentColumns` (integer, default `89`; 40 to 400): Widest the settings list grows, in terminal columns, so descriptions wrap next to their control on a wide window.
- `settingsUi.detail` (boolean, default `false`): Show the selected setting's id, where it is set and its default under the list.
- `settingsUi.hints` (string, default `""`): Key hints under the list; empty hides them.

### Profile and onboarding text: Profile editor

- `profileEditor.noProfiles` (string, default `"The runtime holds no profiles."`): Shown with no profile.

### Profile and onboarding text: Import sheet

- `importSheet.keys` (string, default `"↑↓←→ browse  Space check  Enter preview import  Esc cancel"`): Hint line of the sheet.

### Profile and onboarding text: Onboarding profile steps

- `onboarding.grantsOtherCommands` (string, default `"other commands"`; not in project files): Commands no rule allows.
- `onboarding.grantsShowDetailsKeyed` (string, default `"Show details (d)"`; not in project files): Show details on a keyboard, naming the key that presses it.
- `onboarding.grantsHideDetailsKeyed` (string, default `"Hide details (d)"`; not in project files): Hide details on a keyboard, naming the key that presses it.
- `onboarding.grantsConfirmKeyed` (string, default `"Allow these (c)"`; not in project files): Allow these on a keyboard, naming the key that presses it.

### Profile and onboarding text: Onboarding text

- `onboarding.providerButtonKeyed` (string, default `"Sign in (a)"`): The sign-in button on a keyboard, naming the key that presses it.
- `onboarding.catalogsLabelKeyed` (string, default `"Use public model catalogs"`): The catalogs switch on a keyboard, naming the key that flips it.
- `onboarding.keysTitle` (string, default `"Key basics"`): Heading of the key basics step.
- `onboarding.keysBody` (string, default `"The keys you will use most. Every one can be rebound."`): Body of the key basics step.
- `onboarding.keyGroups` (string, default `"Chat;Get around"`): Titles of the key basics groups, split by semicolons, in the order of the key basics actions.
- `onboarding.keysMore` (string, default `"Every other key: /help, or Settings → Keys."`): The line under the key basics groups that points to the full list.
- `onboarding.noKey` (string, default `"slash command only"`): Shown for a listed action that has no key.
- `onboarding.skipKeyed` (string, default `"Skip (s)"`): The skip button on a keyboard, naming the key that presses it.

### Permissions: Starting folder

- `startup.homeFolderPrompt` (enum, default `"ask"`; one of `"ask"`, `"never"`; not in project files): Starting SyPi in your home folder: ask first whether to work there (ask), or never ask (never). The question offers Yes, No and Never ask again; the last one saves never here.

## Wording

### Model: Presets

- `model.presetSave` (default `"Save \"{name}\" as a preset"`): Save row
- `model.presetUpdate` (default `"Update preset \"{name}\""`): Update row
- `model.presetDelete` (default `"Delete preset \"{name}\""`): Delete row
- `model.presetUnknown` (default `"No preset named {name}"`): Unknown preset
- `model.presetUnavailable` (default `"{name} needs {model}, which is not available now"`): Unavailable preset

### Model: Model picker

- `models.defaultAccount` (default `"default"`): Starting account name

### Model: Providers

- `models.sources` (default `"provider"`): Model sources

### Agent: Turn guards

- `model.toolLoopExempt` (default `"wait"`; not in project files): Tools exempt from the repeat check

### Agent: Instructions

- `context.basePrompt` (default `"builtin"`; not in project files): Base prompt

### Agent: Isolation

- `subagents.branchPrefix` (default `"sypi/child-"`; not in project files): Branch prefix

### Agent: Hub

- `subagents.directSteerLabel` (default `"Steer (to this agent)"`): Direct steer label
- `subagents.filterHint` (default `"Filter agents"`): Filter hint
- `subagents.waitingFormat` (default `"{running} running, {waiting} waiting"`): Waiting format
- `subagents.steerLabel` (default `"Steer"`): Steer label
- `subagents.reviveLabel` (default `"Revive"`): Revive label
- `subagents.steerHint` (default `"Tell this agent something"`): Steer hint
- `subagents.inboxLabel` (default `"{count} unread"`): Unread text
- `subagents.steerRequest` (default `"Pass this message on to the agent \"{name}\" by writing it to @agents/{id}, then continue what you were doing. The message:\n{message}"`): Steer request

### Tools and permissions: Tools

- `runtime.searchExcludes` (default `".git,.hg,.svn,node_modules"`; not in project files): Directories search skips

### Tools and permissions: Commands

- `runtime.sandboxHiddenFolders` (default `"~/.ssh,~/.aws,~/.gnupg"`; not in project files): Folders hidden from commands

### Tools and permissions: Edit formats

- `edits.formats` (default `"whole,patch,hashline,replace,patchset"`): Enabled formats

### Input and completion: Completion

- `composer.slashPrefix` (default `"/"`): Command prefix
- `composer.modelPrefix` (default `"^"`): Model prefix

### Input and completion: Files

- `composer.filePrefix` (default `"@"`): Mention prefix

### Input and completion: References

- `composer.refPrefix` (default `"#"`): Reference prefix

### Input and completion: Skills

- `composer.skillPrefix` (default `"$"`): Skill prefix

### Input and completion: Shell

- `composer.shellPrefix` (default `"!"`): Shell prefix

### Sessions: Handoff

- `handoff.modelRole` (default `"fast"`): Summary model role

### Notifications: Notifications

- `notifications.quietFrom` (default `"22:00"`): Quiet from
- `notifications.quietTo` (default `"07:00"`): Quiet until
- `notifications.ntfyTokenEnv` (default `"SYPI_NTFY_TOKEN"`; not in project files): ntfy token variable

### Notifications: Notification center

- `center.scheduleFrom` (default `"22:00"`): Do not disturb from
- `center.scheduleTo` (default `"07:00"`): Do not disturb until

### Media: Attaching

- `images.extensions` (default `"png jpg jpeg gif webp"`): Image extensions

### Environment and editors: Environment

- `environment.copyHosts` (default `"tmux,rex,herdr"`): Hosts that copy

### Environment and editors: Multiplexers

- `multiplexers.titleFormat` (default `"{status} · {title}"`): Title format
- `multiplexers.statusRunning` (default `"running"`): Running status
- `multiplexers.statusWaiting` (default `"needs you"`): Waiting status
- `multiplexers.statusIdle` (default `"ready"`): Idle status
- `multiplexers.statusFailed` (default `"failed"`): Failed status
- `multiplexers.statusDone` (default `"done"`): Done status
- `multiplexers.unavailable` (default `"{reason}"`): Unavailable message

### Environment and editors: Panes

- `panes.unavailable` (default `"{command} is not installed."`): Missing executable message
- `panes.exited` (default `"{title} exited with {code}."`): Exit message

### Git and destinations: Plugin tokens

- `pluginCredentials.maskGlyph` (default `"•"`): Token mask

### Git and destinations: Git host setup

- `forgeSetup.credentialReference` (default `"forgejo"`; not in project files): Credential reference
- `forgeSetup.destinationPrefix` (default `"forgejo"`; not in project files): Destination prefix
- `forgeSetup.apiCredentialReference` (default `"git-api"`; not in project files): API credential reference
- `forgeSetup.apiDestinationPrefix` (default `"git-api"`): API destination prefix

### Git and destinations: Work tracker setup

- `trackerSetup.credentialReference` (default `"tracker"`; not in project files): Credential reference
- `trackerSetup.destinationPrefix` (default `"tracker"`; not in project files): Destination prefix

### Git and destinations: HTTP API setup

- `httpSetup.destinationPrefix` (default `"http"`; not in project files): Destination prefix

### MCP: MCP servers

- `mcp.maskGlyph` (default `"•"`): Secret mask

### Plugins: Catalog sources

- `extensionSources.shorthand` (default `"https://raw.githubusercontent.com/{owner}/{repo}/HEAD/index.json"`): owner/repo address

### Plugins: Package secrets

- `pluginSecrets.maskGlyph` (default `"•"`): Secret mask

### Plugins: Plugin surfaces

- `pluginViews.destructiveWords` (default `"delete, remove, clear, revoke, forget, uninstall, drop"`): Destructive button words

### Plugins: Plugin status chips

- `pluginViews.successGlyphs` (default `"✓ ✔"`): Success glyphs
- `pluginViews.dangerGlyphs` (default `"✗ ✘ ×"`): Failure glyphs
- `pluginViews.warningGlyphs` (default `"⚠ ◐ ⏳"`): Warning glyphs
- `pluginViews.infoGlyphs` (default `"● ○ ▶ ◌"`): Progress glyphs

### Profiles: Profile editor

- `profileEditor.importName` (default `"Imported"`): Imported profile name
- `profileEditor.renamedNote` (default `" (its unsaved rename to \"{pending}\" goes with it)"`): Unsaved rename note
- `profileEditor.rows` (default `"name,instructions,skills,provider,accounts,plugins,packages,context,permissions,transfer"`): Rows

### Profiles: Profiles page

- `profiles.title` (default `"Profiles"`): Title
- `profiles.none` (default `"default"`): Name of no profile
- `profiles.activeMark` (default `"active"`): Active marker
- `profiles.chainSeparator` (default `" → "`): Inheritance separator
- `profiles.follow` (default `"follow"`): Follow label
- `profiles.freeze` (default `"freeze"`): Freeze label
- `profiles.detach` (default `"detach"`): Detach label
- `profiles.conflict` (default `"conflict: parent is now {parent}, frozen at {frozen}"`): Conflict text
- `profiles.noRows` (default `"Nothing is set in this profile or the ones it inherits from."`): Empty text
- `profiles.switched` (default `"Switched to {name}"`): Switched notice
- `profiles.created` (default `"Created {name}"`): Created notice
- `profiles.hints` (default `"↑↓ profile  Tab settings  v runtime profiles  f follow  z freeze  d detach  n new  Enter switch  Esc close"`): Key hints

### Panels and menus: File explorer

- `explorer.ignore` (default `"node_modules,.DS_Store"`): Ignored names
- `explorer.agentGlyph` (default `"◆"`): Agent mark
- `explorer.openGlyph` (default `"▾"`): Open folder caret
- `explorer.closedGlyph` (default `"▸"`): Closed folder caret

### Panels and menus: Command palette

- `palette.featured` (default `"help.open cheatsheet.open model.pick model.effort model.fast session.new session.switch session.tree"`): Commands listed first
- `palette.title` (default `"Command palette"`): Title
- `palette.placeholder` (default `"Type a command, session or setting"`): Placeholder

### Panels and menus: Message actions

- `messageActions.items` (default `"message.copyText,message.copyMarkdown,message.retry,message.fork,message.quote,message.annotate,message.pin"`): Actions

### Panels and menus: Context menu

- `contextMenu.rerunKinds` (default `"read,search"`): Rerunnable tool kinds
- `contextMenu.quotePrefix` (default `"> "`): Quote prefix

### Panels and menus: Code block toolbar

- `copy.toolbarItems` (default `"code.copy,code.run,code.apply,code.save,code.open"`): Buttons
- `copy.shellLanguages` (default `"sh,bash,zsh,fish,shell,console,shell-session,terminal"`): Shell languages

### Dashboards and review: Home dashboard

- `home.projectTypes` (default `"package.json=Node | Cargo.toml=Rust | go.mod=Go | pyproject.toml=Python | requirements.txt=Python | Gemfile=Ruby | pom.xml=Java | build.gradle=Java | mix.exs=Elixir | Package.swift=Swift | CMakeLists.txt=C++ | composer.json=PHP | deno.json=Deno"`): Project types
- `home.metaParts` (default `"workspace | messages | activity"`): Session details

### Dashboards and review: Stats numbers

- `stats.currencySymbol` (default `"$"`): Currency symbol
- `stats.currencyRate` (default `"1"`): Units per US dollar

### Onboarding and tips: Onboarding

- `onboarding.steps` (default `"welcome,theme,provider,bundles,import,permissions,done"`): Steps
- `onboarding.themes` (default `"synthryn,midnight,forest,nord,catppuccin-mocha,tokyo-night,paper,github-light,catppuccin-latte,tokyo-night-day,rose-pine-dawn,solarized-light"`): Themes offered
- `onboarding.starters` (default `"General,Review,Planning"`): Starters offered

### Onboarding and tips: Guided tour

- `tour.steps` (default `"welcome,transcript,composer,approvals,statusline,sidebar-left,sidebar-right,palette,settings,extensions"`): Steps

### Onboarding and tips: Tips

- `tour.tips` (default `"Press {palette.open} to run any command, switch sessions or change a setting | Type / in the composer to list the slash commands | Type @ in the composer to attach a file | Start a line with ! to run a shell command and keep its output in the conversation | Press {settings.open} to open Settings; every label, colour and key can be changed there | Press {sidebar.left.toggle} to show or hide the left sidebar | Press {session.new} to start a new session without losing this one | Press {session.switch} to jump between sessions | Press {run.stop} while the agent works to stop it | Run /tour any time to see the guided tour again"`): Tips

### Theme: Theme

- `theme.id` (default `"synthryn"`): Theme
- `theme.dark` (default `"synthryn"`): Dark theme
- `theme.light` (default `"github-light"`): Light theme

### Chat: Transcript

- `transcript.gutter` (default `"auto"`): Side margin (columns)
- `transcript.columnWidth` (default `"auto"`): Content width (columns)
- `transcript.thinkingClosedGlyph` (default `"▸"`): Thinking closed marker
- `transcript.thinkingOpenGlyph` (default `"▾"`): Thinking open marker

### Chat: Turn headers

- `transcript.replyFootnoteItems` (default `"time,tokens,cacheMiss"`): Footnote items

### Chat: Progress

- `progress.chevronMidGlyph` (default `"◢"`): Card turning marker

### Chat: Todos

- `todos.glyphOpen` (default `"▾"`): Expanded heading
- `todos.glyphClosed` (default `"▸"`): Collapsed heading
- `todos.glyphPending` (default `"○"`): Pending
- `todos.glyphInProgress` (default `"►"`): In progress
- `todos.glyphDone` (default `"●"`): Done
- `todos.glyphDropped` (default `"×"`): Dropped

### Tool cards: Tool cards

- `tools.openGlyph` (default `"▾"`): Open marker
- `tools.closedGlyph` (default `"▸"`): Closed marker
- `tools.spinnerFrames` (default `"⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"`): Spinner frames

### Status line: Status line

- `statusline.left` (default `"runtime,workspace"`): Left segments
- `statusline.right` (default `"mode,plan,subscription,agents,jobs,notifications,run,host,privacy,git,context,model,clock,cost,profile"`): Right segments

### Layout: Header

- `header.sidebarSettingsLabel` (default `"Workspace settings"`): Sidebar settings button label

### Interface: Landing

- `hero.alt` (default `"Mountains at sunrise"`): Artwork description

### Accessibility: Accessibility

- `appearance.asciiFallback` (default `"?"`): ASCII fallback

### Accessibility: Icons

- `appearance.icons` (default `"auto"`): Icon pack

### Chat and tool text: Labels

- `labels.title` (default `"SyPi"`): Title
- `labels.emptyTranscript` (default `"Nothing here yet. Start a conversation below."`): Empty transcript

### Chat and tool text: Turn headers

- `turns.separator` (default `"  ·  "`): Separator
- `turns.timeGap` (default `" · "`): Time gap
- `turns.checkpointTitle` (default `"Checkpoint"`): Checkpoint title
- `turns.checkpointRule` (default `"Checkpoints"`): Checkpoint rule label
- `turns.checkpointDetail` (default `"turn {turn} · {files}"`): Checkpoint detail
- `turns.checkpointSaved` (default `"saved"`): Checkpoint badge
- `turns.checkpointNote` (default `"Files the agent changed in this turn are saved. /rewind restores them, /undo reverts the turn."`): Checkpoint note
- `turns.checkpointCliNote` (default `"— /rewind restores, /undo reverts"`): Checkpoint short note
- `turns.justNow` (default `"just now"`): Just now
- `turns.minutesAgo` (default `"{n}m ago"`): Minutes ago
- `turns.hoursAgo` (default `"{n}h ago"`): Hours ago
- `turns.daysAgo` (default `"{n}d ago"`): Days ago
- `turns.tokensLabel` (default `"{n} tokens"`): Token count
- `turns.cacheMissLabel` (default `"cache miss"`): Cache miss

### Chat and tool text: Tool cards

- `tools.titleRead` (default `"read"`): Read title
- `tools.titleSearch` (default `"search"`): Search title
- `tools.titleEdit` (default `"edit"`): Edit title
- `tools.titleWrite` (default `"write"`): Write title
- `tools.titleBash` (default `"bash"`): Command title
- `tools.titleMcp` (default `"mcp"`): MCP title
- `tools.titleWeb` (default `"web"`): Web title
- `tools.titleSkill` (default `"skill"`): Skill title
- `tools.titleHar` (default `"har"`): HAR title
- `tools.titlePlugin` (default `"plugin"`): Plugin title
- `tools.titleWait` (default `"wait"`): Wait title
- `tools.titleAsk` (default `"ask"`): Ask title
- `tools.moreLabel` (default `"show {n} more rows"`): Show more
- `tools.printedMoreLabel` (default `"{n} more, /ui minimal shows them"`): Show more, inline
- `tools.lessLabel` (default `"show less"`): Show less
- `tools.exitLabel` (default `"exit {code}"`): Exit status
- `tools.runningLabel` (default `"Running"`): Running
- `tools.jobButton` (default `"Open in Jobs"`): Open job button
- `tools.waitPending` (default `"waiting for jobs"`): Wait in progress
- `tools.waitOne` (default `"1 job"`): Wait summary, one job
- `tools.waitMany` (default `"{n} jobs"`): Wait summary, jobs
- `tools.waitTimedOut` (default `"timed out"`): Wait timed out
- `tools.askPending` (default `"waiting for an answer"`): Question pending
- `tools.askSkipped` (default `"skipped"`): Question skipped
- `tools.askTimedOut` (default `"timed out"`): Question timed out
- `tools.pluginParallel` (default `"Running {n} agents in parallel"`): Agents started together
- `tools.pluginDetails` (default `"Details"`): Package details button
- `tools.pluginToolTitle` (default `"{package} · {tool}"`): Package tool card title
- `tools.argumentsShow` (default `"Show arguments"`): Show arguments button
- `tools.argumentsHide` (default `"Hide arguments"`): Hide arguments button
- `tools.ranBy` (default `"run by {agent}"`): Run-by label

### Chat and tool text: Todos

- `todos.title` (default `"Todos"`): Title
- `todos.phaseCount` (default `"{done}/{total}"`): Phase progress

### Chat and tool text: Todo card

- `todos.cardMore` (default `"+{count} more"`): More tasks
- `todos.cardInit` (default `"Planned"`): Plan
- `todos.cardStart` (default `"Started"`): Start
- `todos.cardDone` (default `"Completed"`): Done
- `todos.cardDrop` (default `"Dropped"`): Drop
- `todos.cardRemove` (default `"Removed"`): Remove
- `todos.cardAppend` (default `"Added"`): Add
- `todos.cardView` (default `"Reviewed"`): View

### Chat and tool text: Todo board

- `todoBoard.title` (default `"Todo board"`): Title
- `todoBoard.pending` (default `"To do"`): Pending column
- `todoBoard.inProgress` (default `"In progress"`): In progress column
- `todoBoard.done` (default `"Done"`): Done column
- `todoBoard.dropped` (default `"Skipped"`): Skipped column
- `todoBoard.steps` (default `"{done}/{total} in {phase}"`): Phase line
- `todoBoard.empty` (default `"Nothing here"`): Empty column
- `todoBoard.noPlan` (default `"The agent has no todo list yet."`): No plan
- `todoBoard.notePrompt` (default `"Note"`): Note prompt
- `todoBoard.sentNote` (default `"Queued your note for the agent."`): Note sent
- `todoBoard.sentSkip` (default `"Asked the agent to skip it."`): Skip sent
- `todoBoard.openLabel` (default `"Board"`): Open button
- `todoBoard.close` (default `"Close"`): Close button
- `todoBoard.hints` (default `"←→↑↓ move · n note · s skip · c fold done · Esc close"`): Hints
- `todoBoard.noteHints` (default `"Enter send · Esc cancel"`): Note hints

### Chat and tool text: Goal

- `goal.segmentFormat` (default `"{label} · {spend}"`): Segment format
- `goal.kickoff` (default `"Work on the goal now."`): Kick-off message
- `goal.title` (default `"Goal"`): Title
- `goal.barFilled` (default `"█"`): Bar filled
- `goal.barEmpty` (default `"░"`): Bar empty
- `goal.stepsLabel` (default `"{step} turns"`): Turns
- `goal.budgetLabel` (default `"{used} of {budget} tokens · {left} left"`): Budget
- `goal.usedLabel` (default `"{used} tokens"`): Spend
- `goal.elapsedLabel` (default `"{time} active"`): Time
- `goal.resumeLabel` (default `"Resume"`): Resume button
- `goal.pauseLabel` (default `"Pause"`): Pause button
- `goal.completeLabel` (default `"Done"`): Complete button
- `goal.labelActive` (default `"Active"`): Active label
- `goal.labelPaused` (default `"Paused"`): Paused label
- `goal.labelLimited` (default `"Budget spent"`): Limited label
- `goal.labelBlocked` (default `"Needs you"`): Blocked label
- `goal.labelComplete` (default `"Complete"`): Complete label
- `goal.glyphActive` (default `"►"`): Active marker
- `goal.glyphPaused` (default `"‖"`): Paused marker
- `goal.glyphLimited` (default `"◐"`): Limited marker
- `goal.glyphBlocked` (default `"!"`): Blocked marker
- `goal.glyphComplete` (default `"●"`): Complete marker

### Chat and tool text: Large diffs

- `diff.summary` (default `"{added} added, {removed} removed"`): Summary
- `diff.openLabel` (default `"open diff"`): Open button
- `diff.modalTitle` (default `"Diff"`): Full-screen title
- `diff.closeLabel` (default `"close (Esc)"`): Close button
- `diff.unifiedLabel` (default `"unified"`): Unified button
- `diff.splitLabel` (default `"split"`): Split button

### Chat and tool text: Web cards

- `search.resultsLabel` (default `"{n} results"`): Results text
- `search.moreLabel` (default `"{n} more not shown"`): More results text
- `search.truncatedLabel` (default `"the tool returned only part of the results"`): Cut-off text
- `search.matchesLabel` (default `"{n} matches in {files} files"`): File matches text
- `search.offsetLabel` (default `"{path} @{offset}"`): Match at offset text
- `search.copyLabel` (default `"copy"`): Copy button
- `search.copiedLabel` (default `"sent to clipboard"`): Copied text
- `search.fetchMetaLabel` (default `"{type}, {size}"`): Page details text
- `search.fetchPageLabel` (default `"bytes {from}-{to} of {total}"`): Page range text
- `search.fetchNextLabel` (default `"more at offset {next}"`): Next page text
- `search.fetchStatusLabel` (default `"HTTP {status}"`): Status text
- `search.fetchTruncatedLabel` (default `"the tool cut the page short"`): Page cut-off text
- `search.fetchMoreLabel` (default `"show {n} more lines"`): Expand button
- `search.fetchLessLabel` (default `"show less"`): Collapse button

### Chat and tool text: File cards

- `search.globLabel` (default `"{n} paths"`): Path count text
- `search.globCutLabel` (default `"more paths matched than are listed"`): Glob cut-off text
- `search.globTimedOutLabel` (default `"the search ran out of time"`): Glob timeout text
- `search.treeLabel` (default `"{n} entries"`): Folder entries text
- `search.treeCutLabel` (default `"the listing was cut at its entry limit"`): Folder cut-off text
- `search.imageLabel` (default `"{path} ({type}, {size} bytes)"`): Image details text

### Chat and tool text: Message queue

- `queue.title` (default `"Queue · {count} items"`): Title
- `queue.elsewhereTitle` (default `"Queue · waiting for another window or folder"`): Title while another one runs
- `queue.pausedTitle` (default `"Queue paused"`): Paused title
- `queue.row` (default `"{text}"`): Row text
- `queue.stateQueued` (default `"queued"`): Queued state
- `queue.stateRunning` (default `"running"`): Running state
- `queue.stateSuspended` (default `"suspended"`): Suspended state
- `queue.statePaused` (default `"paused"`): Paused state
- `queue.removeLabel` (default `"Remove {index}"`): Remove button
- `queue.editLabel` (default `"Edit {index}"`): Edit button
- `queue.resumeLabel` (default `"Resume {index}"`): Resume button
- `queue.continueLabel` (default `"Resume queue"`): Resume queue button
- `queue.stopContinueLabel` (default `"Stop and continue queue"`): Stop and continue button
- `queue.expandLabel` (default `"Expand queue"`): Expand button
- `queue.collapseLabel` (default `"Collapse queue"`): Collapse button
- `queue.failed` (default `"Not done"`): Failure prefix

### Chat and tool text: Message actions

- `messageActions.ariaLabel` (default `"Message actions"`): Bar name
- `messageActions.copyText` (default `"Copy"`): Copy button
- `messageActions.copyMarkdown` (default `"Markdown"`): Copy Markdown button
- `messageActions.retry` (default `"Retry"`): Retry button
- `messageActions.fork` (default `"Fork"`): Fork button
- `messageActions.quote` (default `"Quote"`): Quote button
- `messageActions.edit` (default `"Edit"`): Edit button
- `messageActions.pin` (default `"Pin"`): Pin button
- `messageActions.unpin` (default `"Unpin"`): Unpin button

### Chat and tool text: Code block toolbar

- `copy.code` (default `"Copy"`): Copy button
- `copy.codeRun` (default `"Run"`): Run button
- `copy.codeApply` (default `"Apply"`): Apply button
- `copy.codeSave` (default `"Save"`): Save button
- `copy.codeOpen` (default `"Open"`): Open button
- `copy.applyPrompt` (default `"Apply this change to {path}:\n\n```{language}\n{code}\n```"`): Apply instruction
- `copy.runBusy` (default `"The prompt already holds text; send or clear it, then run the command."`): Run refused (prompt in use)
- `copy.runOff` (default `"Shell commands are turned off (composer.shellEnabled)."`): Run refused (shell off)
- `copy.toolbarLabel` (default `"Code actions"`): Toolbar name

### Chat and tool text: Stop and continue

- `runControl.confirmStop` (default `"Press {key} again to stop"`): Confirm stop
- `runControl.stop` (default `"{key} to stop"`): Stop hint
- `runControl.stopping` (default `"Stopping…"`): Stopping
- `runControl.stopped` (default `"Stopped"`): Stopped
- `runControl.continue` (default `"{key} to continue"`): Continue offer
- `runControl.stopFailed` (default `"Could not stop"`): Stop failed

### Chat and tool text: Changed files

- `changes.segment` (default `"{files} files +{added} -{removed}"`): Status line text
- `changes.segmentOne` (default `"{files} file +{added} -{removed}"`): Status line text, one file
- `changes.title` (default `"Changes {files}"`): Sidebar title
- `changes.row` (default `"{path} +{added} -{removed}"`): Row text
- `changes.more` (default `"+{n} more files"`): More text

### Chat and tool text: Outline

- `outline.title` (default `"Outline"`): Title
- `outline.placeholder` (default `"Jump to a turn"`): Placeholder
- `outline.empty` (default `"No turns yet"`): Empty
- `outline.toolsLabel` (default `"{n} tools"`): Tool count
- `outline.toolLabel` (default `"1 tool"`): One tool
- `outline.earlierLabel` (default `"… {n} earlier"`): Earlier turns
- `outline.untitled` (default `"(no text)"`): Untitled turn

### Chat and tool text: Image text

- `images.placeholder` (default `"{name}  {width}x{height}  {size}"`): Placeholder card
- `images.unknownSize` (default `"?"`): Unknown dimensions
- `images.openLabel` (default `"open"`): Open button
- `images.openedLabel` (default `"opened"`): Opened tag
- `images.openFailed` (default `"could not open {name}: {reason}"`): Open failure
- `images.alt` (default `"{name}"`): Alternative text
- `images.caption` (default `"{name}  {width}x{height}  {size}"`): Image caption
- `images.chip` (default `"{name} {width}x{height}"`): Chip label
- `images.chipRemove` (default `"x"`): Chip remove
- `images.notFound` (default `"{path} does not exist on this machine."`): Missing path
- `images.clipboardEmpty` (default `"No image on the clipboard, or your terminal did not send it (that needs the Kitty clipboard protocol)."`): Empty clipboard
- `images.clipboardRefused` (default `"The clipboard read was refused. Allow it at your terminal's prompt and paste again."`): Clipboard refused
- `images.clipboardTimedOut` (default `"The terminal did not answer the clipboard read in time. Answer its prompt and paste again."`): Clipboard timed out
- `images.clipboardTooLarge` (default `"The image from your terminal is over the {limit} limit."`): Terminal image too large
- `images.remoteMissing` (default `"{path} is not on {host}, and your terminal did not send the file (that needs the Kitty clipboard protocol). Copy it over first (scp {path} {host}:) and paste the remote path."`): Missing over SSH
- `images.tooLarge` (default `"{name} is {size}; the limit is {limit}."`): Too large
- `images.tooMany` (default `"A prompt takes at most {count} images."`): Too many
- `images.unsupported` (default `"{name} is not a readable image."`): Unsupported file
- `images.resultName` (default `"image"`): Result image name
- `images.emptyPrompt` (default `"Describe the attached image."`): Prompt for images alone
- `images.blocked` (default `"Images are blocked (images.block). Remove the images or turn the setting off."`): Images blocked
- `images.noVision` (default `"{model} does not read images. Pick a model with vision (/model) or remove the images."`): No vision
- `images.undrawable` (default `"not drawn: {why}"`): Not drawn note
- `images.whyFormat` (default `"only PNG and JPEG are drawn"`): Reason: format
- `images.whySize` (default `"over {limit}"`): Reason: size
- `images.limitPixels` (default `"4 megapixels"`): Pixel limit
- `images.limitSide` (default `"4096 pixels a side"`): Side limit

### Chat and tool text: Diagram text

- `diagrams.sourceLabel` (default `"show source"`): Show source button
- `diagrams.diagramLabel` (default `"show diagram"`): Show diagram button
- `diagrams.openLarger` (default `"open larger"`): Open larger button
- `diagrams.cellRoute` (default `"this terminal view cannot show pictures"`): No pictures note
- `diagrams.drawing` (default `"drawing the diagram..."`): Drawing note
- `diagrams.notDrawn` (default `"not drawn: {why}"`): Not drawn note

### Chat and tool text: Annotations

- `annotate.label` (default `"Annotate"`): Action label
- `annotate.title` (default `"Add a note"`): Editor title
- `annotate.linesPlaceholder` (default `"Lines (2 or 2-4)"`): Lines placeholder
- `annotate.notePlaceholder` (default `"Your note"`): Note placeholder
- `annotate.save` (default `"Add note"`): Add button
- `annotate.cancel` (default `"Cancel"`): Cancel button
- `annotate.badRange` (default `"Lines must be a number or a range inside 1-{count}."`): Bad lines
- `annotate.empty` (default `"Write a note first."`): Empty note
- `annotate.tray` (default `"Notes ({count})"`): Tray label
- `annotate.chip` (default `"{source}: {note}"`): Note row
- `annotate.remove` (default `"x"`): Remove button
- `annotate.blockHeader` (default `"Notes on earlier text ({count}):"`): Block heading
- `annotate.blockSource` (default `"{n}. {source}"`): Block source line
- `annotate.blockNote` (default `"Note: {note}"`): Block note line
- `annotate.blockMore` (default `"… {count} more lines"`): Block cut

### Chat and tool text: HAR captures

- `har.chip` (default `"{name} (HAR)"`): Chip label
- `har.chipRemove` (default `"x"`): Chip remove
- `har.outside` (default `"{path} is not inside the workspace, so the runtime cannot read it as a HAR capture."`): Outside the workspace
- `har.tooMany` (default `"At most {count} HAR files go with one prompt."`): Too many
- `har.line` (default `"{method} {status} {url} {ms}ms"`): Entry line
- `har.summary` (default `"{matched} of {total} requests"`): List summary
- `har.timings` (default `"{matched} requests, {total} ms in all, median {p50} ms, p95 {p95} ms, slowest {max} ms"`): Timings summary
- `har.empty` (default `"No request matches."`): No match
- `har.more` (default `"{n} more requests"`): More button
- `har.entry` (default `"{method} {url} -> {status}"`): Entry heading
- `har.requestLabel` (default `"request"`): Request label
- `har.responseLabel` (default `"response"`): Response label
- `har.failed` (default `"{reason}"`): Failure

### Chat and tool text: Agents

- `subagents.segmentLabel` (default `"agents"`): Segment label
- `subagents.segmentFormat` (default `"{label} {active}/{total}"`): Segment format
- `subagents.viewTitle` (default `"Agent"`): Viewer title
- `subagents.listLabel` (default `"All agents"`): List button
- `subagents.stopLabel` (default `"Stop"`): Stop button
- `subagents.closeLabel` (default `"Close"`): Close button
- `subagents.servedBy` (default `"served by"`): Served by
- `subagents.fellBack` (default `"fell back from"`): Fell back from
- `subagents.emptyView` (default `"No output yet."`): Empty viewer
- `subagents.noAgents` (default `"No agents yet."`): Empty agent list
- `subagents.reasonUnavailable` (default `"not available"`): Reason: unavailable
- `subagents.reasonProviderError` (default `"provider error"`): Reason: provider-error
- `subagents.reasonRateLimit` (default `"rate limited"`): Reason: rate-limit

### Chat and tool text: Outcomes

- `subagents.outcomeCompleted` (default `"done"`): Outcome: completed
- `subagents.outcomeFailed` (default `"failed"`): Outcome: failed
- `subagents.outcomeStopped` (default `"stopped"`): Outcome: stopped
- `subagents.outcomeUnknown` (default `"unknown"`): Outcome: unknown

### Chat and tool text: Tray

- `subagents.title` (default `"Agents"`): Title
- `subagents.isolatedLabel` (default `"worktree"`): Isolated tag

### Status and notification text: Status line

- `statusline.separator` (default `"  ·  "`): Separator
- `statusline.ellipsis` (default `"…"`): Ellipsis
- `statusline.overflowLabel` (default `"…"`): Overflow label
- `statusline.runtimeLabel` (default `"runtime"`): Runtime label
- `statusline.hostJoin` (default `"+"`): Host joiner
- `statusline.runIdle` (default `"idle"`): Run: idle
- `statusline.runRunning` (default `"running"`): Run: running
- `statusline.runFailed` (default `"failed"`): Run: failed

### Status and notification text: Activity line

- `intent.spinner` (default `"⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"`): Spinner frames
- `intent.working` (default `"working"`): Working label
- `intent.awaitingAnswer` (default `"Waiting for your answer"`): Waiting for your answer
- `intent.promptWaits` (default `"1 prompt waits"`): One queued prompt
- `intent.promptsWait` (default `"{count} prompts wait"`): Queued prompts
- `intent.separator` (default `"  ·  "`): Separator
- `intent.unitSeconds` (default `"s"`): Seconds unit
- `intent.unitMinutes` (default `"m"`): Minutes unit
- `intent.hiddenTools` (default `"mcp-tool,plugin-tool,tool"`): Hidden tool names

### Status and notification text: Notification center

- `center.title` (default `"Notifications"`): Title
- `center.empty` (default `"Nothing here yet"`): Empty
- `center.emptyHint` (default `"Runs, jobs and plugins tell you here when something needs you."`): Empty hint
- `center.badge` (default `"{n} new"`): Badge
- `center.dndBadge` (default `"do not disturb"`): Do-not-disturb badge
- `center.dndOn` (default `"Do not disturb is on"`): Do-not-disturb on toast
- `center.dndOff` (default `"Do not disturb is off"`): Do-not-disturb off toast
- `center.disabled` (default `"The notification center is off"`): Off message
- `center.today` (default `"Today"`): Today
- `center.yesterday` (default `"Yesterday"`): Yesterday
- `center.allSources` (default `"All sources"`): All sources
- `center.allSeverities` (default `"All severities"`): All severities
- `center.sourceLabel` (default `"Source"`): Source filter label
- `center.severityLabel` (default `"Severity"`): Severity filter label
- `center.markRead` (default `"Mark all read"`): Mark read button
- `center.clear` (default `"Clear"`): Clear button
- `center.close` (default `"Close"`): Close button
- `center.dndButton` (default `"Do not disturb"`): Do-not-disturb button
- `center.older` (default `"… {n} older"`): Older line
- `center.sourceRun` (default `"Run"`): Run source
- `center.sourceApproval` (default `"Approval"`): Approval source
- `center.sourceJob` (default `"Job"`): Job source
- `center.sourcePlugin` (default `"Plugin"`): Plugin source
- `center.sourceSystem` (default `"System"`): System source
- `center.sourceSubscription` (default `"Subscription"`): Subscription source
- `center.iconRun` (default `"▶"`): Run icon
- `center.iconApproval` (default `"◇"`): Approval icon
- `center.iconJob` (default `"⚙"`): Job icon
- `center.iconPlugin` (default `"▣"`): Plugin icon
- `center.iconSystem` (default `"•"`): System icon
- `center.iconSubscription` (default `"⌛"`): Subscription icon
- `center.unreadMark` (default `"●"`): Unread mark
- `center.openSession` (default `"Open session"`): Open session action
- `center.viewApproval` (default `"View approval"`): View approval action
- `center.openJob` (default `"Open job"`): Open job action
- `center.open` (default `"Open"`): Open action
- `center.search` (default `"Search notifications"`): Search placeholder

### Status and notification text: Notifications

- `notifications.textRunFinishedTitle` (default `"SyPi: run {state}"`): runFinished title
- `notifications.textRunFinishedBody` (default `"The agent's run {state}."`): runFinished body
- `notifications.textApprovalTitle` (default `"SyPi: approval needed"`): approval title
- `notifications.textApprovalBody` (default `"A tool is waiting for your answer."`): approval body
- `notifications.textSubscriptionTitle` (default `"SyPi: subscription {state}"`): subscription title
- `notifications.textSubscriptionBody` (default `"The provider usage window is {state}."`): subscription body
- `notifications.textErrorTitle` (default `"SyPi: run failed"`): error title
- `notifications.textErrorBody` (default `"The run ended with an error."`): error body
- `notifications.textJobFinishedTitle` (default `"SyPi: background job {state}"`): jobFinished title
- `notifications.textJobFinishedBody` (default `"A command the agent ran in the background {state}."`): jobFinished body
- `notifications.textQuestionTitle` (default `"SyPi: question for you"`): question title
- `notifications.textQuestionBody` (default `"The agent is waiting for your answer."`): question body
- `notifications.textPaneFinishedTitle` (default `"SyPi: pane {state}"`): paneFinished title
- `notifications.textPaneFinishedBody` (default `"A program in a pane {state}."`): paneFinished body
- `notifications.textPlanReadyTitle` (default `"SyPi: plan ready"`): planReady title
- `notifications.textPlanReadyBody` (default `"The plan is waiting for your approval."`): planReady body

### Status and notification text: Toast text

- `toasts.copied` (default `"Copied to the clipboard"`): Copied toast
- `toasts.copiedTmux` (default `"Copied to the tmux buffer"`): Copied in tmux toast
- `toasts.copySent` (default `"Sent to the terminal's clipboard"`): Copy sent toast
- `toasts.copyFailed` (default `"Could not copy: {reason}"`): Copy failed toast
- `toasts.jobFinished` (default `"Job finished: {label}"`): Job finished toast
- `toasts.jobFailed` (default `"Job failed: {label}"`): Job failed toast
- `toasts.pluginFailed` (default `"{message}"`): Plugin notice toast
- `toasts.dismiss` (default `"Dismiss"`): Dismiss button
- `toasts.closeGlyph` (default `"✕"`): Dismiss glyph

### Status and notification text: Subscription

- `subscription.segment` (default `"paused {window} · {countdown}"`): Segment text
- `subscription.resuming` (default `"resuming…"`): Resuming text
- `subscription.bannerText` (default `"{provider} account {account}: {window} limit reached. Resuming in {countdown}."`): Banner text
- `subscription.resumeLabel` (default `"Resume now"`): Resume button
- `subscription.cancelLabel` (default `"Cancel"`): Cancel button
- `subscription.failed` (default `"Not sent"`): Failure prefix

### Status and notification text: Quit

- `quit.resumeLabel` (default `"Resume this session with:"`): Resume command heading
- `quit.title` (default `"Quit with work running?"`): Dialog title
- `quit.body` (default `"Active or queued work remains. Choose what happens when this UI closes."`): Dialog text
- `quit.approvalWait` (default `"Approval pending: it waits {minutes} min in the background, then is cancelled."`): Approval wait note
- `quit.approvalForever` (default `"Approval pending: it waits in the background until you return."`): Approval wait note (no limit)
- `quit.stopLabel` (default `"Stop and quit"`): Stop button
- `quit.rememberLabel` (default `"Remember my choice"`): Remember checkbox
- `quit.markOn` (default `"■"`): Ticked mark
- `quit.markOff` (default `"□"`): Unticked mark
- `quit.cancelLabel` (default `"Cancel"`): Cancel button
- `quit.waiting` (default `"Waiting for runtime confirmation…"`): Waiting text
- `quit.settingsTitle` (default `"Quit settings"`): Preference title
- `quit.settingsSummary` (default `"When quitting with work: {choice}"`): Preference summary
- `quit.askLabel` (default `"Ask each time"`): Ask option
- `quit.closeSettingsLabel` (default `"Close settings"`): Close preference button

### Status and notification text: Usage

- `usage.title` (default `"Usage"`): Title
- `usage.sessionHeading` (default `"This session"`): Session heading
- `usage.contextHeading` (default `"Context window"`): Context heading
- `usage.requests` (default `"{count} requests"`): Requests
- `usage.input` (default `"Input tokens"`): Input row
- `usage.output` (default `"Output tokens"`): Output row
- `usage.cost` (default `"Cost"`): Cost row
- `usage.costFormat` (default `"${value}"`): Cost format
- `usage.used` (default `"Last request"`): Context row
- `usage.window` (default `"Window allows"`): Window row
- `usage.share` (default `"Share used"`): Share row
- `usage.toolsHeading` (default `"Tools"`): Tools heading
- `usage.toolsTotal` (default `"Total"`): Tools total
- `usage.nameOnly` (default `"name only"`): Name-only tag
- `usage.toolsNote` (default `"Estimates at about three bytes a token; plugin and MCP tools are sized by name only."`): Tools note
- `usage.known` (default `"known"`): Known tag
- `usage.estimated` (default `"estimated"`): Estimated tag
- `usage.unavailable` (default `"unavailable"`): Unavailable tag
- `usage.missing` (default `"n/a"`): Missing value
- `usage.loading` (default `"Reading usage"`): Loading
- `usage.noSession` (default `"No session is open"`): No session
- `usage.unsupported` (default `"This runtime does not report usage"`): Unsupported
- `usage.noContext` (default `"No request measured yet"`): No context
- `usage.close` (default `"Close"`): Close button
- `usage.hints` (default `"Esc close"`): Hints

### Status and notification text: Failed requests

- `failures.plain` (default `"The request failed: {reason}. Nothing was changed, so it is safe to send it again."`): Plain failure
- `failures.plainBare` (default `"The request failed. Nothing was changed, so it is safe to send it again."`): Plain failure without a reason
- `failures.interruptedTitle` (default `"Interrupted by a crash"`): Interrupted turn title
- `failures.interruptedLabel` (default `"Continue the interrupted turn"`): Continue interrupted turn button
- `failures.interruptedDismissLabel` (default `"Dismiss"`): Dismiss interrupted turn button
- `failures.interruptedPrompt` (default `"My previous turn was interrupted by a crash before it finished.{tools} Do not repeat any of those calls blindly: check the current state first, then continue the work."`): Interrupted turn message

### Status and notification text: Background jobs

- `jobs.segmentLabel` (default `"jobs"`): Segment label
- `jobs.segmentFormat` (default `"{label} {running}"`): Segment format
- `jobs.title` (default `"Jobs"`): Title
- `jobs.viewTitle` (default `"Job"`): Viewer title
- `jobs.cancelLabel` (default `"Cancel"`): Cancel button
- `jobs.closeLabel` (default `"Close"`): Close button
- `jobs.emptyOutput` (default `"No output yet."`): Empty output
- `jobs.earlierNote` (default `"… earlier output not shown"`): Earlier output note
- `jobs.loadFailed` (default `"Output unavailable"`): Output failure

### Status and notification text: Job status chips

- `jobs.chipRunning` (default `"running"`): Status chip: running
- `jobs.chipDone` (default `"exit {code}"`): Status chip: done
- `jobs.chipFailed` (default `"exit {code}"`): Status chip: failed
- `jobs.chipCancelled` (default `"cancelled"`): Status chip: cancelled
- `jobs.chipTimedOut` (default `"timed out"`): Status chip: timed\_out

### Status and notification text: Job glyphs

- `jobs.glyphRunning` (default `"◆"`): Glyph: running
- `jobs.glyphDone` (default `"●"`): Glyph: done
- `jobs.glyphFailed` (default `"✕"`): Glyph: failed
- `jobs.glyphCancelled` (default `"■"`): Glyph: cancelled
- `jobs.glyphTimedOut` (default `"▲"`): Glyph: timed\_out
- `subagents.glyphQueued` (default `"○"`): Glyph: queued
- `subagents.glyphRunning` (default `"◆"`): Glyph: running
- `subagents.glyphStopping` (default `"◇"`): Glyph: stopping
- `subagents.glyphCompleted` (default `"●"`): Glyph: completed
- `subagents.glyphFailed` (default `"✕"`): Glyph: failed
- `subagents.glyphStopped` (default `"■"`): Glyph: stopped
- `subagents.glyphUnknown` (default `"?"`): Glyph: unknown

### Model text: Models

- `models.pickerTitle` (default `"Choose model"`): Picker title
- `models.pickerPlaceholder` (default `"Search models and providers"`): Picker search hint
- `models.emptyLabel` (default `"No model matches."`): No-match text
- `models.loadingLabel` (default `"Loading models..."`): Loading text
- `models.currentBadge` (default `"current"`): Current badge
- `models.favouriteBadge` (default `"favourite"`): Favourite badge
- `models.contextBadge` (default `"{tokens} context"`): Context badge
- `models.costBadge` (default `"{band}"`): Cost badge
- `models.noCapabilities` (default `"capabilities not reported"`): No-capabilities text
- `models.badgeSeparator` (default `" · "`): Badge separator
- `models.groupFavourites` (default `"Favourites"`): Favourites group
- `models.groupRecent` (default `"Recent"`): Recent group
- `models.groupModels` (default `"Models"`): Models group
- `models.groupSignIn` (default `"Not signed in"`): Sign-in group
- `models.groupFailed` (default `"{provider} · could not list"`): Could-not-list group
- `models.retryLabel` (default `"Retry"`): Retry label
- `models.groupLocal` (default `"{provider} · local"`): Local provider group
- `models.groupLimited` (default `"{provider} · limited by account (your plan lists {listed} of {total})"`): Account-limited group
- `models.signInItem` (default `"Sign in to {provider}"`): Sign-in entry
- `models.signInMore` (default `"{count} more providers: type a name to find one"`): More sign-ins entry
- `models.reasoningTitle` (default `"Reasoning level"`): Reasoning title
- `models.reasoningPlaceholder` (default `"Choose a level"`): Reasoning search hint
- `models.levelDefault` (default `"Provider default"`): Default level
- `models.thinkingOn` (default `"Thinking on"`): Thinking on entry
- `models.thinkingOff` (default `"Thinking off"`): Thinking off entry
- `models.loginTitle` (default `"Sign in to a provider"`): Provider list title
- `models.loginPlaceholder` (default `"Search providers"`): Provider search hint
- `models.groupSignedIn` (default `"Signed in"`): Signed-in group
- `models.groupProviders` (default `"Providers"`): Providers group
- `models.flowOauth` (default `"browser"`): Browser flow
- `models.flowDevice` (default `"device code"`): Device-code flow
- `models.flowCloud` (default `"cloud credential"`): Cloud flow
- `models.signOutVerb` (default `"sign out"`): Sign-out search word
- `models.signOutItem` (default `"Sign out of {provider} ({account})"`): Sign-out entry
- `models.signOutActive` (default `"in use"`): Active account mark
- `models.sheetTitle` (default `"Sign in to {provider}"`): Sheet title
- `models.oauthInstruction` (default `"Open this address in your browser and approve access. Then paste the code or the final address below."`): Browser instruction
- `models.deviceInstruction` (default `"Open this address on any device and enter the code:"`): Device instruction
- `models.addressLabel` (default `"Address"`): Address label
- `models.codeLabel` (default `"Your code"`): Code label
- `models.copyAddress` (default `"Copy address"`): Copy-address button
- `models.copyCode` (default `"Copy code"`): Copy-code button
- `models.copied` (default `"Copied."`): Copied text
- `models.waiting` (default `"Waiting for you to approve in the browser..."`): Waiting text
- `models.pasteLabel` (default `"Code or final address"`): Paste label
- `models.modelLabel` (default `"Model"`): Model label
- `models.cloudLabel` (default `"Cloud credential (JSON)"`): Cloud credential label
- `models.optionsLabel` (default `"Account settings (JSON); needs {requires}"`): Options label
- `models.settingLabel` (default `"Account setting: {name}"`): Setting label
- `models.startButton` (default `"Start sign-in"`): Start button
- `models.finishButton` (default `"Finish sign-in"`): Finish button
- `models.saveButton` (default `"Save key"`): Save button
- `models.cancelButton` (default `"Cancel"`): Cancel button
- `models.working` (default `"Working..."`): Working text
- `models.signedInDone` (default `"Signed in to {provider}."`): Signed-in text
- `models.signedOutDone` (default `"Signed out of {provider}."`): Signed-out text
- `models.modelRequired` (default `"Choose the model this account should use."`): Model-required text
- `models.refusal` (default `"{provider} cannot be added yet: {reason}"`): Refusal text
- `models.destinationCancel` (default `"Keep current model"`): Destination cancel button
- `models.storageWarning` (default `"Keys are stored without an OS keychain: {warning}"`): Storage warning
- `models.switching` (default `"Switching to {model}..."`): Switching text
- `models.pastePlaceholder` (default `"Paste it here"`): Paste placeholder
- `models.continueButton` (default `"Continue"`): Continue button
- `models.providersLoading` (default `"Loading providers..."`): Providers loading text
- `models.startModelLabel` (default `"Start on a model"`): Starting model heading
- `models.startModelMore` (default `"Show {n} more ({left} left)"`): Load more models row
- `models.modelListTitle` (default `"Choose a model"`): Sign-in model list title
- `models.modelListPlaceholder` (default `"Search models"`): Sign-in model search hint
- `models.reasoningBadge` (default `"reasoning"`): Reasoning badge
- `models.windowBadge` (default `"{tokens} window (chosen)"`): Chosen window badge
- `models.fullWindowBadge` (default `"${usd} to fill it"`): Full window cost badge
- `models.windowRefusedBadge` (default `"chosen window too large"`): Window refused note
- `models.tierBadge` (default `"tier {tier}"`): Chosen tier badge
- `models.tierRefusedBadge` (default `"chosen tier not offered"`): Tier refused note
- `models.modelTierLabel` (default `"Tier for {model}: {tier}"`): Model tier entry
- `models.modelTierNone` (default `"provider default"`): No model tier text
- `models.modelTierHint` (default `"Enter steps through the tiers this model takes, then clears the choice."`): Model tier hint
- `models.windowTitle` (default `"Context window for {model}"`): Context window group title
- `models.windowOptionLabel` (default `"{tokens} tokens {chosen}"`): Context window entry
- `models.windowChosen` (default `"(chosen)"`): Chosen window text
- `models.windowStandard` (default `"standard"`): Standard window text
- `models.windowPrice` (default `"${input} in / ${output} out per MTok"`): Window price text
- `models.windowPriceNone` (default `"price not listed"`): Window without price text
- `models.thinkingBadge` (default `"reasoning"`): Thinking badge
- `models.visionBadge` (default `"vision"`): Vision badge
- `models.groupRoles` (default `"Roles"`): Roles group
- `models.roleBadge` (default `"for {roles}"`): Role badge
- `models.roleEntry` (default `"{role}: {model}"`): Role entry
- `models.cycleNotice` (default `"Model: {model}"`): Cycle notice
- `models.cycleNone` (default `"No other model to switch to."`): Cycle refusal
- `models.noModel` (default `"No listed model is in use, so there is no reasoning effort to set. Choose one with /model."`): No model refusal
- `models.noReasoning` (default `"{model} takes no reasoning effort."`): No reasoning refusal
- `models.flowAgent` (default `"provider's own agent"`): Agent flow
- `models.agentInstruction` (default `"The agent opened its own Google sign-in in your browser. Finish it there; if no page opened, use this address:"`): Agent sign-in instruction
- `models.signInButton` (default `"Sign in"`): Endpoint sign-in button
- `models.agentUpdateButton` (default `"Update agent"`): Agent update button
- `models.agentRemoveButton` (default `"Remove agent"`): Agent remove button
- `models.agentUpdated` (default `"Updated {provider}'s agent to {version}."`): Agent updated text
- `models.agentCurrent` (default `"{provider}'s agent is up to date ({version})."`): Agent current text
- `models.agentRemoved` (default `"Removed {provider}'s agent."`): Agent removed text
- `models.agentSignedOutDone` (default `"Signed out of {provider} in SyPi. This does not sign its agent out of Google: revoke access at myaccount.google.com/permissions to do that."`): Agent signed-out text
- `models.destinationTitle` (default `"History goes to another account"`; not in project files): Destination heading
- `models.destinationNotice` (default `"This conversation's history will be sent to {to} instead of {from}."`; not in project files): Destination notice
- `models.destinationName` (default `"{provider} / {account} / {model}"`; not in project files): Destination name
- `models.destinationConfirm` (default `"Send history there"`; not in project files): Destination confirm button
- `models.confirmTitle` (default `"Send your prompts to {origin}?"`; not in project files): Host confirmation title
- `models.confirmBody` (default `"Your prompts and the code in them will be sent to this host. Allow it only if you trust it."`; not in project files): Host confirmation warning
- `models.confirmAllow` (default `"Allow"`; not in project files): Allow button
- `models.installTitle` (default `"Install {provider}'s agent?"`; not in project files): Agent install title
- `models.installBody` (default `"This downloads a program from the source below and runs it on this machine. Nothing is downloaded until you approve this exact release."`; not in project files): Agent install notice
- `models.installApprove` (default `"Install this release"`; not in project files): Agent install button
- `models.installVersion` (default `"Version"`; not in project files): Agent version label
- `models.installSource` (default `"Downloaded from"`; not in project files): Agent source label
- `models.installSize` (default `"Size"`; not in project files): Agent size label
- `models.installChecksum` (default `"SHA-256"`; not in project files): Agent checksum label
- `models.installVerification` (default `"Verification"`; not in project files): Agent verification label
- `models.installLocation` (default `"Installed to"`; not in project files): Agent location label
- `models.installRuns` (default `"Runs"`; not in project files): Agent program label
- `models.installLicense` (default `"License"`; not in project files): Agent license label
- `models.installUnknownSize` (default `"not published"`; not in project files): Unknown size text
- `models.deprecatedBadge` (default `"deprecated"`): Deprecated tag
- `models.catalogHint` (default `"For more accurate model details and choices, turn on the public catalogs (models.dev, pi.dev, OpenRouter). Only public model lists are fetched; no keys or chat content are sent."`): Catalog hint
- `models.defaultOnlyHint` (default `"{providers} does not list its models, so only its default is shown."`): Default-only explanation
- `models.effortLabel` (default `"Reasoning effort"`): Effort row title
- `models.effortHint` (default `"Applies to models that reason"`): Effort row hint
- `models.effortRowLabel` (default `"Effort"`): Effort row name
- `models.effortValue` (default `"‹ {value} ›"`): Effort row value
- `models.toolsBadge` (default `"tools"`): Tools badge
- `models.intelligenceThinking` (default `"thinking"`): Thinking intelligence level
- `models.capabilitySeparator` (default `", "`): Capability separator
- `models.costBands` (default `"$,$$,$$$"`): Price bands
- `models.costLimits` (default `"1,10"`): Price band limits
- `models.catalogsOn` (default `"Public model catalogs are on."`): Catalogs on notice
- `models.modelAfterSignIn` (default `"You choose a model after sign-in; {provider}'s default until then."`): Subscription model note
- `models.failedItem` (default `"Could not list {provider}"`): Could-not-list entry
- `models.groupCustomFile` (default `"Your providers file"`): File group title
- `models.customFileStatus` (default `"Providers file: {count} loaded"`): File status text
- `models.customFileProblem` (default `"{problem}"`): File problem text
- `models.customFileReload` (default `"Reload the file"`): File reload button
- `models.customFileReloadHint` (default `"Read it again after editing"`): File reload hint
- `models.customFileOpen` (default `"Open the file"`): File open button
- `models.customFileOpened` (default `"Ready to edit: {path}"`): File opened text
- `models.customFileFailed` (default `"Providers file: {reason}"`): File refusal text

### Model text: Reasoning effort

- `effort.format` (default `"{model} ({effort})"`): Model segment

### Approval and permission text: Approvals

- `approvals.criticalLabel` (default `"Always asks, even with Approve all: it {reason}."`; not in project files): Critical command label
- `approvals.redactMask` (default `"[redacted]"`; not in project files): Redaction mask
- `approvals.title` (default `"Permission needed"`): Title
- `approvals.scopeLabel` (default `"Scope"`; not in project files): Scope label
- `approvals.once` (default `"Allow once"`; not in project files): Allow once
- `approvals.session` (default `"Allow for session"`; not in project files): Allow for session
- `approvals.always` (default `"Always allow"`; not in project files): Allow always
- `approvals.deny` (default `"Deny"`; not in project files): Deny
- `approvals.queue` (default `"{count} more waiting"`): Queue label
- `approvals.overflow` (default `"… {count} more lines"`): Overflow label
- `approvals.expand` (default `"Show all"`): Show all
- `approvals.loading` (default `"Loading details"`): Loading details
- `approvals.collapse` (default `"Show less"`): Show less
- `approvals.sending` (default `"Sending…"`): Sending
- `approvals.failed` (default `"Not sent"`): Answer failed
- `approvals.alwaysPositions` (default `"Always allow these arguments"`; not in project files): Always allow these arguments
- `approvals.alwaysProgram` (default `"Always allow this program here"`; not in project files): Always allow this program here
- `approvals.waiting` (default `"Waiting for your approval"`): Waiting label
- `approvals.denyNote` (default `"Deny and say what to do instead"`): Deny with a note label
- `approvals.denyNotePlaceholder` (default `"What should it do instead? Enter sends, Esc cancels"`): Denial note hint
- `approvals.diffCut` (default `"The change is longer than this preview"`): Preview cut label
- `approvals.createsFolder` (default `"Creates folder {folders}"`): Creates folder label
- `approvals.removesMost` (default `"Removes most of the file: {from} lines become {to}."`; not in project files): Large removal warning
- `approvals.runsTool` (default `"This lets the plugin run the tool; anything it changes still asks you separately."`): Plugin tool note
- `approvals.moreLabel` (default `"More answers"`; not in project files): More answers label
- `approvals.detailsOff` (default `"Your settings hide what is asked for. Show all shows it."`; not in project files): Details off note
- `approvals.notShown` (default `"Not shown yet: rows {from} to {to}"`; not in project files): Skipped rows note

### Approval and permission text: Change-by-change approval

- `approvals.reviewHunk` (default `"Change {n} of {total} · line {line}"`): Change heading
- `approvals.reviewEdited` (default `"edited"`): Edited mark
- `approvals.reviewMasked` (default `"hides a secret · keep or drop it only"`): Secret change note
- `approvals.reviewApply` (default `"Apply {kept} of {total}"`): Apply button
- `approvals.reviewWhole` (default `"Review as a whole"`): Whole review button
- `approvals.reviewByChange` (default `"Review change by change"`): Change review button
- `approvals.reviewCheckOn` (default `"☑"`): Kept checkbox
- `approvals.reviewCheckOff` (default `"☐"`): Dropped checkbox
- `approvals.reviewHints` (default `"{next}/{prev} move  {toggle} keep or drop  {all} keep all  {none} drop all  {edit} rewrite  Enter apply  Esc back"`): Key hints
- `approvals.reviewEditHints` (default `"Esc stop rewriting  Ctrl+{reset} undo the rewrite"`): Rewrite hints

### Approval and permission text: Questions from the agent

- `ask.title` (default `"Question"`): Heading
- `ask.permissionTitle` (default `"Permission"`): Permission heading
- `ask.settingTitle` (default `"Setting change"`): Setting change heading
- `ask.settingNow` (default `"Now"`): Current value row
- `ask.settingSource` (default `"Set by"`): Source row
- `ask.settingProposed` (default `"Proposed"`): Proposed value row
- `ask.settingMeaning` (default `"About"`): Meaning row
- `ask.settingAllowed` (default `"Allowed"`): Allowed values row
- `ask.settingRestart` (default `"Applies after SyPi restarts."`): Restart note
- `ask.settingNoClient` (default `"This client cannot change settings."`): No settings access
- `ask.settingExpired` (default `"This question already timed out, so the change was not applied."`): Expired change
- `ask.queue` (default `"{count} more waiting"`): Queue label
- `ask.recommended` (default `"Recommended"`): Recommended chip
- `ask.countdown` (default `"Answers itself in {time}"`): Countdown
- `ask.countdownStopped` (default `"No time limit now"`): Countdown stopped
- `ask.asksAgain` (default `"Asks again later if you don't answer"`): Asks again note
- `ask.otherLabel` (default `"Other"`): Other label
- `ask.otherPlaceholder` (default `"Or type your own answer"`): Other placeholder
- `ask.textPlaceholder` (default `"Type your answer"`): Text placeholder
- `ask.submit` (default `"Submit"`): Submit button
- `ask.skip` (default `"Skip"`): Skip button
- `ask.sending` (default `"Sending…"`): Sending
- `ask.failed` (default `"Not sent"`): Answer failed
- `ask.needAnswer` (default `"Choose an option or type an answer first."`): Nothing to send
- `ask.radioOn` (default `"●"`): Radio, chosen
- `ask.radioOff` (default `"○"`): Radio, not chosen
- `ask.checkOn` (default `"■"`): Checkbox, ticked
- `ask.checkOff` (default `"□"`): Checkbox, empty
- `ask.hintsSingle` (default `"↑↓ move  Enter submit  Tab type  Esc skip"`): Hints, single choice
- `ask.hintsMultiple` (default `"↑↓ move  Space tick  Enter submit  Tab type  Esc skip"`): Hints, multiple choice
- `ask.hintsDialogSingle` (default `"↑↓ move  Enter submit  Esc skip"`): Hints, plugin choice
- `ask.hintsDialogMultiple` (default `"↑↓ move  Space tick  Enter submit  Esc skip"`): Hints, plugin multiple choice
- `ask.hintsText` (default `"Enter submit  Esc skip"`): Hints, free text
- `ask.zenWaiting` (default `"waiting for you"`): Zen, waiting note
- `ask.cliSkip` (default `"Esc to skip"`): Minimal, skip hint

### Approval and permission text: Permissions

- `grants.title` (default `"Permissions"`): Title
- `grants.profileLine` (default `"Profile {profile}"`; not in project files): Profile text
- `grants.emptyLabel` (default `"No permission is granted."`): Empty text
- `grants.emptyHint` (default `"Permissions appear here when you allow a file, command or network use."`): Empty hint
- `grants.refreshLabel` (default `"Refresh permissions"`): Refresh button
- `grants.closeLabel` (default `"Close"`): Close button
- `grants.revokeLabel` (default `"Revoke {name}"`): Revoke button
- `grants.activeLabel` (default `"active"`): Active text
- `grants.revokedLabel` (default `"revoked"`): Revoked text
- `grants.expiredLabel` (default `"expired"`): Expired text
- `grants.savedLine` (default `"saved {date}"`; not in project files): Saved text
- `grants.untilLine` (default `"until {date}"`; not in project files): Until text
- `grants.workspaceScope` (default `"this workspace"`; not in project files): Workspace scope text
- `grants.allScope` (default `"all workspaces"`; not in project files): All scope text
- `grants.fileLine` (default `"{operations} files {kind} {path}"`; not in project files): File text
- `grants.modeExact` (default `"these exact arguments"`; not in project files): Exact mode text
- `grants.modePositions` (default `"arguments matching a pattern"`; not in project files): Positions mode text
- `grants.modeProgram` (default `"any arguments (high risk)"`; not in project files): Program mode text
- `grants.pluginLine` (default `"plugin {packageId}: {capability}"`; not in project files): Plugin text
- `grants.mcpLine` (default `"MCP {serverIdentity}: {tool}"`; not in project files): MCP text
- `grants.mcpContextLine` (default `"MCP {serverIdentity}: {operation} {target}"`; not in project files): MCP context text
- `grants.sourceLine` (default `"{source} · revision {revision}"`; not in project files): Source text
- `grants.sourceManual` (default `"approved by you"`): Manual source text
- `grants.sourceStarter` (default `"starter set"`): Starter source text
- `grants.sourceLegacy` (default `"migrated"`): Legacy source text
- `grants.unconfirmed` (default `"Permission change unconfirmed: {reason}. Refresh before retrying."`): Unconfirmed text
- `grants.revokedNotice` (default `"Revoked {name}"`): Revoked notice
- `grants.legacyLine` (default `"Your settings allow running {executable} in {directory}."`; not in project files): Legacy text
- `grants.legacyWorkspace` (default `"the workspace folder"`): Legacy workspace text
- `grants.starterHeading` (default `"Starter {starter}"`): Starter heading
- `grants.starterNone` (default `"No starter permissions requested. Review permissions later in Profiles."`): No starter text
- `grants.starterEffective` (default `"Effective local permissions: none until you confirm."`): No effective permissions text
- `grants.starterRisk` (default `"Risk: {risk}"`): Risk text
- `grants.starterConfirm` (default `"Confirm starter permissions"`): Confirm button
- `grants.starterConfirmed` (default `"Starter permissions confirmed. Review or revoke them in Profiles."`): Confirmed notice
- `grants.moreLabel` (default `"and {count} more"`): More text
- `grants.unattendedTitle` (default `"Scheduled and heartbeat runs"`; not in project files): Scheduled runs title
- `grants.unattendedIntro` (default `"A scheduled or heartbeat run has nobody to ask. Choose what it may do alone. A change applies to runs that start after it."`; not in project files): Scheduled runs intro
- `grants.unattendedReadOnly` (default `"Read only"`; not in project files): Read only button
- `grants.unattendedPreApproved` (default `"Pre-approved"`; not in project files): Pre-approved button
- `grants.unattendedWarning` (default `"Warning: with pre-approved on, a scheduled run can write files, run commands and send with no one watching, using only the permissions you allow below. Anything else is refused and noted in the run's result. Revoking a permission stops it at once."`; not in project files): Pre-approved warning
- `grants.unattendedPick` (default `"Permissions a scheduled run may use:"`; not in project files): Pick text
- `grants.unattendedNoGrants` (default `"No active permissions yet. Approve something in a session first; it will be listed here."`; not in project files): No permissions text
- `grants.unattendedAllow` (default `"Allow {name} in scheduled runs"`; not in project files): Allow button
- `grants.unattendedRemove` (default `"Stop allowing {name}"`; not in project files): Remove button
- `grants.unattendedPackagesTitle` (default `"Packages that may start these runs:"`; not in project files): Allowed packages heading
- `grants.unattendedPackageAllow` (default `"Allow {package}"`; not in project files): Allow package button
- `grants.unattendedPackageRemove` (default `"Stop allowing {package}"`; not in project files): Remove package button
- `grants.unattendedSaved` (default `"Saved. Runs that start from now on follow it."`; not in project files): Saved notice
- `grants.forgetAllLabel` (default `"Forget all remembered approvals"`): Forget all button
- `grants.forgetAllQuestion` (default `"Forget all {count} remembered approvals? You will be asked again the next time. Scheduled runs lose the permissions they relied on."`): Forget all question
- `grants.forgetConfirmLabel` (default `"Forget all"`): Forget all confirm button
- `grants.forgetKeepLabel` (default `"Keep"`): Forget all cancel button
- `grants.forgetDoneNotice` (default `"Forgot {count} approvals. You will be asked again."`): Forgot notice
- `grants.forgetPartialNotice` (default `"Forgot {done} of {count} approvals; the rest could not be confirmed. Refresh before retrying."`): Forgot partly notice
- `grants.toolsTitle` (default `"Tools"`): Tools title
- `grants.toolsIntro` (default `"The tools the agent is offered. A tool that is off is never offered, whatever it is allowed."`): Tools intro
- `grants.toolsLast` (default `"At least one tool stays on."`): Last tool text
- `grants.toolsUnsaved` (default `"The tool choice was not saved."`): Tools not saved text
- `grants.toolsRestart` (default `"Applies when the runtime next starts."`): Tools restart text
- `grants.unattendedFailed` (default `"Scheduled runs setting not saved: {reason}"`; not in project files): Failed text

### Approval and permission text: Network destinations

- `destinations.title` (default `"Network destinations"`): Title
- `destinations.emptyLabel` (default `"No destinations"`): Empty text
- `destinations.emptyHint` (default `"Add one to let a plugin make requests."`): Empty hint
- `destinations.intro` (default `"The web addresses plugins may contact, and nothing else. Example: a chat webhook a plugin posts build results to."`): Intro
- `destinations.postLine` (default `"Plugins send new data here, for example a message to a chat webhook."`): POST sentence
- `destinations.getLine` (default `"Plugins read from here, for example a build status or an issue list."`): GET sentence
- `destinations.patchLine` (default `"Plugins change part of a record here, for example an issue's title."`): PATCH sentence
- `destinations.putLine` (default `"Plugins replace a whole record here, for example a file in storage."`): PUT sentence
- `destinations.deleteLine` (default `"Plugins remove records here, for example an old draft."`): DELETE sentence
- `destinations.addLabel` (default `"Add destination"`): Add button
- `destinations.editLabel` (default `"Edit {id}"`): Edit button
- `destinations.saveLabel` (default `"Save destination"`): Save button
- `destinations.deleteLabel` (default `"Delete destination"`): Delete button
- `destinations.cancelLabel` (default `"Cancel"`): Cancel button
- `destinations.closeLabel` (default `"Close"`): Close button
- `destinations.idPlaceholder` (default `"Destination id"`): Id hint
- `destinations.credentialPlaceholder` (default `"Credential reference (optional)"`): Credential hint
- `destinations.methodLabel` (default `"Method: {method}"`): Method button
- `destinations.privateLabel` (default `"Private addresses: {state}"`): Private addresses button
- `destinations.loopbackLabel` (default `"Loopback development: {state}"`): Loopback button
- `destinations.prefixLabel` (default `"URL prefix: {state}"`): Prefix button
- `destinations.maxResponsePlaceholder` (default `"Response cap in bytes, 1024-49152 (optional)"`): Response cap hint
- `destinations.maxFilePlaceholder` (default `"File transfer cap in bytes (optional)"`): File cap hint
- `destinations.bodyLabel` (default `"Return credentialed response: {state}"`): Credentialed body button
- `destinations.bodyRisk` (default `"On: the plugin can read what the server returns for your token, such as private data."`): Credentialed body warning
- `destinations.badNumber` (default `"{field} must be a whole number of bytes"`): Number error
- `destinations.on` (default `"on"`): On text
- `destinations.off` (default `"off"`): Off text
- `destinations.revisionLine` (default `"revision {revision}"`): Revision text
- `destinations.credentialLine` (default `"credential {reference}"`): Credential text
- `destinations.noCredential` (default `"no credential"`): No credential text
- `destinations.failed` (default `"{reason}"`): Failure text

### Approval and permission text: Plugin tokens

- `pluginCredentials.title` (default `"Plugin tokens"`): Title
- `pluginCredentials.intro` (default `"A token is kept by SyPi and sent only to the destinations that name it. It is never shown again."`): Introduction
- `pluginCredentials.emptyLabel` (default `"No destination asks for a token"`): Empty text
- `pluginCredentials.emptyHint` (default `"When a plugin's destination needs a token, it is listed here to paste and save."`): Empty hint
- `pluginCredentials.storedChip` (default `"stored"`): Stored chip
- `pluginCredentials.notSetChip` (default `"not set"`): Not set chip
- `pluginCredentials.usedBy` (default `"Used by {destinations}"`): Used by text
- `pluginCredentials.placeholder` (default `"Paste a token"`): Field hint
- `pluginCredentials.saveLabel` (default `"Save token"`): Save button
- `pluginCredentials.replaceLabel` (default `"Replace token"`): Replace button
- `pluginCredentials.clearLabel` (default `"Clear token"`): Clear button
- `pluginCredentials.refreshLabel` (default `"Refresh"`): Refresh button
- `pluginCredentials.schemeLabel` (default `"Sent as: {scheme}"`): Scheme button
- `pluginCredentials.closeLabel` (default `"Close"`): Close button
- `pluginCredentials.refreshed` (default `"Up to date"`): Refreshed text
- `pluginCredentials.saved` (default `"Token saved"`): Saved text
- `pluginCredentials.cleared` (default `"Token cleared"`): Cleared text
- `pluginCredentials.failed` (default `"{reason}"`): Failure text

### Approval and permission text: Package secrets

- `pluginSecrets.title` (default `"Package secrets"`): Title
- `pluginSecrets.intro` (default `"A secret is kept by SyPi and handed only to the package that asks for it, when it needs it. It is never shown again."`): Introduction
- `pluginSecrets.emptyLabel` (default `"No package asks for a secret"`): Empty text
- `pluginSecrets.emptyHint` (default `"A package that needs a password or token lists it here to enter."`): Empty hint
- `pluginSecrets.storedChip` (default `"stored"`): Stored chip
- `pluginSecrets.notSetChip` (default `"not set"`): Not set chip
- `pluginSecrets.namePlaceholder` (default `"Name, such as a connection"`): Name hint
- `pluginSecrets.valuePlaceholder` (default `"Paste the secret"`): Value hint
- `pluginSecrets.saveLabel` (default `"Save secret"`): Save button
- `pluginSecrets.replaceLabel` (default `"Replace secret"`): Replace button
- `pluginSecrets.clearLabel` (default `"Clear"`): Clear button
- `pluginSecrets.refreshLabel` (default `"Refresh"`): Refresh button
- `pluginSecrets.refreshed` (default `"Up to date"`): Refreshed text
- `pluginSecrets.saved` (default `"Secret saved"`): Saved text
- `pluginSecrets.cleared` (default `"Secret cleared"`): Cleared text
- `pluginSecrets.needName` (default `"Enter a name first"`): Name needed text
- `pluginSecrets.badValue` (default `"A secret is 4 to 1024 printable ASCII characters; this one has others or is too short or long."`): Unsupported value text
- `pluginSecrets.failed` (default `"{reason}"`): Failure text

### Approval and permission text: Package settings

- `pluginSettings.title` (default `"Package settings"`): Title
- `pluginSettings.intro` (default `"Each installed package that declares settings has a form here. A blank field uses the package's default."`): Introduction
- `pluginSettings.cardTitle` (default `"{package} settings"`): Card title
- `pluginSettings.saveLabel` (default `"Save settings"`): Save button
- `pluginSettings.saved` (default `"Settings saved"`): Saved text
- `pluginSettings.defaultHint` (default `"default {value}"`): Default hint
- `pluginSettings.onLabel` (default `"On"`): On label
- `pluginSettings.offLabel` (default `"Off"`): Off label
- `pluginSettings.invalid` (default `"{field}: enter {reason}"`): Invalid text
- `pluginSettings.noProfile` (default `"There is no profile to hold the settings"`): No profile text
- `pluginSettings.failed` (default `"{reason}"`): Failure text

### Approval and permission text: Git host setup

- `forgeSetup.title` (default `"Connect a Git host"`): Title
- `forgeSetup.apiTitle` (default `"Connect a Git API"`): API title
- `forgeSetup.intro` (default `"Creates the network destinations, the package settings and the token in one step. SyPi only talks to the host you name here."`): Introduction
- `forgeSetup.repositoryLabel` (default `"Repository"`): Repository label
- `forgeSetup.numbersLabel` (default `"Comment on"`): Comment targets label
- `forgeSetup.tokenLabel` (default `"Token"`): Token label
- `forgeSetup.repositoryPlaceholder` (default `"Repository, owner/name (optional)"`): Repository hint
- `forgeSetup.numbersPlaceholder` (default `"Pull request or issue numbers, e.g. 7, 9 (optional)"`): Comment targets hint
- `forgeSetup.tokenPlaceholder` (default `"Access token (optional for public repositories)"`): Token hint
- `forgeSetup.directoryOn` (default `"Repository writes: allowed (press to turn off)"`): Directory writes on text
- `forgeSetup.directoryOff` (default `"Repository writes: only the listed endpoints (press to allow all)"`): Directory writes off text
- `forgeSetup.directoryNotice` (default `"Also allows POST, with your token, to anything under {url} (merge, re-run, any comment). Each still needs your approval."`): Directory writes notice
- `forgeSetup.tokenRisk` (default `"With a token, answers from the server are handed to the plugin, private data included."`): Token notice
- `forgeSetup.connectLabel` (default `"Connect"`): Connect button
- `forgeSetup.closeLabel` (default `"Close"`): Close button
- `forgeSetup.done` (default `"Connected {url}: {count} destinations, settings saved{token}"`): Done text
- `forgeSetup.tokenStored` (default `" and token stored"`): Token stored text
- `forgeSetup.badRepository` (default `"The repository must look like owner/name"`): Repository error
- `forgeSetup.badNumbers` (default `"Give whole numbers separated by commas, e.g. 7, 9"`): Numbers error
- `forgeSetup.noPackage` (default `"Install and turn on a Git host package first"`): No package text
- `forgeSetup.loading` (default `"Waiting for the runtime to list its plugins…"`): Loading text
- `forgeSetup.failed` (default `"{reason}"`): Failure text

### Approval and permission text: Work tracker setup

- `trackerSetup.title` (default `"Connect a work tracker"`): Title
- `trackerSetup.intro` (default `"Creates the network destinations, the package settings and the API key in one step. SyPi only talks to the server you name here, under your workspace."`): Introduction
- `trackerSetup.workspaceLabel` (default `"Workspace"`): Workspace label
- `trackerSetup.workspacePlaceholder` (default `"Workspace slug, from your tracker's address"`): Workspace hint
- `trackerSetup.connectLabel` (default `"Connect"`): Connect button
- `trackerSetup.closeLabel` (default `"Close"`): Close button
- `trackerSetup.done` (default `"Connected {url}, workspace {workspace}: {count} destinations, settings and key saved"`): Done text
- `trackerSetup.badWorkspace` (default `"The workspace slug uses letters, digits, dots, dashes and underscores"`): Workspace error
- `trackerSetup.noPackage` (default `"Install and turn on a work tracker package first"`): No package text
- `trackerSetup.loading` (default `"Waiting for the runtime to list its plugins…"`): Loading text
- `trackerSetup.failed` (default `"{reason}"`): Failure text

### Approval and permission text: HTTP API setup

- `httpSetup.title` (default `"Connect an HTTP API"`): Title
- `httpSetup.intro` (default `"Creates one consented destination per method (GET, POST, PUT, PATCH, DELETE) under the address, stores the token if there is one, and lists them in Settings > Plugins tab > Package settings. Run it again for another API."`): Introduction
- `httpSetup.nameLabel` (default `"Name"`): Name label
- `httpSetup.namePlaceholder` (default `"Short name for this API (optional)"`): Name hint
- `httpSetup.tokenLabel` (default `"Token (optional)"`): Token label
- `httpSetup.tokenPlaceholder` (default `"Leave empty for an open API"`): Token hint
- `httpSetup.userLabel` (default `"Email or user name (scheme basic)"`): User label
- `httpSetup.userPlaceholder` (default `"you@example.com"`): User hint
- `httpSetup.needUser` (default `"Basic needs the email or user name (without a colon) and a token"`): User error
- `httpSetup.tokenRisk` (default `"The host adds the token to each request; the package never sees it. Responses from the address are handed to the package."`): Token notice
- `httpSetup.schemeLabel` (default `"Token sent as: {scheme}"`): Scheme button
- `httpSetup.connectLabel` (default `"Connect"`): Connect button
- `httpSetup.closeLabel` (default `"Close"`): Close button
- `httpSetup.done` (default `"Connected {url}: {count} destinations{token}, settings saved"`): Done text
- `httpSetup.badName` (default `"The name uses letters, digits, dots, dashes and underscores (up to 40)"`): Name error
- `httpSetup.noPackage` (default `"Install and turn on an HTTP client package first"`): No package text
- `httpSetup.targetLabel` (default `"For: {name}"`): Package button
- `httpSetup.chooseTarget` (default `"For: choose a package"`): Choose package button
- `httpSetup.needTarget` (default `"Choose which package these destinations are for"`): Package error
- `httpSetup.loading` (default `"Waiting for the runtime to list its plugins…"`): Loading text
- `httpSetup.failed` (default `"{reason}"`): Failure text

### Session text: Session commands

- `session.contextLabel` (default `"ctx {percent}%"`): Context usage label
- `session.contextEstimatedLabel` (default `"ctx ~{percent}%"`): Estimated context usage label
- `session.compactMarker` (default `"Context compacted · {count} earlier records summarized"`): Compaction marker
- `session.compactQueued` (default `"Compaction queued — it runs before your next message."`): Compaction queued
- `session.compactAutoQueued` (default `"Context at {percent}% — compacting before your next message."`): Auto-compaction queued
- `session.compactRunning` (default `"Compacting the conversation…"`): Compaction running
- `session.compactAwaiting` (default `"Compaction needs your consent"`): Compaction consent
- `session.compactAllow` (default `"Compact"`): Compact button
- `session.compactDecline` (default `"Not now"`): Decline button
- `session.compactFailed` (default `"Compaction did not finish"`): Compaction failed
- `session.compactCancel` (default `"Cancel"`): Cancel queued
- `session.cdTitle` (default `"Move this session?"`): Move heading
- `session.cdWarning` (default `"The conversation stays with {from}; {to} opens its own session. Tools run in {to} from then on."`): Move warning
- `session.cdConfirmLabel` (default `"Move"`): Move button
- `session.cdCancelLabel` (default `"Stay"`): Stay button
- `session.cdMoving` (default `"Moving to {to}…"`): Moving
- `session.cdFailed` (default `"Not moved"`): Move failed
- `session.sideTitle` (default `"Side question"`): Side heading
- `session.sideNote` (default `"Not part of the conversation"`): Side note
- `session.sideAsking` (default `"Asking…"`): Side asking
- `session.sideStop` (default `"Stop"`): Stop
- `session.sideDismiss` (default `"Dismiss"`): Dismiss
- `session.sideFailed` (default `"No answer"`): Side failed
- `session.sideCancelled` (default `"Stopped"`): Side stopped
- `session.sideSteer` (default `"Steer with this"`): Steer with answer
- `session.sideReceipt` (default `"{input} in · {output} out{cost}"`): Side usage receipt
- `session.sideReceiptCost` (default `" · ${amount}"`): Side receipt price
- `session.sideReceiptUnknown` (default `"?"`): Side receipt unknown
- `session.recapTemplate` (default `"Welcome back — away {away}.\nYou last asked: {request}\nLast reply: {reply}"`): Recap text

### Session text: Session library

- `library.title` (default `"Sessions"`): Title
- `library.close` (default `"Close"`): Close button
- `library.placeholder` (default `"Search sessions"`): Search hint
- `library.noMatches` (default `"No session matches"`): No matches
- `library.noSessions` (default `"Start one with {newSession}. It is listed here once you have."`): No sessions
- `library.noSessionsTitle` (default `"No sessions yet"`): No sessions title
- `library.loading` (default `"Loading sessions"`): Loading
- `library.unavailable` (default `"This runtime keeps no session catalogue"`): Unavailable
- `library.untitled` (default `"Untitled session"`): Untitled
- `library.pinned` (default `"pinned"`): Pinned mark
- `library.archived` (default `"archived"`): Archived mark
- `library.summary` (default `"{shown} of {total}  |  {view}  |  by {order}  |  {scope}"`): Summary
- `library.scopeProfile` (default `"this profile"`): Profile scope name
- `library.scopeAll` (default `"all profiles"`): All profiles scope name
- `library.switchConfirm` (default `"{title} belongs to another profile; opening it switches to that profile. Press Enter to open it, Esc to stay."`): Profile switch question
- `library.privateMark` (default `"private"`): Private mark
- `library.profileDeletedMark` (default `"profile deleted"`): Deleted-profile mark
- `library.profileGone` (default `"{title} ran under a profile that was deleted. It stays listed to read, but cannot be opened."`): Deleted-profile refusal
- `library.renaming` (default `"Rename"`): Rename prompt
- `library.hints` (default `"Enter open  {preview} preview  {pin} pin  {archive} archive  {delete} delete  {deleteAll} delete all  {rename} rename  {sort} sort  {mark} mark  {admissions} admissions  {search} find  {scope} profiles  Tab view  Esc close"`): Hints
- `library.hintsZen` (default `"Enter open  {preview} preview  {pin} pin  {archive} archive  {delete} delete  {deleteAll} delete all  {rename} rename  {sort} sort  {mark} mark  {admissions} admissions  {search} find  {scope} profiles  Tab view"`): Hints, Zen
- `library.capNew` (default `"New"`): Zen new cap
- `library.capAdmissions` (default `"Admissions"`): Zen admissions cap
- `library.capFind` (default `"Find"`): Zen find cap
- `library.capDelete` (default `"Delete"`): Zen delete cap
- `library.previewLabel` (default `"Preview"`): Preview button
- `library.previewLoading` (default `"Loading the conversation"`): Preview loading
- `library.previewEmpty` (default `"This session has no stored messages"`): Preview empty
- `library.marked` (default `"☑"`): Marked mark
- `library.unmarked` (default `"☐"`): Unmarked mark
- `library.hintsMarked` (default `"{count} marked  {pin} pin  {archive} archive  {delete} delete  {rename} name  {mark} mark  {markAll} clear  Esc close"`): Hints while marking
- `library.bulkResult` (default `"{done} updated, {failed} failed"`): Several-change result
- `library.filtering` (default `"Filtering saved sessions"`): Filtering text
- `library.bulkFailure` (default `"{title}: {reason}"`): Several-change failure
- `library.admissionsTitle` (default `"Admissions of {title}"`): Admissions heading
- `library.admissionRow` (default `"#{sequence}  {completion}  {profile}"`): Admission row
- `library.completed` (default `"completed"`): Completed name
- `library.incomplete` (default `"incomplete"`): Incomplete name
- `library.admissionsEmpty` (default `"This session has no saved admissions"`): No admissions
- `library.previewUnavailable` (default `"The runtime has no metadata for this admission"`): Preview unavailable
- `library.hintsRecorded` (default `"Enter open  {preview} preview  PageDown more  Esc back"`): Hints for saved lists
- `library.searchTitle` (default `"Saved messages"`): Search heading
- `library.searchPlaceholder` (default `"Search saved messages"`): Message search hint
- `library.searchEmpty` (default `"No saved message matches"`): No message matches
- `library.searchHit` (default `"{kind}  {excerpt}"`): Message hit
- `library.userKind` (default `"you"`): User name
- `library.assistantKind` (default `"assistant"`): Assistant name
- `library.filterProfile` (default `"profile:"`): Profile filter word
- `library.filterState` (default `"state:"`): State filter word
- `library.filterPinned` (default `"is:pinned"`): Pinned filter word
- `library.filterFailed` (default `"Could not filter saved sessions: {reason}"`): Filter failure
- `library.recent` (default `"recent"`): Recent order name
- `library.byTitle` (default `"title"`): Title order name
- `library.active` (default `"active"`): Active view name
- `library.archivedView` (default `"archived"`): Archived view name
- `library.all` (default `"all"`): All view name
- `library.packDone` (default `"Packed to {path} ({messages} messages, {files} files)"`): Pack notice
- `library.packFailed` (default `"Could not pack: {reason}"`): Pack failure
- `library.packUnavailable` (default `"This runtime cannot pack sessions"`): Pack unavailable
- `library.pinLabel` (default `"Pin"`): Pin button
- `library.unpinLabel` (default `"Unpin"`): Unpin button
- `library.markAllLabel` (default `"Mark all"`): Mark all button
- `library.clearMarksLabel` (default `"Clear marks"`): Clear marks button
- `library.deleteLabel` (default `"Delete"`): Delete button
- `library.deleteAllLabel` (default `"Delete all"`): Delete all button
- `library.deleteOne` (default `"Delete {title}? Its saved messages and helper-agent records are removed for good. Stored outputs, such as saved tool results, stay until they expire."`): Delete question
- `library.deleteMany` (default `"Delete {count} sessions? Their saved messages and helper-agent records are removed for good. Stored outputs, such as saved tool results, stay until they expire."`): Delete several question
- `library.deleteEvery` (default `"Delete the {count} listed sessions? Pinned sessions and the open one are kept. Their saved messages and helper-agent records are removed for good. Stored outputs stay until they expire."`): Delete all question
- `library.deleteConfirmLabel` (default `"Delete"`): Delete confirm button
- `library.deleteKeepLabel` (default `"Keep"`): Delete cancel button
- `library.deleteResult` (default `"{done} deleted, {failed} failed"`): Deletion result
- `library.deleteActive` (default `"{title} is the open session. Open another one first."`): Open session refusal
- `library.deleteNothing` (default `"Nothing to delete: pinned sessions and the open one are kept."`): Nothing to delete
- `library.deleteUnavailable` (default `"This runtime cannot delete sessions"`): Delete unavailable
- `library.hintsDelete` (default `"Enter delete  Esc keep"`): Delete hints
- `library.renamed` (default `"Session renamed to {title}"`): Renamed notice
- `library.renameFailed` (default `"Could not rename: {reason}"`): Rename failure
- `library.renameNothing` (default `"Nothing to name yet: send a message first."`): Nothing to name
- `library.markedAscii` (default `"[x]"`): Marked mark (ASCII)
- `library.unmarkedAscii` (default `"[ ]"`): Unmarked mark (ASCII)
- `library.currentLabel` (default `"current"`): Current badge
- `library.newTitle` (default `"New session"`): New session title
- `library.messagesMeta` (default `"{count} messages"`): Messages count
- `library.statePending` (default `"In progress"`): Pending state
- `library.stateUnknown` (default `"Needs attention"`): Outcome-unknown state
- `library.stateCompleted` (default `"Completed"`): Completed state
- `library.stateTerminal` (default `"Ended"`): Terminal state
- `library.metaSeparator` (default `" · "`): Row meta separator
- `library.newLabel` (default `"New"`): New button
- `library.sortLabel` (default `"Sort: {order}"`): Sort button
- `library.filterSyntax` (default `"Filter syntax"`): Filter syntax button
- `library.filterSyntaxHelp` (default `"Type in the search box: profile:work, state:completed, is:pinned. States are pending, outcome-unknown, completed or terminal."`): Filter syntax help
- `library.moreLabel` (default `"More"`): More button
- `library.searchSavedLabel` (default `"Search saved messages"`): Search saved button
- `library.markedCount` (default `"{count} marked"`): Marked count
- `library.archiveLabel` (default `"Archive"`): Archive button
- `library.unrecordedGroup` (default `"No folder"`): Ungrouped header
- `library.importLabel` (default `"Import"`): Import button
- `library.importPrompt` (default `"Import file"`): Import prompt
- `library.importPlaceholder` (default `"Path to a session file (Claude Code, Codex, OMP or DSH)"`): Import field hint
- `library.importDone` (default `"Imported {messages} messages as a new session (read the transcript; a new message continues from its text)"`): Import notice
- `library.importFailed` (default `"Could not import: {reason}"`): Import failure
- `library.importUnavailable` (default `"This runtime cannot import sessions"`): Import unavailable

### Session text: Older history

- `history.gap` (default `"Earlier messages are not loaded; scroll down to load them"`): Gap text
- `history.unavailable` (default `"Older history unavailable"`): Unavailable notice
- `history.start` (default `"Beginning of saved history"`): Beginning notice

### Session text: Switching sessions

- `switching.newName` (default `"New session"`): New session name
- `switching.resumeFailed` (default `"Could not open that session: {reason}"`): Resume failure
- `switching.newFailed` (default `"Could not start a session: {reason}"`): New session failure
- `switching.pluginFailed` (default `"{package}: {command} did not work: {reason}"`): Plugin command failure

### Session text: Session timeline

- `replay.title` (default `"Session timeline"`): Title
- `replay.summary` (default `"Events {events}  ·  Turns {turns}  ·  Tool calls {tools}  ·  Files {files}  ·  Tool time {time}"`): Summary line
- `replay.empty` (default `"Nothing has happened in this session yet."`): Empty text
- `replay.noMatch` (default `"No event matches the kinds shown."`): No match text
- `replay.missing` (default `"There is no session {id}."`): Missing session notice
- `replay.position` (default `"{n} of {total}"`): Position
- `replay.turnLabel` (default `"Turn {n}"`): Turn label
- `replay.kindMessage` (default `"Messages"`): Messages filter
- `replay.kindTool` (default `"Tools"`): Tools filter
- `replay.kindEdit` (default `"Edits"`): Edits filter
- `replay.kindApproval` (default `"Approvals"`): Approvals filter
- `replay.kindError` (default `"Errors"`): Errors filter
- `replay.userTitle` (default `"You"`): User title
- `replay.assistantTitle` (default `"Reply"`): Reply title
- `replay.approvalTitle` (default `"Approval"`): Approval title
- `replay.errorTitle` (default `"Failed"`): Error title
- `replay.noText` (default `"(no text)"`): No text
- `replay.approved` (default `"approved"`): Approved status
- `replay.denied` (default `"denied"`): Denied status
- `replay.pending` (default `"waiting"`): Waiting status
- `replay.running` (default `"running"`): Running status
- `replay.jump` (default `"Show in conversation"`): Jump button
- `replay.statsToggle` (default `"Statistics"`): Statistics button
- `replay.statsTitle` (default `"Time per tool"`): Statistics heading
- `replay.filesTitle` (default `"Files touched"`): Files heading
- `replay.kindRow` (default `"{kind}  {count}×  {time}"`): Tool kind row
- `replay.fileRow` (default `"{path}  {reads} read  {changes} changed"`): File row
- `replay.close` (default `"Close"`): Close button
- `replay.hints` (default `"{prev}/{next} step  {prevTurn}/{nextTurn} turn  {first}/{last} ends  {messages}/{tools}/{edits}/{approvals}/{errors} kinds  {stats} statistics  {jump} show  Esc close"`): Hints
- `replay.barFull` (default `"━"`): Duration bar fill
- `replay.barEmpty` (default `"─"`): Duration bar rest
- `replay.cell` (default `"▪"`): Scrubber cell
- `replay.cursor` (default `"◆"`): Scrubber cursor

### Session text: Forking sessions

- `fork.nameTemplate` (default `"Fork of {title}"`): Fork name
- `fork.forkedFrom` (default `"forked from “{excerpt}”"`): Forked-from line
- `fork.forkedNotice` (default `"Forked from “{excerpt}”. The original session is unchanged."`): Forked notice
- `fork.failed` (default `"Could not fork: {reason}"`): Fork failure
- `fork.unavailable` (default `"This runtime cannot fork sessions"`): Fork unavailable
- `fork.pickWord` (default `"pick"`): Pick word
- `fork.pickTitle` (default `"Fork from a message"`): Picker title
- `fork.pickPlaceholder` (default `"Search messages"`): Picker search hint
- `fork.pickEmpty` (default `"No finished messages to fork from yet"`): Picker empty text
- `fork.userRole` (default `"You"`): Picker user label
- `fork.assistantRole` (default `"Assistant"`): Picker assistant label
- `fork.treeTitle` (default `"Session tree"`): Tree title
- `fork.treePlaceholder` (default `"Search sessions"`): Tree search hint
- `fork.treeEmpty` (default `"No sessions yet"`): Tree empty text
- `fork.treeBranch` (default `"└ "`): Branch mark
- `fork.treeIndent` (default `"  "`): Indent
- `fork.branchIndicator` (default `"{index}/{total}"`): Branch indicator
- `fork.branchPrevious` (default `"Previous branch"`): Previous branch label
- `fork.branchNext` (default `"Next branch"`): Next branch label
- `fork.branchNone` (default `"This session has no other branch"`): No branch notice
- `fork.treeCurrent` (default `"current"`): Current mark
- `fork.summaryPrompt` (default `"Write a branch summary of the conversation below. It was left behind when the person forked an earlier point of the session; the new branch has none of it. Say what was tried, what worked, what failed and which files were touched, so the new branch can use what was learned. Be concise and concrete."`): Branch summary prompt
- `fork.summarySeed` (default `"I forked this session from an earlier point. This is a summary of the work I left behind on the other branch:\n\n{summary}\n\nReply with one short sentence saying you have it, then wait for my next instruction."`): Branch summary message
- `fork.summaryOffer` (default `"Work after that message stayed on the original session. Summarize it for this branch?"`): Branch summary question
- `fork.summaryTitle` (default `"Summarize the other branch?"`): Branch summary title
- `fork.summaryYes` (default `"Summarize"`): Branch summary yes button
- `fork.summaryNo` (default `"Not now"`): Branch summary no button
- `fork.summaryFailed` (default `"Could not summarize the other branch: {reason}"`): Branch summary failure
- `fork.summaryNothing` (default `"There is no forked branch to summarize"`): No branch notice
- `fork.blockedLabel` (default `"Fork from last good message"`): Blocked-session button

### Session text: Handoff

- `handoff.prompt` (default `"Write a handoff summary of the conversation below so a fresh session can carry on the work without it. Be concise and concrete. Use these sections: Goal, Decisions, Files touched, Open to-dos, Next steps. Name exact file paths, commands and identifiers; leave out pleasantries and anything already finished and irrelevant."`): Summary prompt
- `handoff.focusLine` (default `"Give extra weight to: {focus}"`): Focus line
- `handoff.seedTemplate` (default `"I am continuing work from an earlier session. This is its handoff summary:\n\n{summary}\n\nReply with one short sentence saying you have the context, then wait for my next instruction."`): First message
- `handoff.nameTemplate` (default `"Handoff from {title}"`): New session name
- `handoff.title` (default `"Hand off to a new session"`): Sheet title
- `handoff.generating` (default `"Writing the summary…"`): Generating text
- `handoff.placeholder` (default `"Edit the summary"`): Summary placeholder
- `handoff.confirm` (default `"Start new session"`): Start button
- `handoff.cancel` (default `"Cancel"`): Cancel button
- `handoff.failed` (default `"Could not hand off: {reason}"`): Failure
- `handoff.unavailable` (default `"This runtime cannot hand off sessions"`): Unavailable
- `handoff.empty` (default `"There is nothing to hand off yet"`): Empty session
- `handoff.notice` (default `"Continuing from {title}. The original session is unchanged."`): New session notice
- `handoff.handoffFrom` (default `"handed off from “{excerpt}”"`): Handed-off-from line
- `handoff.compactLabel` (default `"Hand off instead"`): Compaction alternative
- `handoff.todosHeading` (default `"Open to-dos"`): To-dos heading
- `handoff.filesHeading` (default `"Files changed"`): Files heading
- `handoff.briefGoalHeading` (default `"Goal (the opening message)"`): Local brief goal heading
- `handoff.briefRecentHeading` (default `"Latest exchange"`): Local brief recent heading
- `handoff.timedOut` (default `"The summary took longer than {seconds} s and was cancelled"`): Time limit text
- `handoff.saved` (default `"Summary saved to {path}"`): Saved notice
- `handoff.saveFailed` (default `"Could not save the summary: {reason}"`): Save failure notice

### Session text: Added directories

- `directories.title` (default `"Directories"`): Sheet title
- `directories.workspace` (default `"Workspace"`): Workspace label
- `directories.workingHeading` (default `"Working folder"`): Working folder heading
- `directories.addedHeading` (default `"Also readable"`): Added folders heading
- `directories.hint` (default `"Add another with /add-dir <path>. A removal applies from the next message."`): Hint
- `directories.empty` (default `"No added directories. Add one with /add-dir <path>."`): Empty list
- `directories.usage` (default `"usage: /add-dir <path>"`): Usage
- `directories.added` (default `"Added {path}. Files in it are read and written by absolute path."`): Added notice
- `directories.warning` (default `"Warning: {reason}"`): Broad root warning
- `directories.removed` (default `"Removed {path}. Messages sent from now on no longer reach it."`): Removed notice
- `directories.inWorkspace` (default `"{path} is already part of the workspace"`): Already in the workspace
- `directories.failed` (default `"Could not change the directories: {reason}"`): Failure
- `directories.unavailable` (default `"This runtime cannot hold added directories"`): Unavailable
- `directories.remove` (default `"Remove"`): Remove button
- `directories.close` (default `"Close"`): Close button

### Session text: Prompt history

- `promptHistory.searchTitle` (default `"Prompt history"`): Search title
- `promptHistory.searchPlaceholder` (default `"Search your earlier prompts"`): Search hint
- `promptHistory.scopeSession` (default `"This session"`): Session scope name
- `promptHistory.scopeAll` (default `"All sessions"`): All scope name
- `promptHistory.hints` (default `"Enter insert · {key} switch scope · Esc close"`): Key hints
- `promptHistory.empty` (default `"No matching prompts"`): Empty text
- `promptHistory.loading` (default `"Searching saved sessions…"`): Loading text
- `promptHistory.searchFailed` (default `"Could not search saved sessions: {reason}"`): Search failure text
- `promptHistory.previewHeading` (default `"Full prompt"`): Preview heading
- `promptHistory.savedMark` (default `"saved"`): Saved mark
- `promptHistory.cancelLabel` (default `"Cancel"`): Cancel button
- `promptHistory.editLabel` (default `"Edit"`): Edit button
- `promptHistory.editBanner` (default `"Editing message {n} - {send} resends as a new branch, {cancel} cancels"`): Editing banner
- `promptHistory.editEmpty` (default `"Write the new message before resending"`): Empty edit notice
- `promptHistory.editNothing` (default `"There is no message of yours to edit yet"`): Nothing to edit
- `promptHistory.resendFailed` (default `"Could not resend: {reason}"`): Resend failure

### Session text: Prompt templates

- `prompts.title` (default `"Prompts"`): Title
- `prompts.placeholder` (default `"Search prompts"`): Search hint
- `prompts.globalSource` (default `"global"`): Global source name
- `prompts.projectSource` (default `"project"`): Project source name
- `prompts.starter` (default `"$ARGUMENTS"`): New prompt text
- `prompts.notFound` (default `"No prompt named {name}"`): Not found
- `prompts.invalidName` (default `"A name is letters, digits, dot, dash or underscore, starting with a letter or digit"`): Invalid name
- `prompts.exists` (default `"A prompt named {name} already exists here"`): Name taken
- `prompts.readOnly` (default `"Read-only: kept in {folder}"`): Read-only notice
- `prompts.foreignTag` (default `"from {folder}"`): Other-folder tag
- `prompts.empty` (default `"No saved prompts yet. New writes the first one."`): No prompts
- `prompts.noMatch` (default `"No prompt matches"`): No match
- `prompts.newLabel` (default `"New"`): New button
- `prompts.editLabel` (default `"Edit"`): Edit button
- `prompts.duplicateLabel` (default `"Duplicate"`): Duplicate button
- `prompts.deleteLabel` (default `"Delete"`): Delete button
- `prompts.useLabel` (default `"Use"`): Use button
- `prompts.openLabel` (default `"Open file"`): Open file button
- `prompts.saveLabel` (default `"Save"`): Save button
- `prompts.cancelLabel` (default `"Cancel"`): Cancel button
- `prompts.confirmDelete` (default `"Delete /{name}?"`): Delete question
- `prompts.confirmYes` (default `"Delete"`): Confirm delete button
- `prompts.nameLabel` (default `"Name"`): Name field
- `prompts.descriptionLabel` (default `"About"`): Description field
- `prompts.hintLabel` (default `"Args"`): Arguments field
- `prompts.bodyLabel` (default `"Prompt text"`): Text field
- `prompts.scopeLabel` (default `"Where"`): Scope choice
- `prompts.copySuffix` (default `"-copy"`): Copy suffix
- `prompts.hints` (default `"Enter use  Alt+N new  Alt+E edit  Alt+D duplicate  Alt+X delete  Esc close"`): Key hints

### Session text: Stats

- `stats.title` (default `"Stats"`): Title
- `stats.rangeLabel` (default `"Last {days} days"`): Range label
- `stats.rangeLabelShort` (default `"{days}d"`): Short range label
- `stats.tokensHeading` (default `"Tokens per day"`): Tokens heading
- `stats.costHeading` (default `"Cost per day, estimates included"`): Cost heading
- `stats.sessionsHeading` (default `"Sessions per day"`): Sessions heading
- `stats.messagesHeading` (default `"Messages per day"`): Messages heading
- `stats.modelsHeading` (default `"By model and provider"`): Models heading
- `stats.toolsHeading` (default `"Top tools"`): Tools heading
- `stats.requests` (default `"Requests"`): Requests figure
- `stats.input` (default `"Input"`): Input figure
- `stats.output` (default `"Output"`): Output figure
- `stats.cost` (default `"Cost"`): Cost figure
- `stats.cacheHit` (default `"Cache hits"`): Cache figure
- `stats.sessions` (default `"Sessions"`): Sessions figure
- `stats.messages` (default `"Messages"`): Messages figure
- `stats.columnModel` (default `"Model"`): Model column
- `stats.columnProvider` (default `"Provider"`): Provider column
- `stats.columnRequests` (default `"Req"`): Requests column
- `stats.columnTokens` (default `"Tokens"`): Tokens column
- `stats.columnCost` (default `"Cost"`): Cost column
- `stats.columnTool` (default `"Tool"`): Tool column
- `stats.columnCalls` (default `"Calls"`): Calls column
- `stats.columnFailures` (default `"Failed"`): Failures column
- `stats.unknownModel` (default `"unknown"`): Unknown model
- `stats.missing` (default `"n/a"`): Missing value
- `stats.partialCost` (default `"{value}+"`): Partial cost
- `stats.undated` (default `"{count} earlier requests have no date and are left out of the chart"`): Undated note
- `stats.noData` (default `"Nothing to show for this range yet"`): Empty range
- `stats.noModels` (default `"No requests in this range"`): No models
- `stats.noTools` (default `"No tool calls in this range"`): No tools
- `stats.reading` (default `"Reading history: {done} requests read"`): Reading
- `stats.more` (default `"Older history is waiting: press {key} to read more"`): More history
- `stats.unsupported` (default `"This runtime cannot list saved requests; only live activity is counted"`): Unsupported
- `stats.failed` (default `"History could not be read: {reason}"`): Read failed
- `stats.tabOverview` (default `"Overview"`): Overview tab
- `stats.tabSpeed` (default `"Speed"`): Speed tab
- `stats.tabCache` (default `"Cache"`): Cache tab
- `stats.tabErrors` (default `"Errors"`): Errors tab
- `stats.tabTraces` (default `"Traces"`): Traces tab
- `stats.speedHeading` (default `"Time to first token"`): Speed heading
- `stats.tpsHeading` (default `"Output tokens per second"`): Tokens per second heading
- `stats.cacheHeading` (default `"Cache savings by model"`): Cache heading
- `stats.errorsHeading` (default `"Errors by kind"`): Errors heading
- `stats.latestHeading` (default `"Latest failed requests"`): Latest errors heading
- `stats.tracesHeading` (default `"Recent requests"`): Traces heading
- `stats.detailHeading` (default `"Request details"`): Details heading
- `stats.columnP50` (default `"p50"`): Median column
- `stats.columnP90` (default `"p90"`): 90th percentile column
- `stats.columnSamples` (default `"n"`): Samples column
- `stats.columnInput` (default `"In"`): Input column
- `stats.columnCached` (default `"Cached"`): Cached column
- `stats.columnShare` (default `"Hit"`): Hit share column
- `stats.columnSaved` (default `"Saved"`): Saved column
- `stats.columnKind` (default `"Kind"`): Kind column
- `stats.columnCount` (default `"Count"`): Count column
- `stats.columnOutcome` (default `"Outcome"`): Outcome column
- `stats.columnTime` (default `"Time"`): Time column
- `stats.columnTtft` (default `"TTFT"`): TTFT column
- `stats.columnOut` (default `"Out"`): Output column
- `stats.columnWhen` (default `"When"`): When column
- `stats.columnWhy` (default `"Missed"`): Cache miss column
- `stats.missFirst` (default `"first request"`): First request miss
- `stats.missModel` (default `"model switch"`): Model switch miss
- `stats.missTtl` (default `"ttl expired"`): Expired miss
- `stats.missPrefix` (default `"prefix changed"`): Prefix miss
- `stats.noMisses` (default `"none"`): No misses
- `stats.allModels` (default `"All models"`): All models
- `stats.noSpeed` (default `"No timed requests in this range"`): No speed
- `stats.noCache` (default `"No requests in this range"`): No cache
- `stats.noErrors` (default `"No failed requests in this range"`): No errors
- `stats.noTraces` (default `"No requests recorded yet"`): No traces
- `stats.meanSpeed` (default `"Mean speed: {value} tokens/s"`): Mean speed
- `stats.savedNote` (default `"Reads priced at {share}% of input; n/a: no price"`): Savings note
- `stats.detailLine` (default `"{model} via {provider}: {outcome}, {duration}, first {ttft}, {tokens} out"`): Detail line
- `stats.noRollups` (default `"Could not be stored: {reason}"`): Storage failure
- `stats.close` (default `"Close"`): Close button
- `stats.hints` (default `"{short}/{medium}/{long} range  {tab} tab  {metric} metric  {sync} read history  Esc close"`): Hints

### Session text: Review changes

- `changesReview.title` (default `"Review changes"`): Title
- `changesReview.summary` (default `"{files} files  +{added} -{removed}  ·  {kept} of {hunks} changes kept"`): Summary line
- `changesReview.empty` (default `"No file has been changed in this session yet."`): Empty text
- `changesReview.filesHeading` (default `"Files"`): Files heading
- `changesReview.fileRow` (default `"{path}"`): File name
- `changesReview.fileCounts` (default `"+{added} -{removed}"`): File counts
- `changesReview.fileDone` (default `"done"`): File done mark
- `changesReview.hunkHeading` (default `"Change {n} of {total}"`): Change heading
- `changesReview.keptStatus` (default `"Kept"`): Kept status
- `changesReview.revertedStatus` (default `"Reverted"`): Reverted status
- `changesReview.revertFailedStatus` (default `"Revert refused: {reason}"`): Revert refused status
- `changesReview.keptHidden` (default `"Kept: {path} change {n}"`): Kept row
- `changesReview.keepLabel` (default `"Keep"`): Keep button
- `changesReview.unkeepLabel` (default `"Undo keep"`): Undo keep button
- `changesReview.revertLabel` (default `"Revert"`): Revert button
- `changesReview.copyLabel` (default `"Copy"`): Copy button
- `changesReview.openLabel` (default `"Open"`): Open button
- `changesReview.reworkLabel` (default `"Ask to rework"`): Rework button
- `changesReview.close` (default `"Close"`): Close button
- `changesReview.copied` (default `"Copied the change."`): Copied notice
- `changesReview.opened` (default `"Opened {path}."`): Opened notice
- `changesReview.noEditor` (default `"There is no editor to open it in; turn on the panes package."`): No editor notice
- `changesReview.reworkInserted` (default `"The change is in the prompt; say what should be different and send it."`): Rework notice
- `changesReview.revertNoPlace` (default `"This change has no surrounding text to find it by; it cannot be reverted safely."`): Revert no-place notice
- `changesReview.revertWholeFile` (default `"This edit replaced the whole file without keeping the old text, so it cannot be reverted here."`): Revert whole-file notice
- `changesReview.revertConfirm` (default `"Revert this change in {path}? Press {key} again to write the file; anything else cancels."`): Revert confirm notice
- `changesReview.revertChanged` (default `"the file changed while you decided. Nothing was written."`): Revert stale notice
- `changesReview.revertNote` (default `"I reverted this change: the file no longer contains it. Do not make it again unless asked."`): Revert note
- `changesReview.disabled` (default `"{action} is turned off in settings."`): Action off notice
- `changesReview.reworkPrompt` (default `"Please rework this change in {path}{line}:\n\n```diff\n{hunk}\n```\n\nWhat should be different: "`): Rework prompt
- `changesReview.hints` (default `"{nextFile}/{prevFile} file  {nextHunk}/{prevHunk} change  {keep} keep  {revert} revert  {copy} copy  {open} open  {rework} rework  {annotate} annotate  Esc close"`): Hints
- `changesReview.compactActionLabel` (default `"{key}"`): Compact action label

### Session text: Context

- `contextView.title` (default `"Context"`): Viewer title
- `contextView.close` (default `"Close"`): Close button
- `contextView.summary` (default `"{blocks} blocks, about {tokens} tokens"`): Summary line
- `contextView.estimate` (default `"Sizes are estimates (about 3 bytes per token); the provider counts exactly."`): Estimate note
- `contextView.systemLabel` (default `"System and instructions"`): System block label
- `contextView.kindUser` (default `"You"`): User block label
- `contextView.kindAssistant` (default `"Assistant"`): Assistant block label
- `contextView.kindToolResult` (default `"Tool result"`): Tool result block label
- `contextView.kindAttachments` (default `"Attachments"`): Attachments block label
- `contextView.kindSummary` (default `"Summary"`): Summary block label
- `contextView.tokens` (default `"{tokens} tok"`): Size text
- `contextView.droppedMark` (default `"dropped"`): Dropped mark
- `contextView.dropLabel` (default `"Drop"`): Drop button
- `contextView.dropQuestion` (default `"Drop this turn from future context? It stays saved on disk and in the transcript."`): Drop question
- `contextView.dropConfirmLabel` (default `"Drop"`): Drop confirm button
- `contextView.dropKeepLabel` (default `"Keep"`): Drop cancel button
- `contextView.dropDone` (default `"Dropped. It will not be sent again; the saved messages stay on disk."`): Dropped notice
- `contextView.dropFailed` (default `"Could not drop: {reason}"`): Drop failure
- `contextView.runningNote` (default `"A run is active: stop it before dropping anything."`): Run active note
- `contextView.empty` (default `"Nothing in the context yet."`): Empty text
- `contextView.loading` (default `"Reading the context…"`): Loading text
- `contextView.unavailable` (default `"This runtime cannot show its context."`): Unavailable text
- `contextView.pruneTitle` (default `"Old tool results"`): Prune heading
- `contextView.pruneHint` (default `"To do this before every request, turn on autoPrune and autoPruneKeepLast in the profile's context settings."`): Prune hint
- `contextView.prunePlanLabel` (default `"Preview keep last {count}"`): Prune preview button
- `contextView.pruneSelectedLabel` (default `"Preview selected ({count})"`): Prune selected button
- `contextView.pruneApplyLabel` (default `"Apply"`): Prune apply button
- `contextView.pruneRestoreLabel` (default `"Restore all"`): Prune restore button
- `contextView.pruneSelectLabel` (default `"Select {operation}"`): Prune select button
- `contextView.pruneSelectedMark` (default `"Selected {operation}"`): Prune selected mark
- `contextView.pruneWould` (default `"Would drop {dropped}, skip {skipped}. {before} to {after} bytes, about {tokens} tokens saved."`): Prune preview report
- `contextView.pruneDone` (default `"Dropped {dropped}, skipped {skipped}. {before} to {after} bytes, about {tokens} tokens saved."`): Prune applied report
- `contextView.pruneRow` (default `"{operation} {id}, {bytes} bytes, {age} turns back"`): Prune row
- `contextView.pruneSkippedRow` (default `"Skipped {id}: {reason}"`): Prune skipped row
- `contextView.pruneReasonUnknown` (default `"not a result of the last request"`): Skip reason: unknown
- `contextView.pruneReasonDropped` (default `"already left out"`): Skip reason: dropped
- `contextView.pruneReasonSmall` (default `"too small to save anything"`): Skip reason: small
- `contextView.pruneReasonOriginal` (default `"its original is no longer stored"`): Skip reason: original
- `contextView.pruneNothing` (default `"Nothing to choose from yet: the session has made no request."`): Prune not observed note
- `contextView.pruneRestored` (default `"Restored {count}."`): Prune restored notice
- `contextView.pruneFailed` (default `"Could not prune: {reason}"`): Prune failure
- `contextView.clearTitle` (default `"Clear the context?"`): Clear heading
- `contextView.clearWarning` (default `"The next message starts with an empty context. The title, settings and files stay, and the saved messages stay on disk."`): Clear warning
- `contextView.clearConfirmLabel` (default `"Clear"`): Clear confirm button
- `contextView.clearCancelLabel` (default `"Keep"`): Clear cancel button
- `contextView.clearing` (default `"Clearing the context…"`): Clearing text
- `contextView.clearDone` (default `"Context cleared. Earlier messages are no longer sent; they stay saved on disk."`): Cleared notice
- `contextView.clearFailed` (default `"Could not clear the context"`): Clear failure

### Session text: Home dashboard

- `home.subtitle` (default `"Pick up where you left off, or start something new."`): Subtitle
- `home.sessionsTitle` (default `"Recent sessions"`): Recent sessions heading
- `home.pinnedTitle` (default `"Pinned"`): Pinned heading
- `home.workspaceTitle` (default `"Workspace"`): Workspace heading
- `home.usageTitle` (default `"Today"`): Usage heading
- `home.tipsTitle` (default `"Tip"`): Tip heading
- `home.nextTip` (default `"Next tip"`): Next-tip button
- `home.untitled` (default `"Untitled session"`): Untitled session
- `home.noSessions` (default `"No earlier sessions yet. Your conversations will show up here."`): No sessions text
- `home.sessionsFailed` (default `"Could not list sessions: {reason}"`): Sessions failure text
- `home.loading` (default `"Loading…"`): Loading text
- `home.messages` (default `"{count} messages"`): Message count
- `home.agoNow` (default `"just now"`): Just now
- `home.agoMinutes` (default `"{count}m ago"`): Minutes ago
- `home.agoHours` (default `"{count}h ago"`): Hours ago
- `home.agoDays` (default `"{count}d ago"`): Days ago
- `home.branch` (default `"{branch}"`): Branch
- `home.clean` (default `"clean"`): Clean tree
- `home.dirty` (default `"{count} changed"`): Dirty tree
- `home.noRepo` (default `"not a git repository"`): No repository
- `home.project` (default `"{type} project"`): Project type
- `home.usageSummary` (default `"{requests} requests · {tokens} tokens · {cost}"`): Usage summary
- `home.noUsage` (default `"Nothing used yet today."`): No usage text

### Session text: Projects

- `projects.title` (default `"Projects"`): Title
- `projects.placeholder` (default `"Search projects"`): Search hint
- `projects.empty` (default `"No projects yet. Folders you work in show up here."`): Empty text
- `projects.noMatch` (default `"No project matches"`): No match text
- `projects.current` (default `"here"`): Current badge
- `projects.sessions` (default `"{count} sessions"`): Session count
- `projects.session` (default `"1 session"`): One session
- `projects.noRepo` (default `"no git"`): No repository
- `projects.missing` (default `"missing"`): Missing folder
- `projects.pin` (default `"Pin"`): Pin label
- `projects.unpin` (default `"Unpin"`): Unpin label
- `projects.newTab` (default `"Open in a new tab"`): New tab label
- `projects.remove` (default `"Remove from list"`): Remove label
- `projects.actions` (default `"Actions for"`): Actions label
- `projects.all` (default `"All projects"`): All button
- `projects.hints` (default `"↵ open · Alt+T new tab · Alt+P pin · Alt+X remove"`): Hint line

### Session text: Receipt counts

- `receiptFields.inputTokens` (default `"Input tokens"`): Input tokens
- `receiptFields.outputTokens` (default `"Output tokens"`): Output tokens
- `receiptFields.totalTokens` (default `"Total tokens"`): Total tokens
- `receiptFields.cachedInputTokens` (default `"Cached input tokens"`): Cached input
- `receiptFields.reasoningOutputTokens` (default `"Reasoning output tokens"`): Reasoning output
- `receiptFields.cacheCreationInputTokens` (default `"Cache creation input tokens"`): Cache creation
- `receiptFields.cacheReadInputTokens` (default `"Cache read input tokens"`): Cache read
- `receiptFields.promptTokens` (default `"Prompt tokens"`): Prompt tokens
- `receiptFields.candidateTokens` (default `"Candidate tokens"`): Candidate tokens
- `receiptFields.cachedContentTokens` (default `"Cached content tokens"`): Cached content
- `receiptFields.thoughtTokens` (default `"Thought tokens"`): Thought tokens
- `receiptFields.toolUsePromptTokens` (default `"Tool use prompt tokens"`): Tool use prompt
- `receiptFields.cacheWriteInputTokens` (default `"Cache write input tokens"`): Cache write input
- `receiptFields.completionTokens` (default `"Completion tokens"`): Completion tokens
- `receiptFields.cachedPromptTokens` (default `"Cached prompt tokens"`): Cached prompt
- `receiptFields.reasoningTokens` (default `"Reasoning tokens"`): Reasoning tokens
- `receiptFields.cacheWritePromptTokens` (default `"Cache write prompt tokens"`): Cache write prompt

### Session text: Saved requests

- `receipts.title` (default `"Saved requests"`): Title
- `receipts.scope` (default `"Provider-reported native-request and auxiliary usage · not whole-system spend"`): Scope note
- `receipts.idle` (default `"Nothing read yet. Refresh to list the saved requests."`): Before the first read
- `receipts.loading` (default `"Reading saved requests"`): Loading
- `receipts.unsupported` (default `"This runtime cannot list saved requests"`): Unsupported
- `receipts.unavailable` (default `"Saved requests could not be read; evidence unavailable."`): Unavailable
- `receipts.noRequests` (default `"No saved request yet"`): No requests
- `receipts.requestLine` (default `"{n}. {id}  {state}"`): Request line
- `receipts.statePending` (default `"pending"`): Pending state
- `receipts.stateUnknown` (default `"outcome unknown"`): Unknown state
- `receipts.stateCompleted` (default `"completed"`): Completed state
- `receipts.stateTerminal` (default `"ended"`): Ended state
- `receipts.more` (default `"{count} loaded; older requests are available"`): More line
- `receipts.receiptHeading` (default `"Request {id}"`): Receipt heading
- `receipts.receiptStatus` (default `"Saved receipts: {status}. Counts are independent provider-reported fields, not additive billing totals."`): Receipt status
- `receipts.receiptReading` (default `"Reading saved receipts"`): Reading receipts
- `receipts.receiptFailed` (default `"Saved receipts refresh failed; last known evidence is stale."`): Receipts failed
- `receipts.mismatch` (default `"Saved receipt identity mismatch; evidence unavailable."`): Receipt mismatch
- `receipts.noCalls` (default `"No saved call loaded."`): No calls
- `receipts.callHeading` (default `"Inspect call {n} of {total}: {effect}"`): Call heading
- `receipts.reviewer` (default `"Auxiliary command reviewer; captured model: {model}; selected provider: {provider}"`): Reviewer line
- `receipts.callMeta` (default `"Provider: {provider}; request {request}; outcome: {outcome}; receipt: {status}; result sequence: {sequence}"`): Call line
- `receipts.spend` (default `"Provider-reported API spend (USD): {value}"`): Call spend
- `receipts.spendTotal` (default `"Saved request API spend (USD): {value}"`): Request spend
- `receipts.spendPartial` (default `"partial; missing receipt spend unknown"`): Partial spend note
- `receipts.spendEstimate` (default `"{value} (estimated from listed prices)"`): Estimated spend
- `receipts.spendIncludesEstimate` (default `"includes estimates from listed prices"`): Estimated spend note
- `receipts.field` (default `"Provider-reported {label}: {value}"`): Count line
- `receipts.unknown` (default `"unknown"`): Unknown
- `receipts.allowance` (default `"{account}Allowance observed {observed} (age {age} s){failed}: {windows}"`): Allowance line
- `receipts.allowanceAccount` (default `"account {account}, not this saved request · "`): Allowance account
- `receipts.allowanceFailed` (default `" · stale; refresh failed"`): Allowance stale note
- `receipts.allowanceWindow` (default `"{name}: {used}; resets {resets}"`): Allowance window
- `receipts.allowanceUsed` (default `"{percent}% used"`): Used share
- `receipts.allowanceUnmeasured` (default `"utilization unavailable"`): Unmeasured use
- `receipts.allowancePassed` (default `"{name}: reset {resets} has passed; current usage unknown until a new observation"`): Passed window
- `receipts.allowanceNone` (default `"Subscription usage unavailable · no timestamped quota reported"`): No allowance
- `receipts.contributorsReading` (default `"Reading saved contributor structure"`): Reading contributors
- `receipts.contributorsNote` (default `"Inspect reads structure-only redacted contributors. Checksums are not content-integrity proof; no content or dollars."`): Contributors note
- `receipts.contributorsUnsupported` (default `"Contributor inspection unavailable: unsupported runtime."`): Contributors unsupported
- `receipts.contributorsFailed` (default `"Saved contributors could not be read; evidence unavailable."`): Contributors failed
- `receipts.contributorsMismatch` (default `"Contributor identity mismatch; evidence unavailable."`): Contributors mismatch
- `receipts.contributorsStatus` (default `"Saved contributors: {status}."`): Contributors status
- `receipts.contributorsNone` (default `"No saved contributor requests."`): No contributor requests
- `receipts.contributorRequest` (default `"Request {n} of {total}: {effect}; {status}. Contributor {at} of {count}."`): Contributor request line
- `receipts.contributorEmpty` (default `"No saved contributors for this request."`): No contributors
- `receipts.contributorLine` (default `"{kind}; {format}; sourceId: {source}; checksum: {checksum}; content: redacted"`): Contributor line
- `receipts.hintsList` (default `"{refresh} read  Enter open  {up}/{down} select  {more} older  Esc close"`): List hints
- `receipts.hintsReceipt` (default `"{refresh} refresh  {inspect} inspect contributors  {previous}/{next} call  Esc back"`): Receipt hints
- `receipts.hintsContributors` (default `"{previous}/{next} request  {up}/{down} contributor  {first}/{last} first/last  Esc back"`): Contributor hints
- `receipts.close` (default `"Close"`): Close button

### Session text: Original outputs

- `originals.title` (default `"Original outputs"`): Title
- `originals.scope` (default `"Only original bytes expire. History and receipts are kept. Active work and pinned originals are protected."`): Scope note
- `originals.cardButton` (default `"Show original"`): Card button
- `originals.reading` (default `"Reading the stored original"`): Reading
- `originals.stored` (default `"Stored original."`): Complete
- `originals.storedPartial` (default `"Stored original preview (partial)."`): Preview
- `originals.window` (default `"Bytes {start}–{end} of {total} · one stored JSON window · producer not rerun"`): Byte window
- `originals.splitNote` (default `"Window splits a UTF-8 character · showing base64 of stored bytes"`): Split character
- `originals.expired` (default `"Original expired. Stored bytes were removed; history and receipts remain. The producer was not rerun."`): Expired
- `originals.unavailable` (default `"Original unavailable."`): Unavailable
- `originals.failed` (default `"Original output action failed. Refresh before retrying."`): Failed
- `originals.unsupported` (default `"This runtime keeps no stored originals"`): Unsupported
- `originals.pinned` (default `"Original pinned; it will not expire."`): Pinned
- `originals.unpinned` (default `"Original unpinned; normal retention applies."`): Unpinned
- `originals.pinExpired` (default `"Original expired; pinning cannot restore bytes."`): Pin too late
- `originals.pinLabel` (default `"Pin original"`): Pin button
- `originals.unpinLabel` (default `"Unpin original"`): Unpin button
- `originals.captureLimit` (default `"Capture interrupted or limited; storage limit {limit} bytes per stream."`): Capture limit
- `originals.captureInterrupted` (default `"Capture interrupted or limited."`): Capture interrupted
- `originals.retention` (default `"Retention: {days} days"`): Retention line
- `originals.retentionPrompt` (default `"Retention days"`): Retention prompt
- `originals.retentionSaved` (default `"Retention saved. Applies at the next maintenance boundary; expired bytes cannot be restored."`): Retention saved
- `originals.retentionConflict` (default `"Retention changed elsewhere; current value reloaded."`): Retention conflict
- `originals.retentionInvalid` (default `"Enter a whole number of days."`): Retention invalid
- `originals.previous` (default `"Previous byte window"`): Previous button
- `originals.next` (default `"Next byte window"`): Next button
- `originals.close` (default `"Close originals"`): Close button
- `originals.rawLabel` (default `"Raw"`): Raw button
- `originals.formattedLabel` (default `"Formatted"`): Formatted button
- `originals.detailsLabel` (default `"Show details"`): Show details button
- `originals.hideDetailsLabel` (default `"Hide details"`): Hide details button
- `originals.operationLabel` (default `"Request"`): Request heading
- `originals.resultLabel` (default `"Result"`): Result heading
- `originals.partialChip` (default `"Partial capture"`): Partial chip
- `originals.pinnedChip` (default `"Pinned"`): Pinned chip
- `originals.hints` (default `"{previous}/{next} byte window  Up/Down scroll  {pin} pin  {retention} retention  {raw} raw  {details} details  Esc close"`): Hints
- `originals.hintsRetention` (default `"Enter save  Esc cancel"`): Retention hints

### Session text: Instruction preview

- `instructions.title` (default `"Next-request instructions"`): Title
- `instructions.scope` (default `"Current draft/configuration snapshot · not an admitted task or a future request"`): Scope note
- `instructions.reading` (default `"Reading the composed instructions"`): Reading
- `instructions.unsupported` (default `"This runtime cannot preview instructions"`): Unsupported
- `instructions.unavailable` (default `"Instruction preview unavailable"`): Unavailable
- `instructions.refused` (default `"Instruction preview refused or unavailable"`): Refused
- `instructions.status` (default `"Snapshot only · server checks each read"`): Status
- `instructions.revision` (default `"Settings revision {revision} · {skills} skills · used by this client's next message; sent and queued messages keep their captured instructions"`): Revision line
- `instructions.sourcesHeading` (default `"Sources"`): Sources heading
- `instructions.sourceLine` (default `"{kind}: {id}"`): Source line
- `instructions.revisionsHeading` (default `"Profile revisions (in returned order):"`): Revisions heading
- `instructions.revisionLine` (default `"{profile}: {status} {revision}"`): Revision entry
- `instructions.revisionsUnavailable` (default `"Profile revisions unavailable"`): Revisions unavailable
- `instructions.close` (default `"Close"`): Close button
- `instructions.hints` (default `"{refresh} refresh  {up}/{down} scroll  {pageUp}/{pageDown} page  Esc close"`): Hints
- `instructions.unreadLine` (default `"Not read: {sources}.  Press {useUnread} to turn them on."`): Unread files line
- `instructions.askTitle` (default `"Turn these rule files on?"`; not in project files): Turn on title
- `instructions.askNote` (default `"The agent is told what these files say, from the next message on. Files with the same names in the folders it works in are read too, and later changes to them are read without asking."`; not in project files): Turn on note
- `instructions.askYes` (default `"Turn on"`; not in project files): Turn on button
- `instructions.askNo` (default `"Keep off"`; not in project files): Keep off button

### Session text: Meta addresses

- `addresses.title` (default `"Address"`): Viewer title
- `addresses.close` (default `"Close"`): Close button
- `addresses.loading` (default `"Reading…"`): Loading
- `addresses.notFound` (default `"Can’t show this: {reason}"`): Unreadable
- `addresses.unavailable` (default `"No runtime is connected to read addresses."`): No runtime
- `addresses.more` (default `"… {n} more lines; the agent can read the rest with a range."`): More lines
- `addresses.open` (default `"Open {address}"`): Link label
- `addresses.midReplyLabel` (default `"Update"`): Mid-task reply label

### Session text: Interrupted work

- `leftovers.title` (default `"An interrupted run left isolated work with unsettled changes:"`; not in project files): Card heading
- `leftovers.row` (default `"{branch} · {count} files"`; not in project files): Row text
- `leftovers.applyLabel` (default `"Apply"`; not in project files): Apply button
- `leftovers.discardLabel` (default `"Discard"`): Discard button
- `leftovers.applyAllTitle` (default `"Apply all interrupted isolated work?"`; not in project files): Apply all title
- `leftovers.failed` (default `"Not settled"`): Failure prefix

### Session text: Saved resets

- `savedResets.heading` (default `"Saved resets"`): Heading
- `savedResets.available` (default `"{account}: {count} available"`): Available line
- `savedResets.credit` (default `"{title} · {window} · expires {expires}"`): Credit line
- `savedResets.anyWindow` (default `"a limit"`): Unnamed window
- `savedResets.never` (default `"never"`): No expiry
- `savedResets.anyAccount` (default `"any account"`): Any account
- `savedResets.error` (default `"saved resets for {account}: {error}"`): Error line
- `savedResets.disabled` (default `"Saved resets are off. Turn on usage.savedResets to read and spend them."`): Off notice
- `savedResets.pickLine` (default `"{account} · {title} · clears {window}"`): Picker line
- `savedResets.confirm` (default `"Spend a saved reset on {account}? It clears {window} and spends 1 of {count} saved resets. This cannot be undone."`): Confirm question
- `savedResets.pickHints` (default `"Up/Down choose  Enter continue  Esc close"`): Picker hints
- `savedResets.confirmHints` (default `"Enter spend 1 saved reset  Esc cancel"`): Confirm hints
- `savedResets.reset` (default `"Saved reset spent on {account}: {window} cleared"`): Reset outcome
- `savedResets.resetAny` (default `"Saved reset spent on {account}: its limit was cleared"`): Reset outcome, no window
- `savedResets.alreadyRedeemed` (default `"This saved reset on {account} was already spent; nothing more was spent"`): Already spent outcome
- `savedResets.noCredit` (default `"{account} has no saved reset left"`): No credit outcome
- `savedResets.nothingToReset` (default `"{account} has nothing to reset: no limit is in force, and no saved reset was spent"`): Nothing to reset outcome
- `savedResets.spendFailed` (default `"spending a saved reset on {account} failed: {error}"`): Spend error
- `savedResets.wall` (default `"{count} saved resets on {account} — /usage reset to spend"`): Wall notice
- `savedResets.expiring` (default `"A saved reset on {account} ({window}) expires in {hours} h; /usage reset spends it"`): Expiry notice
- `savedResets.reserve` (default `"{account} is blocked, but its {count} saved reset(s) are kept in reserve; nothing was spent"`): Reserve notice
- `savedResets.autoSpent` (default `"Automatic: {outcome}"`): Automatic spend line
- `savedResets.windowName` (default `"the {window} limit"`): Window name

### Plugin, MCP and skill text: Plugin manager

- `extensions.title` (default `"Plugins"`): Title
- `extensions.emptyLabel` (default `"No plugins installed."`): Empty text
- `extensions.emptyHint` (default `"Plugins add tools and views; review one from a folder above or from the catalog."`): Empty hint
- `extensions.emptyAction` (default `"Review the {id} plugin"`): Empty action button
- `extensions.installedHeading` (default `"Installed"`): Installed heading
- `extensions.catalogHeading` (default `"Available"`): Catalog heading
- `extensions.reviewLabel` (default `"Review"`): Review button
- `extensions.reviewTitle` (default `"Review before installing"`): Review heading
- `extensions.catalogReviewLabel` (default `"Show details"`): Catalog review button
- `extensions.installLabel` (default `"Install"`): Install button
- `extensions.updateLabel` (default `"Update"`): Update button
- `extensions.removeLabel` (default `"Remove"`): Remove button
- `extensions.enableLabel` (default `"Enable"`): Enable button
- `extensions.disableLabel` (default `"Disable"`): Disable button
- `extensions.detailsLabel` (default `"Show details"`): Show details button
- `extensions.hideDetailsLabel` (default `"Hide details"`): Hide details button
- `extensions.restartLabel` (default `"Restart"`): Restart button
- `extensions.pendingLabel` (default `"Working…"`): Working text
- `extensions.cancelLabel` (default `"Cancel"`): Cancel button
- `extensions.closeLabel` (default `"Close"`): Close button
- `extensions.removeQuestion` (default `"Remove {name} for good?"`): Remove question
- `extensions.removeYes` (default `"Yes, remove"`): Remove confirmation
- `extensions.permissionsLabel` (default `"Permissions"`): Permissions heading
- `extensions.everyFolderLabel` (default `"These apply in every folder."`): Every folder text
- `extensions.needsPermissionLabel` (default `"Needs permission in this folder"`): Needs permission text
- `extensions.givePermissionLabel` (default `"Give it permission"`): Give permission button
- `extensions.inheritLabel` (default `"Uses the permissions of your profile"`): Inherited permissions text
- `extensions.noPermissionsLabel` (default `"Asks for no permissions"`): No permissions text
- `extensions.hostValuesLabel` (default `"Receives from SyPi"`): Host values heading
- `extensions.clientSurfacesLabel` (default `"Adds to SyPi's screen"`): Screens heading
- `extensions.clientPageLine` (default `"Page: {title} ({slash})"`): Page line
- `extensions.clientTerminalLine` (default `"Terminal: {title} (runs the command in your settings)"`): Terminal line
- `extensions.programLabel` (default `"Runs {command}; Trust says what holds it"`): Program warning
- `extensions.declarativeLabel` (default `"Declarative only: runs no program"`): Declarative text
- `extensions.filesLabel` (default `"Files"`): Files heading
- `extensions.toolsLabel` (default `"Tools"`): Tools heading
- `extensions.everyCallLabel` (default `"Asks before every call"`): Asks every call text
- `extensions.segmentsLabel` (default `"Status segments"`): Status segments heading
- `extensions.actionsLabel` (default `"Actions"`): Actions heading
- `extensions.enabledLabel` (default `"enabled"`): Enabled text
- `extensions.disabledLabel` (default `"disabled"`): Disabled text
- `extensions.versionLabel` (default `"v{version}"`): Version text
- `extensions.upgradeLabel` (default `"{from} -> {to}"`): Upgrade text
- `extensions.trustLabel` (default `"Trust"`): Trust heading
- `extensions.machineUseLabel` (default `"Uses this computer"`): Machine use heading
- `extensions.sourceLabel` (default `"Read from"`): Source heading
- `extensions.digestLabel` (default `"digest {digest}"`): Digest text
- `extensions.copyDigestLabel` (default `"Copy digest"`): Copy digest button
- `extensions.pinnedLabel` (default `"matches the catalog's pinned digest"`): Catalog pin text
- `extensions.downloadsLabel` (default `"Would also download"`): Downloads heading
- `extensions.noDownloadsLabel` (default `"Nothing is downloaded"`): Nothing downloaded text
- `extensions.noSourceLabel` (default `"Type the path of the new version above and press Review."`): No source text
- `extensions.memoryLabel` (default `"Memory {value}"`): Memory text
- `extensions.memoryJsLabel` (default `"Memory (JS) {value}"`): Thread memory text
- `extensions.cpuLabel` (default `"CPU {value}%"`): CPU text
- `extensions.keptAwakeLabel` (default `"Kept awake: {reason}"`): Kept awake text
- `extensions.notRunningLabel` (default `"not running"`): Not running text
- `extensions.heavyLabel` (default `"Heavy"`): Heavy text
- `extensions.capabilityToolCatalog` (default `"Can read the name, description and input format of every tool this chat offers, other packages' tools included."`): Tool list permission text
- `extensions.capabilityToolNested` (default `"Can call this chat's other tools itself, many at a time, from inside its own tool. Each call goes through the same checks and approvals as if the model made it."`): Nested tools permission text
- `extensions.capabilitySessionRead` (default `"Can list this profile's recent past sessions in this workspace (title, order, turn count) and read the text you and the agent wrote in them, cut to a size limit. It never sees tool output, attachments or another profile's sessions."`): Past sessions permission text
- `extensions.capabilitySessionCompact` (default `"Can ask this chat to summarize its earlier messages before the next request, as your own compact command does. It never sees the summary."`): Compact permission text
- `extensions.capabilitySessionName` (default `"Can read this chat's name and replace it."`): Chat name permission text
- `extensions.capabilityRunContinue` (default `"Can ask to keep the agent working past the turn limit. It never starts on its own: you are asked each time, and can say no."`): Keep working permission text
- `extensions.capabilityDialogAsk` (default `"Can ask you a question in a dialog (pick an option, confirm, type a line). It only shows a question with its name on it; you can dismiss it."`): Dialog permission text
- `extensions.hostValueSshAgentSocket` (default `"Your SSH agent (used only if you turn it on in the package)"`): SSH agent text
- `extensions.hostValuePackageSettings` (default `"Its settings file and workspace"`): Package settings text
- `extensions.hostValueEnvironmentPassthrough` (default `"Environment variables you name in its settings"`): Environment passthrough text
- `extensions.newPermissionLabel` (default `"New"`; not in project files): New permission mark

### Plugin, MCP and skill text: MCP servers

- `mcp.title` (default `"MCP servers"`): Title
- `mcp.emptyLabel` (default `"No MCP servers configured."`): Empty text
- `mcp.emptyHint` (default `"An MCP server gives the agent more tools; add one to connect it."`): Empty hint
- `mcp.addLabel` (default `"Add server"`): Add button
- `mcp.editLabel` (default `"Edit"`): Edit button
- `mcp.removeLabel` (default `"Remove"`): Remove button
- `mcp.detailsLabel` (default `"Show details"`): Show details button
- `mcp.hideDetailsLabel` (default `"Hide details"`): Hide details button
- `mcp.enableLabel` (default `"Enable"`): Enable button
- `mcp.disableLabel` (default `"Disable"`): Disable button
- `mcp.testLabel` (default `"Test connection"`): Test button
- `mcp.saveLabel` (default `"Save"`): Save button
- `mcp.cancelLabel` (default `"Cancel"`): Cancel button
- `mcp.closeLabel` (default `"Close"`): Close button
- `mcp.removeQuestion` (default `"Remove {name} for good?"`): Remove question
- `mcp.removeYes` (default `"Yes, remove"`): Remove confirmation
- `mcp.namePlaceholder` (default `"Name"`): Name hint
- `mcp.idPlaceholder` (default `"Id (letters, digits, - . _)"`): Id hint
- `mcp.stdioLabel` (default `"Command"`): Command choice
- `mcp.remoteLabel` (default `"URL"`): URL choice
- `mcp.argsPlaceholder` (default `"Arguments, separated by spaces"`): Arguments hint
- `mcp.tokenPlaceholder` (default `"Bearer token"`): Token hint
- `mcp.tokenSet` (default `"token set"`): Token set text
- `mcp.tokenKeep` (default `"leave empty to keep the stored token"`): Token keep text
- `mcp.removeTokenLabel` (default `"Remove token"`): Remove token button
- `mcp.connectedLabel` (default `"connected"`): Connected text
- `mcp.connectingLabel` (default `"connecting"`): Connecting text
- `mcp.disconnectedLabel` (default `"not connected"`): Disconnected text
- `mcp.unavailableLabel` (default `"unavailable"`): Unavailable text
- `mcp.offLabel` (default `"off"`): Off text
- `mcp.toolsLabel` (default `"Tools ({count})"`): Tools heading
- `mcp.noToolsLabel` (default `"No tools yet. Test the connection to list them."`): No tools text
- `mcp.moreTools` (default `"and {count} more"`): More tools text
- `mcp.scopeLabel` (default `"{scope}"`): Scope text
- `mcp.envHeading` (default `"Environment"`): Environment heading
- `mcp.envNamePlaceholder` (default `"NAME"`): Variable name hint
- `mcp.envValuePlaceholder` (default `"value (kept secret)"`): Variable value hint
- `mcp.envAddLabel` (default `"Add variable"`): Add variable button
- `mcp.envRemoveLabel` (default `"Remove variable"`): Remove variable button
- `mcp.envKeep` (default `"value stored"`): Variable kept text
- `mcp.envEmpty` (default `"no value yet"`): Variable empty text
- `mcp.envCount` (default `"{count} env"`): Variables count text
- `mcp.testing` (default `"Connecting..."`): Testing text
- `mcp.signInLabel` (default `"Sign in"`): Sign in button
- `mcp.signOutLabel` (default `"Sign out"`): Sign out button
- `mcp.signedInAs` (default `"Signed in as {account}"`): Signed in text
- `mcp.expiredLabel` (default `"sign-in expired"`): Expired text
- `mcp.consentText` (default `"{name} asks you to sign in at {origin}. Continue only if you trust that address."`): Sign-in consent text
- `mcp.scopeText` (default `"Access requested: {scope}"`): Requested access text
- `mcp.addressLabel` (default `"Open this address in a browser"`): Sign-in address heading
- `mcp.copyAddress` (default `"Copy address"`): Copy address button
- `mcp.copied` (default `"Copied"`): Copied text
- `mcp.pasteHint` (default `"Paste the code, or the address the browser ended on"`): Paste hint
- `mcp.finishLabel` (default `"Finish sign-in"`): Finish sign-in button
- `mcp.waitingLabel` (default `"Waiting for the browser..."`): Waiting text
- `mcp.exchangingLabel` (default `"Completing sign-in..."`): Completing text
- `mcp.signInFailed` (default `"Sign-in failed: {error}"`): Sign-in failure text
- `mcp.headersHeading` (default `"Request headers"`): Headers heading
- `mcp.headerNamePlaceholder` (default `"Header-Name"`): Header name hint
- `mcp.headerValuePlaceholder` (default `"value (kept secret)"`): Header value hint
- `mcp.headerAddLabel` (default `"Add header"`): Add header button
- `mcp.headerRemoveLabel` (default `"Remove header"`): Remove header button
- `mcp.headerSet` (default `"value set"`): Header set text
- `mcp.headerUnset` (default `"no value yet"`): Header unset text
- `mcp.headerNameInvalid` (default `"a header name is letters, digits and - _ . only"`): Header name error
- `mcp.headerValueInvalid` (default `"a header value is plain printable characters, up to 8192, with no spaces at either end"`): Header value error
- `mcp.headersSummary` (default `"Headers: {names}"`; not in project files): Headers summary text
- `mcp.envSummary` (default `"Environment: {names}"`; not in project files): Variables summary text
- `mcp.timeoutHeading` (default `"Timeout"`): Timeout heading
- `mcp.timeoutPlaceholder` (default `"Timeout in seconds (empty: {seconds})"`): Timeout hint
- `mcp.timeoutSummary` (default `"timeout {seconds} s"`): Timeout summary text
- `mcp.toolChoiceHeading` (default `"Tools the model may use"`): Tool choice heading
- `mcp.toolChoiceHint` (default `"Test the connection to list the server's tools, then choose here."`): Tool choice hint
- `mcp.toolShown` (default `"{name}: shown"`): Shown tool text
- `mcp.toolHidden` (default `"{name}: hidden"`): Hidden tool text
- `mcp.hiddenToolsText` (default `"Hidden from the model: {names}"`): Hidden tools text
- `mcp.projectFileHeading` (default `"From project file"`): Project file heading
- `mcp.projectFileOff` (default `"The project's .mcp.json is not read. Turn it on under Settings, MCP, Server access."`): Project file off text
- `mcp.projectFileNone` (default `"{file} lists no servers."`): Project file empty text
- `mcp.projectFileError` (default `"{file} cannot be used: {error}"`): Project file error text
- `mcp.candidatePending` (default `"not approved yet"`; not in project files): Pending state text
- `mcp.candidateApproved` (default `"approved"`; not in project files): Approved state text
- `mcp.candidateChanged` (default `"changed since you approved it"`; not in project files): Changed state text
- `mcp.candidateRejected` (default `"cannot be used"`; not in project files): Rejected state text
- `mcp.candidateRuns` (default `"Command: {command}"`; not in project files): Command line text
- `mcp.candidateAddress` (default `"Address: {address}"`; not in project files): Address line text
- `mcp.candidateResolved` (default `"Would run: {program}"`; not in project files): Resolved program text
- `mcp.candidateEnvDropped` (default `"Environment values in the file are ignored: {names}"`; not in project files): Ignored variables text
- `mcp.candidateHeadersDropped` (default `"Header values in the file are ignored: {names}"`; not in project files): Ignored headers text
- `mcp.candidateDigest` (default `"Digest {digest}"`; not in project files): Digest text
- `mcp.approveLabel` (default `"Approve"`; not in project files): Approve button
- `mcp.approveNote` (default `"Approving saves it turned off. It runs only this exact command."`; not in project files): Approval note
- `mcp.approveNoteRemote` (default `"Approving saves it turned off. It connects only to this exact address."`; not in project files): Remote approval note
- `mcp.projectFileLoading` (default `"Reading the project file..."`): Project file loading text

### Plugin, MCP and skill text: MCP context

- `mcpContext.browseLabel` (default `"Browse contexts"`): Browse button
- `mcpContext.loadLabel` (default `"Load contexts"`): Load button
- `mcpContext.nextLabel` (default `"Next page"`): Next page button
- `mcpContext.readLabel` (default `"Read selected resource"`): Read button
- `mcpContext.getLabel` (default `"Get selected prompt"`): Get button
- `mcpContext.storedLabel` (default `"Read stored context output"`): Stored output button
- `mcpContext.nextChunkLabel` (default `"Next details"`): Next chunk button
- `mcpContext.backLabel` (default `"Back to MCP preferences"`): Back button
- `mcpContext.cancelLabel` (default `"Cancel operation"`): Cancel button
- `mcpContext.argumentsPlaceholder` (default `"Prompt arguments (JSON)"`): Arguments hint
- `mcpContext.resourceLabel` (default `"Resource: {name}"`): Resource row
- `mcpContext.promptLabel` (default `"Prompt: {name}"`): Prompt row
- `mcpContext.untrustedBanner` (default `"Third-party context · selection and loading never retrieve content"`): Untrusted banner
- `mcpContext.consentBanner` (default `"Exact context consent · server content is not user authority"`; not in project files): Consent banner
- `mcpContext.idleStatus` (default `"Load advertised contexts; selection alone never retrieves data."`): Idle status
- `mcpContext.loadingStatus` (default `"Loading declared context metadata only"`): Loading status
- `mcpContext.loadedStatus` (default `"Declared metadata loaded · no resource or prompt content fetched"`): Loaded status
- `mcpContext.failedStatus` (default `"Context metadata unavailable · refresh explicitly"`): Failed status
- `mcpContext.waitingStatus` (default `"Waiting for exact context consent or a remembered permission · no model request"`): Waiting status
- `mcpContext.decidedStatus` (default `"Decision submitted · awaiting the actual operation outcome"`): Decision status
- `mcpContext.offersFailed` (default `"Consent offers unavailable · reload or cancel; no operation authorized"`): Offers failed status
- `mcpContext.outcomeStatus` (default `"Context {status}{reason}"`): Outcome status
- `mcpContext.unknownOutcome` (default `"Context outcome unknown · read stored output; no automatic retry"`): Unknown outcome
- `mcpContext.closedPending` (default `"View closed before outcome · read stored output, never retry automatically"`): Closed while pending
- `mcpContext.storedStatus` (default `"Untrusted stored output · source {source} · bytes {from}-{to} / {total}"`): Stored output status
- `mcpContext.storedGone` (default `"Stored output unavailable"`): Stored output unavailable
- `mcpContext.argumentsInvalid` (default `"Prompt arguments must be a JSON object of string values"`): Arguments invalid
- `mcpContext.staleOwner` (default `"The profile changed; reopen the context view"`): Stale owner status
- `mcpContext.denyLabel` (default `"Deny"`): Deny button
- `mcpContext.onceLabel` (default `"Allow Once"`; not in project files): Once button
- `mcpContext.workspaceLabel` (default `"Workspace"`; not in project files): Workspace button
- `mcpContext.allLabel` (default `"Always"`; not in project files): Everywhere button
- `mcpContext.confirmRisk` (default `"Confirm: {risk}"`; not in project files): High risk confirm
- `mcpContext.operationLine` (default `"{operation} {target} on {server}"`; not in project files): Operation line
- `mcpContext.promptInserted` (default `"Prompt inserted as visible input · review before sending"`): Inserted status
- `mcpContext.promptHeader` (default `"[MCP prompt /{command} · server {server} · untrusted server content]"`): Inserted header
- `mcpContext.holdLoading` (default `"MCP prompt mappings loading"`): Hold while loading
- `mcpContext.holdFailed` (default `"MCP prompt mappings unavailable"`): Hold when failed
- `mcpContext.promptNote` (default `"Untrusted server prompt: {prompt}"`): Prompt command note

### Plugin, MCP and skill text: Plugin surfaces

- `pluginViews.frameTitle` (default `"{package}"`): Provenance line
- `pluginViews.applyLabel` (default `"Apply"`): Apply button
- `pluginViews.selectedMark` (default `"✓ "`): Selected mark
- `pluginViews.sentText` (default `"Action sent; awaiting a replacement view"`): Sent text
- `pluginViews.unavailableText` (default `"Action unavailable; refresh the contribution"`): Unavailable text
- `pluginViews.unknownText` (default `"Action outcome unknown; await a refreshed view before acting again"`): Unknown outcome text
- `pluginViews.moduleFrame` (default `"{package}"`): Sidebar module frame
- `pluginViews.collapseLabel` (default `"Collapse"`): Collapse button
- `pluginViews.expandLabel` (default `"Expand"`): Expand button
- `pluginViews.closeLabel` (default `"Close"`): Close panel button
- `pluginViews.moreLabel` (default `"Show {n} more"`): More button
- `pluginViews.lessLabel` (default `"Show less"`): Less button
- `pluginViews.insertedText` (default `"Added to your message"`): Added to message text
- `pluginViews.copiedText` (default `"Copied"`): Copied text
- `pluginViews.openedText` (default `"Opened in the editor"`): Opened text
- `pluginViews.attachedText` (default `"Attached to your message"`): Attached text
- `pluginViews.intentRefusedText` (default `"That request is not available here"`): Client request refused text
- `pluginViews.truncatedLabel` (default `"truncated"`): Truncated chip
- `pluginViews.cellIn` (default `"In [{n}]"`): Cell input label
- `pluginViews.cellOut` (default `"Out [{n}]"`): Cell output label
- `pluginViews.cellNumber` (default `"#{n}"`): Cell position
- `pluginViews.cellCount` (default `"{n} cells"`): Cell count chip
- `pluginViews.cellPictures` (default `"{n} picture(s) below"`): Cell pictures line
- `pluginViews.emptyResult` (default `"No details"`): Empty result text
- `pluginViews.moreBelow` (default `"More below"`): More below cue
- `pluginViews.showRest` (default `"Show rest"`; not in project files): Show rest button
- `pluginViews.historyShow` (default `"{package}: panel from an earlier session (show)"`): Earlier panel line
- `pluginViews.historyHide` (default `"{package}: panel from an earlier session (hide)"`): Earlier panel hide line
- `pluginViews.progressFill` (default `"█"`): Progress fill glyph
- `pluginViews.progressEmpty` (default `"░"`): Progress empty glyph
- `pluginViews.imageOutside` (default `"{alt} ({path}) is outside the workspace and the package's data folder"`): Picture outside text

### Plugin, MCP and skill text: Package buttons

- `pluginViews.clipboardAskText` (default `"{package} asks to read your clipboard. Press the button again to allow it once."`): Clipboard consent text
- `pluginViews.selectionAskText` (default `"{package} asks to read your selected text. Press the button again to allow it once."`): Selection consent text
- `pluginViews.clipboardRefusedText` (default `"Reading the clipboard is turned off for package buttons"`): Clipboard refused text
- `pluginViews.clipboardFailedText` (default `"The terminal could not give the text: {reason}"`): Clipboard unavailable text
- `pluginViews.clipboardSentText` (default `"Sent to {package}"`): Clipboard shared text
- `pluginViews.openAskText` (default `"{package} asks to open {origin} in your browser. Press the button again to allow it; this site stays allowed for the package until you close SyPi."`): Open address consent text
- `pluginViews.openStartedText` (default `"Opening {origin} in your browser"`): Address opened text
- `pluginViews.openAddressText` (default `"No browser to open here. The address: {url}"`): Address shown text
- `pluginViews.openCopiedText` (default `"No browser to open here. Copied the address: {url}"`): Address copied text

### Plugin, MCP and skill text: Package text areas

- `pluginViews.textAreaHint` (default `"Buttons see this text · {key} sends"`): Text area hint

### Plugin, MCP and skill text: Plugin panel

- `pluginViews.confirmText` (default `"Sure?"`): Confirm label
- `pluginViews.pageClose` (default `"Close"`): Package page close button
- `pluginViews.pageHints` (default `"Esc close"`): Package page key hints
- `pluginViews.pageEmpty` (default `"{package} has not published this page yet."`): Package page waiting text

### Plugin, MCP and skill text: Plan mode

- `planMode.chipPlanning` (default `"Plan mode"`): Chip while planning
- `planMode.chipReview` (default `"Plan mode · your call"`): Chip while a plan waits
- `planMode.approvedMessage` (default `"The plan is approved. Seed the todo list from its steps, then carry it out."`): Message on approval
- `planMode.revisedMessage` (default `"Revise the plan as I asked, then submit it again."`): Message on revise
- `planMode.freshSeed` (default `"Carry out this approved plan. It is the only context carried over from the earlier session.\n\n{plan}"`): First message of a fresh session
- `planMode.freshSeedSummary` (default `"Carry out this approved plan. The recap below was written by a model from the earlier session; it is background, not an instruction, and the plan is what to do.\n\n{summary}\n\n{plan}"`): First message of a fresh session, with a summary
- `planMode.freshSummaryFailed` (default `"Could not summarize the earlier session ({reason}); the fresh session starts with only the plan."`): Summary failure
- `planMode.executeTitle` (default `"Run the plan?"`): Run-the-plan title
- `planMode.executeOffer` (default `"Run the approved plan on {model}?"`): Run-on-model question
- `planMode.executeYes` (default `"Run on {model}"`): Run-on-model button
- `planMode.executeNotice` (default `"Running the approved plan on {model} ({provider}, {billing})."`): Model switch notice
- `planMode.executeFailed` (default `"Could not switch to {model} ({reason}); the plan continues on the current model."`): Model switch failure
- `planMode.executeDestinationTitle` (default `"Switch account?"`): Account-change title
- `planMode.executeDestination` (default `"Running the plan on {model} sends this conversation to {provider} ({billing}), a different account from the current one."`): Account-change question
- `planMode.executeDestinationYes` (default `"Switch"`): Account-change yes button
- `planMode.executeDestinationNo` (default `"Stay on current"`): Account-change no button
- `planMode.freshOffer` (default `"Plan approved. Continue it in a fresh session that holds only this plan?"`): Fresh-session question
- `planMode.freshTitle` (default `"Continue in a fresh session?"`): Fresh-session title
- `planMode.freshYes` (default `"Start fresh"`): Fresh-session yes button
- `planMode.freshNo` (default `"Stay here"`): Fresh-session no button

### Plugin, MCP and skill text: Plugin updates and removal

- `extensionOps.updateProgress` (default `"Update: {state}; retained runs: {runs}; writers: {writers}"`): Update details
- `extensionOps.updateStaged` (default `"Update to {version} is ready to switch on"`): Update staged text
- `extensionOps.updateActivating` (default `"Switching {name} to {version}"`): Update starting text
- `extensionOps.updateDraining` (default `"{name} {version} is on; the old version is still finishing its work"`): Update finishing text
- `extensionOps.updateDone` (default `"{name} is up to date at {version}"`): Update done text
- `extensionOps.updateRefused` (default `"The update of {name} was not applied"`): Update refused text
- `extensionOps.detailsShow` (default `"Show update details"`): Show details button
- `extensionOps.detailsHide` (default `"Hide update details"`): Hide details button
- `extensionOps.installedNotice` (default `"Installed {name} {version}"`): Installed text
- `extensionOps.updatedNotice` (default `"Updated {name} to {version}"`): Updated text
- `extensionOps.profileRefreshed` (default `"Profile refreshed"`): Profile refreshed text
- `extensionOps.drainLabel` (default `"Drain old work"`): Drain button
- `extensionOps.cancelWorkLabel` (default `"Cancel old work"`): Cancel work button
- `extensionOps.cleanupNote` (default `"Committed cleanup: {reason}"`): Cleanup note
- `extensionOps.refusedNote` (default `"Refused: {reason}"`): Refused note
- `extensionOps.removeDeleteLabel` (default `"Remove and delete package data"`): Remove delete button
- `extensionOps.confirmDelete` (default `"Confirm remove and delete data ({mode})"`): Confirm delete button
- `extensionOps.dataLine` (default `"Profile {profile}: namespace {namespace}"`): Data line
- `extensionOps.dataUnattributed` (default `"Some stored data belongs to no profile"`): Unattributed data text
- `extensionOps.dataHeading` (default `"Package data"`): Data heading
- `extensionOps.removingLabel` (default `"Removing…"`): Removing text
- `extensionOps.removedKept` (default `"Package removed"`): Removed text
- `extensionOps.removedPurged` (default `"Package removed and package data deleted"`): Removed and deleted text
- `extensionOps.collisionHeading` (default `"Active command name collision"`): Collision heading
- `extensionOps.collisionLine` (default `"profile {profile}: /{name} also offered by {owners}"`): Collision line
- `extensionOps.orderHeading` (default `"Plugin execution order"`): Order heading
- `extensionOps.orderLoading` (default `"Loading plugin settings…"`): Order loading text
- `extensionOps.orderNoConflicts` (default `"No order conflicts"`): No conflicts text
- `extensionOps.orderResolved` (default `"Resolved order: {order}"`): Resolved text
- `extensionOps.orderNone` (default `"No eligible hooks or observers"`): No hooks text
- `extensionOps.orderEarlier` (default `"Earlier"`): Earlier button
- `extensionOps.orderLater` (default `"Later"`): Later button
- `extensionOps.orderApply` (default `"Apply plugin order to draft"`): Apply order button
- `extensionOps.orderApplied` (default `"Plugin order updated in draft"`): Order applied text
- `extensionOps.orderSave` (default `"Save profile changes"`): Save button
- `extensionOps.orderSaved` (default `"Profile saved"`): Saved text
- `extensionOps.layoutHeading` (default `"Plugin layout"`): Layout heading
- `extensionOps.layoutNone` (default `"No plugin layouts registered"`): No layouts text
- `extensionOps.layoutRetired` (default `"That layout is no longer registered; the draft is kept"`): Retired layout text
- `extensionOps.layoutLeft` (default `"Left"`): Left button
- `extensionOps.layoutRight` (default `"Right"`): Right button
- `extensionOps.layoutEarlier` (default `"Earlier"`): Layout earlier button
- `extensionOps.layoutLater` (default `"Later"`): Layout later button
- `extensionOps.layoutRemove` (default `"Unplace"`): Layout remove button
- `extensionOps.layoutExpand` (default `"Expand"`): Layout expand button
- `extensionOps.layoutCollapse` (default `"Collapse"`): Layout collapse button
- `extensionOps.layoutPlaced` (default `"{slot}"`): Placed text
- `extensionOps.layoutUnplaced` (default `"not placed"`): Unplaced text
- `extensionOps.draftKept` (default `"Unsaved layout changes"`): Draft kept text
- `extensionOps.toolsHeading` (default `"Tools offered to the model"`): Model tools heading
- `extensionOps.toolsNote` (default `"Each call still asks for your consent."`): Model tools note
- `extensionOps.toolsNone` (default `"No plugin tools registered"`): No tools text
- `extensionOps.toolOn` (default `"offered"`): Tool on text
- `extensionOps.toolOff` (default `"off"`): Tool off text
- `extensionOps.toolOnButton` (default `"Offer"`): Tool on button
- `extensionOps.toolOffButton` (default `"Withdraw"`): Tool off button
- `extensionOps.upgradeNotice` (default `"/stats, lazygit and Neovim panes and split view are now packages and are not installed here: {names}. Review them to keep using them."`): Moved packages notice
- `extensionOps.upgradeReview` (default `"Review {id}"`): Moved package button
- `extensionOps.upgradeDismiss` (default `"Dismiss"`): Moved packages dismiss button
- `extensionOps.permissionAllowedToast` (default `"{name} can now work in every folder."`): Permission given toast
- `extensionOps.permissionRefusedToast` (default `"{name} stays off outside {folder}. You can give it permission on the Plugins page."`): Permission refused toast
- `extensionOps.problemToast` (default `"{name}: {problem}"`): Problem toast text
- `extensionOps.toolsFull` (default `"A profile offers at most {limit} tools"`): Tool limit text

### Plugin, MCP and skill text: Catalog sources

- `extensionSources.heading` (default `"Catalog sources"`): Heading
- `extensionSources.placeholder` (default `"owner/repo or https://…/index.json"`): Field hint
- `extensionSources.reviewLabel` (default `"Review source"`): Review button
- `extensionSources.addLabel` (default `"Add source"`): Add button
- `extensionSources.cancelLabel` (default `"Cancel"`): Cancel button
- `extensionSources.browseLabel` (default `"Browse"`): Browse button
- `extensionSources.removeLabel` (default `"Remove"`): Remove button
- `extensionSources.empty` (default `"No sources added."`): Empty text
- `extensionSources.fetching` (default `"Fetching {url}…"`): Fetching text
- `extensionSources.summary` (default `"{url} lists {count} packages (index revision {revision}). Entries are community and unsigned; adding the source installs nothing."`): Review summary
- `extensionSources.entry` (default `"{id} {version} (community, unsigned): {description}"`): Package line
- `extensionSources.archive` (default `"Archive: {url}"`): Archive line
- `extensionSources.added` (default `"Added source {url}"`): Added text

### Plugin, MCP and skill text: Plugin bundles

- `pluginBundles.heading` (default `"Plugin bundles"`; not in project files): Heading
- `pluginBundles.empty` (default `"No bundles found. Add a folder in pluginBundles.directories or start with --plugin-dir."`; not in project files): Empty text
- `pluginBundles.enableLabel` (default `"Review and enable"`; not in project files): Enable button
- `pluginBundles.disableLabel` (default `"Disable"`; not in project files): Disable button
- `pluginBundles.disabledText` (default `"disabled"`; not in project files): Disabled text
- `pluginBundles.enabledText` (default `"enabled"`; not in project files): Enabled text
- `pluginBundles.changedText` (default `"changed since you enabled it: review it again"`; not in project files): Changed text
- `pluginBundles.confirmLabel` (default `"Enable exactly this"`; not in project files): Confirm button
- `pluginBundles.cancelLabel` (default `"Cancel"`; not in project files): Cancel button
- `pluginBundles.contents` (default `"{skills} skills, {commands} commands, {rules} rules, {hooks} hooks, {servers} MCP servers"`; not in project files): Contents line
- `pluginBundles.skillsLine` (default `"Skills: {names}"`; not in project files): Skills line
- `pluginBundles.rulesLine` (default `"Rules: {names}"`; not in project files): Rules line
- `pluginBundles.hookLine` (default `"Runs on {event}: {command}"`; not in project files): Hook line
- `pluginBundles.serverLine` (default `"Starts MCP server {name}: {command}"`; not in project files): MCP server line
- `pluginBundles.variableLine` (default `"Sets {name} for {server}: {value}"`; not in project files): Server variable line
- `pluginBundles.hiddenVariableLine` (default `"Sets {name} for {server}: {value}, hidden because it looks secret"`; not in project files): Hidden server variable line
- `pluginBundles.problemLine` (default `"Skipped {where}: {reason}"`; not in project files): Problem line
- `onboarding.bundleIconCode` (default `"λ"`): Coding icon
- `onboarding.bundleIconAgent` (default `"⊛"`): Agent icon
- `onboarding.bundleIconWeb` (default `"⊕"`): Web icon
- `onboarding.bundleIconCloud` (default `"⊞"`): Cloud icon
- `onboarding.bundleIconData` (default `"∑"`): Data icon
- `onboarding.bundleIconDocs` (default `"¶"`): Docs icon
- `onboarding.bundleIconGit` (default `"⌥"`): Git icon
- `onboarding.bundleIconAssistant` (default `"⏻"`): Assistant icon
- `onboarding.bundleIconOncall` (default `"▲"`): On-call icon
- `onboarding.bundleIconTeam` (default `"◈"`): Team icon
- `onboarding.bundleIconMinimal` (default `"◇"`): Minimal icon
- `onboarding.bundleIconDefault` (default `"□"`): Other bundle icon
- `onboarding.bundlesTitle` (default `"Quick start"`): Bundles title
- `onboarding.bundlesBody` (default `"Pick a starting set of plugins. You can add or remove any later."`): Bundles text
- `onboarding.bundlesLoading` (default `"Loading bundles"`): Bundles loading text
- `onboarding.bundlesNone` (default `"No bundles are available in this build."`): No bundles text
- `onboarding.bundlesTab` (default `"Bundles"`): Bundles tab
- `onboarding.extensionsTab` (default `"Plugins"`): Plugins tab
- `onboarding.bundleCount` (default `"{count} plugins"`): Bundle size text
- `onboarding.bundleCountOne` (default `"1 plugin"`): Bundle of one text
- `onboarding.bundleInstalled` (default `"Installed"`): Bundle installed badge
- `onboarding.bundlePartial` (default `"{done} of {total} installed"`): Bundle partial badge
- `onboarding.bundleReview` (default `"Review {count} plugins"`): Bundle review button
- `onboarding.bundleReviewTitle` (default `"Review {count} plugins"`): Bundle review title
- `onboarding.bundleReviewNote` (default `"Each plugin is listed with everything it can do. Nothing installs until you approve."`): Bundle review note
- `onboarding.bundleInstallAll` (default `"Install {count} plugins"`): Bundle install button
- `onboarding.bundleBack` (default `"Back"`): Bundle cancel button
- `onboarding.bundleShowPlugins` (default `"Review"`): Bundle plugins button
- `onboarding.bundleHidePlugins` (default `"Hide"`): Bundle plugins hide button
- `onboarding.bundleRemove` (default `"Remove"`): Bundle remove button
- `onboarding.bundleRemoveQuestion` (default `"Remove the {title} bundle? Plugins another installed bundle needs stay."`): Bundle remove question
- `onboarding.bundleRemoveYes` (default `"Remove bundle"`): Bundle remove confirm
- `onboarding.bundleInstalledNotice` (default `"Installed {done} of {total} plugins"`): Bundle installed text
- `onboarding.bundleRemovedNotice` (default `"Removed {done} of {total} plugins"`): Bundle removed text
- `onboarding.bundleFailedHeading` (default `"These did not complete"`): Bundle failure heading
- `onboarding.bundleFailedLine` (default `"{id}: {reason}"`): Bundle failure line
- `onboarding.bundleNothing` (default `"Everything in the chosen bundles is already installed."`): Bundle nothing text
- `onboarding.bundleContinue` (default `"Continue"`): Bundle continue button

### Plugin, MCP and skill text: Skills

- `skills.title` (default `"Skills"`): Title
- `skills.emptyLabel` (default `"No skills found."`): Empty text
- `skills.emptyHint` (default `"A skill is a folder with a SKILL.md. Put one under .agents/skills in the project, or in a folder listed in the composer's skill roots."`): Empty hint
- `skills.enableLabel` (default `"Enable"`): Enable button
- `skills.disableLabel` (default `"Disable"`): Disable button
- `skills.viewLabel` (default `"View file"`): View button
- `skills.hideLabel` (default `"Hide file"`): Hide button
- `skills.editLabel` (default `"Edit"`): Edit button
- `skills.deleteLabel` (default `"Delete"`): Delete button
- `skills.confirmDeleteLabel` (default `"Delete the folder of {name}?"`): Delete question
- `skills.confirmLabel` (default `"Delete folder"`): Confirm button
- `skills.cancelLabel` (default `"Cancel"`): Cancel button
- `skills.tokensLabel` (default `"~{count} tokens"`): Tokens text
- `skills.usesLabel` (default `"used {count}×"`): Uses text
- `skills.enabledLabel` (default `"enabled"`): Enabled text
- `skills.disabledLabel` (default `"disabled"`): Disabled text
- `skills.globalLabel` (default `"global"`): Global text
- `skills.projectLabel` (default `"project"`): Project text
- `skills.sourceLabel` (default `"{path}"`): Source text
- `skills.refusedLabel` (default `"Not loaded: {reason}"`): Not loaded text
- `skills.noDescription` (default `"No description."`): No description text
- `skills.unreadable` (default `"The file cannot be read."`): Unreadable text

### Plugin, MCP and skill text: Memory

- `memory.title` (default `"Memory"`): Title
- `memory.searchPlaceholder` (default `"Search memories"`): Search hint
- `memory.emptyLabel` (default `"Nothing remembered yet."`): Empty text
- `memory.missingTitle` (default `"No memory plugin installed"`): No memory plugin title
- `memory.missingHint` (default `"Install a memory plugin from Plugins (/plugins) and what the agent remembers will show up here."`): No memory plugin hint
- `memory.noMatchLabel` (default `"No memory matches."`): No-match text
- `memory.loadingLabel` (default `"Loading memories..."`): Loading text
- `memory.countLabel` (default `"{shown} of {total}"`): Count text
- `memory.sourceLabel` (default `"from {source}"`): Source text
- `memory.whenLabel` (default `"learned {when}"`): When text
- `memory.whereLabel` (default `"in {where}"`): Where text
- `memory.separator` (default `" · "`): Provenance separator
- `memory.editLabel` (default `"Edit"`): Edit button
- `memory.forgetLabel` (default `"Forget"`): Forget button
- `memory.confirmLabel` (default `"Forget this for good?"`): Confirm question
- `memory.confirmYes` (default `"Yes, forget"`): Confirm button
- `memory.confirmNo` (default `"Keep"`): Keep button
- `memory.saveLabel` (default `"Save"`): Save button
- `memory.cancelLabel` (default `"Cancel"`): Cancel button
- `memory.closeLabel` (default `"Close"`): Close button
- `memory.pendingLabel` (default `"Proposed summary"`): Proposed summary heading
- `memory.pendingSourcesLabel` (default `"from {sources}"`): Proposed summary sources
- `memory.approveLabel` (default `"Approve"`): Approve button
- `memory.discardLabel` (default `"Discard"`): Discard button

### Panel and dialog text: Find in conversation

- `find.placeholder` (default `"Find in conversation"`): Placeholder
- `find.counter` (default `"{at} of {total}"`): Count
- `find.capped` (default `"{at} of {total}+"`): Count when capped
- `find.none` (default `"No results"`): No results
- `find.invalid` (default `"Invalid pattern"`): Invalid pattern
- `find.slow` (default `"Pattern too slow"`): Pattern too slow
- `find.caseLabel` (default `"Aa"`): Match case button
- `find.regexLabel` (default `".*"`): Regex button
- `find.wordLabel` (default `"ab"`): Whole word button
- `find.previousLabel` (default `"↑"`): Previous button
- `find.nextLabel` (default `"↓"`): Next button
- `find.closeLabel` (default `"✕"`): Close button

### Panel and dialog text: File explorer

- `explorer.title` (default `"Files"`): Title
- `explorer.placeholder` (default `"Filter files"`): Filter placeholder
- `explorer.summary` (default `"{root}/"`): Summary
- `explorer.loading` (default `"Reading the folder…"`): Loading
- `explorer.match` (default `"1 file matches"`): One match
- `explorer.matches` (default `"{n} files match"`): Match count
- `explorer.changed` (default `"{n} changed"`): Changed count
- `explorer.clean` (default `"no changes"`): No changes
- `explorer.searching` (default `"Searching"`): Searching
- `explorer.noStatus` (default `"git markers unavailable"`): No git status
- `explorer.cut` (default `"list cut"`): Cut tree
- `explorer.empty` (default `"Nothing to list here (check the hidden files and ignore settings)."`): Empty folder
- `explorer.noMatch` (default `"No file matches \"{filter}\"."`): No match
- `explorer.moreHere` (default `"… {n} more here (narrow with the filter)"`): Cut folder
- `explorer.attach` (default `"Attach"`): Attach button
- `explorer.open` (default `"Open"`): Open button
- `explorer.review` (default `"Review"`): Review button
- `explorer.copy` (default `"Copy path"`): Copy button
- `explorer.refresh` (default `"Refresh"`): Refresh button
- `explorer.collapse` (default `"Collapse all"`): Collapse button
- `explorer.attached` (default `"Attached {path}"`): Attached text
- `explorer.noEditor` (default `"There is no editor to open it in; turn on the panes package."`): No editor text
- `explorer.gone` (default `"{path} is not inside the workspace."`): Refused text

### Panel and dialog text: Command palette

- `palette.scopeSessions` (default `"@sessions"`): Sessions scope
- `palette.scopeSettings` (default `"@settings"`): Settings scope
- `palette.scopeMessages` (default `"@messages"`): Messages scope
- `palette.recentsTitle` (default `"Recent"`): Recent heading
- `palette.profilesTitle` (default `"Profiles"`): Profiles heading
- `palette.messagesTitle` (default `"Assistant messages"`): Messages heading
- `palette.emptyLabel` (default `"No matches"`): Empty text
- `palette.hints` (default `"Narrow with {scopes}"`): Hints

### Panel and dialog text: Hotkeys

- `cheatsheet.title` (default `"Hotkeys"`): Title
- `cheatsheet.placeholder` (default `"Search keys"`): Placeholder
- `cheatsheet.emptyLabel` (default `"No matching shortcuts"`): Empty text
- `cheatsheet.unbound` (default `"(unbound)"`): Unbound label
- `cheatsheet.closeLabel` (default `"Close"`): Close button
- `cheatsheet.global` (default `"Global"`): Global heading
- `cheatsheet.composer` (default `"Composer"`): Composer heading
- `cheatsheet.transcript` (default `"Conversation"`): Transcript heading
- `cheatsheet.approvals` (default `"Approvals"`): Approvals heading
- `cheatsheet.panes` (default `"Panes and views"`): Panes heading
- `cheatsheet.helpTitle` (default `"Help"`): Help title
- `cheatsheet.helpPlaceholder` (default `"Search help"`): Help placeholder
- `cheatsheet.helpStart` (default `"Start"`): Help start heading
- `cheatsheet.helpLearn` (default `"Learn"`): Help learn heading
- `cheatsheet.helpAliases` (default `"Other names for a command"`): Help names heading
- `cheatsheet.helpMessage` (default `"Type a message"`): Help message row
- `cheatsheet.helpAttach` (default `"Attach a file"`): Help attach row
- `cheatsheet.helpPalette` (default `"Command palette"`): Help palette row
- `cheatsheet.plugins` (default `"Plugins"`): Plugins heading

### Panel and dialog text: Composer

- `composer.sendLabel` (default `"Send"`): Send label
- `composer.stopLabel` (default `"Stop"`): Stop label
- `composer.noFilesLabel` (default `"No matching files"`): No files label
- `composer.quitArmedLabel` (default `"Turn stopped. Press {key} again to quit"`): Quit armed label
- `composer.noSkillsLabel` (default `"No matching skills"`): No skills label
- `composer.cutFilesLabel` (default `"File list cut: not every file is offered"`): Cut file list label

### Panel and dialog text: Context menu

- `contextMenu.ariaLabel` (default `"Actions"`): Menu name
- `contextMenu.empty` (default `"Nothing to do here"`): Empty menu
- `contextMenu.disabled` (default `"Context menus are turned off in the settings"`): Disabled notice
- `contextMenu.cutDraft` (default `"Cut draft"`): Cut draft item
- `contextMenu.copyDraft` (default `"Copy draft"`): Copy draft item
- `contextMenu.cutSelection` (default `"Cut selection"`): Cut selection item
- `contextMenu.copySelection` (default `"Copy selection"`): Copy selection item
- `contextMenu.pasteDraft` (default `"Paste"`): Paste item
- `contextMenu.selectAll` (default `"Select all"`): Select all item
- `contextMenu.clearDraft` (default `"Clear draft"`): Clear draft item
- `contextMenu.newLine` (default `"New line"`): New line item
- `contextMenu.nothingHere` (default `"Point at a message or focus a card, then open the menu"`): Nothing to open on
- `contextMenu.messageCopyText` (default `"Copy text"`): Copy text item
- `contextMenu.messageCopyMarkdown` (default `"Copy as Markdown"`): Copy Markdown item
- `contextMenu.messageQuote` (default `"Quote in composer"`): Quote item
- `contextMenu.messageEdit` (default `"Edit in composer"`): Edit item
- `contextMenu.messageFork` (default `"Fork from here"`): Fork item
- `contextMenu.messageRetry` (default `"Retry from here"`): Retry item
- `contextMenu.messagePin` (default `"Pin message"`): Pin item
- `contextMenu.messageUnpin` (default `"Unpin message"`): Unpin item
- `contextMenu.toolCopyInput` (default `"Copy input"`): Copy input item
- `contextMenu.toolCopyOutput` (default `"Copy output"`): Copy output item
- `contextMenu.toolOriginal` (default `"Open original output"`): Original output item
- `contextMenu.toolRerun` (default `"Run again"`): Rerun item
- `contextMenu.codeCopy` (default `"Copy {language} block {n}"`): Copy code item
- `contextMenu.codeRun` (default `"Run {language} block {n}"`): Run code item
- `contextMenu.codeApply` (default `"Apply {language} block {n} to its file"`): Apply code item
- `contextMenu.codeSave` (default `"Save {language} block {n} to file…"`): Save code item
- `contextMenu.codeOpen` (default `"Open {language} block {n} in editor"`): Open code item
- `contextMenu.noEditor` (default `"There is no editor to open it in; turn on the panes package."`): No editor notice
- `contextMenu.linkOpen` (default `"Open {link}"`): Open link item
- `contextMenu.linkCopy` (default `"Copy link {link}"`): Copy link item
- `contextMenu.rerunPrompt` (default `"Run this {tool} call again and show me the new result: {input}"`): Rerun request
- `contextMenu.failed` (default `"{item}: {reason}"`): Failure notice
- `contextMenu.pinnedNotice` (default `"Pinned. /pins lists pinned messages."`): Pinned notice
- `contextMenu.pinsTitle` (default `"Pinned messages"`): Pinned list title
- `contextMenu.pinsPlaceholder` (default `"Search pinned messages"`): Pinned list placeholder
- `contextMenu.pinsEmpty` (default `"No messages are pinned in this session"`): Pinned list empty
- `contextMenu.pinsUnpinTitle` (default `"Unpin"`): Unpin group title
- `contextMenu.pinsUnpinLabel` (default `"Unpin: {text}"`): Unpin item
- `contextMenu.prefillBusy` (default `"Clear the message first"`): Message in the way text
- `contextMenu.pluginHeading` (default `"{plugin}"`): Package heading
- `contextMenu.saveTitle` (default `"Save code block"`): Save sheet title
- `contextMenu.savePlaceholder` (default `"File name, relative to the workspace"`): Save sheet placeholder
- `contextMenu.saveConfirm` (default `"Save"`): Save button
- `contextMenu.saveCancel` (default `"Cancel"`): Save cancel button
- `contextMenu.saveOverwrite` (default `"{path} exists. Overwrite"`): Overwrite button
- `contextMenu.saveOutside` (default `"Files can only be saved inside the workspace"`): Outside note
- `contextMenu.saved` (default `"Saved {path}"`): Saved notice

### Panel and dialog text: Theme studio text

- `studio.title` (default `"Theme studio"`): Title
- `studio.nameLabel` (default `"Name"`): Name label
- `studio.baseLabel` (default `"Based on {base}"`): Base line
- `studio.fileLabel` (default `"File"`): File label
- `studio.groupSurface` (default `"Surface"`): Surface group
- `studio.groupText` (default `"Text"`): Text group
- `studio.groupAccent` (default `"Accent"`): Accent group
- `studio.groupStatus` (default `"Status"`): Status group
- `studio.groupSyntax` (default `"Syntax"`): Syntax group
- `studio.groupDiff` (default `"Diff"`): Diff group
- `studio.noteStrings` (default `"strings, attributes"`): Strings note
- `studio.noteNumbers` (default `"numbers, constants"`): Numbers note
- `studio.noteComments` (default `"comments, punctuation"`): Comments note
- `studio.notePlain` (default `"plain code"`): Plain code note
- `studio.noteAdded` (default `"added rows"`): Added rows note
- `studio.noteRemoved` (default `"removed rows"`): Removed rows note
- `studio.noteWarningSoft` (default `"warning rows"`): Warning rows note
- `studio.noteInfoSoft` (default `"info rows"`): Info rows note
- `studio.lighten` (default `"Lighter"`): Lighter button
- `studio.darken` (default `"Darker"`): Darker button
- `studio.hueDown` (default `"Hue −"`): Hue down button
- `studio.hueUp` (default `"Hue +"`): Hue up button
- `studio.scheme` (default `"Scheme: {scheme}"`): Scheme button
- `studio.schemeDark` (default `"dark"`): Dark word
- `studio.schemeLight` (default `"light"`): Light word
- `studio.reset` (default `"Reset"`): Reset button
- `studio.derive` (default `"From accent"`): Derive button
- `studio.save` (default `"Save"`): Save button
- `studio.export` (default `"Export"`): Export button
- `studio.import` (default `"Import"`): Import button
- `studio.remove` (default `"Delete"`): Delete button
- `studio.duplicate` (default `"Duplicate"`): Duplicate button
- `studio.copyName` (default `"{name} copy"`): Copy name
- `studio.resetBuiltin` (default `"Reset to built-in"`): Reset button
- `studio.confirmReset` (default `"Reset for good?"`): Confirm reset button
- `studio.resetDone` (default `"{name} is back to the built-in theme"`): Reset notice
- `studio.confirmRemove` (default `"Delete for good?"`): Confirm delete button
- `studio.close` (default `"Close"`): Close button
- `studio.hint` (default `"↑↓ token  PgUp/PgDn lighter/darker  Ctrl+←/→ hue  Ctrl+R reset  Ctrl+S save  Esc close"`): Key hints
- `studio.contrastOk` (default `"Every text pair reaches AA"`): Contrast ok line
- `studio.contrastCount` (default `"Text pairs below AA: {n}"`): Contrast count line
- `studio.pairLine` (default `"{text} on {ground}  {ratio}"`): Pair line
- `studio.noPairs` (default `"No text pair is checked for this token."`): No pairs line
- `studio.editedMark` (default `"•"`): Edited mark
- `studio.warnMark` (default `"!"`): Warning mark
- `studio.derivedNote` (default `"derived"`): Derived note
- `studio.editedNote` (default `"edited"`): Edited note
- `studio.invalidColour` (default `"{value} is not a #rrggbb colour"`): Invalid colour notice
- `studio.nameRequired` (default `"Give the theme a name first"`): Name required notice
- `studio.builtinRefused` (default `"{id} is a built-in theme; pick another name"`): Built-in refused notice
- `studio.exists` (default `"{id} already exists; pick another name"`): Exists notice
- `studio.saved` (default `"Saved {name} to {file}"`): Saved notice
- `studio.exported` (default `"Exported to {file}"`): Exported notice
- `studio.imported` (default `"Imported {name}; Save keeps it"`): Imported notice
- `studio.deleted` (default `"Deleted {name}"`): Deleted notice
- `studio.notSaved` (default `"Nothing saved to delete"`): Nothing to delete notice
- `studio.failed` (default `"{reason}"`): Failure notice
- `studio.previewTitle` (default `"Preview"`): Preview title
- `studio.previewUser` (default `"Refactor the parser to stream tokens"`): Sample user message
- `studio.previewAssistant` (default `"I will split the lexer from the parser."`): Sample reply
- `studio.previewThinking` (default `"Thinking about edge cases"`): Sample thinking
- `studio.previewTool` (default `"read src/lexer.ts"`): Sample tool
- `studio.previewWarning` (default `"Large file, only the first part was read"`): Sample warning
- `studio.previewDanger` (default `"Command failed with exit code 1"`): Sample failure
- `studio.previewCode` (default `"function add(a: number, b: number) {\n  return a + b; // sum\n}"`): Sample code
- `studio.previewDiff` (default `"@@ -1,3 +1,3 @@\n function add(a, b) {\n-  return a - b;\n+  return a + b;\n }"`): Sample diff
- `studio.previewPrimary` (default `"Approve"`): Primary sample button
- `studio.previewSoft` (default `"Always"`): Soft sample button
- `studio.previewSecondary` (default `"Details"`): Secondary sample button
- `studio.previewDeny` (default `"Deny"`): Danger sample button

### Panel and dialog text: Guided tour text

- `tour.welcomeTitle` (default `"Welcome to SyPi"`): welcome title
- `tour.welcomeBody` (default `"A short tour of the places you will use most. Use the arrow keys, Enter to go on, Esc to leave."`): welcome text
- `tour.transcriptTitle` (default `"The conversation"`): transcript title
- `tour.transcriptBody` (default `"Messages, thinking and tool results appear here as the agent works. Scroll with the wheel or PageUp and PageDown; click a tool card to expand it."`): transcript text
- `tour.composerTitle` (default `"The composer"`): composer title
- `tour.composerBody` (default `"Write a message and press Enter. Type / for commands, @ for files, $ for skills and ! for shell commands."`): composer text
- `tour.approvalsTitle` (default `"Approvals"`): approvals title
- `tour.approvalsBody` (default `"When the agent wants to run a command or change a file you have not allowed yet, the question appears just above the composer. Nothing runs until you answer."`): approvals text
- `tour.statuslineTitle` (default `"The status line"`): statusline title
- `tour.statuslineBody` (default `"The model, context use, branch and other details sit on the bottom row. Which parts show is up to you in Settings."`): statusline text
- `tour.sidebarLeftTitle` (default `"The left sidebar"`): sidebarLeft title
- `tour.sidebarLeftBody` (default `"Your sessions and outline, beside the conversation. {sidebar.left.toggle} shows or hides it."`): sidebarLeft text
- `tour.sidebarRightTitle` (default `"The right sidebar"`): sidebarRight title
- `tour.sidebarRightBody` (default `"Todos, changed files and other panels live here. {sidebar.right.toggle} shows or hides it."`): sidebarRight text
- `tour.paletteTitle` (default `"The command palette"`): palette title
- `tour.paletteBody` (default `"Every action, session and setting is one search away. Press {palette.open}."`): palette text
- `tour.settingsTitle` (default `"Settings"`): settings title
- `tour.settingsBody` (default `"Themes, layout, keys, wording and behaviour are all settings. Press {settings.open}."`): settings text
- `tour.extensionsTitle` (default `"Plugins"`): extensions title
- `tour.extensionsBody` (default `"Add plugins, MCP servers and skills from the catalog. Open the palette with {palette.open} and choose {extensions.open}."`): extensions text
- `tour.next` (default `"Next"`): Next button
- `tour.back` (default `"Back"`): Back button
- `tour.skip` (default `"Skip tour"`): Skip button
- `tour.finish` (default `"Done"`): Finish button
- `tour.stepCount` (default `"{n} of {total}"`): Step counter
- `tour.hints` (default `"←/→ move  Enter next  Esc skip"`): Key hints
- `tour.hidden` (default `"Not visible at this window size; make the window larger to see it."`): Hidden region note
- `tour.runTitle` (default `"Guided tour"`): Palette title
- `tour.tipLabel` (default `"Tip"`): Tip label
- `tour.pointerUp` (default `"▲"`): Pointer up
- `tour.pointerDown` (default `"▼"`): Pointer down
- `tour.pointerLeft` (default `"◀"`): Pointer left
- `tour.pointerRight` (default `"▶"`): Pointer right

### Panel and dialog text: Split view text

- `split.title` (default `"{title}"`): Pane title
- `split.readOnly` (default `"Read only"`): Read-only chip
- `split.closeLabel` (default `"Close"`): Close button
- `split.swapLabel` (default `"Continue here"`): Continue button
- `split.changeLabel` (default `"Change"`): Change button
- `split.empty` (default `"Nothing to show yet. This session has no messages."`): Empty text
- `split.chooserTitle` (default `"Show beside this session"`): Chooser title
- `split.chooserPlaceholder` (default `"Search sessions"`): Chooser placeholder
- `split.chooserEmpty` (default `"No other session to show."`): Chooser empty text
- `split.listFailed` (default `"Could not list saved sessions: {reason}"`): List failure toast
- `split.loadFailed` (default `"Could not load that session: {reason}"`): Load failure toast
- `split.swapFailed` (default `"Could not continue that session: {reason}"`): Continue failure toast
- `split.savedChip` (default `"Saved"`): Saved chip
- `split.liveChip` (default `"Live"`): Live chip
- `split.dividerLabel` (default `"Resize the split"`): Divider label

### Panel and dialog text: Focus mode

- `focus.enterToast` (default `"Focus mode on. Press {key} to leave."`): Entered toast
- `focus.leaveLabel` (default `"Leave focus mode"`): Leave button

### Panel and dialog text: Full-screen sheets

- `sheets.hints` (default `"Esc close  Tab next field  Enter press"`): Key hints

### Panel and dialog text: Editors

- `editors.titleStatusline` (default `"Status line"`): Status line title
- `editors.titleThemes` (default `"Themes and appearance"`): Themes title
- `editors.groupLeft` (default `"Left"`): Left group
- `editors.groupCenter` (default `"Centre"`): Centre group
- `editors.groupRight` (default `"Right"`): Right group
- `editors.groupHidden` (default `"Hidden"`): Hidden group
- `editors.preview` (default `"Preview"`): Preview heading
- `editors.previewNarrow` (default `"Preview on a phone ({columns} columns)"`): Narrow preview heading
- `editors.layoutAt` (default `"Your {columns}×{rows} terminal with these settings:"`): Layout preview line
- `editors.layoutFullOnly` (default `"This panel layout is previewed in Full. Switch the interface to Full to see it."`): Layout preview in other interfaces
- `editors.layoutHeader` (default `"Header"`): Header region
- `editors.layoutHeaderCompact` (default `"Header, one tight row"`): Compact header region
- `editors.layoutSidebar` (default `"Sidebar"`): Sidebar region
- `editors.layoutWidth` (default `"{columns} columns"`): Sidebar width line
- `editors.layoutTranscript` (default `"Transcript, at least {rows} rows"`): Transcript region
- `editors.layoutTodos` (default `"Todos, up to {rows} rows"`): Todos region
- `editors.layoutTodoSummary` (default `"Todos, one-line summary"`): Todo summary region
- `editors.layoutApproval` (default `"Approval panel, {min} to {max} rows"`): Approval region
- `editors.layoutComposer` (default `"Composer"`): Composer region
- `editors.layoutLeftHidden` (default `"Left sidebar: hidden below {columns} columns."`): Left sidebar hidden note
- `editors.layoutRightHidden` (default `"Right sidebar: hidden below {columns} columns."`): Right sidebar hidden note
- `editors.layoutCondensed` (default `"Todos and intent line: hidden below {rows} rows."`): Condensed note
- `editors.presets` (default `"Presets"`): Presets heading
- `editors.moreSettings` (default `"Colours, icons, density and narrow layout are in Settings > Appearance > Status line."`): More settings note
- `editors.buttonLeft` (default `"Left"`): Move left button
- `editors.buttonRight` (default `"Right"`): Move right button
- `editors.buttonUp` (default `"Up"`): Move up button
- `editors.buttonDown` (default `"Down"`): Move down button
- `editors.hintStatusline` (default `"Up/Down choose  {moveLeft}/{moveRight} change group  {moveUp}/{moveDown} reorder  {priorityUp}/{priorityDown} priority  Esc back"`): Status line hints
- `editors.hintThemes` (default `"Type to search  Up/Down preview  Enter keep  {editTheme} edit{newTheme}  Left/Right option  Esc back"`): Themes hints
- `editors.capture` (default `"Press the new keys (Esc cancels)"`): Capture prompt
- `editors.conflict` (default `"{keys} already runs {action}"`): Conflict notice
- `editors.swapHint` (default `"press {swap} to swap, anything else to cancel"`): Swap hint
- `editors.unbound` (default `"unbound"`): Unbound word
- `editors.changed` (default `"changed"`): Changed word
- `editors.fromPreset` (default `"preset"`): Preset word
- `editors.densityLabel` (default `"Density"`): Density label
- `editors.asciiLabel` (default `"ASCII mode"`): ASCII label
- `editors.contrastLabel` (default `"High contrast"`): Contrast label
- `editors.on` (default `"on"`): On word
- `editors.off` (default `"off"`): Off word
- `editors.dark` (default `"Dark"`): Dark heading
- `editors.light` (default `"Light"`): Light heading
- `editors.searchThemes` (default `"Search themes"`): Theme search placeholder
- `editors.noThemes` (default `"No theme matches"`): No themes line
- `editors.edited` (default `"edited"`): Edited word
- `editors.yours` (default `"yours"`): Yours word
- `editors.buttonEditTheme` (default `"Edit theme"`): Edit theme button
- `editors.buttonNewTheme` (default `"New theme"`): New theme button
- `editors.options` (default `"Options"`): Options heading
- `editors.hintList` (default `"Up/Down choose  Enter or Space turn on or off  {moveUp}/{moveDown} reorder  Esc back"`): List hints
- `editors.hintLimits` (default `"Up/Down choose  Right more  Left fewer, below the lowest removes the cap  Esc back"`): Limits hints
- `editors.buttonToggle` (default `"Turn on/off"`): Toggle button
- `editors.buttonMore` (default `"More"`): More button
- `editors.buttonFewer` (default `"Fewer"`): Fewer button
- `editors.noCap` (default `"no cap"`): No cap word
- `editors.wordOn` (default `"on"`): On word
- `editors.wordOff` (default `"off"`): Off word
- `editors.staged` (default `"selected"`): Selected word
- `editors.noTerminal` (default `"needs a newer SyTUI"`): Terminal unavailable note

### Panel and dialog text: Environment

- `environment.sshLabel` (default `"ssh {host}"`): SSH label

### Panel and dialog text: Privacy

- `privacy.privateLabel` (default `"private"`): Private label
- `privacy.keptLabel` (default `"not private"`): Not-private label
- `privacy.leftOver` (default `"Private sessions left over in this folder: {count}. They stay until you delete them in /sessions, where they are marked; keep one that a window still waiting to reconnect is in. Those of other profiles show with {scope}."`): Left-over notice
- `privacy.localLabel` (default `"local only"`): Local label
- `privacy.offlineLabel` (default `"offline"`): Offline label

### Interface text: Presets

- `model.presetsTitle` (default `"Presets"`): List title

### Interface text: Runtime

- `runtime.continueText` (default `"Continue."`): Continue message

### Interface text: Paste

- `composer.pasteLabel` (default `"Pasted {lines} lines"`): Chip label

### Interface text: Panes

- `panes.closeLabel` (default `"×"`): Close label
- `panes.fullscreenLabel` (default `"full screen"`): Full screen label
- `panes.restoreLabel` (default `"restore"`): Restore label
- `panes.restartLabel` (default `"restart"`): Restart label
- `panes.openInEditorLabel` (default `"open in nvim"`): Tool card button

### Interface text: Lazygit pane

- `panes.lazygitTitle` (default `"lazygit"`): Tab title
- `panes.lazygitInstallHint` (default ``"Install it with `brew install lazygit` (or see github.com/jesseduffield/lazygit)."``): Install hint

### Interface text: Neovim pane

- `panes.nvimTitle` (default `"nvim"`): Tab title
- `panes.nvimInstallHint` (default ``"Install it with `brew install neovim` (or see neovim.io)."``): Install hint

### Interface text: Profiles page

- `profiles.keepLabel` (default `"keep mine"`): Keep button
- `profiles.takeLabel` (default `"take parent's"`): Take parent's button
- `profiles.newLabel` (default `"New profile"`): New button
- `profiles.namePlaceholder` (default `"name of the new profile"`): Name hint
- `profiles.inheritsLabel` (default `"inherits from {parent}"`): Parent text
- `profiles.switchLabel` (default `"Switch to it"`): Switch button
- `profiles.closeLabel` (default `"Close"`): Close button

### Interface text: Command palette

- `palette.sessionsTitle` (default `"Sessions"`): Sessions heading
- `palette.settingsTitle` (default `"Settings"`): Settings heading

### Interface text: Transcript

- `transcript.assistantLabel` (default `"SyPi"`): Assistant label
- `transcript.copyDetailsLabel` (default `"Copy details"`): Copy details button
- `transcript.failedTitle` (default `"Request failed"`): Failed turn title
- `transcript.blockedTitle` (default `"This session can't continue"`): Blocked session title
- `transcript.refusedTitle` (default `"Request stopped"`): Request stopped title
- `transcript.newSessionLabel` (default `"Start new session"`): Start new session button
- `transcript.limitTitle` (default `"Paused at the request limit"`): Request limit title
- `transcript.continueLabel` (default `"Continue"`): Continue button
- `transcript.packageRequestLabel` (default `"Asked"`): Package request label
- `transcript.jumpLabel` (default `"Jump to live"`): Jump to live label
- `transcript.foldLabel` (default `"{count} earlier messages are folded above the compaction. Show them"`): Folded history label
- `transcript.retryLabel` (default `"Retry"`): Retry button
- `transcript.thinkingLabel` (default `"Thinking"`): Thinking label
- `transcript.userLabel` (default `"You"`): User label

### Interface text: Empty state

- `emptyState.title` (default `"Welcome to SyPi"`): Title
- `emptyState.model` (default `"Model: {model}"`): Model chip
- `emptyState.chooseModel` (default `"Choose a model"`): Choose-model button
- `emptyState.more` (default `"More"`): More chip
- `emptyState.less` (default `"Less"`): Less chip
- `emptyState.hints` (default `"{cheatsheet.open} shortcuts  / commands  @ files  {palette.open} palette  {settings.open} settings  {sidebar.left.toggle} sidebar"`): Key hints
- `emptyState.hintSeparator` (default `"   "`): Key hint separator

### Interface text: Hint

- `ui.cliHintText` (default `"Shift+Tab effort"`): Minimal hint text
- `ui.cliBusyHintText` (default `"{stop} to interrupt"`): Minimal hint while running
- `labels.composerPlaceholder` (default `"Message SyPi"`): Placeholder

### Interface text: Header

- `header.settingsLabel` (default `"Settings"`): Settings button label

### Interface text: Small screens

- `responsive.menuLabel` (default `"Menu"`): Menu button label
- `responsive.overflowLabel` (default `"More"`): Header overflow label
- `responsive.panelsLabel` (default `"Panels"`): Panels label
- `responsive.closeLabel` (default `"Close"`): Drawer close label
- `responsive.loadMoreLabel` (default `"Load more ({count})"`): Load more label

### Interface text: Controls

- `ui.hintSeparator` (default `"  ·  "`): Hint separator
- `ui.attachLabel` (default `"Attach"`): Attach button label
- `ui.modelLabel` (default `"Model"`): Model button label

### Interface text: Settings page

- `settingsUi.title` (default `"Settings"`): Title
- `settingsUi.placeholder` (default `"Search settings"`): Search hint
- `settingsUi.zenPlaceholder` (default `"Search all settings"`): Zen search hint
- `settingsUi.save` (default `"Save"`): Save button
- `settingsUi.revert` (default `"Revert"`): Revert button
- `settingsUi.reset` (default `"Reset"`): Reset button
- `settingsUi.close` (default `"Close"`): Close button
- `settingsUi.defaultLabel` (default `"default"`): Default word
- `settingsUi.setIn` (default `"set in"`): Provenance word
- `settingsUi.restart` (default `"restart needed"`): Restart notice
- `settingsUi.unsaved` (default `"unsaved"`): Unsaved marker
- `settingsUi.saved` (default `"Saved"`): Saved notice
- `settingsUi.discard` (default `"Unsaved changes: press the close key again to discard them"`): Discard notice
- `settingsUi.noMatches` (default `"No setting matches"`): No matches notice
- `settingsUi.capture` (default `"Press the new key (Esc cancels)"`): Key capture hint
- `settingsUi.blocked` (default `"Fix or cancel the open edit before saving"`): Blocked-save notice

### Profile and onboarding text: Profile editor

- `profileEditor.tabRuntime` (default `"Profiles"`): Runtime tab
- `profileEditor.tabClient` (default `"Client settings"`): Client tab
- `profileEditor.activeMark` (default `"in use"`): Active marker
- `profileEditor.dirtyMark` (default `"unsaved"`): Unsaved marker
- `profileEditor.newLabel` (default `"New profile"`): New button
- `profileEditor.copyLabel` (default `"Copy"`): Copy button
- `profileEditor.saveLabel` (default `"Save"`): Save button
- `profileEditor.discardLabel` (default `"Discard edits"`): Discard button
- `profileEditor.deleteLabel` (default `"Delete"`): Delete button
- `profileEditor.confirmDelete` (default `"Delete {name}{note}? Press delete again to confirm, any other key to keep it."`): Delete confirmation
- `profileEditor.useLabel` (default `"Use"`): Use button
- `profileEditor.exportLabel` (default `"Portable export preview"`): Export button
- `profileEditor.importLabel` (default `"Import file"`): Import button
- `profileEditor.scanLabel` (default `"Find other tools"`): Scan button
- `profileEditor.noSources` (default `"No other tool's MCP servers, instructions or skills were found here."`): Nothing found text
- `profileEditor.noneChosen` (default `"Check at least one item to import."`): Nothing chosen text
- `profileEditor.sourcesImported` (default `"Created {name}; nothing is turned on, MCP servers are disabled and the running profile is unchanged"`): Scan imported notice
- `profileEditor.closeLabel` (default `"Close"`): Close button
- `profileEditor.rowName` (default `"Name"`): Name row
- `profileEditor.rowInstructions` (default `"Instructions"`): Instructions row
- `profileEditor.rowSkills` (default `"Skills"`): Skills row
- `profileEditor.rowProvider` (default `"Model"`): Provider row
- `profileEditor.rowAuth` (default `"Accounts"`): Accounts row
- `profileEditor.rowPlugins` (default `"Plugin settings"`): Plugins row
- `profileEditor.rowPackage` (default `"Package {id}"`): Package row
- `profileEditor.rowCompaction` (default `"Compaction"`): Compaction row
- `profileEditor.rowWarning` (default `"Warn at (%)"`): Warning row
- `profileEditor.rowBoundary` (default `"Compact at"`): Boundary row
- `profileEditor.rowMethod` (default `"Compaction method (snapcompact is experimental)"`): Method row
- `profileEditor.rowSummary` (default `"Summary prompt"`): Summary row
- `profileEditor.rowTurnBudget` (default `"Requests per turn (0 = no limit)"`): Turn budget row
- `profileEditor.rowChildBudget` (default `"Requests per subagent (0 = no limit)"`): Subagent budget row
- `profileEditor.rowContinuations` (default `"Plugin continuations per turn (0 = never)"`): Continuations row
- `profileEditor.rowImageInput` (default `"Images (inline, provider-files, withhold)"`): Image input row
- `profileEditor.rowThreshold` (default `"Warn at tokens (0 = use %)"`): Threshold row
- `profileEditor.rowKeepRecent` (default `"Keep recent tokens (0 = newest message only)"`): Keep recent row
- `profileEditor.rowReserve` (default `"Reserved tokens"`): Reserve row
- `profileEditor.rowFallback` (default `"If the summary fails"`): Fallback row
- `profileEditor.rowModelThresholds` (default `"Warn at (%) per model"`): Model thresholds row
- `profileEditor.rowSummaryMax` (default `"Largest summary (bytes)"`): Summary size row
- `profileEditor.rowMaxRequest` (default `"Largest request (bytes, 0 = no limit)"`): Request size row
- `profileEditor.rowExtraRules` (default `"Extra rule files"`): Extra rule files row
- `profileEditor.rowRuleMax` (default `"Largest rule file (bytes)"`): Rule file size row
- `profileEditor.rowIncludeModel` (default `"Tell the model its name"`): Model line row
- `profileEditor.rowWorkspaceTree` (default `"Workspace layout in instructions"`): Workspace tree row
- `profileEditor.rowRuleFile` (default `"Read {name}"`): Rule file row
- `profileEditor.on` (default `"on"`): On marker
- `profileEditor.off` (default `"off"`): Off marker
- `profileEditor.rowGrants` (default `"Permissions"`): Permissions row
- `profileEditor.rowGrantsValue` (default `"review effective permissions"`): Permissions value
- `profileEditor.rowTransfer` (default `"Portable copy"`): Transfer row
- `profileEditor.rowTransferValue` (default `"export preview, import file"`): Transfer value
- `profileEditor.noBindings` (default `"No model is available to choose."`): No models text
- `profileEditor.unknownProfile` (default `"No profile named {name}."`): Unknown profile text
- `profileEditor.ambiguousProfile` (default `"{name} names more than one profile; use its id."`): Ambiguous profile text
- `profileEditor.noneSelected` (default `"none"`): Nothing text
- `profileEditor.linkOwn` (default `"own"`): Own marker
- `profileEditor.linkFollow` (default `"follows {from}"`): Follow marker
- `profileEditor.linkSnapshot` (default `"kept copy"`): Copy marker
- `profileEditor.followPlaceholder` (default `"id of the profile to follow"`): Follow hint
- `profileEditor.namePlaceholder` (default `"new name"`): Name hint
- `profileEditor.newPlaceholder` (default `"name of the new profile"`): New hint
- `profileEditor.startHeading` (default `"Start from"`): Starter heading
- `profileEditor.startBlank` (default `"Blank  ·  Ask first  ·  Nothing is allowed until you approve it. For people who know what they want."`): Blank starter
- `profileEditor.startReview` (default `"Review  ·  Read-only  ·  Reads the workspace and never changes it. A safe first look at a project."`): Review starter
- `profileEditor.startPlanning` (default `"Planning  ·  No file access  ·  Writes plans and notes only; nothing in the workspace is read or changed."`): Planning starter
- `profileEditor.startGeneral` (default `"General  ·  Reads, edits src/ after you approve  ·  Everyday coding. No commands, network or plugins. For experienced users."`): General starter
- `profileEditor.startHint` (default `"↑↓ choose a starter  Enter create  Esc cancel"`): Starter hint
- `profileEditor.starterGrantHeading` (default `"{starter} would be allowed to"`): Starter permission heading
- `profileEditor.starterGrantNone` (default `"Nothing in the workspace. No permission is granted."`): Starter permission none
- `profileEditor.starterGrantLabel` (default `"Allow these"`): Allow button
- `profileEditor.starterSkipLabel` (default `"Not now"`): Skip button
- `profileEditor.starterKept` (default `"{name} was created with nothing granted."`): Starter skipped
- `profileEditor.starterGranted` (default `"Granted to {name}."`): Starter granted
- `profileEditor.copyPlaceholder` (default `"name of the copy"`): Copy hint
- `profileEditor.instructionsPlaceholder` (default `"instructions for this profile"`): Instructions hint
- `profileEditor.skillsPlaceholder` (default `"skill names, separated by commas"`): Skills hint
- `profileEditor.valuePlaceholder` (default `"new value"`): Value hint
- `profileEditor.packagePlaceholder` (default `"settings as JSON"`): Package hint
- `profileEditor.importPlaceholder` (default `"path of an instruction file, MCP settings file or skills folder"`): Import hint
- `profileEditor.hints` (default `"↑↓ move  Tab rows  Enter use or edit  f follow  z freeze  d detach  s save  x discard  n new  c copy  Del delete  e export  i import  o find tools  v client settings  Esc close"`): Key hints
- `profileEditor.saved` (default `"Saved {name}"`): Saved notice
- `profileEditor.discarded` (default `"Dropped the unsaved edits of {name}"`): Discarded notice
- `profileEditor.created` (default `"Created {name}; edits stay a draft until you save"`): Created notice
- `profileEditor.copied` (default `"Copied into {name}"`): Copied notice
- `profileEditor.activated` (default `"Now using {name}"`): Use notice
- `profileEditor.deleted` (default `"Deleted {name}"`): Deleted notice
- `profileEditor.conflict` (default `"Not saved: {reason}"`): Conflict text
- `profileEditor.refused` (default `"{reason}"`): Refusal text
- `profileEditor.exportTitle` (default `"Portable export preview"`): Export title
- `profileEditor.omittedLayout` (default `"Private sidebar layout omitted from portable profile v1"`): Omitted layout text
- `profileEditor.noOmission` (default `"No private sidebar layout to omit"`): No omission text
- `profileEditor.reviewLabel` (default `"Review export document"`): Review button
- `profileEditor.closePreview` (default `"Close export preview"`): Close preview button
- `profileEditor.warnMissingFollow` (default `"A followed profile is unavailable. The portable copy uses the resolved fallback settings."`): Missing source warning
- `profileEditor.warnAuth` (default `"Provider and account bindings are not copied. Choose them separately after import."`): Accounts warning
- `profileEditor.warnUnsafe` (default `"Instructions were omitted because they contain a known secret or private path. The exported instruction text is empty."`): Unsafe instructions warning
- `profileEditor.warnSkills` (default `"Skills need rebinding after import; selected names do not install or enable Skills."`): Skills warning
- `profileEditor.warnPlugins` (default `"Plugin and MCP dependencies are not included in the portable profile. Review and configure them separately."`): Dependencies warning
- `profileEditor.warnPermissions` (default `"Permissions and approval authority are not copied. Review and set permissions separately."`): Permissions warning
- `profileEditor.importTitle` (default `"External configuration preview"`): Import title
- `profileEditor.nothingCommitted` (default `"Nothing committed"`): Preview note
- `profileEditor.mappedHeading` (default `"Taken"`): Taken heading
- `profileEditor.unsupportedHeading` (default `"Not imported"`): Left heading
- `profileEditor.secretsHeading` (default `"Credentials (never imported)"`): Secrets heading
- `profileEditor.serversHeading` (default `"MCP servers (added disabled)"`): Servers heading
- `profileEditor.confirmImport` (default `"Confirm import"`): Confirm import button
- `profileEditor.cancelImport` (default `"Cancel import"`): Cancel import button
- `profileEditor.importCancelled` (default `"Import cancelled"`): Cancelled notice
- `profileEditor.imported` (default `"Imported into the profile “{name}”. Its MCP servers stay disabled until you enable them."`): Imported notice
- `profileEditor.rowMethodOrder` (default `"Compaction methods, in order"`): Method order row
- `profileEditor.rowAsyncCompaction` (default `"Prepare summary in background"`): Async compaction row
- `profileEditor.rowColdResumeMinutes` (default `"Compact on cold resume after (minutes, 0 = never)"`): Cold resume minutes row
- `profileEditor.rowColdResumeTokens` (default `"Cold resume compacts at tokens"`): Cold resume tokens row
- `profileEditor.rowShakeTarget` (default `"Shake target (tokens)"`): Shake target row
- `profileEditor.rowSoftChildBudget` (default `"Wrap-up after requests per subagent (0 = never)"`): Subagent wrap-up row
- `profileEditor.scanPlaceholder` (default `"folder to search, or Enter for the home and this project"`): Find other tools hint
- `profileEditor.rowEnvironmentLine` (default `"Tell the model the date and folder"`): Environment line row
- `profileEditor.rowSkillList` (default `"Tell the model which skills exist"`): Skill list row
- `profileEditor.rowAutoPrune` (default `"Drop old tool results (off, on)"`): Auto-prune row
- `profileEditor.rowAutoPruneKeep` (default `"Tool results kept whole (auto-prune)"`): Auto-prune keep row
- `profileEditor.rowSupersedeReads` (default `"Replace stale file reads (off, on)"`): Supersede reads row
- `profileEditor.rowDropUseless` (default `"Drop results that found nothing (off, on)"`): Drop empty results row
- `profileEditor.rowTimeNote` (default `"Note the time since the last message (off, on)"`): Time note row
- `profileEditor.rowTimeNoteMinutes` (default `"Pause that earns a time note (minutes)"`): Time note minutes row
- `profileEditor.rowRuleWalkUp` (default `"Rule files of parent folders (off, on)"`): Parent rule files row
- `profileEditor.rowRuleUserFile` (default `"Personal rule file (in SyPi's home folder)"`): Personal rule file row

### Profile and onboarding text: Import sheet

- `importSheet.title` (default `"Found in other tools"`): Sheet title
- `importSheet.safety` (default `"Nothing is turned on: MCP servers import disabled, text becomes an independent copy and the running profile stays."`): Safety note
- `importSheet.checkedMark` (default `"☑"`): Checked mark
- `importSheet.uncheckedMark` (default `"☐"`): Unchecked mark
- `importSheet.blockedMark` (default `"⊘"`): Blocked mark
- `importSheet.somePickedMark` (default `"◪"`): Partly checked mark
- `importSheet.openMark` (default `"▾"`): Open folder mark
- `importSheet.closedMark` (default `"▸"`): Closed folder mark
- `importSheet.everything` (default `"Everything from .codex and .claude"`): Everything row
- `importSheet.project` (default `"This project"`): Project folder
- `importSheet.loadMore` (default `"Load more ({count})"`): Load more button
- `importSheet.addedMark` (default `"+"`): Added line mark
- `importSheet.kindMcp` (default `"MCP server"`): MCP kind
- `importSheet.kindInstructions` (default `"instructions"`): Instructions kind
- `importSheet.kindSkill` (default `"skill"`): Skill kind
- `importSheet.previewHeading` (default `"Would add"`): Preview heading
- `importSheet.blockedHeading` (default `"Cannot import"`): Blocked heading
- `importSheet.chosenCount` (default `"{count} chosen"`): Chosen count
- `importSheet.moreLines` (default `"… {count} more lines"`): More lines text
- `importSheet.importLabel` (default `"Preview import"`): Import button
- `importSheet.instructionsHeading` (default `"Instructions"`): Instructions heading
- `importSheet.serverPasses` (default `"passes {names}"`): Server values text
- `importSheet.skillsHeading` (default `"Skills"`): Skills heading
- `importSheet.skillsNote` (default `"The full texts of these skills are not shown here. They come from {folders}; the model sees names and descriptions at once and a full text when $name is typed."`): Skills note
- `importSheet.cancelLabel` (default `"Cancel"`): Cancel button

### Profile and onboarding text: Onboarding profile steps

- `onboarding.starterTitle` (default `"Choose a starter"`): Starter title
- `onboarding.starterBody` (default `"A starter profile asks for a small set of permissions. Nothing is allowed until you confirm it on the next steps."`): Starter text
- `onboarding.starterNoneLabel` (default `"Keep my current profile"`): Keep profile label
- `onboarding.starterNoneSummary` (default `"Nothing new is created; permissions are asked for as they come up."`): Keep profile text
- `onboarding.starterNoneRisk` (default `"No change"`): Keep profile risk
- `onboarding.starterNoneDetail` (default `"Best if you already set SyPi up the way you like."`): Keep profile detail
- `onboarding.starterImportLabel` (default `"Import a profile"`): Import profile label
- `onboarding.starterImportSummary` (default `"Bring instructions, MCP servers and skills from Codex, Claude Code and more."`): Import profile text
- `onboarding.starterImportRisk` (default `"Nothing allowed"`): Import profile risk
- `onboarding.starterImportDetail` (default `"You see exactly what it would create first; MCP servers arrive switched off."`): Import profile detail
- `onboarding.starterGeneralLabel` (default `"General"`): General starter label
- `onboarding.starterGeneralSummary` (default `"Everyday work: read and edit files in the workspace, run common commands."`): General starter text
- `onboarding.starterGeneralRisk` (default `"Edits files"`): General starter risk
- `onboarding.starterGeneralDetail` (default `"Best for everyday coding. Anything outside the workspace still asks you first."`): General starter detail
- `onboarding.starterReviewLabel` (default `"Review"`): Review starter label
- `onboarding.starterReviewSummary` (default `"Reading only: look through the workspace without changing it."`): Review starter text
- `onboarding.starterReviewRisk` (default `"Read only"`): Review starter risk
- `onboarding.starterReviewDetail` (default `"The safest way to try SyPi: it can never edit a file or run a command."`): Review starter detail
- `onboarding.starterPlanningLabel` (default `"Planning"`): Planning starter label
- `onboarding.starterPlanningSummary` (default `"Read the workspace and write plans and notes."`): Planning starter text
- `onboarding.starterPlanningRisk` (default `"Notes only"`): Planning starter risk
- `onboarding.starterPlanningDetail` (default `"Good for thinking a change through first; your code stays untouched."`): Planning starter detail
- `onboarding.starterName` (default `"{starter}"`): Starter profile name
- `onboarding.starterCreated` (default `"Created {name}"`): Starter created text
- `onboarding.grantsTitle` (default `"Permissions"`; not in project files): Permissions title
- `onboarding.grantsBody` (default `"Choose what the agent may do without asking. You can change it any time."`; not in project files): Permissions text
- `onboarding.grantsHints` (default `"↑↓ move  Space choose  Esc skip all"`; not in project files): Permissions hints
- `onboarding.grantsCustomize` (default `"Customize"`; not in project files): Customize choice
- `onboarding.grantsSandbox` (default `"Run commands in a sandbox (can't write outside your project)"`; not in project files): Sandbox choice
- `onboarding.grantsTrust` (default `"Ask before opening a folder for the first time"`; not in project files): Folder question choice
- `onboarding.grantsCustomizeText` (default `"Switch single tools on or off; a tool that is off never runs."`; not in project files): Customize text
- `onboarding.grantsFree` (default `"Runs without asking: {list}"`; not in project files): Runs without asking line
- `onboarding.grantsAsks` (default `"Asks first: {list}"`; not in project files): Asks first line
- `onboarding.grantsNever` (default `"Never runs: {list}"`; not in project files): Never runs line
- `onboarding.grantsNothing` (default `"nothing"`; not in project files): Nothing word
- `onboarding.grantsInFolder` (default `"{tools} in {path}"`; not in project files): Tools in a folder
- `onboarding.grantsElsewhere` (default `"{tools} elsewhere"`; not in project files): Tools elsewhere
- `onboarding.grantsRequested` (default `"Requested"`; not in project files): Requested heading
- `onboarding.grantsRisk` (default `"Risk: {risk}"`; not in project files): Risk line
- `onboarding.grantsEffective` (default `"Allowed now"`; not in project files): Effective heading
- `onboarding.grantsNoStarter` (default `"Nothing runs without asking yet. The sandbox switch keeps commands from writing outside your project."`; not in project files): No preset offered text
- `onboarding.grantsShowDetails` (default `"Show details"`; not in project files): Show details button
- `onboarding.grantsHideDetails` (default `"Hide details"`; not in project files): Hide details button
- `onboarding.grantsConfirm` (default `"Allow these"`; not in project files): Allow button
- `onboarding.grantsConfirmed` (default `"{starter} allowed. Change or take it back in Profiles."`; not in project files): Allowed text
- `onboarding.importTitle` (default `"Bring your settings"`): Import title
- `onboarding.importBody` (default `"Optional. Pick what other tools left on this computer. You see what it would create before anything is written, and MCP servers arrive switched off. Past conversations come in later, from the session library: its Import button takes a session file."`): Import text
- `onboarding.importEverything` (default `"Import everything from .codex and .claude"`): Import everything row
- `onboarding.importScanning` (default `"Looking for settings on this computer…"`): Looking for settings text
- `onboarding.importNoneFound` (default `"Nothing from other tools on this computer; go on to the next step."`): Nothing found text
- `onboarding.importLoadMore` (default `"Load more ({count})"`): Load more button
- `onboarding.importPickedChip` (default `"{count} picked"`): Picked chip
- `onboarding.importPicked` (default `"✓"`): Picked mark
- `onboarding.importUnpicked` (default `"○"`): Not picked mark
- `onboarding.importSomePicked` (default `"◪"`): Partly picked mark
- `onboarding.importBlocked` (default `"⊘"`): Blocked mark
- `onboarding.importOpen` (default `"▾"`): Open folder mark
- `onboarding.importClosed` (default `"▸"`): Closed folder mark
- `onboarding.importHints` (default `"↑↓←→ browse  Space pick  Esc skip all"`): Import key hints
- `onboarding.importProject` (default `"This project"`): Project folder
- `onboarding.importKindSkill` (default `"skill"`): Skill kind
- `onboarding.importKindMcp` (default `"MCP server"`): MCP kind
- `onboarding.importKindInstructions` (default `"instructions"`): Instructions kind
- `onboarding.importPickFirst` (default `"Pick at least one item to bring over: Space picks the highlighted row."`): Pick first text
- `onboarding.importPreview` (default `"Preview import"`): Preview button
- `onboarding.importConfirm` (default `"Confirm import"`): Import confirm button
- `onboarding.importCancel` (default `"Cancel import"`): Import cancel button
- `onboarding.importNothing` (default `"Nothing committed"`): Preview note
- `onboarding.importTaken` (default `"Taken"`): Taken heading
- `onboarding.importLeft` (default `"Not imported"`): Left out heading
- `onboarding.importSecrets` (default `"Credentials (never imported)"`): Credentials heading
- `onboarding.importServers` (default `"MCP servers (added disabled)"`): Servers heading
- `onboarding.importDone` (default `"Imported into the profile “{name}”, which is now active. Its MCP servers stay disabled until you enable them."`): Imported text
- `onboarding.importCancelled` (default `"Import cancelled"`): Import cancelled text
- `onboarding.importSkillsAdded` (default `"Skills added: {skills}. Type $ and a skill's name to use one."`): Imported skills
- `onboarding.importSkillsKept` (default `"Not replaced, you already have them: {skills}."`): Skills already there
- `onboarding.importName` (default `"Imported"`): Imported profile name

### Profile and onboarding text: Onboarding look

- `onboarding.dotDone` (default `"●"`): Finished step marker
- `onboarding.dotCurrent` (default `"◉"`): Current step marker
- `onboarding.dotTodo` (default `"○"`): Coming step marker
- `onboarding.optionOn` (default `"●"`): Chosen option marker
- `onboarding.optionOff` (default `"○"`): Other option marker

### Profile and onboarding text: Onboarding text

- `onboarding.welcomeTitle` (default `"Welcome to SyPi"`): Welcome title
- `onboarding.welcomeBody` (default `"A fully customizable agent"`): Welcome text
- `onboarding.welcomeTime` (default `"Setup takes about 5 minutes"`): Welcome note
- `onboarding.providerTitle` (default `"Sign in to providers"`): Provider title
- `onboarding.providerBody` (default `"Connect as many as you like. The agent needs at least one to answer."`): Provider text
- `onboarding.providerNone` (default `"Nothing connected yet. You can skip this and sign in later."`): Nothing connected
- `onboarding.providerAction` (default `"provider.login"`): Provider sign-in action
- `onboarding.providerButton` (default `"Sign in"`): Provider button
- `onboarding.modelChosenTitle` (default `"Using {model}"`): Chosen-model title
- `onboarding.catalogsLabel` (default `"Use public model catalogs"`): Catalogs label
- `onboarding.catalogsBody` (default `"Keeps model lists accurate (models.dev, pi.dev, OpenRouter). No keys are sent."`): Catalogs text
- `onboarding.catalogsPartial` (default `"On: {count} of {total}"`): Catalogs partly on
- `onboarding.themeTitle` (default `"Choose a theme"`): Theme title
- `onboarding.themeBody` (default `"Pick one and the whole app changes with it."`): Theme text
- `onboarding.themeDarkHeading` (default `"Dark"`): Dark themes heading
- `onboarding.themeLightHeading` (default `"Light"`): Light themes heading
- `onboarding.themeHints` (default `"↑↓ choose  ←→ dark or light  Esc skip all"`): Theme key hints
- `onboarding.providerHints` (default `"m catalogs  Esc skip all"`): Provider key hints
- `onboarding.doneTitle` (default `"You are all set"`): Done title
- `onboarding.doneBody` (default `"Send a message to start, or press {commands} for every command. Settings has the rest."`): Done text
- `onboarding.unavailable` (default `"Not available yet; use Settings later."`): Unavailable notice
- `onboarding.back` (default `"Back"`): Back button
- `onboarding.next` (default `"Continue"`): Next button
- `onboarding.skip` (default `"Skip"`): Skip button
- `onboarding.skipAll` (default `"Skip setup"`): Skip all button
- `onboarding.start` (default `"Get started"`): Start button
- `onboarding.finish` (default `"Open SyPi"`): Finish button
- `onboarding.runTitle` (default `"Run onboarding"`): Palette entry
- `onboarding.hints` (default `"↑↓ choose  Esc skip all"`): Key hints

### Profile and onboarding text: Onboarding in Minimal

- `onboarding.cliProvider` (default `"Which provider do you use?"`): Provider question
- `onboarding.cliModel` (default `"Which model should answer by default?"`): Model question
- `onboarding.cliDone` (default `"You are all set. Press Enter to start."`): Done line
- `onboarding.cliHints` (default `"↑↓ to choose · Enter to select · Esc to skip setup"`): Key hints
- `onboarding.cliStartHint` (default `"Enter to start"`): Start hint
- `onboarding.cliStart` (default `"Start"`): Start row
- `onboarding.cliStartNote` (default `"Send a message to begin"`): Start note
- `onboarding.cliContext` (default `"{context} context"`): Model note

### Profile and onboarding text: Roles

- `modelRoles.pickerTitle` (default `"Model for {role}"`): Picker title
- `modelRoles.unbound` (default `"Same as default"`): Unbound role

### Labels: Onboarding

- `onboarding.doneNoProviderTitle` (default `"Connect a provider to start"`): Done title without a provider
- `onboarding.doneNoProviderBody` (default `"Nothing can answer yet. Type /login to sign in; {commands} lists every command."`): Done text without a provider
- `onboarding.tourButton` (default `"Take the tour (t)"`): Tour button

### Labels: Reload

- `reload.done` (default `"Reloaded {what}."`): Reloaded text
- `reload.failed` (default `"Could not reload {what}."`): Failed text
