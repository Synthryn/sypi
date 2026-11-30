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

/** `--color-*` custom properties for `ThemeProvider`: one per SyPi role plus the component aliases. */
export function themeVariables(theme: Theme): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const [role, value] of Object.entries(theme.colors)) {
    variables[`--color-${kebab(role)}`] = value;
  }
  for (const [alias, role] of Object.entries(COMPONENT_ALIASES)) {
    variables[`--color-${alias}`] = theme.colors[role];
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
