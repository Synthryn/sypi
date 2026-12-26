# Slots

Every surface of the client is a _slot_: a named place the shell draws with `<Slot id="..." />`.
A feature declares the default for its slot, and anything else (another feature, a package's
published view, you) can add to it, replace it, hide it or move it. The built-in interface is just
the set of defaults, so there is nothing the client draws that cannot be changed this way.

## The slots

| Slot id                                                                                         | Surface                                                                                                       |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `header`                                                                                        | Title bar with the brand gem                                                                                  |
| `transcript`                                                                                    | The conversation feed                                                                                         |
| `message.user`, `message.assistant`, `message.thinking`                                         | One message of each kind                                                                                      |
| `message.user.actions`                                                                          | The row under one of your messages (the Edit button); receives `{ messageId }`                                |
| `message.actions`                                                                               | The bar under a hovered or focused message (copy, retry, fork, quote, pin); receives `{ ids, visible, role }` |
| `message.branch`                                                                                | `‹ 2/3 ›` under a message whose branches differ; receives `{ ids }`                                           |
| `tool.card.<kind>`                                                                              | A tool call: `read`, `search`, `edit`, `write`, `bash`, `mcp`, `web`, `skill`, `har`, `todo`, `other`         |
| `todos`                                                                                         | The plan above the composer                                                                                   |
| `intent`                                                                                        | What the agent is doing now                                                                                   |
| `approval`                                                                                      | The approvals dock                                                                                            |
| `approval.sheet`                                                                                | The approvals dock drawn over an open sheet or dialog                                                         |
| `ask`                                                                                           | The dock for questions the model asks mid-run                                                                 |
| `composer`, `composer.attachments`, `composer.attachments.har`, `composer.attachments.annotate` | The message box and its attachment trays                                                                      |
| `composer.banner`                                                                               | The line inside the composer card above the input (the editing banner)                                        |
| `stop`                                                                                          | The stop line and banners over the composer (subscription pause)                                              |
| `session.dock`                                                                                  | Dock for `/cd`, `/compact` and `/side`                                                                        |
| `home`                                                                                          | What an empty conversation shows (the welcome card, or the home dashboard)                                    |
| `home.card.<id>`                                                                                | A card on the home dashboard (`home.card.projects`, package cards in `home.card.plugins`)                     |
| `hero`, `hero.below`                                                                            | The landing artwork and what sits under the composer on the landing                                           |
| `empty.tip`                                                                                     | The tip line on an empty conversation                                                                         |
| `launch`                                                                                        | The first-open intro                                                                                          |
| `statusline`                                                                                    | The status row                                                                                                |
| `statusline.segment.<id>`                                                                       | One segment of it (see [status line](statusline.md))                                                          |
| `sidebar.left`, `sidebar.right`                                                                 | The sidebars (todos, subagents, goal, changes, package modules)                                               |
| `panes`, `pane.<id>`                                                                            | The pane area and one pane (`pane.goal`, terminal panes)                                                      |
| `palette`                                                                                       | The command palette and the sheets opened from it                                                             |
| `split`                                                                                         | The read-only pane beside the conversation showing another session                                            |
| `toasts`                                                                                        | The stack of transient notifications over the shell                                                           |
| `search`                                                                                        | Search                                                                                                        |
| `settings.section.<tab>`                                                                        | Extra content in a tab of the settings page                                                                   |
| `onboarding.step.<id>`                                                                          | A step of the first-run flow                                                                                  |
| `plugin.views`                                                                                  | The frame where packages' forms, choices, tables and notices draw                                             |
| `restore-default-layout`                                                                        | The control that undoes every contribution                                                                    |

## Operations

A contribution names a slot, an owner (stable across reloads), an operation and a priority
(default 0; higher wins a conflict and draws first among adds):

| Operation     | Effect                                                                    |
| ------------- | ------------------------------------------------------------------------- |
| `add`         | Draw in addition to the default, `before` or `after` it (default `after`) |
| `replace`     | Draw instead of the default; the highest priority replacement wins        |
| `remove`      | Hide the default                                                          |
| `move` (`to`) | Draw this slot's default inside another slot                              |

A contribution handle (`Registration`) can `update` what it draws, `dispose` itself, and `guard`
async callbacks so they do nothing after it ended or was superseded: a button of a withdrawn
package never fires.

Five slots are _protected_: `search`, `approval`, `approval.sheet`, `stop` and
`restore-default-layout` cannot be removed or moved away, so finding things, approving (also over
an open sheet), stopping and getting the default layout back always stay reachable.
`restoreDefaultLayout` drops every contribution at once and all surfaces
draw their defaults again.

## What packages can do

Packages never touch the registry directly; the client turns what a package declares and the
runtime has reviewed into contributions, owned by `plugin:<package id>` and gone when the package
is removed or turned off:

- **Status segments** → `statusline.segment.<package>.<segment>`.
- **Actions** → palette entries `extension.<package>.<action>` that run a package command.
- **Commands** → slash commands; MCP prompts mapped to commands the same way.
- **Views** (forms, choices, tables, notices) → drawn in `plugin.views` inside a frame the host owns
  (`pluginViews.*` texts). A control without a live handle is inert and each handle is good once.
- **Layouts** → sidebar modules in `sidebar.left` or `sidebar.right`, each with a fold of its own
  that survives the package being turned off and on. `pluginViews.defaultSide` and
  `pluginViews.defaultExpanded` give the defaults; `pluginViews.sidebar` (or the profile editor)
  holds your own visibility, side, position and fold per module.

None of this grants a package any authority: contributions only add surfaces, and effects a package
causes remain subject to its [permissions](permissions.md). The SDK is described in the
[plugin SDK](plugin-sdk.md).

## For client features

A feature (`apps/sypi/src/features/<id>/`) is `{ id, install(ctx) => undo }`. `install` gets the
slot registry, the transcript model, the app store, the live settings store and the action
registry; it declares its default with `slots.declare(id, render)`, takes its settings from
the live config (so a changed setting redraws it), and registers commands with `actions.provide`.
Colours come from theme token classes and spacing, radius and icons from the active theme, never
from literals.

The client has three presentations, Full, Minimal and Zen (`ui.mode`). A default declared with
`slots.declare(id, render)` serves both; `slots.declare(id, render, "zen")` (or `"full"`)
declares the one that presentation draws instead, and a contribution may carry the same `mode`.
Switching the presentation remounts the client; stores and the conversation are kept.
