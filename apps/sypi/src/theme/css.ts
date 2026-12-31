import { ensureContrast, flatten, readableOn } from "./color.ts";
import { MINIMUM_TEXT_CONTRAST } from "./derive.ts";
import type { ColorRole, Theme } from "./tokens.ts";

/**
 * SyTUI's own component tokens, mapped from SyPi roles so unstyled parts follow the theme. SyTUI's
 * `accent` is the selected and pressed fill; SyPi's `accent` role, the brand colour, is `primary`.
 */
const COMPONENT_ALIASES: Record<string, ColorRole> = {
  background: "canvas",
  foreground: "ink",
  card: "surface",
  "card-foreground": "ink",
  popover: "overlay",
  "popover-foreground": "ink",
  primary: "accent",
  "primary-foreground": "onAccent",
  "primary-dim": "accentDim",
  accent: "selected",
  "accent-foreground": "ink",
  selection: "accent",
  "selection-foreground": "onAccent",
  secondary: "raised",
  "secondary-foreground": "ink",
  muted: "raised",
  "muted-foreground": "subtle",
  border: "border",
  hover: "mist",
  destructive: "danger",
  success: "success",
  scrim: "scrim",
  "chart-1": "accent",
  "chart-2": "success",
  "chart-3": "warning",
  "chart-4": "info",
  "chart-5": "danger",
  sidebar: "surface",
  "sidebar-foreground": "ink",
  "sidebar-primary": "accent",
  "sidebar-primary-foreground": "onAccent",
  "sidebar-accent": "selected",
  "sidebar-accent-foreground": "ink",
  "sidebar-border": "border",
  hair: "border",
};

/** WCAG 1.4.11: the edge of a field and the focus ring are graphics. */
const GRAPHIC_CONTRAST = 3;

/** White or near-black, whichever reads on `fill`. */
const textOn = (fill: string): string =>
  ensureContrast(readableOn(fill, "#ffffff", "#111111"), [fill], MINIMUM_TEXT_CONTRAST);

/** The tokens no role fits as it is: a role's colour moved just far enough to be seen or read. */
function fittedTokens({ colors }: Theme): Record<string, string> {
  const flat = (role: ColorRole): string => flatten(colors[role], colors.canvas);
  // The page, cards and sidebar, and menus and dialogs.
  const grounds = [flat("canvas"), flat("surface"), flat("overlay")];
  const ring = ensureContrast(flat("focus"), grounds, GRAPHIC_CONTRAST);
  return {
    input: ensureContrast(flat("borderSolid"), grounds, GRAPHIC_CONTRAST),
    ring,
    "ring-foreground": textOn(ring),
    "destructive-foreground": textOn(flat("danger")),
    "sidebar-ring": ring,
    "code-keyword": ensureContrast(flat("accent"), grounds, MINIMUM_TEXT_CONTRAST),
    "code-number": ensureContrast(flat("warning"), grounds, MINIMUM_TEXT_CONTRAST),
  };
}

const kebab = (role: string): string => role.replaceAll(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);

export interface ThemeVariableOptions {
  /** Use alpha-flattened solid hairline borders for cell terminals without alpha blending. */
  readonly cell?: boolean;
  /** Zero every radius token for legacy/ASCII square rendering. */
  readonly square?: boolean;
}

export function themeVariables(
  theme: Theme,
  options?: ThemeVariableOptions,
): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const [role, value] of Object.entries(theme.colors)) {
    variables[`--color-${kebab(role)}`] = value;
  }
  for (const [alias, role] of Object.entries(COMPONENT_ALIASES)) {
    variables[`--color-${alias}`] = theme.colors[role];
  }
  for (const [token, value] of Object.entries(fittedTokens(theme))) {
    variables[`--color-${token}`] = value;
  }
  if (options?.cell === true) {
    variables["--color-hair"] = theme.colors.borderSolid;
  }
  const square = options?.square === true;
  for (const [name, value] of Object.entries(theme.radius)) {
    variables[`--radius-${name}`] = square ? "0px" : value;
  }
  for (const [name, value] of Object.entries(theme.componentRadius)) {
    variables[`--radius-${name}`] = square ? "0px" : value;
  }
  // SyTUI's own parts (field surfaces, menus, cards) draw `rounded-md`, `rounded-lg`, `rounded-xl`: they take the theme's radii too.
  variables["--radius-md"] = square ? "0px" : theme.radius.control;
  variables["--radius-lg"] = square ? "0px" : theme.radius.card;
  variables["--radius-xl"] = square ? "0px" : theme.radius.dialog;
  for (const [name, value] of Object.entries(theme.space)) {
    variables[`--spacing-${kebab(name).replace(/(\d)/u, "-$1")}`] = value;
  }
  for (const [name, value] of Object.entries(theme.componentSpace)) {
    variables[`--spacing-${kebab(name)}`] = value;
  }
  for (const [name, value] of Object.entries(theme.modal)) {
    variables[`--container-modal-${name}`] = value;
  }
  return variables;
}

/** The `@theme` block that declares every token, so Tailwind classes such as `bg-surface` exist. */
export function tailwindThemeCss(theme: Theme, options?: ThemeVariableOptions): string {
  const body = Object.entries(themeVariables(theme, options))
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  // `cell:` and `pixel:` pick by the `data-route` the app root sets. SyTUI ignores `:not()`, so both
  // need the attribute.
  const routes = [
    "@custom-variant cell (&:is([data-route=cell] *));",
    "@custom-variant pixel (&:is([data-route=pixel] *));",
  ].join("\n");
  return `${routes}\n@theme {\n${body}\n}`;
}
