# jardopi

My personal [Pi](https://pi.dev) coding-agent setup — a collection of
independent Pi extensions built on Pi's own platform APIs. I rebuild the
features I want _my way_ rather than installing someone else's extension. See
[`AGENTS.md`](./AGENTS.md) for the design laws.

jardopi is a standard **Pi package**: one repo bundling 69 extensions,
declared under the `pi.extensions` key in [`package.json`](./package.json). Pi
handles install, `npm install`, updates, and loading — there is no jardopi CLI.

## Install

```bash
npm i -g @earendil-works/pi-coding-agent   # or the install script at https://pi.dev
pi install git:github.com/jardo5/jardopi
```

Full install/update steps, first-run seeding, and the `~/.pi/agent/jardopi/`
storage model: see [Installation](https://jardo5.github.io/jardopi/getting-started/installation/)
on the docs site.

## Docs

Full documentation — installation, profiles, permissions, subagents,
integrations, and the per-extension reference — is published at
**[jardo5.github.io/jardopi](https://jardo5.github.io/jardopi/)**.

| Path                                           | What                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------ |
| [Docs site](https://jardo5.github.io/jardopi/) | Getting started, core concepts, usage, and reference.                          |
| [`AGENTS.md`](./AGENTS.md)                     | Design laws, storage model, and repo conventions. Start here for contributing. |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md)         | The gate and how to add an extension.                                          |
| [`docs/`](./docs/README.md)                    | The two contributor-facing docs that didn't move to the site.                  |

`extensions/jardopi-tasks/` is a task engine exposed as the `tasks` tool and
`/tasks`.

## Contributing

Changes land through the gate: `npm run check` (typecheck, lint, format,
boundaries, test) must be green before anything ships. Each extension imports
only the core, owns one domain, registers at most one model-facing tool, and
writes zero state into the repo. Full rules in
[`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`AGENTS.md`](./AGENTS.md).

## License

Licensed under the GNU General Public License v2 — see [`LICENSE`](./LICENSE).
