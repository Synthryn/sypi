# Core action inventory

Full and Minimal expose the same core operations. Full draws a top bar with a
**Search** button and a footer; Minimal draws only a status line, no toolbar
and no Menu button, and opens Search with Ctrl+P. Plugins, Session, Profiles,
Usage and Quit are reached through the command palette (Ctrl+P, then
`@commands <name>`); Full also draws **Settings** (the `Profiles` command) in its top bar, and
**Approvals** and **Commands** in its footer only while something is pending.
Controls are addressed below by accessible name, including when narrow layouts
shorten their visible text. Optional package commands and views are not core
commands: their registrations appear in Search when enabled.

## Route notation

**K**: Tab/Shift+Tab to each named control, then Enter (Space also activates
buttons). Focus text fields with Tab, type the value; lists use Up/Down,
Home/End and Enter. **P**: click each named control; click fields and type;
scroll lists/details with the wheel. `Search: X` means open Search (Full's
**Search** button or Ctrl+P), type `@commands X` in **Scoped search**, then
select **X**. These routes do not need
an undocumented global shortcut. Ctrl+P also opens global Search in both modes;
`--search-key` configures that UI-launch shortcut (see [keyboard](keyboard.md#global-search)).
Disabled actions require their displayed prerequisite; keyboard or mouse does not
bypass runtime permission checks.

The table is consumed by `apps/tui/src/app/actions.native-test.ts`: it walks
each route in each mode against a private runtime, asserting a visible result.
The setup column precedes the final control. The final column dismisses an
overlay before the next independent route.

The acceptance boundary is every top-level/navigation entry plus one child per
core family, in both modes with both input routes—not every child permutation.
`Compact` uses the supported compact settings layout; `Fill: Name = value`
edits a field before activation. `$source` is an independently created profile
fixture. The runtime-family journey in the same native test supplies active work,
approvals and retained results, rather than treating unavailable controls as proof.

The native walker checks that composer text is handled, not merely that the input
can receive focus. Both presentations retain the keyed composer's controller
attachment so typing, paste and result-dialog focus restoration use the same input.

Completed requests refresh the live transcript from the journal-backed workspace
readback. Retained result/diff controls therefore appear without reopening or
replaying the producer. Original-output previews wrap long stored lines.
Queue positions include running work: when position 1 is running, the first
queued message is **Remove 2**, not **Remove 1**.

The native action inventory is complemented by transcript-entry navigation and
draft expansion in all four mode/input combinations, and by the contribution
workspace/command-picker regressions for eligible optional command and view actions.

Portable view actions are single-use until the runtime publishes a replacement
view. A consumed button is disabled, not a keyboard navigation target; keyboard
and pointer routes each start from an eligible published view.
Each command-picker activation has its own submission identity; keyboard and
pointer preserve the same command, arguments, profile and configuration binding.

| Action                   | Setup                                                                                                                                                                         | Control                           | Observable result                                         | Full keyboard | Full pointer | Minimal keyboard | Minimal pointer | Dismiss                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------- | ------------- | ------------ | ---------------- | --------------- | ------------------------------------------------------------------------ |
| `search.open`            | Session                                                                                                                                                                       | Search                            | Profiles: cached names                                    | K             | P            | K                | P               | Close search                                                             |
| `profiles.open`          | Session                                                                                                                                                                       | Profiles                          | SyPi / Settings                                           | K             | P            | K                | P               | -                                                                        |
| `approvals.open`         | Session                                                                                                                                                                       | Approvals                         | approval                                                  | K             | P            | K                | P               | -                                                                        |
| `commands.open`          | Session                                                                                                                                                                       | Commands                          | Always ask                                                | K             | P            | K                | P               | -                                                                        |
| `profiles.search`        | Profiles > Section: profiles                                                                                                                                                  | Search profile settings           | Show section scrolls to the field and focuses its control | K             | P            | K                | P               | Close search                                                             |
| `profiles.context`       | Profiles > Section: privacy                                                                                                                                                   | Context settings                  | Context · changes are drafts                              | K             | P            | K                | P               | -                                                                        |
| `models.open`            | Search: Model destinations                                                                                                                                                    | Refresh configured destinations   | Model destinations                                        | K             | P            | K                | P               | Close                                                                    |
| `mcp.open`               | Search: MCP preferences                                                                                                                                                       | Close                             | textbox: Message input                                    | K             | P            | K                | P               | -                                                                        |
| `library.open`           | Search: Recorded identities                                                                                                                                                   | Refresh                           | Recorded session identities                               | K             | P            | K                | P               | Close                                                                    |
| `quit.settings`          | Session                                                                                                                                                                       | Quit settings                     | Ask each time                                             | K             | P            | K                | P               | Close settings                                                           |
| `plugins.open`           | Session                                                                                                                                                                       | Plugins                           | dialog: Plugins                                           | K             | P            | K                | P               | Close                                                                    |
| `profiles.sidebar`       | Profiles > Section: layout                                                                                                                                                    | Sidebar layout                    | dialog: Sidebar layout                                    | K             | P            | K                | P               | Close sidebar layout                                                     |
| `profiles.export`        | Profiles > Section: profiles                                                                                                                                                  | Portable export preview           | dialog: Portable export preview                           | K             | P            | K                | P               | Close export preview                                                     |
| `profiles.models`        | Profiles > Section: models                                                                                                                                                    | Models                            | dialog: Model destinations                                | K             | P            | K                | P               | Close                                                                    |
| `profiles.mcp`           | Profiles > Section: tools                                                                                                                                                     | MCP preferences                   | dialog: MCP preferences                                   | K             | P            | K                | P               | Close                                                                    |
| `profiles.grants`        | Profiles > Section: privacy                                                                                                                                                   | Permissions → Grants              | dialog: Profile grants                                    | K             | P            | K                | P               | Back to Profile Settings                                                 |
| `search.profiles`        | Search                                                                                                                                                                        | @profiles                         | textbox: Scoped search                                    | K             | P            | K                | P               | Close search                                                             |
| `search.sessions`        | Search                                                                                                                                                                        | @sessions                         | Search captured assistant entries                         | K             | P            | K                | P               | Close search                                                             |
| `search.commands`        | Search                                                                                                                                                                        | @commands                         | Commands: available workspace navigation                  | K             | P            | K                | P               | Close search                                                             |
| `search.captured`        | Search > @sessions                                                                                                                                                            | Search captured assistant entries | captured                                                  | K             | P            | K                | P               | Close search                                                             |
| `models.previous`        | Search: Model destinations > Refresh configured destinations                                                                                                                  | Previous destination              | Selected destination:                                     | K             | P            | K                | P               | Close                                                                    |
| `models.next`            | Search: Model destinations > Refresh configured destinations                                                                                                                  | Next destination                  | Selected destination:                                     | K             | P            | K                | P               | Close                                                                    |
| `models.login`           | Search: Model destinations                                                                                                                                                    | Provider login                    | dialog: Provider login                                    | K             | P            | K                | P               | Back to model destinations > Close                                       |
| `login.api-key`          | Search: Model destinations > Provider login                                                                                                                                   | API key                           | textbox: API key                                          | K             | P            | K                | P               | Back to model destinations > Close                                       |
| `login.other`            | Search: Model destinations > Provider login                                                                                                                                   | Other providers                   | API-key providers:                                        | K             | P            | K                | P               | Back to model destinations > Close                                       |
| `login.claude`           | Search: Model destinations > Provider login                                                                                                                                   | Claude subscription               | textbox: Account label                                    | K             | P            | K                | P               | Back to model destinations > Close                                       |
| `login.chatgpt`          | Search: Model destinations > Provider login                                                                                                                                   | ChatGPT                           | textbox: Account label                                    | K             | P            | K                | P               | Back to model destinations > Close                                       |
| `plugins.destinations`   | Plugins                                                                                                                                                                       | Network destinations              | dialog: Network destinations                              | K             | P            | K                | P               | Close                                                                    |
| `library.message-search` | Search: Recorded identities                                                                                                                                                   | Search saved messages             | textbox: Saved text query                                 | K             | P            | K                | P               | Close > Close                                                            |
| `library.filters`        | Search: Recorded identities                                                                                                                                                   | Filter recorded sessions          | textbox: Saved profile ID (empty means All)               | K             | P            | K                | P               | Close > Close                                                            |
| `context.details`        | Profiles > Section: layout > Sidebar layout > Runtime context menu > Collapse Runtime context > Close module menu > Close sidebar layout > Save ALL profile changes > Session | Runtime context details           | dialog: Runtime context details                           | K             | P            | K                | P               | Close runtime context details > Profiles > Open profile editor > Session |
| `search.settings`        | Search                                                                                                                                                                        | @settings                         | Settings:                                                 | K             | P            | K                | P               | Close search                                                             |
| `profiles.delete`        | Profiles > Section: profiles                                                                                                                                                  | Delete profile                    | dialog: Delete profile                                    | K             | P            | K                | P               | Keep profile                                                             |
| `profiles.starter`       | Profiles > Section: profiles                                                                                                                                                  | Create General starter            | starter                                                   | K             | P            | K                | P               | Skip starter grants                                                      |
| `instructions.preview`   | Profiles > Section: general                                                                                                                                                   | Preview composed instructions     | Composition sources (in returned order):                  | K             | P            | K                | P               | Back to instructions                                                     |
| `skills.edit`            | Compact > Profiles > Show Skills controls                                                                                                                                     | Clear local Skills selection      | Skills draft updated                                      | K             | P            | K                | P               | -                                                                        |
| `context.policy`         | Compact > Profiles > Context settings > Fill: Context warning threshold percent = 85                                                                                          | Apply warning threshold           | Context draft updated                                     | K             | P            | K                | P               | -                                                                        |
| `appearance.preview`     | Compact > Profiles > Show appearance controls > Edit optional appearance                                                                                                      | Preview Midnight palette          | Midnight preview                                          | K             | P            | K                | P               | Show theme and appearance source controls                                |
| `inheritance.follow`     | Compact > Profiles > Fill: Appearance follow source ID = $source                                                                                                              | Follow appearance source          | button: Freeze appearance                                 | K             | P            | K                | P               | -                                                                        |
| `provider.references`    | Compact > Profiles > Show authentication controls                                                                                                                             | Show model reference provenance   | Model reference source                                    | K             | P            | K                | P               | -                                                                        |
| `plugins.order`          | Compact > Profiles > Show plugin configuration controls                                                                                                                       | Review plugin execution order     | textbox: Plugin order (JSON package list)                 | K             | P            | K                | P               | -                                                                        |
| `mcp.refresh`            | Search: MCP preferences                                                                                                                                                       | Refresh                           | MCP preferences                                           | K             | P            | K                | P               | Close                                                                    |
| `commands.mode`          | Commands                                                                                                                                                                      | Select Auto-approve mode          | Selected: Auto-approve                                    | K             | P            | K                | P               | -                                                                        |
| `library.refresh`        | Search: Recorded identities                                                                                                                                                   | Refresh                           | Recorded session identities                               | K             | P            | K                | P               | Close                                                                    |
| `quit.preference`        | Quit settings                                                                                                                                                                 | Ask each time                     | Ask each time                                             | K             | P            | K                | P               | Close settings                                                           |
| `runtime.retained`       | Runtime journey: submit, allow read/edit, inspect result/original/usage/admission                                                                                             | Read original                     | Original bytes and unchanged provider request count       | K             | P            | K                | P               | Close                                                                    |
| `runtime.queue-stop`     | Runtime journey: active task, queued message, remove, Quit/Cancel, Stop                                                                                                       | Resume queue                      | Removed message never dispatched                          | K             | P            | K                | P               | -                                                                        |

## Composer, conversation and results

Both modes use K/P above unless a more specific route is given.

| Operation                             | Full keyboard                                                                                      | Full pointer                        | Minimal keyboard | Minimal pointer |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------- | ---------------- | --------------- |
| Edit draft, multiline, paste          | Tab to Message input; type/paste; Shift+Enter newline                                              | Click Message input; type/paste     | Same             | Same            |
| Submit / queue message                | Enter (default), Ctrl+Enter, or K → send                                                           | P → send                            | Same             | Same            |
| Expand/collapse long draft            | F4 or K → Expand/Collapse message draft                                                            | P → Expand/Collapse message draft   | Same             | Same            |
| Read earlier/later transcript entries | K → Earlier entries / Later entries; focused transcript navigation                                 | P → Earlier entries / Later entries | Same             | Same            |
| Follow latest transcript              | K → Live                                                                                           | P → Live                            | Same             | Same            |
| Load older saved transcript           | K → Load older history, or Earlier at the top                                                      | P → Load older history              | Same             | Same            |
| Open retained result/diff             | K → Expand result tool-call ID                                                                     | P → Expand result tool-call ID      | Same             | Same            |
| Page retained result/diff             | K → Previous result page / Next result page                                                        | P → same                            | Same             | Same            |
| Close result                          | Escape or K → Close result                                                                         | P → Close result                    | Same             | Same            |
| Inspect runtime context               | K → Runtime context details                                                                        | P → Runtime context details         | Same             | Same            |
| Close runtime context                 | Escape or K → Close runtime context details                                                        | P → Close runtime context details   | Same             | Same            |
| Read original                         | K → Original outputs → Request ID / Tool-call ID → Read original                                   | P → same                            | Same             | Same            |
| Page a partial original               | K → Previous byte window / Next byte window (one 8 KiB stored window; split UTF-8 shown as base64) | P → same                            | Same             | Same            |
| Pin/unpin original                    | K → Pin original / Unpin original                                                                  | P → same                            | Same             | Same            |
| Set original retention                | K → Original retention days → Save retention days                                                  | P → same                            | Same             | Same            |
| Close originals                       | Escape or K → Close originals                                                                      | P → Close originals                 | Same             | Same            |
| Inspect current admission             | Search: Current admission metadata → Preview; Close                                                | P through same Search route         | Same             | Same            |
| Inspect request usage                 | K → Search: Usage → Previous / Next → Open request; Close                                          | P → same                            | Same             | Same            |

## Queue, stop and exit

| Operation                    | Full keyboard                                                                                           | Full pointer                | Minimal keyboard | Minimal pointer |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------- | --------------- |
| Stop task and pause queue    | Escape outside overlays, or K → Stop                                                                    | P → Stop                    | Same             | Same            |
| Stop and continue queue      | Shift+Escape (configurable), or K → Stop and continue queue                                             | P → Stop and continue queue | Same             | Same            |
| Expand/collapse narrow queue | K → Expand queue / Collapse queue                                                                       | P → same                    | Same             | Same            |
| Scroll queue                 | Tab to queue items; arrows, PageUp/PageDown, Home/End                                                   | Wheel over queue items      | Same             | Same            |
| Remove queued item           | K → Remove position                                                                                     | P → Remove position         | Same             | Same            |
| Resume suspended item        | K → Resume position                                                                                     | P → Resume position         | Same             | Same            |
| Resume paused queue          | K → Resume queue                                                                                        | P → Resume queue            | Same             | Same            |
| Quit                         | Ctrl+C or K → Search: Quit                                                                              | P → Search: Quit            | Same             | Same            |
| Exit choice                  | K → Keep running in background / Stop and quit / Cancel                                                 | P → same                    | Same             | Same            |
| Remember exit choice         | Tab to Remember my choice; Space                                                                        | Click Remember my choice    | Same             | Same            |
| Configure exit preference    | K → Search: Quit settings → Ask each time / Keep running in background / Stop and quit → Close settings | P → same                    | Same             | Same            |

Escape dismisses a foreground dialog/browser before stopping work. In the quit
dialog it means **Stop and quit**. Stop does not undo completed effects; Resume
is always explicit. Resuming a queued message after restart still requires
reconciling uncertain effects from work that ran before it, even if that work
was submitted later. See [keyboard details](keyboard.md).

## Search and saved history

| Operation                                 | Full keyboard                                                                                                                                                   | Full pointer         | Minimal keyboard | Minimal pointer |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ---------------- | --------------- |
| Change search scope                       | K → @profiles / @sessions / @settings / @commands                                                                                                               | P → same             | Same             | Same            |
| Select profile, setting or command result | Tab to results; arrows/Home/End; Enter                                                                                                                          | Click result         | Same             | Same            |
| Opt in to captured-text search            | K → @sessions → Search captured assistant entries                                                                                                               | P → same             | Same             | Same            |
| Close search                              | Escape or K → Close search                                                                                                                                      | P → Close search     | Same             | Same            |
| Browse recorded identities                | Search: Recorded identities → Search session titles; Refresh / Previous / Next / Close                                                                          | P through same route | Same             | Same            |
| Read saved messages                       | Recorded identities → select identity → Read messages; Previous / Next / Close                                                                                  | P through same route | Same             | Same            |
| Choose saved admission                    | Recorded identities → select identity → Choose saved admission → select admission → Preview; Close                                                              | P through same route | Same             | Same            |
| Search saved messages                     | Recorded identities → Search saved messages → Saved text query → Search → select result → Read selected; Previous page / Next page / Close                      | P through same route | Same             | Same            |
| Filter saved sessions                     | Recorded identities → Filter recorded sessions → Saved profile ID / Recovery → Apply/Refresh; Clear All; select result → Read selected; Previous / Next / Close | P through same route | Same             | Same            |
| Preview saved reply                       | Recorded identities → select reply → Preview saved reply                                                                                                        | P through same route | Same             | Same            |

Catalogue preferences are separate from execution: select a recorded session →
**Session details** → **Save name / Discard name**, **Pin session / Unpin session**,
**Archive session / Restore session**, or **Read back details**. Tab/Enter and
pointer activation use the same host-owned, identity/revision-bound operations.
**Use current revision** resolves an inspected name conflict; an uncertain save
blocks another change until explicit readback. **Back to library** preserves the
name draft. **Profiles / State / View / Pinned / Order** controls query stored
metadata; pins and archive flags do not authorize, stop, resume or delete work.

**Select sessions** opens the current page only (at most32), initially with no
selection. Click checkboxes or use arrows and Enter/Space; **Select page / Clear
selection**, **Previous row / Next row**, then explicit **Pin selected / Unpin
selected / Archive selected / Restore selected** are shared keyboard/pointer
controls. Completed rows are unselected; conflicts or unknown results require
**Read back selected** before another explicit change. **Cancel remaining** or
closing stops unstarted calls, not a dispatched call or completed siblings.
**Back to library** discards selection; page changes never extend it to unloaded
matches. Bulk edits preserve names and execution and are not an atomic batch.

Global **@sessions** searches saved-session titles through the existing catalogue,
not message bodies. Only the selected category queries its source. The first page
contains at most 32 matches; selecting a result re-reads that query in Library and
selects only the same still-present identity. Missing results remain unselected.
Query changes and closing withdraw pending publication, not remote work already
sent; at most one catalogue read runs with only the newest query queued. Captured
assistant-text search remains a separate explicit opt-in. Neither route attaches,
resumes, submits or replays a saved session.

## Profile and settings actions

Open **Profiles**, then use K/P for every control in the following groups. Field
editing uses Tab/type or click/type; choice lists support arrows and click.
All groups are available in both modes; scrolling a settings viewport is
arrows/PageUp/PageDown or wheel. Search profile settings inspects resolved values
and sources for appearance, Context policy, Skills, indicators and the registered
Runtime context sidebar. Prompt and instruction bodies are hidden in search.
Unavailable or invalid projections are identified instead of inventing stored
values; existing display defaults are labeled.
The Context follow-source field distinguishes requested input from its currently
unavailable effective target. Show section does not focus or edit a field; use Tab
or click within that section. **Search → @settings** finds these same supported
profile fields and opens their value/source inspector without saving or submitting.

Context compaction asks for approval by default and discloses its trigger and
retained-context plan. Saved profile Context policy can select automatic
compaction. Besides model token capacity, reaching the 128-record or 4 MiB
conversation request-cut boundary triggers this same flow, even with unknown
model limits. Declining a cut-limit prompt blocks the request without changing
history; sending an over-limit cut unchanged is not permitted. Preparation can
inspect at most 1,024 records / 32 MiB; aggregate byte sizes are checked before
payloads are loaded, and larger spans remain blocked honestly.
Compaction changes only future request projections, keeping the newest user
message and its entire following assistant/tool continuation span, with paired
calls/results and canonical session/workflow state intact. If that active span
cannot fit, the request remains blocked rather than dropping completed results.
Extension loops/providers use the same planning and consent path, with ordinary
cut limits enforced before dispatch. A next-run boundary stages the checkpoint
and leaves the over-limit current request blocked until the next run.

Full and Minimal share this route. Loading remains responsive; navigation or an
owner change discards a pending lookup. Dynamic model, MCP, grant and reviewer
settings are not yet individual global field results; use their named settings
pages instead.

| Group                   | Actions and route after Profiles                                                                                                                                                                           | Full keyboard | Full pointer | Minimal keyboard | Minimal pointer |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------ | ---------------- | --------------- |
| Profile lifecycle       | Saved profiles; Profile name; New profile name → Create profile / Save as copy; Delete profile → confirm/cancel; Save ALL profile changes; Discard ALL profile changes; Close editor → save/discard/cancel | K             | P            | K                | P               |
| Starter setup           | Create General / Review / Planning starter → Confirm starter grants / Skip starter grants                                                                                                                  | K             | P            | K                | P               |
| Portable transfer       | Portable export preview → Close export preview. Onboarding → Import file path → Import file imports an independent copy; source files are unchanged                                                        | K             | P            | K                | P               |
| Recover draft           | Open profile editor; Read back draft (after an uncertain write)                                                                                                                                            | K             | P            | K                | P               |
| Settings navigation     | Search profile settings → Search fields → matching field → Show section; Models; MCP preferences; Permissions → Grants; Context settings; section toggles                                                  | K             | P            | K                | P               |
| Appearance              | Theme/preset; individual color fields; contrast/text display; context/usage indicators; preview; Save ALL profile changes                                                                                  | K             | P            | K                | P               |
| Sidebar layout          | Sidebar layout → Runtime context / Edit Approval summary: show/hide, left/right, order, expand/collapse, reset local override → Close sidebar layout → Save ALL profile changes                            | K             | P            | K                | P               |
| Workspace rails         | Sidebar layout → Workspace rails → Edit left/right rail → Collapse/Restore, Narrower/Wider → Close workspace rails → Close sidebar layout → Save ALL profile changes                                       | K             | P            | K                | P               |
| Inheritance             | Section source ID → Follow / Freeze / Detach / Inherit; source-order controls; conflict resolution; effective provenance                                                                                   | K             | P            | K                | P               |
| Provider references     | Credential reference / Model reference; configured binding selection; clear local references; inherited/local detail toggle                                                                                | K             | P            | K                | P               |
| Instructions and Skills | Edit instructions; follow/freeze/detach/inherit sources; Skill choices; Preview composed instructions → scroll → Back to instructions                                                                      | K             | P            | K                | P               |
| Context policy          | Warning threshold → Apply warning threshold; Context compaction/boundary/method; Custom summary prompt → Apply summary prompt; Context follow/freeze/detach/inherit                                        | K             | P            | K                | P               |
| Plugin configuration    | Package namespaces and inheritance; Review plugin execution order → JSON list → Apply plugin order to draft                                                                                                | K             | P            | K                | P               |
| Grants                  | Permissions → Grants → select grant → Revoke; refresh/close                                                                                                                                                | K             | P            | K                | P               |

Saved layout changes preserve the focused message draft, including its caret and
selection. After a successful current-profile preference load, the saved sidebar
refreshes independently; a refused sidebar read never replaces the conversation.
Both core modules default to one rail; their side/order/visibility and each rail's
collapsed state and requested width persist in the guarded private profile layout.
The six `profile.sidebar.rail.{left,right}.{toggle,narrower,wider}` actions use
normal focused-button Enter/Space and pointer activation. The selector routes are
`profile.sidebar.module`, `profile.sidebar.rails.open`, `.side` and `.close`.
No drag gesture or new global shortcut is required. Widths are 16–40 cells; Full
keeps 40 content columns, auto-collapsing below 60 columns (68 Comfortable) or
20 rows, and collapsing the right rail first when both minimum rails cannot fit.
See [Workspace rails](keyboard.md#workspace-rails) for restore and narrow-width
behavior. These new rail routes still require native keyboard/pointer qualification
at 40×16, 60×24 and wide two-rail sizes; the pure allocation cases are separate.
Extension top/bottom/side slots compose around this surface; `main-replacement`
bypasses core rails while the independent host controls remain available.

## Providers, MCP, approvals and packages

Each named choice/control below uses K/P in **both Full and Minimal**, including
confirmation and recovery controls. Account/model choices require configuration;
missing capabilities are disclosed, never granted by navigation.

| Group                         | Entry and actions                                                                                                                                                                                                                                                                               | Full keyboard | Full pointer | Minimal keyboard | Minimal pointer |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------ | ---------------- | --------------- |
| Model destinations            | Search: Model destinations → Search configured destinations; select configured destination; Previous/Next destination; refresh configured destinations; list reported models; select destination for draft; Read back draft; Close                                                              | K             | P            | K                | P               |
| Provider login                | Model destinations → Provider login → Claude subscription / ChatGPT / API key / Other providers → account/model/options fields → Save API key or Begin browser login → Finish login; Logout provider / account; Back to model destinations                                                      | K             | P            | K                | P               |
| MCP preferences               | Search: MCP preferences → inherited/local mode; server/tool preferences → apply/clear draft; refresh/close                                                                                                                                                                                      | K             | P            | K                | P               |
| MCP resources and prompts     | MCP preferences → existing server → Connect → Browse contexts → Load contexts; select; Prompt arguments (JSON); Read selected resource / Get selected prompt; separate Deny / Once / Workspace / Always; Previous/Next details; stored UUID and chunk readback; Cancel; Back to MCP preferences | K             | P            | K                | P               |
| File, MCP and package consent | Approvals → select pending operation → disclosure scroll → Deny / Allow Once / Always allow for this Workspace / Always Allow, where offered; Stop current task                                                                                                                                 | K             | P            | K                | P               |
| Command consent               | Commands → disclosure scroll → approve/deny exact command; mode Always ask / Auto-approve / Approve all (danger); reviewer settings; grant revocation; recovery; Stop current task                                                                                                              | K             | P            | K                | P               |
| Context consent               | Context compaction → Once / Decline / Settings; Stop task                                                                                                                                                                                                                                       | K             | P            | K                | P               |
| Managed packages              | Plugins → inspect package → review impact → approve installation/update/removal; enable/disable; drain/cancel removal; refresh/close                                                                                                                                                            | K             | P            | K                | P               |
| Network destinations          | Plugins → network destination settings → edit/set/remove destination                                                                                                                                                                                                                            | K             | P            | K                | P               |
| Optional contributions        | Search → registered command; package view controls; restore default layout                                                                                                                                                                                                                      | K             | P            | K                | P               |
| Onboarding                    | Starter/import/blank selection; provider/model/login; common settings; optional packages; Back/Next; Jump right in                                                                                                                                                                              | K             | P            | K                | P               |

This inventory describes routes, not extra authorization or automatic recovery.
Original retrieval never reruns a tool, a profile switch does not rewrite admitted
work, and unavailable/expired originals are not empty successful results.

### Package configuration in the profile editor

In Plugins, `profile.pluginSettings.review` (Review package settings) reads the
current guarded draft into an editable JSON list.
`profile.pluginSettings.apply` (Apply package settings to draft) validates and
updates that exact draft; a stale preview refuses and requires another Review.
Both are focusable buttons with pointer and Enter activation. Tab moves from the
JSON input to Apply. The existing Save ALL profile changes action publishes the
settings; applying already affects that client's future admissions through its
draft, but does not publish saved settings to other clients or later sessions.
Existing admissions retain their original package settings.
