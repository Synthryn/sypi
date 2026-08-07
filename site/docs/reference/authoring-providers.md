# Authoring built-in providers

This guide is for contributors adding a provider to `@synthryn/sypi-ai`.
It is not an optional-extension API. Optional packages may register controls
and call `ctx.providerAuth`, but they cannot declare a provider identity,
transport, OAuth flow, or credential store. That boundary keeps credentials
and provider wire behavior owned by the host.

## API-key provider worked example

Start with one provider module and its generated model data. Use one stable,
lowercase provider ID everywhere: model data, catalog key, auth key, and the
factory's `id`. Keep the user-facing display name in the auth declaration.

```ts
import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { envApiKeyAuth } from "../auth/helpers.ts";
import { createProvider, defineProviderDeclarations, type Provider } from "../models.ts";
import { ACME_MODELS } from "./acme.models.ts";

const acmeCatalog = {
  envVars: ["ACME_API_KEY"],
  baseUrl: "https://api.acme.example/v1",
  models: Object.values(ACME_MODELS),
  api: openAICompletionsApi(),
} as const;

const acmeDeclarations = defineProviderDeclarations({
  catalog: { acme: acmeCatalog },
  auth: {
    acme: {
      name: "Acme API key",
      auth: { apiKey: envApiKeyAuth("Acme API key", acmeCatalog.envVars) },
    },
  },
});

export function acmeProvider(): Provider<"openai-completions"> {
  const catalog = acmeDeclarations.catalog.acme;
  const auth = acmeDeclarations.auth.acme;
  return createProvider({
    id: "acme",
    name: auth.name,
    baseUrl: catalog.baseUrl,
    auth: auth.auth,
    models: catalog.models,
    api: catalog.api,
  });
}
```

`defineProviderDeclarations` requires matching catalog and auth keys at
typecheck time. Do not add a shared provider-ID switch: the factory consumes
the paired declaration directly. Add the factory to `builtinProviders()` and
add generated model data before considering the provider available.

`envApiKeyAuth` accepts a stored key first, then the declared environment
variables. The login UI prompts for the key without exposing it to another
provider. Test the factory's provider ID, endpoint, model list, and auth
resolution with injected environment and credential boundaries; never use a
real key or network request in tests.

## OAuth providers

OAuth is a built-in provider capability, not an extension capability. Pair
the API-key declaration with `oauth: lazyOAuth({ name, loginLabel, load })`.
Keep the device, loopback, or manual-code exchange in a provider-owned sibling
module under `src/auth/oauth/`; load it lazily so Node-only flow code does not
enter ordinary provider startup.

The flow returns an `OAuthCredential` containing access token, refresh token,
and expiry. `Models` owns persistence through its injected `CredentialStore`:
it writes and refreshes one credential under the provider ID and holds the
provider lock while a refresh runs. Provider code must implement `login`,
`refresh`, and `toAuth`; it must not choose a state path, read another
provider's credential, or write credential files directly.

Before adding an OAuth flow, record authoritative provider protocol evidence
for its identity strings, redirect or device-flow behavior, scopes, token
rotation, expiry, and request headers. Preserve those wire values exactly and
cover the flow with deterministic injected transport, clock, and interaction
tests.

## Optional package controls

An optional package that adds a provider-specific command uses the public host
operation instead of importing provider internals:

```ts
const result = await ctx.providerAuth({
  op: "authenticate",
  provider: "acme",
});
```

The result reports only configuration status and method. It never returns a
token, API key, credential path, endpoint, or transport. Use `catalog` first
to discover host-declared providers; do not invent an ID that is absent from
that catalog. See [Write an extension](../build/write-an-extension.md) for package
manifest, compatibility, state, and test requirements.

## Next

- [Write an extension](../build/write-an-extension.md) — the package contract every optional extension follows
- [Contribute to SyPi](../build/contribute.md) — the gate a change has to pass before it lands
- [Connect a model provider](../start/connect-a-model.md) — what a user does with the provider you add
