# Goal

Independent optional package for SyPi Alpha 0.1.0 / SDK 0.5.0, host protocol 1.1, Node 22.23.2. No runtime dependencies beyond Node and SyPi. The core does not install, load or prompt for this package.

## Build and install

From a prepared SyPi checkout, run the canonical `pnpm run build`, then in `plugins/goal`:

```sh
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

Use the Plugins page to review and install `sypi-goal-0.1.0.tgz`, then enable its command and session-panel view. Select the `goal-checkpoint` and `goal-complete` tools in the profile so the agent can report progress and finish the goal. Removal withdraws the command, view, hooks and tools without deleting conversations or saved goal state.

## Use

`/goal <objective> [--budget 200k]` starts a goal for the session and the agent begins at once. While the goal is active the agent keeps going after each turn instead of stopping, until it finishes, you pause it, or it needs you.

| Command                         | Does                                                            |
| ------------------------------- | --------------------------------------------------------------- |
| `/goal` or `/goal status`       | show the goal                                                   |
| `/goal pause`                   | stop continuing; keeps the goal                                 |
| `/goal resume`                  | continue (also after blocked)                                   |
| `/goal complete`                | finish it yourself                                              |
| `/goal drop`                    | forget it                                                       |
| `/goal budget <tokens>` / `off` | change the token budget; raising it reopens a goal that ran out |

A word on its own is a command; `/goal pause the migration` is an objective. The client shows a goal card (status, budget left, time active, turns, latest note) with Pause/Resume and Done buttons; Alt+Shift+G pauses or resumes and Alt+Shift+D completes.

## How it runs

- **Continuing.** The package asks to continue at the end of every turn (`run.before_settle`) with a short instruction restating the objective, the budget left and the completion rule. The host bounds this per message by the profile setting `maxContinuationsPerTurn` (default 3, at most 32); raise it for long goals. When the bound is reached the package says so and `/goal resume` (or the Resume button) carries on.
- **Standing context.** While a goal is active or just out of budget, one instruction block with the objective and rules rides on every request of the main run (`model.before_request`). The objective is the user's own text and is presented as such.
- **Completion.** Only an explicit `goal-complete` call counts, and it must carry evidence that the real state was checked against every requirement. Saying "done" in prose does not end the goal. `goal-checkpoint` records progress or, with `outcome: "blocked"`, hands the goal back to you.
- **Stopping rules.** The agent stops continuing when the goal is paused, blocked or complete; when you press Stop (the goal is paused); when a continuation turn ran no tool at all (no progress: the goal is blocked); and at the token budget, after one wrap-up turn that starts no new work.
- **Budget.** Spend is uncached input plus output tokens of every request while the goal is open, including the wrap-up turn and subagent requests of the session. Time counts while the goal is active; a gap over five minutes between two updates is treated as a closed session, not work.
- **Notifications.** Completion, a blocked goal, a spent budget and a reached turn limit each raise a notification.
- **Survives restart.** The goal is saved per session under the package's state namespace with compare-and-exchange writes; reopening or resuming the session shows it again. A damaged record is refused, never obeyed.

## Permissions and impact

`state.read`, `state.write` and `presentation.publish` for the package's own saved goal, panel and notifications, plus the `run.before_settle` controller, a `model.before_request` hook and four observers (`model.usage`, `tool.finished`, `run.stopped`, `run.settled`) that only count and save. `tool.invoke` is requested separately by each tool with per-tool consent. No network, desktop, credential, process or child-work permissions. Package processes are not a sandbox.

Installation adds no static prompt. While a goal is active, each request carries one short instruction block and each continued turn adds a continuation message and a model request (disclosed as `afterInvocation: unknown`). Spend is the person's to bound with `--budget`.
