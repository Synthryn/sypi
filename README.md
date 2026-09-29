<p align="center">
  <img src="assets/sypi-mark.svg" alt="SyPi mark" width="120">
</p>

<h1 align="center">SyPi</h1>

<p align="center">
  A focused terminal coding agent for model-assisted software development.
</p>

<p align="center">
  <a href="https://github.com/Synthryn/sypi/actions/workflows/ci.yml"><img src="https://github.com/Synthryn/sypi/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4A4499.svg" alt="MIT license"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22.19%2B-4A4499.svg?logo=node.js&logoColor=white" alt="Node.js 22.19 or newer"></a>
</p>

SyPi works directly in the directory you start it from. It reads project
context, edits files, and runs shell commands under an approval policy you can
inspect and change. Provider credentials, sessions, profiles, and installed
extensions live under `~/.sypi`; SyPi does not generate agent state in your
repository.

## Highlights

- Approval-first execution with a policy that stays visible and editable.
- Provider flexibility for subscription sign-ins and model-provider credentials.
- A terminal-native workflow with resumable, branchable, and exportable sessions.
- An extension surface for TypeScript extensions, skills, prompt templates,
  themes, MCP servers, and optional packages.
- Local state kept under `~/.sypi`, separate from the projects SyPi works on.

## Quick start

### Build from source

Requirements: Node.js 22.19.0 or newer, Git, and npm.

```bash
git clone https://github.com/Synthryn/sypi.git
cd sypi
npm ci
npm run build
npm start
```

When SyPi starts, use `/login` to connect a model provider. The source build
launches the agent from the checkout; it does not install a global `sypi`
command.

### Install a release

For release binaries, Homebrew, platform support, and update instructions, see
[Install SyPi](https://synthryn.com/sypi/start/install/). The Unix installer
verifies the downloaded checksum before installing one binary:

```bash
curl -fsSL https://synthryn.com/sypi/install | sh
```

## Learn SyPi

- [Run your first session](https://synthryn.com/sypi/start/first-session/) -
  start a task, understand the prompt, and stop safely.
- [Connect a model provider](https://synthryn.com/sypi/start/connect-a-model/) -
  sign in and choose a model.
- [Choose what the agent may do](https://synthryn.com/sypi/session/approve-or-deny-a-tool-call/) -
  understand approvals and the safety boundary.
- [Install an extension](https://synthryn.com/sypi/extend/install-an-extension/) -
  add capabilities and review their requirements.
- [Read the documentation](https://synthryn.com/sypi/) -
  browse configuration, sessions, extensions, troubleshooting, and reference
  material.

## Extend SyPi

SyPi is designed to grow without changing the core workflow. Explore the
[extension catalog](https://synthryn.com/sypi/reference/extension-catalog/),
browse the [extension examples](https://synthryn.com/sypi/extend/extension-examples/),
or read the [extension authoring guide](https://synthryn.com/sypi/reference/authoring-extensions/).

Extensions run with your user privileges. Review their source, required
credentials, and external dependencies before installing them. See the
[security guide](https://synthryn.com/sypi/about/security/) for the trust and
privilege boundary.

## Contributing

Keep changes focused, add deterministic tests for changed behavior, and run the
full repository gate before opening a pull request:

```bash
npm ci
npm run check
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the branch workflow, test commands,
and local CI guidance. The [contributor guide](https://synthryn.com/sypi/build/contribute/)
covers the wider architecture and release process.

## Releases

`master` is production and releases come from `master`; `dev` is where changes
land first. A stable release is one version bump and one workflow dispatch:

1. Run `npm run bump:version -- 0.5.0` to update the root manifest, published
   packages, spec set, lockfile, and tag.
2. Push `master` with `git push origin master --follow-tags`, then wait for the
   green `CI` run.
3. Dispatch the `Release` workflow from `master` with that run URL as
   `ci_receipt`.

The release workflow builds and verifies the binaries, publishes the packages,
and updates the Homebrew formula as one release unit. Pushes to `dev` produce
dated beta prereleases; see [release notes](https://synthryn.com/sypi/releases/)
for the current artifact and installation details.

## License

SyPi's own additions and the inherited Pi code are covered by separate MIT
grants. See [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for the complete attribution.
