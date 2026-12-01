# Stats (stats)

The `/stats` page: tokens, cost, models, cache use, sessions, messages and tools by day, over a range you pick on the page (`1`, `2`, `3` or the range buttons; `m` switches the chart metric). Totals come from a small ledger the client keeps in its state folder and updates when runs finish; opening the page reads at most one budget of older saved requests (`stats.readBudget`), and drawing it reads none.

This package runs no program and asks for no permission. It adds one full-screen page to the client (`clientSurfaces` in its manifest), the palette entry **Stats** and the slash command `/stats`. Turn it off and the page, its entry and its ledger updates are gone at once; turn it on and they return without a restart. Esc returns to the conversation.

Every choice on the page (ranges, default metric, chart height, currency, labels, UTC days, retention) stays a client setting under **Settings > Stats**.
