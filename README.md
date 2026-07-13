# jardopi

My personal [Pi](https://pi.dev) coding-agent setup, built as independent Pi extensions — stone by stone.

**Principle:** I rebuild features _my way_. I never install or import someone else's extension; I reference their source for behavior and use Pi's own platform APIs. See [`PLAN.md`](./PLAN.md).

## Layout

| Path                                                   | What                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| [`PLAN.md`](./PLAN.md)                                 | The master build plan — design laws, repo setup, `jardopi-core`, installer, and all 25 extension specs. Start here. |
| [`docs/decisions/`](./docs/decisions/)                 | The decision trail (Decision → Decision4) that produced the plan.                                                   |
| [`docs/research/survey.md`](./docs/research/survey.md) | Origin research: the Claude Code / OpenCode → Pi feature survey.                                                    |
| `core/`, `extensions/`, `install.sh`, …                | Code — added per `PLAN.md` Part 6 (not built yet).                                                                  |

## Install (once extensions exist)

```bash
git clone <this repo> ~/Projects/jardopi
cd ~/Projects/jardopi
./bootstrap.sh        # links the `jardopi` CLI onto PATH, then runs `jardopi install`
```

Then, from anywhere:

```bash
jardopi install       # checklist of ready extensions + profile picker
jardopi uninstall     # remove all (or `jardopi uninstall <ext>`)
jardopi sync          # pull remote + converge this machine to the ready catalog
```

`jardopi sync` is how every computer stays identical — it pulls new/updated/removed extensions and reconciles. Chezmoi-independent. Extensions install to `~/.pi/agent/extensions/`; state lives in `~/.pi/agent/jardopi/`. Nothing is ever written into your project repos.

## Status

Planning complete. Build not started — Tier 0 (repo scaffolding + `jardopi-core` + installer) is next per `PLAN.md` Part 6.

_Private. MIT._
