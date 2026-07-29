# sypi-outclean

Compresses the model's own prose output to save input tokens on every
following turn — the mirror of `sypi-inclean`, which cleans what you type. On
`message_end`, when the active profile sets `outclean.prose: true`, the
finalized assistant message's text parts are rewritten terser (articles
(`the`/`an`) and hedge fillers (`just`, `really`, `basically`, …) dropped,
whitespace tidied) before the message is persisted, so the shorter version is
what rides in context on subsequent turns. The transform is removal-only and
deterministic: no word is ever abbreviated or rewritten, code spans (fenced
blocks and inline backticks) are masked out, and only `type:"text"` parts are
touched, so `toolCall` arguments, thinking blocks, signed text, and any
identifier, line-number, path, or error string pass through byte for byte — the
exact failure mode that dooms any lossy prose compressor. Off by default;
there is no command; flip `outclean.prose` in the active profile.
