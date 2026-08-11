# SyPi

SyPi is a standalone terminal coding agent. It reads and edits files in the
directory you start it from, runs shell commands you approve, and sends the
work to a model provider you sign in to.

SyPi is for developers who want to see what the agent may do. The approval
policy is a file you can read and edit. Credentials, sessions, profiles, and
installed extensions live under `~/.sypi`. SyPi writes nothing into your
repository.

## Releasing

`master` is production and releases come from master; `dev` is the nightly
branch where work lands first. A release is one bump and one dispatch:

1. `npm run bump:version -- 0.5.0` — bumps the root manifest, every published
   package, the spec set and the lockfile, and tags `v0.5.0` at HEAD.
2. `git push origin master --follow-tags`, wait for the green `CI` run on
   master, and copy its run URL.
3. Dispatch the `Release` workflow from master with that run URL as
   `ci_receipt`. It rebuilds and re-checks the release commit, drafts the
   GitHub release with the five binaries, publishes every package to npm,
   verifies the registry, and updates the Homebrew formula in this repository — as one unit, none
   of it optional. Publish the draft once the notes and asset list look right.

Every push to `dev` builds a dated beta prerelease
(`v0.5.0-beta.YYYYMMDD.<sha8>`, next minor off the dev manifest). Prereleases
are excluded from the stable installer and the update check, so a nightly can
never be picked up as a release; run one deliberately with
`SYPI_VERSION=<tag> ./install.sh`.

## Get started

The documentation site is the canonical guide for using SyPi:

- [Install SyPi](https://synthryn.com/sypi/start/install/) — release and source
  installation.
- [Connect a model provider](https://synthryn.com/sypi/start/connect-a-model/) —
  sign-in methods, credentials, and model selection.
- [Choose what the agent may do](https://synthryn.com/sypi/configure/choose-what-the-agent-may-do/) —
  approval postures and the safety boundary.
- [Install an extension](https://synthryn.com/sypi/extend/install-an-extension/) —
  optional capabilities, requirements, and removal. Extensions run with your
  user privileges; read their requirements before installing them.

## Documentation

- [Documentation site](https://synthryn.com/sypi/) — installing, profiles,
  permissions, and everyday use.
- [Security](https://synthryn.com/sypi/about/security/) — the trust and
  privilege boundary before you run extensions or MCP servers.
- [Extension catalog](https://synthryn.com/sypi/reference/extension-catalog/) —
  what each extension does and what it costs a session.
- [CONTRIBUTING.md](CONTRIBUTING.md) — build it, test it, and send a change.
- [spec/](spec/README.md) — the contracts an extension author or a script can
  depend on.

## License

SyPi is MIT licensed. See [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for the attribution this
distribution carries.
