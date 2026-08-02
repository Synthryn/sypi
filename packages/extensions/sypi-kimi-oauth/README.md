# sypi-kimi-oauth

Adds the optional Kimi Code subscription provider. The extension uses the
public SyPi OAuth capability for host-owned RFC 8628 device authorization,
polling, refresh, cancellation, and timeout handling. It receives only the
projected tokens required by the provider.

The provider uses Kimi's OpenAI-compatible coding endpoint so tool results keep
their native tool role. It preserves the official Kimi Code identity headers,
read-only reuse of an existing Kimi Code CLI session, the three subscription
models, and `KIMI_API_KEY` as the non-subscription fallback.

The optional `providers.kimi.home` setting selects the official CLI home and
defaults to `~/.kimi-code`; `KIMI_CODE_HOME` remains an environment override.
No account or token is required for core SyPi behavior. Installing and using
this package requires npm and a Kimi account with subscription access.
