import { auditContrast, resolveTheme } from "./derive.ts";
import type { Theme, ThemeSpec } from "./tokens.ts";

export interface ThemeCatalog {
  /** Resolved themes in registration order (built-ins first, then user themes). */
  readonly themes: readonly Theme[];
  /** Refused or suspect themes; the catalog still works without them. */
  readonly problems: readonly string[];
  get(id: string): Theme | undefined;
}

/**
 * Register built-in then user specs (a user spec with a built-in id replaces it) and resolve
 * each. A theme that cannot resolve is left out; one whose authored colours miss AA is kept
 * and reported, because the owner of a theme may want it anyway.
 */
export function buildCatalog(
  builtin: readonly ThemeSpec[],
  user: readonly ThemeSpec[] = [],
  loadProblems: readonly string[] = [],
): ThemeCatalog {
  const specs = new Map<string, ThemeSpec>();
  for (const spec of [...builtin, ...user]) specs.set(spec.id, spec);
  const themes: Theme[] = [];
  const problems = [...loadProblems];
  for (const id of specs.keys()) {
    try {
      const theme = resolveTheme(id, specs);
      themes.push(theme);
      for (const finding of auditContrast(theme)) problems.push(`theme ${id}: ${finding}`);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { themes, problems, get: (id) => themes.find((theme) => theme.id === id) };
}

/** `theme` with the user's token overrides laid over it (the `theme.overrides` setting). */
export function applyOverrides(theme: Theme, patch: Omit<ThemeSpec, "id" | "name">): Theme {
  const specs = new Map<string, ThemeSpec>([
    [
      theme.id,
      {
        id: theme.id,
        name: theme.name,
        scheme: theme.scheme,
        colors: theme.colors,
        typography: theme.typography,
        spacing: theme.spacing,
        radius: theme.radius,
        elevation: theme.elevation,
        motion: theme.motion,
        icons: theme.icons,
      },
    ],
    ["overridden", { ...patch, id: "overridden", name: theme.name, extends: theme.id }],
  ]);
  return { ...resolveTheme("overridden", specs), id: theme.id };
}
