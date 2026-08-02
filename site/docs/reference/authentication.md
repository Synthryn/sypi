# Authentication

SyPi uses the credentials you choose for the model provider you select. Core
does not require an account, API key, external binary, or operating-system
keychain before it can start.

## Choose a provider path

When a provider offers an approved subscription login, SyPi can present that
option. Provider API keys and enterprise credentials remain separate, supported
choices; a failed subscription login never silently replaces an existing
credential or changes to another provider.

The provider picker describes the available method and its risk before it asks
for credentials. Credentials stay behind the provider-auth boundary: extensions
can request an authentication action or read its configured status, but never
receive a token, secret, or credential-store path.

## When a login fails

SyPi keeps the existing credential unchanged and names only the fallback
methods the provider declares, such as an API key or enterprise setup. It does
not guess whether a provider error means a revoked token, disabled account, or
rotated client identity.

Use `/doctor` to check provider configuration and follow the shown remedy. If a
provider supports neither a working subscription login nor a configured
alternative, choose a different model provider or contact that provider.

See [Profiles](../concepts/profiles.md) for provider settings and
[Security](security.md) for credential and extension boundaries.
