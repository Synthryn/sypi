# Stats

The `/stats` page: tokens, cost, models, cache use, sessions, messages and tools by day, over a range you pick on the page (`1`, `2`, `3` or the range buttons; `m` switches the chart metric). Totals come from a small ledger the client keeps in its state folder and updates when runs finish; opening the page reads at most one budget of older saved requests (`stats.readBudget`), and drawing it reads none.

This package runs no program and asks for no permission. It adds one full-screen page to the client (`clientSurfaces` in its manifest), the palette entry **Stats** and the slash command `/stats`. Turn it off and the page, its entry and its ledger updates are gone at once; turn it on and they return without a restart. Esc returns to the conversation.

Every choice on the page (ranges, default metric, chart height, currency, labels, UTC days, retention) stays a client setting under **Settings > Stats**.

## Install

```sh
sypi --plugin install stats
```

Or open `/plugins` in a session, choose **Stats**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Speed, Cache, Errors and Traces

Press `t` (or use the tab buttons) to move from Overview to four more tabs, all for the profile that is open and the chosen range; one profile's figures never show under another.

- **Speed**: time to first token and output tokens per second (p50, p90, per model), from the request's own recorded send, first-text and finish times. Only finished answers that streamed count; failed, cancelled and untimed ones do not.
- **Cache**: cached input and its share per model, and what the cache reads saved. Savings price a cache read at `stats.cacheReadPercent` of the model's input price (default 10); a model with no listed price shows n/a. The **Missed** column says why requests missed the cache (a request counts as a miss when under half its input was read from the cache) and shows the most common reason with its count of all misses, read off the session's earlier requests: _first request_ (nothing before it), _model switch_ (another model or provider than the request before), _ttl expired_ (more than 5 minutes after the request before) or _prefix changed_ (anything else: the start of the request differed). _none_ means no recorded misses.
- **Errors**: failed and cancelled requests by kind, provider and model, plus the latest few.
- **Traces**: the most recent requests; Up/Down move, Enter opens one's details.

Rollups and traces live in `stats.sqlite` in the client's state folder. `stats.traceLimit` (default 200) bounds the kept requests per profile and `stats.retainDays` the days kept. The tabs use narrower columns on a phone-width window.
