# sypi-theme

Owns the shipped theme library, where it lands on disk, and which member of it a
terminal gets. 28 visual identities ship (`BUILTIN_THEME_IDENTITY_COUNT` in
`library.ts`), each with light/dark and reduced-colour siblings on disk, led by
the Synthryn-branded default. `/theme` opens a centred board that previews live
as the cursor moves and restores the starting theme on cancel; `/theme <name>`
applies one directly.

**Components name a role, never a colour.** The vocabulary is the host's own —
`accent`, `error`, `toolDiffAdded`, `syntaxKeyword`, the six `*Bg` surfaces, and
the rest, 50 roles in all — and a theme answers every one of them. There is no
generic `surface` role: the interface only ever paints a _named_ surface
(`userMessageBg`, `toolErrorBg`, …), so a generic one would be a second home for
the same pixels. `literals.ts` scans every tracked source file that ships — all
of it except tests, the vendored tree, the repo's own tooling, and the theme
domain itself — for a hex, a colour function, or an SGR colour escape, and both
the suite and `check:static` fail on any hit. That check is the reason a theme
can be a data file.

**A theme that cannot express a role does not load.** `theme-file.ts` refuses a
missing role, an unknown role, a dangling or circular variable, and a malformed
value — naming every missing role in one message rather than one per restart.
Nothing substitutes a default for a role, because the failure that hides is a
destructive-action prompt rendering as ordinary text. When the applied theme
will not load, the session says so and points at `/theme`; it never swaps one in
silently.

## Deriving a terminal palette from a web brand

`brand.json` holds the brand tokens as published: indigo grounds, lighter
violets, terracotta accents, warm neutrals. Those are values chosen against a
white page. A terminal background belongs to the user, so the tokens are not
pasted — `derive.ts` reads each token's **hue** and solves for a new colour at a
stated CIELAB lightness, carrying as much of the brand's chroma as the sRGB gamut
allows. A recipe is therefore a lightness plan (`recipes.ts`), and the brand
survives as hue while lightness moves to wherever the terminal needs it.

Dark plans hold every primary role at or above L\* 64 and light plans at or below
L\* 45 — the lightnesses those roles need to clear 4.5:1 against the extremes of
the background range the theme declares.

Three hues leave the brand, each for a stated reason: caution and danger are
rotations off the accent so a warning is not the brand's own colour, and success
needs a hue the brand does not contain. That last one is _solved_, not chosen —
`solveSuccessHueShift()` searches for the rotation whose worst-case separation
from both danger and the brand violet is largest, under normal vision and all
three dichromacies. The suite re-runs the search and fails if the answer moves.

Regenerate after a recipe change:

```
npm run gen:themes
```

The suite compares every derived theme against its recipe, so hand-editing one
is a test failure rather than a shortcut.

## What gets measured

`library.json` is the manifest. Each theme declares its family, its colour
depth, and — the load-bearing part — **the darkest and lightest terminal
background it promises to be readable on**. `audit.ts` holds every theme to its
own declaration:

- **Contrast**, computed against both ends of the declared range, with a floor
  per role class: 4.5:1 for text carrying meaning, 3:1 for deliberately quiet
  text and for glyphs whose colour _is_ the information, and a visible-at-all
  floor for pure decoration. Text painted on one of the theme's own surfaces is
  measured against that surface instead.
- **Colour-blind separation** for the pairs a reader must tell apart — added
  versus removed, attention versus danger, success versus danger. Each is
  simulated under protanopia, deuteranopia and tritanopia (Machado et al. 2009
  matrices) and must stay 22 ΔE apart in every one, _and_ differ in brightness by
  at least 1.3:1 so the distinction survives a monochrome terminal. Hue alone is
  never allowed to carry it.
- **Degradation.** The host quantizes a 24-bit theme itself on a 256-colour
  terminal, so the pairs are re-checked after quantization — a palette that only
  separates at 24-bit is honest on hardware we chose, not the user's. The suite
  also pins this domain's quantizer against the host's own renderer, so the two
  cannot drift.

A theme may waive a category in the manifest, but only with a written reason:
`maple` ships unchanged by decision and waives separation, and its `waiver` field
records exactly which readers that costs.

At 16 colours there is nothing to measure — the palette belongs to the terminal.
Those themes are held to slot distinctness instead: every role resolves to an
index inside 0–15, and no pair a reader must tell apart shares a slot.

## Selection and on-disk layout

Colour support is read from an environment **passed in**, never from ambient
`process.env` inside the detector — a detector that reads the world directly
answers differently on a machine where the variable is unset, which is a bug that
only reproduces somewhere else. `detectDepth` treats an unset `COLORTERM` as
"do not risk 24-bit" (SSH drops it); `detectFamily` reads `COLORFGBG` and
defaults to dark. The global Settings choice wins when available; profile files
never own appearance.

Themes are seeded write-if-absent into `<state>/themes/`, so a hand edit there is
permanent, then mirrored into the host's own themes directory — a derived copy,
overwritten from the sypi one on every session. Author your own by dropping a
file into either directory; `theme.schema.json` is the published contract and is
generated from the role vocabulary, so it cannot drift from what actually loads.
