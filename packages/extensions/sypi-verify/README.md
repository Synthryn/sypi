# sypi-verify

Optional verification receipts for SyPi. It records mutations and verification commands in session state, migrates prior verification baselines, checks cited changed files, and emits a receipt on a successful completion claim.

The optional uses the published extension SDK to discover a repository gate and
normalize typecheck findings after an edit. Trusted `verify.gate.command` and
`verify.gate.args` take precedence when a maintainer requires a bounded explicit
gate; otherwise Verify runs the discovered gate through host process authority.
Credentials, process authority, session storage, and project trust remain
host-owned.
