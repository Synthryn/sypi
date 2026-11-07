# Message submission shortcuts

The `sypi` command accepts either `--submit-key enter` or
`--submit-key control-enter` when launching the UI. When omitted, Enter is the
submission key.

```sh
sypi --state-directory /path/to/private-state --workspace /path/to/project
sypi --state-directory /path/to/private-state --workspace /path/to/project --submit-key control-enter
```

The state directory must be pre-created with mode `0700` outside the workspace.
The same option applies when attaching to an existing private runtime.

With the default `enter` setting, Enter submits and Ctrl+Enter remains a
compatible submit shortcut. With `control-enter`, Enter inserts a newline and
Ctrl+Enter submits. Shift+Enter inserts a newline in either mode.

The shortcut applies while the message editor is focused. Pointer activation and
normal focused-button activation of **Send** remain available. Pasting or
expanding and collapsing a long draft never submits it. The choice is local to
that UI launch; it does not persist to profiles or change later launches.

In Full and Minimal, incoming assistant text and terminal resizes preserve the
message draft, caret and selection. Large multiline Unicode pastes remain drafts;
slash-looking lines inside pasted notes do not execute commands. Expanding the
draft does not send it; one explicit submission sends the complete draft once.

## Composer height

`--composer-max-rows 6` lets the message editor grow to at most six rows before
scrolling its draft. The default remains three rows. The limit is a positive
safe integer, local to this UI launch in both Full and Minimal, including when
attaching to a runtime; it is not saved to a profile. The editor grows only as
wrapped draft content needs it. Reserve enough terminal space for conversation
and controls; large limits do not guarantee space in short terminals.

This does not change the draft character limit, large-draft expansion/collapse,
submission key, admitted work or runtime permissions.

## Global search

Ctrl+P opens the same global Search chooser in Full and Minimal without submitting
or clearing the message draft. Use `--search-key 'Control+G'` to select a different
SyTUI keymap shortcut for this UI launch, including when attaching to a runtime.
It does not persist to profiles. The terminal must deliver the chosen keys;
Search remains available by pointer (Full's top-bar **Search** button; Minimal
has no toolbar or Menu button, so Ctrl+P is its way in) and focused-button activation.

Search and `--stop-continue-key` are validated together. Duplicate, malformed,
reserved composer/navigation shortcuts and key-sequence prefixes are rejected
before workspace startup, independent of option order. For example,
`--search-key 'Control+G' --stop-continue-key 'Control+P'` moves Search to Ctrl+G
and deliberately assigns Ctrl+P to Stop and continue. A search shortcut does not
approve commands or run a selected result automatically.

Choosing a profile waits for its editor draft to load before switching; it does
not save or discard profile changes or clear the message draft. `@settings`
lists available profile fields for inspection without applying edits.

The shared chooser is also the command palette: `@commands` finds Session,
Recorded identities (the saved-session library), Profiles, Plugins and MCP
preferences without browsing their panels. `@settings` opens the selected
profile field for inspection. Session, Plugins, Profiles, Usage and Quit are
palette commands too. Navigation does not submit a model request.
Commands with the same name disclose their package owner and description;
choose that identity explicitly rather than assuming the first result is yours.
Escape dismisses Search before it can stop background work and restores the
control that opened it, including the focused editor for the keyboard shortcut.

Native palette journeys cover these destinations by keyboard and pointer in
Full and Minimal, alongside the command picker's ambiguous-identity regression.
This is navigation evidence, not qualification of every action inside each view.

## Quitting

In Full and Minimal, Ctrl+C or the **Quit** palette command (Ctrl+P, `@commands
Quit`) exits immediately when no work is active
or queued. Otherwise the host asks: **Keep running in background**, **Stop and
quit**, or **Cancel**. Tab/Shift+Tab moves between choices and the **Remember my
choice** checkbox; Enter/Space activates the focused control. Pointer activation
is also supported. Escape selects **Stop and quit** while no decision is pending.
Stop and quit uses Escape's full-stop semantics, pauses the queue and waits for
the runtime to confirm completion; it does not use stop-and-continue.

**Remember my choice** persists the selected background/stop behavior for this
private state directory. Open **Quit settings** to change it or restore **Ask
each time**. A second Ctrl+C does not force past the dialog. Select a choice,
cancel, or configure a remembered choice instead. No new forced-quit shortcut is
introduced. A terminal closed externally (or SIGKILL) cannot show a dialog.
Reopening with the same state directory reattaches to the continuing runtime;
it never automatically resumes interrupted or suspended work.
An unattended headless runtime exits after 30 seconds without attached clients,
active work or runnable queued work; reconnecting resets that idle timeout.

## Queue and stopping work

Full and Minimal show the shared runtime queue above the message composer, including
work admitted under profiles not currently displayed. Rows show FIFO position, origin
profile and queued, running, paused or suspended status. Below 60 columns, **Expand queue**
opens the list from its count. The list has a bounded height even in short terminals,
preserving the composer and conversation. Focus **queue items** and use Up/Down,
PageUp/PageDown or Home/End to scroll; mouse-wheel scrolling is also available.
Tab to visible row **Remove** / **Resume** buttons and activate with Enter or Space,
or click them. Resume revalidates a suspended item's original selection;
a refusal stays visible and never sends the item automatically.

Escape first dismisses the active dialog or browser; it does not stop work behind one.
Otherwise Escape stops the running task and pauses the queue, preserving context and
completed results. Type a new message and submit normally to continue the conversation:
it runs ahead of older paused entries without resuming them. **Resume queue** explicitly
releases those older entries; **Remove** discards them. Shift+Escape instead stops and
continues the queue. Configure that shortcut with
`--stop-continue-key 'Control+Shift+X'`, using SyTUI keymap notation.
Terminals must report modified Escape distinctly to use the default shortcut.
The configured stop-and-continue shortcut takes precedence over focused composer
editing bindings, but still does not act behind a modal or another workspace view.
Escape, Enter, Ctrl+Enter, Tab, Shift+Tab and F4 are reserved for stopping,
submission, navigation and draft expansion; conflicting shortcuts (including aliases
or key-sequence prefixes) are rejected with a configuration error.

Resumed work waits for incomplete submissions that first started before it, not
merely submissions admitted before it. A later-started resumed item does not block
fresh requests from the work that overtook it; once that work completes, the resumed
item sees its completed exchange once.

Child file consent retains the child execution as the decision target. Escape or
**Stop** still targets its parent task and stops the associated child work in
both Full and Minimal.

Admission acknowledgment clears only the submitted, unchanged draft, so another message
can be entered immediately. A disconnected or uncertain submission keeps the draft.
The runtime has one global provider-turn slot, disclosed with the queue. Single-controller
mode, when selected, also displays its controller; other clients do not gain admission authority.
Reopening never automatically resumes suspended queued items.

Minimal (`--ui minimal`) and Full render their presentation surfaces with
`@sytui/react`, retaining their distinct layouts. Both use
the same submission and transcript-navigation state logic. Native controllers
still own focus, editing and scrolling. React commits and navigation preserve
the draft and the selected captured-entry anchor. Escape keeps its existing
modal-first, targeted Stop behavior.

**Earlier entries** at the top, or **Load older history** (Tab then Enter/Space),
loads a bounded page of saved conversation text for the current profile/session.
The initial boundary uses canonical saved-message metadata, not synthesized run
status rows. Saved-message paging seeks a display-only index, so tool-result
volume does not increase the rows examined per page.
The selected entry stays anchored while older entries are prepended. Only three
history pages (eight text parts of at most 4096 bytes each per page) retain text;
**Later entries** refetches evicted newer pages, and **Live** returns directly to
the captured tail. Streaming does not move a saved-history reading anchor.
Transcript blocks are drawn as chat cards: your message in a raised card, each
tool result as a compact card (status icon, outcome, file name with added/removed
counts, and the **Expand result** control inside the card), and replies on the
canvas with markdown headings, lists, inline code and links. A turn that is still
running shows a spinner line. Closed fenced code blocks and `diff` blocks become
cards with a language label and a **Copy block _n_ of _speaker_** control (Tab then
Enter/Space, or click); it copies exactly the block's text through the same OSC 52
clipboard path as the retained-diff copy and reports that the write was sent, not
that it was accepted. Cell routes keep the cards as box-drawing borders and status
glyphs; no information depends on color.
Saved text uses the generic transcript renderer, never historical plugin code or
tool execution. Tool originals use their separate retained result controls.
This pager reads canonical user/assistant text only; older tool/plugin publication
rows outside the captured window are unavailable here, not reconstructed.
Missing evidence, expired cursors, disconnected or changed identities show
**Older history unavailable**, not an empty-history claim. Cursors expire on
runtime restart/profile selection changes and after the runtime's bounded
256-position cursor cache evicts them.

The shared React profile editor loads on first navigation; programmatic callers
must await `prepareProfileEditor()` before its synchronous factory. Opening it
does not save a draft. Retained callbacks cannot edit a replacement profile or
session. Model and MCP preferences, grants and settings search are React Dialogs
drawn by the editor itself.
Programmatic Minimal workspace callers must await
`prepareMinimalPresentation()` before calling the synchronous presentation or
shell factories; unprepared Minimal construction throws.

Every workspace destination (Session, Settings, Search, Plugins, Usage, the
saved-session library and the rest) is a React view embedded in the application's
single React root; this does not change runtime admission, permissions or
persistence.

## Settings

At 100 columns or wider the profile editor opens as the **Settings** shell: a
26-column navigation list (General, Appearance, Layout, Profiles, Models &
accounts, Tools & MCP, Keybindings, Privacy) beside the selected page, with
**Search** and **Close** in the header. Appearance shows each theme as a card with
a swatch preview; selecting one previews it immediately but only
**Save changes** (Ctrl+S, gated exactly like the button) publishes it, and
**Reset all** restores the saved profile. Tab/Shift+Tab or the pointer reach
every control.

Narrower terminals, and compact heights, keep the stacked profile editor with the
same controls. At 60 columns or fewer its header uses two rows: Preview, Search
and Close above Models, MCP and Grants. These controls remain available
by pointer or Tab followed by Enter without publishing or discarding the draft.

Profile edits are drafts for the client that made them. That client's next
message already uses its unsaved draft, which **Preview composed instructions**
shows exactly. Other clients and later sessions keep using the saved profile
until **Save ALL profile changes**. Messages already sent or queued keep the
instructions and settings captured when they were admitted; editing never
rewrites running work.

Settings search includes **Requested model effort**, **Requested model thinking**
and **Requested thinking budget**. Values come from the current profile draft
and its provenance, validated against already loaded configured-model metadata.
They are requested settings, not proof of provider application or entitlement.
Unsupported controls and missing/invalid metadata remain explicit. Inspection
does not query a provider or change the draft; exact-field focus is still
unavailable, and **Show section** opens the existing model-reference section.

Appearance settings expose **Previous/Next registered layout** for currently
eligible plugin layouts. **Place layout left/right**, **Move layout earlier/later**
and **Hide layout** edit this profile draft through the same controls for pointer
and keyboard. Save ALL publishes; Discard restores saved preferences. Retired or
replaced registrations must be selected again before editing. Hiding a layout
never uninstalls its package or grants authority. The JSON control remains for
advanced placement; independent rail sizing is separate.

**Expand layout module** / **Collapse layout module** changes only the selected
extension module's body, retaining its host-owned title and placement. Tab to a
control and press Enter/Space, or click it. Expansion is saved with the profile
layout; moving a module keeps its expansion preference. Disabling a package hides
its modules without erasing preferences or hiding other packages. Re-enabling
restores them. Below 60 columns or 20 rows, extension side rails automatically
collapse without changing saved layout or restricting the central workspace.

### Workspace rails

Open **Profiles → Sidebar layout → Workspace rails**. Tab/Shift+Tab selects a
control; Enter/Space activates it, or click it. **Edit right rail** / **Edit left
rail** selects the independent rail. **Collapse/Restore left/right rail** retains
its contents and requested width. **Narrower/Wider left/right rail** changes the
requested width by one cell (16–40 cells, default 20). Close the nested dialogs,
then **Save ALL profile changes** to persist; Discard restores the saved layout.
Widths must be integer cell counts from 16 through 40; invalid saved or imported
sidebar layouts are rejected, not silently normalized.
Escape closes Workspace rails before Sidebar layout, never cancelling work behind it.
If a saved sidebar is invalid, **Reset private layout override** repairs only the
sidebar. The editor reloads the saved name, instructions, Skills and appearance
inputs; further edits and Save retain that original profile content.

The sidebar editor switches between **Runtime context** and **Approval summary**
with **Edit Approval summary** / **Edit Runtime context**. Its module menu changes
visibility, side, order and expansion independently. Both default to one left rail;
old layouts keep both on their existing side until explicitly moved.

Full reserves at least 40 columns for conversation/composer and host approval
surfaces whenever the host region is at least 40 columns wide. Extension side
slots take their space first; rails are allocated within the remaining host.
Rails shrink before that space does. Below 60 host columns (68 with Comfortable spacing), or below
20 rows, both auto-collapse into the existing compact view. If two 16-cell rails
cannot fit alongside those 40 columns, the right rail auto-collapses first.
Empty rails consume no space. Resizing back restores saved widths and visibility,
not explicitly collapsed rails; no resize edits preferences, draft or session state.
The documented narrow qualification target is 40×16; smaller terminals cannot
provide the 40-column minimum. Minimal keeps its compact presentation.
Below 20 rows, the host omits decorative branding and the persistent model/context
summary lines to leave room for conversation and approvals. Model controls and
Runtime context details remain available; destination-change warnings remain visible.
Approval views with fewer than 20 content rows keep decisions pinned below the
scrollable disclosure. Focus **approval details** and use Up/Down, or use the mouse
wheel over the disclosure, to inspect the complete requested action before deciding.

Plugin top/bottom/side regions continue to compose around the session surface;
a `main-replacement` layout bypasses core rails and retains the independent host
approval/Stop/Restore controls. Restoring core reuses the saved rail preferences.

The Context section and **Context follow source ID** search result show the
current draft's actual source: live follow, frozen snapshot or local/configured.
Typing a different source ID is only a requested target until **Context follow**
is applied; inspecting or searching never applies it. Freeze retains the current
resolved policy without continuing to follow the source. Save ALL persists the
draft; another client's unsaved draft is separate. A peer without source
provenance reports it unavailable rather than treating typed input as current.

## Plugin commands and execution order

In **Search**, type `@commands review` or `/review` to find eligible commands.
Submitting an unambiguous registered `/review <text>` from the composer invokes
that exact command with the text as its argument, instead of sending it to the
coding model. Duplicate names open the picker with the argument retained and show
package owners and descriptions; click a registration, or Tab to the results and
use Up/Down and Enter. Home/End select the first/last displayed result;
search ranking, not package discovery order, determines that display order.
SyPi invokes the exact registration and revision. Removed or disabled registrations cannot run from
retained choices.

In Profiles → **Plugin configuration**, choose **Review plugin execution order**.
The editor shows resolved order and duplicate/unavailable-package conflicts.
Edit the JSON package list (`[{"origin":"example","packageId":"reviews"}]`) and
choose **Apply plugin order to draft**. Unlisted eligible packages follow in
deterministic identity order. The order belongs to the profile's inheritable
plugin configuration; **Save ALL profile changes** persists it and Discard
restores the saved order. New admissions use the edited draft for that client;
already admitted work keeps its captured order. Reordering grants no authority
and does not enable missing packages.

Editing the Request ID or Tool-call ID while an original read is pending
(including its lifetime lookup) invalidates that read, even if the text is changed back. It never triggers a
replacement read automatically; choose **Read original** again. Pinning an
already displayed original remains bound to that displayed original, not newly
typed input.

## Retained tool results and file diffs

Full and Minimal show file edits collapsed in the transcript with the file name
and added/removed line counts. **Expand result _tool-call ID_** reads the retained
original; it never reruns a tool or reads today's file. Tab to the button and
press Enter/Space, or click it. File edits use the public SyTUI Diff view.
Credential-like assignments, recognized provider keys, and PEM private-key spans
are redacted before the diff original is stored. Private-key detection uses the
complete before/after text before assignment redaction, even when a key follows
`secret=` or unchanged delimiters are outside the hunk. Multiline credentials
preserve line positions so ordinary lines and hunk counts remain accurate.
Unconfirmed tool outcomes are
labeled **outcome unknown**, not failed.

The viewer materializes at most **80 logical lines** per page, or fewer to fit
the terminal (`rows - 16`, minimum one). Larger diffs paginate with **Previous
result page** and **Next result page**, available by keyboard and pointer.
At 120 columns or wider, diffs default to side-by-side. **Use unified** /
**Use side-by-side** selects a preference; narrower terminals always use unified.
Layout switches and resizing preserve the patch-line and horizontal location.
**Previous hunk** / **Next hunk** select a hunk; while the diff is focused,
`[` / `]` do the same. Hunk navigation resets horizontal paging.
**Left** / **Right** reveal long lines and filenames in grapheme-safe windows,
measured in terminal cells so double-width Unicode tails remain reachable.

**Copy patch** sends the complete
retained patch, not just the visible page or decorative line-number gutters.
**Copy new hunk source** sends only the new-side source fragment of the hunk
selected by the patch-line position, without +/- markers, headers or gutters.
It is not a complete file: unchanged lines outside the hunk are not retained.
Fragment lines are joined with LF, without an added trailing newline.
Both buttons work by pointer or Tab then Enter. Native text selection remains
available on displayed diff content. Clipboard writes use the terminal's OSC 52
path only after an explicit copy action; SyPi never reads the clipboard.
Terminal acceptance cannot be confirmed: the viewer says **acceptance
unconfirmed**, not “copied”. Unsupported terminals may ignore the request.
Rejected/oversized writes show **nothing copied**; removed controls are disclosed.

**Close result** or Escape returns focus to the composer without changing its
draft. Changing the displayed profile/session withdraws the old result.

Expired originals, unavailable originals, retrieval failures and truncated
previews have distinct messages; none means an empty result. Older peers without
range retrieval can show only the retained truncated preview. When range
retrieval is available, the viewer retrieves the stored JSON bytes before
displaying the paginated diff. Retention and current permission checks still
apply to every read.

### Command original limits

Command originals retain at most 64 KiB of redacted UTF-8 text per stream
(stdout and stderr), before JSON escaping. Configured command-output capture
limits may be smaller. Redaction and control escaping happen before storage
truncation; model results carry at most 8 KiB per stream and reference the stored
original when truncated. These limits do not cause another execution.

An interrupted command or a storage/capture limit produces a partial original,
not a complete-output claim. Original preview and range responses add
`captureStatus: "partial"` and `storageLimitBytes: 65536` for these records.
The existing range `partial` and `final` flags still describe the requested
range within the stored bytes, not whether capture completed. Expired partial
originals preserve capture metadata; revoked access returns unavailable without
disclosing the original or its metadata. A runtime crash before publication or
a failed storage write can leave the original unavailable; neither permits replay.

Both original-output views show capture interruption/limits independently of
preview or byte-window pagination, including after expiration. Reading every
stored byte does not make an interrupted capture complete. Unterminated quoted
credentials and private-key blocks are redacted through the end of captured
output before storage.

Inactive originals expire after seven days by default. Trusted clients can
configure this via `client.originals.settings.get/set`; active/queued references
and durable pins protect retained bytes. Expiration removes original bytes,
not journal receipts or transcript history.
