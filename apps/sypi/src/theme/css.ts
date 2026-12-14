import type { ColorRole, Theme } from "./tokens.ts";

/** SyTUI's own component tokens, mapped from SyPi roles so unstyled parts follow the theme. */
const COMPONENT_ALIASES: Record<string, ColorRole> = {
  background: "canvas",
  foreground: "ink",
  card: "surface",
  popover: "overlay",
  "popover-foreground": "ink",
  primary: "accent",
  "primary-foreground": "onAccent",
  secondary: "raised",
  "secondary-foreground": "ink",
  muted: "raised",
  "muted-foreground": "subtle",
  "accent-foreground": "onAccent",
  ring: "focus",
  destructive: "danger",
  "destructive-foreground": "onAccent",
  hair: "border",
};

const kebab = (role: string): string => role.replaceAll(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);

export interface ThemeVariableOptions {
  /** Use alpha-flattened solid hairline borders for cell terminals without alpha blending. */
  readonly cell?: boolean;
  /** Zero every radius token for legacy/ASCII square rendering. */
  readonly square?: boolean;
}

/** `--color-*`, `--radius-*`, `--spacing-*` and `--container-modal-*` custom properties for `ThemeProvider`: one per SyPi role plus the component aliases. */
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
  if (options?.cell === true) {
    variables["--color-hair"] = theme.colors.borderSolid;
  }
  // `rounded-control`, `rounded-button`...: the base radii, then the component aliases resolved from them.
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
  // `px-col-2`, `py-row-1`, then the control paddings resolved from that scale.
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
  return `@theme {\n${body}\n}`;
}
