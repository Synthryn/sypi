# jardopi-inclean

Cleans your input before it reaches the model, on Pi's `input` event. Two deterministic passes over the outgoing user message: **ANSI-strip** (always on) removes terminal escape sequences — the `\x1b[…m` colour/OSC noise a terminal paste drags in — and **filler-compress** (opt-in, off by default) drops filler words (`just`, `really`, `basically`, `actually`, `simply`, `literally`, `honestly`, `essentially`, `please`, `kindly`) from prose while leaving **code verbatim**: fenced blocks (` ``` `) and inline spans (`` ` ``) are masked out before tidying and restored after, so a pasted log or snippet — and any filler-looking token inside it — is never mangled.

There is **no command**. Filler-compress is a profile setting — `inclean.filler: true` in the active profile turns it on (off/absent by default), alongside every other jardopi tunable (`bashTimeout`, `rtk`, `compaction`, …). ANSI-strip has no switch: it only ever removes escape bytes, never words.

## Cache-safety

The transform is **deterministic** — pure string rules (`clean.ts`), no clock, randomness, or model call — so the same input always yields the same output. It rewrites only the _newest_ user message, which sits **after** the cached system-prompt + history prefix, so it never invalidates prompt caching (a resend produces the identical prefix). Non-deterministic cleaning would break this, so the compressor is string-rules-only by design. Only `source:"interactive"` input is touched; programmatic injects (another extension's `sendUserMessage`) pass through untouched.

## Shape

- `clean.ts` — pure transforms: `stripAnsi`, `compressFiller`, `cleanInput`, `FILLER_WORDS`.
- `index.ts` — the `input`-event handler: interactive gate, reads `inclean.filler` from the active profile, change check.

L1: imports only `jardopi-core` (the profile reader). L7: no runtime deps (pure string ops). L3: no repo/session state — filler-compress is a profile field read at input time.
