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

- **Continuing.** The package asks to continue at the end of every turn (`run.before_settle`) with a short instruction restating the objective, the budget left and the completion rule. The profile setting `maxContinuationsPerTurn` (default 3, at most 32) bounds this for everything else, but a goal you started or resumed is not held to it: running `/goal <objective>` or `/goal resume` is your action, and the host answers it with a _continuation allowance_ (see Trust model) that lets that message carry on until the goal finishes, you pause it, it needs you, or its budget is spent. A profile limit of 0 still means never.
- **Standing context.** While a goal is active or just out of budget, one instruction block with the objective and rules rides on every request of the main run (`model.before_request`). The objective is the user's own text and is presented as such.
- **Completion.** Only an explicit `goal-complete` call counts, and it must carry evidence that the real state was checked against every requirement. Saying "done" in prose does not end the goal. `goal-checkpoint` records progress or, with `outcome: "blocked"`, hands the goal back to you.
- **Stopping rules.** The agent stops continuing when the goal is paused, blocked or complete; when you press Stop (the goal is paused); when a continuation turn ran no tool at all (no progress: the goal is blocked); and at the token budget, after one wrap-up turn that starts no new work.
- **Budget.** Spend is uncached input plus output tokens of every request while the goal is open, including the wrap-up turn and subagent requests of the session. Time counts while the goal is active; a gap over five minutes between two updates is treated as a closed session, not work.
- **Notifications.** Completion, a blocked goal, a spent budget and a reached turn limit each raise a notification.
- **Survives restart.** The goal is saved per session under the package's state namespace with compare-and-exchange writes; reopening or resuming the session shows it again. A damaged record is refused, never obeyed.

## Trust model of the allowance

- Only a command you ran can open an allowance: the host reads the request (`continuation: { turns, tokens }`) from the answer of a command you invoked, never from a hook, observer or tool, so the package cannot grant itself continuations in the background.
- The host caps it: at most 200 turns and 50M tokens whatever the package asks, counted by the host from the model's own usage reports. The package asks for 100 turns and the budget left plus a wrap-up margin.
- It belongs to one session, one profile and this package. It covers the first message sent after the command (the kickoff). Another message, Stop, a profile change, the package letting the turn settle, or either limit ends it; it lives in memory only, so a restart never carries one. `/goal resume` asks again.
- If the host cannot ask the package whether to continue (it failed, timed out, or was still processing earlier events) the turn ends with a visible transcript note, never silently. The host waits a bounded 3 s for the package's observers to hear the turn's usage and tool events before asking.

## Permissions and impact

`state.read`, `state.write` and `presentation.publish` for the package's own saved goal, panel and notifications (its hooks and controller may use exactly these three, nothing else), plus the `run.before_settle` controller, a `model.before_request` hook and four observers (`model.usage`, `tool.finished`, `run.stopped`, `run.settled`) that only count and save. `tool.invoke` is requested separately by each tool with per-tool consent. No network, desktop, credential, process or child-work permissions. Package processes are not a sandbox.

Installation adds no static prompt. While a goal is active, each request carries one short instruction block and each continued turn adds a continuation message and a model request (disclosed as `afterInvocation: unknown`). Spend is the person's to bound with `--budget`.
