import { auditContrast, resolveTheme } from "./derive.ts";
import type { IconPack } from "./icons/table.ts";
import type { Theme, ThemeSpec } from "./tokens.ts";

export interface ThemeCatalog {
  /** Resolved themes in registration order (built-ins first, then user themes). */
  readonly themes: readonly Theme[];
  /** Refused or suspect themes; the catalog still works without them. */
  readonly problems: readonly string[];
  /** Icon packs from the user folder (the client's own are built in). */
  readonly iconPacks: readonly IconPack[];
  get(id: string): Theme | undefined;
}

/**
 * Register built-in then user specs (a user spec with a built-in id replaces it). A theme resolves
 * the first time it is asked for, so a start resolves only the active one. A theme that cannot
 * resolve is left out; one whose authored colours miss AA is kept and reported, because the owner
 * of a theme may want it anyway. `problems` covers the user's themes: the built-ins ship audited
 * (see the catalog tests) and are not checked on every start.
 */
export function buildCatalog(
  builtin: readonly ThemeSpec[],
  user: readonly ThemeSpec[] = [],
  loadProblems: readonly string[] = [],
  iconPacks: readonly IconPack[] = [],
): ThemeCatalog {
  const specs = new Map<string, ThemeSpec>();
  for (const spec of [...builtin, ...user]) specs.set(spec.id, spec);
  const userIds = new Set(user.map((spec) => spec.id));
  const outcomes = new Map<string, { theme?: Theme; problems: string[] }>();
  const outcome = (id: string): { theme?: Theme; problems: string[] } => {
    const known = outcomes.get(id);
    if (known !== undefined) return known;
    let made: { theme?: Theme; problems: string[] };
    try {
      const theme = resolveTheme(id, specs);
      made = { theme, problems: auditContrast(theme).map((finding) => `theme ${id}: ${finding}`) };
    } catch (error) {
      made = { problems: [error instanceof Error ? error.message : String(error)] };
    }
    outcomes.set(id, made);
    return made;
  };
  let themes: readonly Theme[] | undefined;
  let problems: readonly string[] | undefined;
  return {
    iconPacks,
    get themes() {
      themes ??= [...specs.keys()].flatMap((id) => outcome(id).theme ?? []);
      return themes;
    },
    get problems() {
      problems ??= [
        ...loadProblems,
        ...[...specs.keys()].filter((id) => userIds.has(id)).flatMap((id) => outcome(id).problems),
      ];
      return problems;
    },
    get: (id) => (specs.has(id) ? outcome(id).theme : undefined),
  };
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
