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
};

const kebab = (role: string): string => role.replaceAll(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);

/** `--color-*`, `--radius-*`, `--spacing-*` and `--container-modal-*` custom properties for `ThemeProvider`: one per SyPi role plus the component aliases. */
export function themeVariables(theme: Theme): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const [role, value] of Object.entries(theme.colors)) {
    variables[`--color-${kebab(role)}`] = value;
  }
  for (const [alias, role] of Object.entries(COMPONENT_ALIASES)) {
    variables[`--color-${alias}`] = theme.colors[role];
  }
  // `rounded-control`, `rounded-button`...: the base radii, then the component aliases resolved from them.
  for (const [name, value] of Object.entries(theme.radius)) variables[`--radius-${name}`] = value;
  for (const [name, value] of Object.entries(theme.componentRadius)) {
    variables[`--radius-${name}`] = value;
  }
  // SyTUI's own parts (field surfaces, menus, cards) draw `rounded-md`, `rounded-lg`, `rounded-xl`: they take the theme's radii too.
  variables["--radius-md"] = theme.radius.control;
  variables["--radius-lg"] = theme.radius.card;
  variables["--radius-xl"] = theme.radius.dialog;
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
export function tailwindThemeCss(theme: Theme): string {
  const body = Object.entries(themeVariables(theme))
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  return `@theme {\n${body}\n}`;
}
