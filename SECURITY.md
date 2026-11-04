# Security

SyPi is under development. This checkout contains a private compiled terminal
client and a local runtime (profile editing, authenticated local-socket
requests, managed file operations, and separately granted bounded POSIX
commands), plus protocol contracts and developer tooling. See the README for the
executable entry points.

There is no OS sandbox: command execution is absent by default, and when
granted it is not isolated from the rest of your account. No broad security
guarantee, public release installer, supported public SDK, or qualified
platform support is claimed. Local data and credential protections are limited
to what the README describes for each feature.

A private vulnerability reporting route for this project has not been
verified, and none is advertised here. Until one is published, do not put
credentials, personal data, or exploit details in a public issue; ask the
maintainers for a private channel first.
