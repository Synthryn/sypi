# sypi

My personal coding-agent setup, published by Synthryn: a hard fork of an
upstream coding-agent monorepo, vendored in, with dozens of my own
extensions built on top. I rebuild the features I want _my way_ rather than
installing someone else's extension. See [`AGENTS.md`](./AGENTS.md) for the
design laws.

sypi is one repo: the vendored core plus every extension. The shipped
default set is the `pi.extensions` key in [`package.json`](./package.json);
everything else is optional and installed by choice with `/ext`, either by
name from the published index or by plain git URL. An optional extension
that is not installed is never loaded and costs nothing per request. There
is no separate host to install first.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/jardo5/sypi/master/install.sh | sh
```

One binary into `~/.local/bin/sypi`, checksum-verified, no compiler and no
`sudo`. Windows uses `install.ps1`; `brew install jardo5/sypi/sypi` and
`npm install -g @synthryn/sypi-coding-agent` install the same command.

From source:

```bash
git clone https://github.com/jardo5/sypi.git
cd sypi && npm install && npm run build:packages
```

Full build/update steps, first-run seeding, and the `~/.pi/agent/sypi/`
storage model: see [Installation](https://jardo5.github.io/sypi/getting-started/installation/)
on the docs site.

## Docs

Full documentation — installation, profiles, permissions, subagents,
integrations, and the per-extension reference — is published at
**[jardo5.github.io/sypi](https://jardo5.github.io/sypi/)**.

| Path                                        | What                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| [Docs site](https://jardo5.github.io/sypi/) | Getting started, core concepts, usage, and reference.                          |
| [`AGENTS.md`](./AGENTS.md)                  | Design laws, storage model, and repo conventions. Start here for contributing. |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md)      | The gate and how to add an extension.                                          |
| [`docs/`](./docs/README.md)                 | The two contributor-facing docs that didn't move to the site.                  |

`extensions/sypi-tasks/` is a task engine exposed as the `tasks` tool and
`/tasks`.

## Security

sypi asks you to approve tool calls before they run. That is an approval
workflow for the model: it protects against mistakes, not against attacks.
Extensions are outside it — they run inside sypi with your full user
privileges, and the approval gate does not apply to what an extension does,
so install extensions only from sources you trust as much as you would trust
an npm package's install script. Separate from approvals, an opt-in
filesystem sandbox can kernel-enforce a write boundary on shell commands —
macOS only, bash tool only, a no-op everywhere else. Details on the
[security page](https://jardo5.github.io/sypi/reference/security/).

## Contributing

Changes land through the gate: `npm run check` (typecheck, lint, format,
boundaries, test) must be green before anything ships. Each extension imports
only the core, owns one domain, registers at most one model-facing tool, and
writes zero state into the repo. Full rules in
[`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`AGENTS.md`](./AGENTS.md).

## License

Licensed under MIT — see [`LICENSE`](./LICENSE). The inherited core under
`packages/` is MIT as well, under a different copyright holder; `LICENSE`
carries both notices separately and both travel with any copy.
