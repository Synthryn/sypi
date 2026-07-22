# UX doctrine

jardopi has no GUI. The terminal is the whole product, and not everyone who
lands in it lives there: people migrating from GUI apps arrive expecting a
surface that explains itself, uses plain words, behaves the same everywhere, and
survives being resized. This document is the **contract** every component and
extension must satisfy so that experience is delivered mechanically rather than
left to each author's taste. The TUI layer (`core/tui/`) and the shared UI kit
(`core/card.ts`, `core/board.ts`, `core/picker.ts`) implement the contract in
code; this doc says what the contract _is_ and how a reviewer checks it.

Six clauses — wording, discoverability, consistency, responsiveness, input — and
a compliance checklist. Each clause states rules a reviewer can check against a
diff, with real specimens (good and bad) drawn from this codebase.

Read alongside [`docs/extensions-map.md`](./extensions-map.md) §UI kit (the
surfaces) and §Board UI convention (when a board is required). Where this doc
and the UI kit overlap on wording, they are the same rule stated once here and
pointed at there.

---

## 1. Wording — plain language

The reader is not the author. Error text, hints, and empty states are read by
someone who may not know the internals, is often mid-task, and cannot open a
stack trace. Write for them.

**Rules (checkable):**

- **Lowercase, no terminal period.** A notify line is a status receipt, not a
  sentence. `"T-001 created"`, not `"Created task T-001."`.
- **Domain-prefixed, lowercase domain.** Lead with the surface so the line is
  self-locating: `"roster: no authed providers"`, `"md: no markdown files
found"`, `"history: no past sessions found"`. The domain prefix is
  **lowercase** even when the product name is capitalized elsewhere (`atlassian:`
  not `Atlassian:`).
- **Name the thing _and_ the remedy.** An error that says what broke without
  saying what to do is half an error. Use an em-dash to append the fix:
  `"<what happened> — <what to do>"`.
- **No jargon, codes, or blame.** No `EACCES`, no `null`, no internal identifiers,
  no "you did X wrong". State the condition in the user's terms.
- **Active voice, present tense receipts.** `"forgot ${id}"`, `"T-001 → doing"`.

**Patterns (good specimens, verbatim from the tree):**

- `"roster: no authed providers — log in to a provider first"` — domain, plain
  condition, remedy.
- `"effort: needs an interactive UI to pick — use /effort <level>"` — names the
  limitation and the exact fallback command.
- `"no changes — the pattern did not match, nothing to rewrite"` — explains
  _why_ nothing happened, so it does not read as a silent failure.
- `"no env prefix — refused until renamed dev-/test-/prod-*"` — states the rule
  that produced the refusal.
- `"usage: /memory forget <id>"` — a malformed invocation answers with the shape
  it wanted.

**Anti-patterns (real specimens to fix on sight):**

- `"Invalid port."` (`extensions/jardopi-mysql/index.ts`) — capitalized,
  terminal period, no domain, no remedy. Rewrite: `"mysql: port must be 1-65535"`.
- Bare condition with no remedy — `"no bearer token"`, `"no auth"`,
  `"empty query"`. Fine as an internal state; **not** fine reaching the user.
  When one surfaces, add the fix: `"atlassian: not logged in — run /atlassian
to log in"`.
- Product-name casing in the prefix — `"Atlassian: ..."`, `"MCP server board:
..."`. Lowercase the domain token.

**Notify severity (aligned with extensions-map §UI kit):** a success receipt is
one short lowercase past-tense line as `"info"`; a caught `Error`'s message is
surfaced **verbatim** as `"warning"` (so the throw site owns the wording — apply
these rules there); a usage/validation reply is `"error"` or `"warning"`. A
notify is never a substitute for a board (§Board UI convention).

---

## 2. Discoverability

Nothing interactive is a blank pane. The user must always be able to see, on the
surface itself, what it is and what to press — never having to guess or read
source.

**Rules (checkable):**

- **Every interactive surface renders a key legend.** A board, picker, or dialog
  that accepts keystrokes shows, in its footer, every key it honors. A surface
  that reacts to a key it does not advertise fails review.
- **First-run and empty states explain, never blank.** When a surface has no
  rows yet, it renders a line naming what the surface is and what to do to
  populate it — not an empty box. `"no checkpoints yet"`, `"no active agents"`,
  `"no subagents this session"` are the floor; better still names the next
  action.
- **The legend is part of the component, not the caller.** Collapsible content
  carries the standard `EXPAND_HINT` (`"ctrl+o for full output"`, `core/card.ts`)
  automatically; a card with hidden payload and no hint is a bug in the card, not
  the extension.

**Specimen (the shape to copy):** the `/tokens` composition view
(`extensions/jardopi-context/view.ts`) renders a labelled legend with a footer
key row even before the user moves the cursor — the surface teaches itself.

---

## 3. Consistency

One surface, one format. A user who learns a legend on one board must read every
other board for free. Divergence is a defect even when each variant is
individually fine.

- **One legend / hint-row format.** `key action · key action · q/esc close`:
  lowercase, `·` between items, key then a one-word verb (no `:` and no `=`
  between them), movement written `↑↓`, always ending in the escape hatch —
  which **leads with the mobile-reachable `q`** (a universal close, translated to
  Esc centrally, since a soft/iOS keyboard cannot reach Esc): `q/esc close` for
  boards, `q/esc cancel` for linear flows, `q/esc back` for a drill-in. Canonical:
  `"↑↓ move · enter preview · v cycle view · q/esc close"`. Non-conforming reals
  to migrate: `"enter: submit · esc: cancel"` (drop the colons, lead with `q`),
  `"Agent roster picker: enter=use · b=bg task · e=edit · esc"` (drop the `=`,
  drop the sentence prefix, close with `q/esc close`).
- **One confirm/cancel idiom.** Affirmative on `enter`, escape on `q`/`esc`,
  stated as `enter <verb> · q/esc <verb>`: `"enter save · q/esc discard"`,
  `"enter submit · q/esc cancel"`. `q`/`esc` always aborts without side effect; it
  is never repurposed for a positive action.
- **One Toast/notify wording style.** The §1 wording rules are the single style;
  there is not a second one for toasts.
- **One way to display, period.** Cards, boards, and pickers come from the UI kit
  (extensions-map §UI kit); a local reimplementation of a kit surface is banned
  (L1). If two surfaces show the same kind of thing, they use the same component.

---

## 4. Responsiveness

Made normative from the primitives (`core/tui/`): a component is not done
until it has defined behavior at every terminal width. The layer makes the
crash class impossible by construction; the doctrine makes the _quality_ at
narrow widths a review gate.

**Rules (checkable):**

- **Components define their own narrow behavior.** Every component states what it
  does when squeezed — which columns drop, what truncates, what stacks. "Looks
  fine on my terminal" is not a defined behavior.
- **Columns collapse, they do not overflow.** Horizontal composition uses
  `hstack`'s declarative `collapseBelow` breakpoint (`core/tui/layout.ts`): below
  it the row degrades to a vertical stack at full width. Side-by-side layouts
  (diff, map+legend) declare the breakpoint; they never assume the wide case.
- **No fixed-width assumptions.** No hardcoded pad-to-N, no hand-measured column
  math. Measure through the layer (`visibleWidth` / `truncateToWidth` /
  `sliceByColumn`, re-exported from `core/tui`), never by counting characters —
  ANSI and wide glyphs make character counts wrong.
- **20-column floor.** Behavior is defined and legible down to 20 columns: cells
  truncate with an ellipsis, widths floor at zero, nothing garbles, nothing
  throws (`core/tui/layout.ts`). A component that assumes more than 20 columns
  states it and degrades gracefully below.
- **Every custom surface mounts through `tuiComponent`.** The boundary clamp
  there (`core/tui/component.ts`) is what makes an over-wide line impossible;
  raw `ctx.ui.custom` builders that skip it are a defect.

---

## 5. Input

Keyboard-first, always. The keyboard is the baseline every surface must be fully
operable from; anything else is additive and may be absent.

**Rules (checkable):**

- **Keyboard operates everything.** Every action a surface offers has a key,
  advertised in the legend (§2). No action is mouse-only.
- **Per-item expansion is keyboard-driven.** Collapsible content expands
  the _focused_ item via keyboard focus cycling — not only a global toggle. The
  global expand-all (`a`, or the `ctrl+o` chord) remains, but a board of many
  items must let the user expand one without expanding all.
- **Mobile-reachable keys lead.** A soft/iOS keyboard cannot reach Esc, and
  chords are awkward — so every board close **leads with `q`** (a universal
  close, translated to Esc centrally): legends read `q/esc close`, never `esc
close` alone. A multi-key chord (`ctrl+o`) always earns a single-key
  alternative (`a` expand-all) that the legend advertises first.
- **Mouse is additive-only — two keyboard-first routing paths.** Mouse
  support always duplicates a keyboard path that already works; it never
  introduces an action the keyboard cannot reach, and never routes over the
  inline transcript (scrollback is unaddressable). A **full-height** overlay
  owns the screen and takes the any-motion path — wheel scroll, hover-highlight,
  click-select. A **centered** board (what most boards mount as by default) MAY
  opt into **click-only tap-select**: a tap selects the row under it, using
  click-only tracking (`1000h`+`1006h`, no motion reports) so native scroll and
  text selection stay intact. Both stay keyboard-first with mouse as an additive
  aid. Enable tracking on show, disable on dispose.

---

## 6. Compliance checklist (PR review)

A UI-carrying change is not done until each box is true. `-` = not applicable
with a one-line reason.

- [ ] **Wording** — every user-facing notify/error/empty line is lowercase, no
      terminal period, domain-prefixed, and names both the condition and the remedy;
      no jargon or internal codes.
- [ ] **Legend** — every interactive surface renders a key legend in the
      canonical `key action · … · q/esc close` format (close leads with the
      mobile-reachable `q`); no honored key is unadvertised.
- [ ] **Empty state** — no interactive surface can render blank; the empty/first-run
      case names what the surface is and what to press.
- [ ] **Consistency** — legend, confirm/cancel idiom, and notify style match the
      one canonical form; the surface is a UI-kit component, not a local
      reimplementation.
- [ ] **Responsive** — narrow behavior is defined; columns use `collapseBelow`;
      no fixed-width/hand-measured math; legible and non-throwing down to 20 columns.
- [ ] **Boundary** — every custom surface mounts through `tuiComponent` (width
      clamp + memo).
- [ ] **Input** — keyboard operates every action; close leads with the
      mobile-reachable `q`; per-item expansion is keyboard-driven; any mouse support is
      additive-only — full-height overlays take the any-motion path, centered boards may
      opt into click-only tap-select.
