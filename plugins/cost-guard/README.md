# Cost guard

Counts what every model request costs and refuses the next one once a budget is used up. Nothing leaves the machine: the spend ledger is one small file in the package's private data folder.

- **Limits** per session, per day and per month, in money, in tokens, or both. A day and a month are shared by every session of the profile.
- **Warnings** at percentages you choose (default 80 and 95): a notification when a threshold is crossed (once per period and limit), and the status line shows the tightest limit with a glyph that changes from `●` to `▲` to `■`.
- **Hard stop**: once a limit is reached the next model request is refused before it is sent, with a message that says how to continue. Turn `hardStop` off to only warn: requests still go out, and once any limit is reached the model is told to checkpoint its work and list the next steps.
- **`/budget`** opens a panel: remaining budget per limit as bars, and today's and this month's spend by model (cost, tokens, requests) as bars scaled to the biggest spender.
- **Raise limit** (a button in the panel, or `/budget raise`): adds `raiseAmount` and `raiseTokens` to every limit for that one session, so the stop lifts for it and no other.

When Cost guard cannot tell whether a limit is reached, it refuses the request too instead of letting it go out without one. The message says what is wrong: a setting it does not take (correct it under [Package settings](#package-settings)), or a spend ledger it cannot read while a limit with `hardStop` is set. Turning the package off in `/plugins` always lets requests go again. A damaged ledger is kept beside the new one as `ledger.json.bad-<time>`; each folder in use refuses its next request once to say that the count starts from zero. The same happens when the ledger was deleted while SyPi ran.

A request that is already running is never cut off: the count is exact after each finished provider call, so a limit can be passed by at most one request in each folder in use.

Several folders in use at the same time share the ledger: each adds its spending to what the others wrote and reads theirs before a request goes out. When a folder cannot write its spending (a full disk, or another SyPi process that does not give the file free within a second), it says so once, counts it for its own limits and tries again with each request and when it ends; until then the other folders do not see it.

## When it counts too little

A limit is only as good as the count. Spending is counted too low, and a limit stops too late, when:

- **An older SyPi still runs beside the new one.** It writes the ledger without waiting its turn and overwrites what the others counted. Close and restart every SyPi after an update.
- **Requests are already running.** What they cost is known only when they finish, so each running request, in every folder, can go past the limit.
- **The provider reports no usage**, or reports tokens but no cost and your `prices` have no entry for the model. Without usage nothing is counted; without a price only the tokens are.
- **Cost guard is off or not installed.** What is spent meanwhile is not added later.
- **SyPi stops reporting usage**, because more than 32 reports were waiting or one took longer than 30 seconds. With a limit and `hardStop` the next request is refused once to say so. If that happens while the plugin sleeps because it was idle, nothing is said.
- **The plugin is killed or crashes**, or ends while its settings or its ledger cannot be used. Spending that was not in the file yet is lost.
- **A folder cannot write the ledger.** It counts its own spending, but the other folders do not see it until it can write.
- **The ledger was damaged or deleted.** The count starts from zero. With `hardStop` off, or with no limit set, this is not said.
- **A session is very old.** The ledger keeps the 200 sessions used last; an older one starts again from zero.

## Install

```sh
sypi --plugin install cost-guard
```

Or open `/plugins` in a session, choose **Cost guard**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Where the cost comes from

The runtime reports each finished call's token counts (input including cached input, output, cached) and, for providers that report it, the cost in US dollars. A reported cost always wins. Otherwise the cost is worked out from your `prices`; a model with neither is counted in tokens only and the panel says how many requests were unpriced. Token limits need no prices.

## Package settings

They belong to the profile: type `/profile`, choose the profile, edit the row **Package cost-guard** as JSON and press **Save**. The row is there once the profile holds settings for Cost guard.

| Setting                                                          | Meaning                                                                                      | Default        |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------- |
| `enabled`                                                        | Track usage and enforce limits at all                                                        | true           |
| `hardStop`                                                       | Refuse the next request at 100% (false: warn only)                                           | true           |
| `sessionLimit` `dailyLimit` `monthlyLimit`                       | Spend limits in the display currency; 0 = none                                               | 0              |
| `sessionTokenLimit` `dailyTokenLimit` `monthlyTokenLimit`        | Token limits (input + output); 0 = none                                                      | 0              |
| `warnThresholds`                                                 | Up to 8 whole percentages (1-99) that warn                                                   | [80, 95]       |
| `notify`                                                         | Post a notification when a threshold is crossed                                              | true           |
| `raiseAmount` `raiseTokens`                                      | Added to every limit of a session per raise                                                  | 5, 500000      |
| `currencySymbol` `currencyRate` `currencyDecimals` `symbolAfter` | Display currency: symbol, units per US dollar, decimals, symbol after the number             | $, 1, 2, false |
| `prices`                                                         | `[{ model, input, output, cachedInput? }]` in USD per million tokens; `model` may end in `*` | none           |
| `utc`                                                            | Days and months follow UTC instead of local time                                             | false          |
| `statusSegment`                                                  | Show the tightest limit in the status line                                                   | true           |
| `statusTone`                                                     | Colour that segment by its level: warning past a threshold, danger at the limit              | true           |
| `segmentFormat` `segmentFormatNoLimit`                           | Status text: `{glyph} {scope} {used} {limit} {percent}`                                      | see below      |
| `glyphOk` `glyphWarn` `glyphStop`                                | Glyph per level                                                                              | ● ▲ ■          |
| `barWidth` `barFull` `barEmpty`                                  | Panel bars                                                                                   | 24, █, ░       |
| `modelsShown`                                                    | Models listed per period in the panel (1-20)                                                 | 8              |
| `retainDays`                                                     | Days of per-model history kept (31-400)                                                      | 62             |

Host settings travel as JSON without fractions, so any fractional amount is written as decimal text: `currencyRate: "0.92"`, `sessionLimit: "2.50"`, `raiseAmount: "0.5"`, and price fields such as `input: "2.5"`. Whole numbers may stay numbers. At most nine decimals; a fraction written as a number (`0.92`) is refused with an explanatory error.

`segmentFormat` defaults to `{glyph} {scope} {used}/{limit} ({percent}%)`; `segmentFormatNoLimit` (no limit set) to `{scope} {used}`.

## Limits

Warnings and the stop level are shown by glyph, by the notification's severity and, with `statusTone`, by the status segment's colour (the package publishes a tone; the host picks the theme colour). Usage is counted from the runtime's `model.usage` events, so a provider that reports no usage counts nothing. Child runs spend against the session they run in.
