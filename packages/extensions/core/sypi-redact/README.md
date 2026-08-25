# @synthryn/sypi-redact

Optional model-visible secret redaction. It masks known token forms, secret-shaped assignments, high-entropy tokens, and later occurrences of values already redacted in this session. It preserves non-text result blocks and never stores secret values. Optional allowlist settings are host-resolved under `redact`: `{ "values": ["..."], "patterns": ["..."] }`. It needs no account, API key, token, keyring, network access, external binary, or files. Installation requires `npm`, disclosed by catalog before consent.
