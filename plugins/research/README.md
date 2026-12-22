# Deep research

The plugin answers a question that
needs several sources: a planner splits it into sub-questions, read-only researcher children search and
read the web for them in parallel, the sources are merged and numbered, and you get a cited markdown
report, drawn in a panel and saved to the package's data folder.

## Install

```sh
sypi --plugin install research
```

Or open `/plugins` in a session, choose **Deep research**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                | What it does                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/research <question>` | Runs the research now, with no model turn: the host starts a run of its own that calls `research.report` (you approve the tool once, as for any model call) and the report lands in the conversation. `/research cancel` stops a running one; `/research` alone shows the panel with your saved reports.                                                                      |
| `research.report`      | Plans, researches in rounds, writes the report and returns it with numbered citations `[n]` and a source list. `depth`, `breadth` and `maxSources` may lower the package settings, never raise them. Declared read-only, so plan mode lets it run.                                                                                                                            |
| The panel              | A badge row (phase, answered, elapsed, sources) and one progress bar per sub-question (follow-ups say so) while it runs, with a **Stop research** button; then the report as cards: the summary, the table of sources with a button that copies the saved file's path, one card per finding and what was not answered. Older saved reports are listed with copy-path buttons. |
| The Agents tray        | The planner, researcher and summary children are the run's children, so they show in the Agents tray; Stop on the run ends them all.                                                                                                                                                                                                                                          |
| The Jobs tray          | A running research is a host job (`job.register`) with a progress line per step; the tray's stop ends it. Finished work is still reported.                                                                                                                                                                                                                                    |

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
_Plugins > Child work_ (an MCP search tool on the role works the same way). Before starting any child the
plugin asks the host which tools the profile has installed (`host.configuration.read` with
`includeInstalledTools`) and says exactly what is missing: that `web.search` or `web.fetch` is not
installed, or that both are installed but the role has fewer than two extension tools bound. The host
lists tool names, not which ones a role is bound to, so a role with two other extension tools passes this
check; a researcher that then reports it has no such tool (`NO_WEB_TOOLS`) stops the run with the reason.
`searchTool` and `fetchTool` name the tools to look for, and `requireWebTools: false` skips the check if
the role gets its tools another way.

The package suggests two child roles, `researcher` and `planner`, bound to the profile's model when you enable
it; bind each to the model you want (a cheaper one for researchers, say) under _Plugins > Child work_. Children
are read-only: the role tools you add decide what they can do, and a report never writes outside the data folder.

## Consent and data

`research.report` goes through the host's ordinary plugin approval, also when `/research` starts it. Reports are written to the package's data
folder (`<state>/data/research/reports/<time>-<question>.md`, private to your account) and never deleted by the
package. Nothing leaves the machine except what the researcher children's own search and fetch tools send.

## Settings

Settings > Plugins tab > Package settings > Deep research settings; every field is optional.

| Setting           | Default      | Meaning                                                                                                |
| ----------------- | ------------ | ------------------------------------------------------------------------------------------------------ |
| `enabled`         | `true`       | Turn the tool and the command off without removing the plugin.                                         |
| `depth`           | `2`          | Rounds of research; follow-up questions come between rounds (1-3).                                     |
| `breadth`         | `4`          | Sub-questions per round, researched in parallel (1-8).                                                 |
| `maxSources`      | `20`         | Sources kept in a report; later new ones are dropped with their citations (3-60).                      |
| `researcherRole`  | `researcher` | The child role that researches one sub-question.                                                       |
| `plannerRole`     | `planner`    | The child role that plans, asks follow-ups and writes the summary; the researcher role if not offered. |
| `budgetSeconds`   | `600`        | Time for the whole research; unfinished work is cancelled and reported as partial (30-1800).           |
| `writeSummary`    | `true`       | Whether a child writes a cited summary on top of the findings.                                         |
| `requireWebTools` | `true`       | Refuse up front when the web tools are not installed and bound to the researcher role.                 |
| `searchTool`      | `web.search` | The installed tool the researcher role searches with.                                                  |
| `fetchTool`       | `web.fetch`  | The installed tool the researcher role reads pages with.                                               |
| `hostJobs`        | `true`       | List a running research in the host's Jobs tray and `/jobs` viewer.                                    |
| `saveReports`     | `true`       | Save each report to the data folder.                                                                   |
| `resultChars`     | `12000`      | Characters of the report handed back to the model; the source list is kept whole (1000-24000).         |
| `panelChars`      | `3000`       | Characters of the report drawn in the panel (500-8000).                                                |
| `sourcesShown`    | `20`         | Rows of the sources table (1-60).                                                                      |
| `reportsShown`    | `5`          | Older saved reports listed in the panel (0-12).                                                        |

The model's own call can lower `depth`, `breadth` and `maxSources` for one question.

## Tests

Tests run from the repository root with `pnpm test --files plugins/research/test/<file>.test.ts`; see CONTRIBUTING.md.
