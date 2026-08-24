# @sytui/jsx

Owns SyTUI's native TSX authoring runtime and framework-neutral element values.
It does not require React, Preact, a DOM, or a terminal handle.

Use `jsxImportSource: "@sytui/jsx"` or import the runtime subpaths directly:

- `@sytui/jsx/jsx-runtime` for production TSX
- `@sytui/jsx/jsx-dev-runtime` for development TSX

`UIElement` values are immutable, bounded semantic descriptions. `projectElement`
turns a tree into a validated `SceneSnapshot`; `renderElement` then invokes the
public core Unicode and `CellFrame` renderer without exposing a TTY or ANSI
writer. `mount` subscribes to an `AppSource`, renders complete revisions, and
exposes only semantic `NodeHandle` requests for focus, scroll, measurement, and
commands. No DOM, framework object, or terminal handle crosses this package.

Interactive props use explicit semantic `bindings`: every action carries both
keyboard routes and pointer routes. Callback functions are not serialized into
terminal props; register them in a `UIActionRegistry` and dispatch a committed
scene input so keyboard and pointer routes resolve to the same command handler.

Typed theme helpers are re-exported from `@sytui/core`, so a JSX author can use
the same canonical compiler and semantic references:

```ts
import { createThemeProvider, cx, defineTheme, Text, jsx } from "@sytui/jsx";
import { DEFAULT_THEME } from "@sytui/core";

const provider = createThemeProvider(defineTheme({ ...DEFAULT_THEME, id: "app-theme" }));
const title = jsx(Text, {
  glyph: provider.glyph("selection"),
  style: { paint: { foreground: provider.token("accent") } },
});
```

## Tailwind-like styles

SyTUI accepts a bounded utility vocabulary inspired by Tailwind, without a
Tailwind or CSS runtime. `className` is the short form for utility tokens;
`style.utilities` remains available when a style object is more convenient.
Use `cx` when a component needs conditional or nested utility groups; it only
joins bounded text and leaves validation and theme alias expansion to the
canonical compiler:

```ts
import { cx, Text } from "@sytui/jsx";

const status = Text({
  text: "connected",
  className: cx("row gap-1", online && "fg-success", ["p-1", "bg-surface"]),
});
```

Literal `className` values admit one or two utility bodies so editor feedback
can reject a misspelled later token without expanding every possible class
combination. Use `cx` for longer or dynamic chains; its branded result keeps
the value on the canonical runtime validation path.

When both are present, `className` utilities are applied first and
`style.utilities` utilities second. Both forms are lowered by the same core
compiler before scene admission, so a utility style and its typed equivalent
produce the same `CellFrame`:

```ts
const utilityTitle = jsx(Text, {
  className: cx("row gap-1", "fg-heading", "bold"),
  text: "SyTUI",
});

const composedTitle = jsx(Text, {
  style: {
    conditions: ["compact"],
    recipe: "heading",
    utilities: "p-1",
    variant: { paint: { emphasis: ["underline"] } },
  },
  text: "SyTUI",
});
```

Recipes hold reusable base styles and state or capability variants. Themes
also declare custom color tokens and utility aliases; `createThemeProvider`
keeps token and glyph names typed for component authors:

```ts
const theme = defineTheme({
  ...DEFAULT_THEME,
  id: "app-theme",
  tokens: { ...DEFAULT_THEME.tokens, brand: "truecolor:5b8cff" },
  utilityAliases: { card: "col gap-1 p-2 bg-surface border-border" },
  recipes: {
    button: {
      base: { paint: { background: "surface" } },
      variants: [
        { when: { state: { focus: true } }, style: { paint: { background: "focus" } } },
        {
          when: { capabilities: { colorDepth: "ansi256" } },
          style: { paint: { foreground: "brand" } },
        },
      ],
    },
  },
});
const provider = createThemeProvider(theme);
const card = jsx(Text, {
  className: cx("card"),
  style: {
    recipe: "button",
    paint: { foreground: provider.token("brand") },
  },
});
```

Library wrappers can specialize the same contract to a literal theme. This
checks custom utility aliases, token aliases, and recipe names without
expanding the default public union; dynamic values should use `cx` and still
cross the canonical runtime compiler boundary:

```ts
import { Text, type TextProps } from "@sytui/jsx";
import type {
  UICommonPropsForTheme,
  UIComponentForTheme,
  UIPropsForTheme,
  UIStyleForTheme,
} from "@sytui/jsx";

type AppProps = UICommonPropsForTheme<typeof theme>;
const cardStyle: UIStyleForTheme<typeof theme> = {
  recipe: "button",
  utilities: ["card", "hover:card"],
};

// Catalogue components stay runtime-neutral; bind one to the app vocabulary
// explicitly when a wrapper should accept custom classes.
type AppTextProps = UIPropsForTheme<TextProps, typeof theme>;
const AppText: UIComponentForTheme<typeof Text, typeof theme> = (props: AppTextProps) =>
  Text(props as TextProps);
```

The style object is a closed contract. Unknown style keys, malformed values,
and unknown utility tokens are rejected at the JSX boundary instead of silently
becoming CSS or being ignored. Capability-dependent utilities only apply when
the renderer supports them; unmatched recipe variants are skipped. `className`
only accepts utility text; it does not create an arbitrary CSS cascade.

Component calls keep their declared prop shape when values come from a
variable as well as an object literal. Custom components can opt into the
same check with `UIComponent<Props>`; unknown keys become a type error instead
of silently disappearing during normalization. Low-level `createElement`
remains intentionally open for bounded extension records, so integrations can
preserve namespaced metadata without widening catalogue component props.

Pass `theme` and `styleEnvironment` to `renderElement` when the scene needs a
non-default theme, ASCII glyphs, or `NO_COLOR` behavior.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
