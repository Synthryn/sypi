# @synthryn/sypi-loopguard

Optional in-memory guard for repeated non-read tool calls and a configured session API-spend cap. It reads only host-resolved `loopguard` settings, does not create files, and needs no account, API key, token, keyring, network access, or external binary. Installation requires `npm`, disclosed by catalog before consent.

## Layering with the built-in guard

The product core also enforces this exact guard natively (same `loopguard`
profile block, same signature window, same spend cap) as a mandatory authority
decider. When this package is installed, its `tool_call` handler runs before
the decider (extension hooks precede tool authorization), so it is the first
blocker — but both enforce the identical policy from the same settings, so the
outcome is the same either way. The package exists for hosts that do not
register the built-in decider.
