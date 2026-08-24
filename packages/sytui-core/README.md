# @sytui/core

Owns the framework-neutral semantic host, immutable values, lifecycle, and
recovery reference path. It may depend inward on `@sytui/spec`; it never owns a
TTY, framework lifecycle, or terminal byte encoder.

P0-04 provides the first host-owned semantic boundary: `SemanticHost` validates
and canonicalizes a complete `SceneSnapshot`, checks session generation and
base revision, and publishes an immutable committed revision only after every
check succeeds. A rejected candidate returns a typed redacted error and leaves
the previous state and invalidation epoch unchanged.

P0-06 adds the native-free `MemoryHost`, `MemoryTerminal`, and
`FaultingWriter` reference path. `MemoryHost` keeps scene admission separate
from output, tracks the writer-accepted baseline, stops at backpressure,
enters `desynchronized` after uncertain partial progress, and repaints the
complete committed scene during recovery. `FaultingWriter` can short-write at
exact offsets, return deterministic backpressure, fail, or cancel, while the
memory terminal records only accepted bytes. No state is called `presented`.

The headless path is deterministic and terminal-free. A consumer can create
and open the reference host without a TTY:

```ts
import { createMemoryHost } from "@sytui/core";

const host = createMemoryHost(1n, {
  viewport: { columns: 80, rows: 24 },
});
const opened = host.open();
if (!opened.ok) throw new Error(opened.error.code);
```

Pass a validated `SceneSnapshot` from an authoring or renderer package to
`replaceScene`, then call `render` (and `drain` when a writer reports
backpressure). `FaultingWriter` is available for deterministic recovery tests;
it is not required by a normal consumer.

All lifecycle, writer, resize, cancellation, desynchronization, recovery, and
cleanup outcomes are returned as typed results. The memory terminal is a
bounded byte surface used as a correctness oracle; it is not a terminal
adapter or a claim about physical paint.

The package remains framework-neutral and terminal-free. Its retained host
keeps focus, hit-map, lifecycle, and bounded scheduling state separate from
framework callbacks, terminal sessions, and renderer behavior, which arrive in
later PLAN phases behind this admission boundary.

`AccessibilityBridge` is an optional, versioned semantic projection. It validates
fresh actions and resync messages without owning input, rendering, scheduling,
PTY, SSH, or a native accessibility API.

## Bounded virtual lists

`VirtualList` materializes only the visible fixed-height rows plus bounded
overscan. It is headless and keyed, so application state stays in the source
while the materialized window can be lowered through the canonical renderer:

```ts
import { VirtualList, renderVirtualList } from "@sytui/core";

const list = new VirtualList({
  source: {
    count: 10_000,
    getKey: (index) => `row-${index}`,
    getItem: (index) => `item ${index}`,
  },
  viewport: { columns: 80, rows: 24 },
});
const result = renderVirtualList(list, (window) => createScene(window), {
  viewport: { columns: 80, rows: 24 },
});
```

The source, viewport, overscan, row height, keys, and materialized capacity are
bounded before rows are exposed. Scroll, resize, source updates, and explicit
invalidation return typed results and monotonic window revisions.

## Typed themes

Use `defineTheme` to preserve literal token and glyph names, then bind the
canonical compiler with `createThemeProvider`:

```ts
import { DEFAULT_THEME, createThemeProvider, defineTheme } from "@sytui/core";

const theme = defineTheme({ ...DEFAULT_THEME, id: "app-theme" });
const provider = createThemeProvider(theme);
const result = provider.compile({
  utilities: `fg-${provider.token("accent")} bg-surface`,
});
```

`token` and `glyph` are assignable string references for style and semantic JSX
props. The helpers only provide authoring types and immutable theme values;
resolution and validation remain in the core style compiler.

Themes are cloned and recursively frozen at both helper boundaries. A provider
therefore owns an immutable snapshot even when its caller supplies a mutable
theme object; nested recipes, variants, predicates, and style patches cannot
change after construction.

## Render diagnostics

Pass `metrics: { now }` to `renderScene` for opt-in stage timings. When `now` is
omitted, metrics use the monotonic `performance.now()` clock rather than wall
time. An injected clock must return finite numbers; backward readings are
clamped to the previous reading, and a throwing or non-finite clock returns a
typed render failure instead of escaping the render boundary. Metrics are
diagnostic only and never change frame output.

## Bounded scene render cache

`createSceneRenderCache` is an opt-in, app-owned cache for repeated renders of
the same scene and render options. It retains complete immutable render results,
uses a least-recently-used policy, and rejects an unbounded `maxEntries`
configuration. The cache re-admits every caller-owned scene before looking up a
result, so mutating a scene cannot return a stale frame:

```ts
import { createSceneRenderCache } from "@sytui/core";

const cache = createSceneRenderCache({ maxEntries: 64 });
const options = { viewport: { columns: 80, rows: 24 } };
const first = cache.render(scene, options);
const next = cache.render(scene, options);
if (!first.ok || !next.ok) throw new Error("scene render failed");
if (first.value !== next.value) throw new Error("render cache did not reuse the frame");
```

`cache.size` is always at most `cache.maxEntries`. `cache.stats` is a frozen,
typed snapshot with cumulative `hits`, `misses`, `evictions`, and `bypasses`.
Calling `clear()` removes retained frames without resetting those counters;
use it when application-owned state outside the scene (for example, a custom
surface registry) changes. Diagnostic metrics and custom-surface registrations
intentionally bypass reuse, so callers can observe fresh per-call output.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.

## Bounded keymap authoring

`parseKeySequence` accepts the small human format used by command palettes and
legends (`ctrl+p`, `g g`, and `<leader> f`) and returns the same normalized
strokes used by the interaction router. `compileKeymap` validates every route,
conflict, command count, and binding count atomically before exposing a command
set:

```ts
import { compileKeymap, formatCanonicalKeySequence } from "@sytui/core";

const compiled = compileKeymap([
  {
    id: "palette.open",
    title: "open command palette",
    source: "application",
    keys: ["ctrl+p", "<leader> p"],
  },
]);
if (!compiled.ok) throw new Error(compiled.error.code);
const legend = compiled.value.inspection.legend;
```

`defineKeymap` is the ergonomic public entry point when the command set is a
stable application definition. `formatCanonicalKeySequence` can be used by a
palette or settings screen to show the normalized wire signature, display
label, and typed strokes before the route is registered:

```ts
const route = formatCanonicalKeySequence("mod+p");
// route.value.display === "Meta+P"
// route.value.signature === "meta+p"
```

For larger applications, the document form keeps layer ownership explicit. A
command without a `layer` field inherits the containing layer ID:

```ts
const compiled = compileKeymap({
  layers: [
    {
      id: "global",
      commands: [{ id: "help", title: "show help", source: "application", keys: "?" }],
    },
    {
      id: "editor",
      commands: [{ id: "save", title: "save file", source: "focused-component", keys: "ctrl+s" }],
    },
  ],
});
```

Use spaces or `>` between strokes (`ctrl+k ctrl+p` and `ctrl+k>ctrl+p` are
equivalent). Prefix overlaps are retained as deterministic diagnostics so a
leader chord can coexist with a shorter route; set
`prefixConflicts: "reject"` to make that an admission error. `formatKeySignature`
and `formatCommandConflict` turn inspection data into compact legend or help
text without exposing the internal wire spelling.

The compiler is deliberately not a programmable parser plug-in surface: route
syntax, precedence, conflict diagnostics, and resource limits remain owned by
the interaction kernel so keyboard, pointer, and adapter behavior cannot drift.
