# @sytui/primitives (internal prototype)

This package is an internal responsive-layout prototype retained for contract
and renderer conformance work. It is not part of the application authoring
path and should not be added as a consumer dependency. Applications should
import `sytui` and `sytui/ui`; the supported component catalogue owns the
responsive shell policy and its structural variants.

The prototype turns primitive descriptions into bounded layout rectangles,
text lines, immutable textual projections, and an accessibility sibling view.
It does not read terminal state, handle input, or emit ANSI bytes; a host or
renderer owns those concerns. The UI runtime deliberately has no dependency on
this package, so the prototype can be removed or absorbed without changing the
`sytui`/`sytui/ui` runtime closure.

## Internal API

- `renderResponsiveSurface(input)` renders a complete responsive surface and
  returns a typed `ContractResult<ResponsiveSurfaceResult>`.
- `ResponsiveSurfaceInput`, `ResponsiveSurfaceResult`,
  `ResponsivePrimitiveInput`, and the related `Responsive*` types describe
  the input and immutable result values.

Structural variant selection is renderer-private. The public `sytui/ui`
catalogue owns its own responsive component behavior; it does not import this
prototype or expose the prototype's primitive-kind policy. Keep this package
limited to conformance and renderer experiments rather than application code.

The renderer supports `sidebar`, `navbar`, `panel`, `dialog`, `table`,
`chart`, `tabs`, `list`, and `editor` primitives. Every result carries one
revision, bounded lines, layout rectangles, and synchronized accessibility
metadata. Set `profile.accessible` for the accessibility projection, or
`profile.ascii` for terminals without Unicode support.

## Example

The internal entrypoint is terminal-free and can be used from a renderer, host,
or conformance test without opening a TTY. Do not use this import in an
application:

```ts
import { renderResponsiveSurface } from "@sytui/primitives";

const result = renderResponsiveSurface({
  sessionGeneration: 1n,
  revision: 1n,
  viewport: { columns: 20, rows: 12 },
  primitives: [
    {
      id: 1n,
      kind: "sidebar",
      label: "projects",
      items: [{ id: 2n, label: "sypi" }],
    },
    { id: 3n, kind: "panel", label: "status", content: ["ready"] },
  ],
  profile: { ascii: true, noColor: true, motion: "none" },
});

if (!result.ok) throw new Error(result.error.code);

const lines = result.value.lines;
const firstVariant = result.value.primitives[0]?.variant;
```

`lines` is suitable for a terminal renderer, while `firstVariant` exposes the
selected structural form (for example, `drawer` at 20 columns). The function
does not mutate its input and rejects malformed or unbounded values with a
typed error result.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
