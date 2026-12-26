# Goal

Keeps the agent working toward a goal you set, across turns, until it is done, paused, blocked or out of budget.

After installing, select the `goal-checkpoint` and `goal-complete` tools in the profile so the agent can report progress and finish the goal. Removing the plugin withdraws its command, view, hooks and tools without deleting conversations or saved goal state.

## Install

```sh
sypi --plugin install goal
```

Or open `/plugins` in a session, choose **Goal**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Use

`/goal <objective> [--budget 200k]` starts a goal for the session and the agent begins at once. Without `--budget` the goal gets the package setting `defaultBudget` (2,000,000 tokens; 0: no budget), and the start message says the budget and the turn limit. While the goal is active the agent keeps going after each turn instead of stopping, until it finishes, you pause it, or it needs you.

| Command                         | Does                                                             |
| ------------------------------- | ---------------------------------------------------------------- |
| `/goal` or `/goal status`       | show the goal                                                    |
| `/goal guided <objective>`      | start a goal after the agent asks you a few clarifying questions |
| `/goal pause`                   | stop continuing; keeps the goal                                  |
| `/goal resume`                  | continue (also after blocked)                                    |
| `/goal complete`                | finish it yourself                                               |
| `/goal drop`                    | forget it                                                        |
| `/goal budget <tokens>` / `off` | change the token budget; raising it reopens a goal that ran out  |

Guided: the goal starts, but the agent first asks up to three short questions (with the `ask` tool), waits for your answers, then records the sharpened objective with `goal-checkpoint` and carries on; a turn that only asked is never counted as a stall. The package setting `guided` (off by default) makes every new goal start this way. It is read from the profile's package settings, so it needs no extra permission. When the goal carries on to another turn, the run's unfinished todos ride along with the instruction. The package setting `continueUnattended` (off by default) lets an active goal also carry on in headless and scheduled runs; off, those runs end at the end of each turn.

A word on its own is a command; `/goal pause the migration` is an objective. The client shows a goal card (status, budget left, time active, turns, latest note) with Pause/Resume and Done buttons; Alt+Shift+G pauses or resumes and Alt+Shift+D completes.

## How it runs

- **Continuing.** The package asks to continue at the end of every turn (`run.before_settle`) with a short instruction restating the objective, the budget left and the completion rule. The profile setting `maxContinuationsPerTurn` (default 3, at most 32) bounds this for everything else, but a goal you started or resumed is not held to it: running `/goal <objective>` or `/goal resume` is your action, and the host asks you whether to grant a _continuation allowance_ (see Trust model), and once you Allow, that message carries on until the goal finishes, you pause it, it needs you, or its budget is spent. A profile limit of 0 still means never.
- **Standing context.** While a goal is active or just out of budget, one instruction block with the objective and rules rides on every request of the main run (`model.before_request`). The objective is the user's own text and is presented as such.
- **Completion.** Only an explicit `goal-complete` call counts, and it must carry evidence that the real state was checked against every requirement. Saying "done" in prose does not end the goal. `goal-checkpoint` records progress or, with `outcome: "blocked"`, hands the goal back to you.
- **Stopping rules.** The agent stops continuing when the goal is paused, blocked or complete; when you press Stop (the goal is paused); when a continuation turn ran no tool at all (no progress: the goal is blocked); and at the token budget, after one wrap-up turn that starts no new work.
- **Budget.** Spend is uncached input plus output tokens of every request while the goal is open, including the wrap-up turn and subagent requests of the session. Time counts while the goal is active; a gap over five minutes between two updates is treated as a closed session, not work.
- **Notifications.** Completion, a blocked goal, a spent budget and a reached turn limit each raise a notification.
- **Survives restart.** The goal is saved per session under the package's state namespace with compare-and-exchange writes; reopening or resuming the session shows it again. A damaged record is refused, never obeyed.

## Trust model of the allowance

- The package cannot arm an allowance. `/goal <objective>` and `/goal resume` _request_ one (`continuation: { turns, tokens }`, 100 turns and 20M tokens); the host then asks you ("Allow goal to keep working up to 100 turns / 20,000,000 tokens in this session?") and arms it only on Allow. Deny, or no answer within ten minutes, arms nothing and the goal stops at the profile's turn limit, paused, with a note; `/goal resume` asks again.
- The request counts only when you ran the command yourself. Commands the client runs on its own (the status probe) and anything the runtime's wake service runs are refused outright, so a package cannot request in the background. The package needs the `run.continue` capability, which the installation review explains in one sentence.
- The host caps it: at most 200 turns and 50M tokens whatever the package asks, counted by the host from the provider's own usage reports: every input token (cached input included) plus every output token. A model call that reports no usage ends the allowance with a visible note.
- It belongs to one session, one profile and this package. It covers the first message that reaches the end of a turn after Allow. Another message, Stop, a profile change, the package letting the turn settle, or either limit ends it; it lives in memory only, so a restart never carries one. While one is in use, or another prompt waits, a new request is refused: it is never replaced or refilled.
- If the host cannot ask the package whether to continue (it failed, timed out, or was still processing earlier events) the turn ends with a visible transcript note, never silently. The host waits a bounded 3 s for the package's observers to hear the turn's usage and tool events before asking.

## Permissions and impact

`run.continue` to request the allowance above (you are asked each time), and `state.read`, `state.write` and `presentation.publish` for the package's own saved goal, panel and notifications (its hooks and controller may use exactly these three, nothing else), plus the `run.before_settle` controller, a `model.before_request` hook and four observers (`model.usage`, `tool.finished`, `run.stopped`, `run.settled`) that only count and save. `tool.invoke` is requested separately by each tool with per-tool consent. No network, desktop, credential, process or child-work permissions. Package processes are not a sandbox.

Installation adds no static prompt. While a goal is active, each request carries one short instruction block and each continued turn adds a continuation message and a model request (disclosed as `afterInvocation: unknown`). Spend is bounded by the token budget: `--budget`, or the `tokenBudget` setting. The panel shows the cost so far and what the whole budget would cost, where the model has a price.
