# Deep research (research)

`@sypi/research` is separately installed; core neither imports nor bundles it. It answers a question that
needs several sources: a planner splits it into sub-questions, read-only researcher children search and
read the web for them in parallel, the sources are merged and numbered, and you get a cited markdown
report, drawn in a panel and saved to the package's data folder.

## What it adds

| Surface                | What it does                                                                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/research <question>` | Arms the question. On the agent's next request it is told to call `research.report` with it (you press the panel's **Start** button, or send any message). `/research cancel` drops it; `/research` alone shows the panel with your saved reports.                                |
| `research.report`      | Plans, researches in rounds, writes the report and returns it with numbered citations `[n]` and a source list. `depth`, `breadth` and `maxSources` may lower the package settings, never raise them. Declared read-only, so plan mode lets it run.                                |
| The panel              | A badge row (phase, answered, elapsed, sources), one progress bar per sub-question while it runs, a **Stop research** button, then the report text, a table of the sources and a button that copies the saved file's path. Older saved reports are listed with copy-path buttons. |
| The Jobs tray          | A running research is a host job (`job.register`) with a progress line per step; the tray's stop ends it. Finished work is still reported.                                                                                                                                        |

## How a research runs

1. The **planner** child splits the question into at most `breadth` independent sub-questions (a reply it
   cannot read falls back to the question itself).
2. **Researcher** children answer them in parallel, at most the host's active-children limit at a time. Each
   replies with an answer citing its own sources `[1]`, `[2]` and the sources with a short supporting quote.
3. Up to `depth` rounds: after each round but the last, the planner may ask follow-up sub-questions that
   close gaps (none asked ends the research).
4. Sources are deduplicated (tracking parameters, fragments, `www.`, trailing slashes and parameter order do
   not make a page new) and numbered across the whole report in sub-question order, so the numbers never
   depend on which child finished first. Citations are rewritten to the global numbers; citations beyond
   `maxSources` are dropped with their source. An answer that cites nothing is given its sources at the end.
5. A **summary** child (the planner role) writes a short cited answer; a citation to a number that is not a
   source is removed from it.
6. The report is assembled by the plugin: summary, findings per sub-question, what was not answered, then the
   sources. Nothing in it is a number a child invented.

A `budgetSeconds` timer covers the whole run: when it ends, running children are cancelled, queued ones are not
started and the report says how much was answered ("Partial: 2 of 4 sub-questions answered (the time budget ran
out)"). The host's child limits (provider requests, active, queued, total) also hold: the plugin keeps room for
the plan, the follow-ups and the summary, and starts no more children than the host allows.

## Search and fetch tools

The researcher role must be able to search and read the web: install and enable the **Web search and fetch**
package (`search-fetch`) and add its `web.search` and `web.fetch` tools to the researcher role under
_Plugins > Child work_ (an MCP search tool works the same way). The host does not list tools to packages, so the
plugin checks what it can see: a researcher role bound to no extension or MCP tool is refused up front with this
explanation and no child is started, and a researcher that reports it has no such tool (`NO_WEB_TOOLS`) stops the
run with the same reason. Set `requireWebTools` to `false` if the role gets its tools another way.

The package suggests two child roles, `researcher` and `planner`, bound to the profile's model when you enable
it; bind each to the model you want (a cheaper one for researchers, say) under _Plugins > Child work_. Children
are read-only: the role tools you add decide what they can do, and a report never writes outside the data folder.

## Consent and data

`research.report` goes through the host's ordinary plugin approval. Reports are written to the package's data
folder (`<state>/data/research/reports/<time>-<question>.md`, private to your account) and never deleted by the
package. Nothing leaves the machine except what the researcher children's own search and fetch tools send.

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting           | Default             | Meaning                                                                                                |
| ----------------- | ------------------- | ------------------------------------------------------------------------------------------------------ |
| `enabled`         | `true`              | Turn the tool and the hook off without removing the plugin.                                            |
| `depth`           | `2`                 | Rounds of research; follow-up questions come between rounds (1-3).                                     |
| `breadth`         | `4`                 | Sub-questions per round, researched in parallel (1-8).                                                 |
| `maxSources`      | `20`                | Sources kept in a report; later new ones are dropped with their citations (3-60).                      |
| `researcherRole`  | `researcher`        | The child role that researches one sub-question.                                                       |
| `plannerRole`     | `planner`           | The child role that plans, asks follow-ups and writes the summary; the researcher role if not offered. |
| `budgetSeconds`   | `600`               | Time for the whole research; unfinished work is cancelled and reported as partial (30-1800).           |
| `writeSummary`    | `true`              | Whether a child writes a cited summary on top of the findings.                                         |
| `requireWebTools` | `true`              | Refuse up front when the researcher role has no extension or MCP tool.                                 |
| `hostJobs`        | `true`              | List a running research in the host's Jobs tray and `/jobs` viewer.                                    |
| `saveReports`     | `true`              | Save each report to the data folder.                                                                   |
| `resultChars`     | `12000`             | Characters of the report handed back to the model; the source list is kept whole (1000-24000).         |
| `panelChars`      | `3000`              | Characters of the report drawn in the panel (500-8000).                                                |
| `sourcesShown`    | `20`                | Rows of the sources table (1-60).                                                                      |
| `reportsShown`    | `5`                 | Older saved reports listed in the panel (0-12).                                                        |
| `startText`       | `Run the research.` | What the panel's Start button puts in the message box.                                                 |

The model's own call can lower `depth`, `breadth` and `maxSources` for one question.

## Build and test

```sh
pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack
TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts --exclude ".cache/**" plugins/research
node scripts/qualify/run.mjs research
```
