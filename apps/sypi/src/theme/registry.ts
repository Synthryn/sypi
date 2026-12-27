import { auditContrast, CELL_COLOR_ROLES, deriveCellColors, resolveTheme } from "./derive.ts";
import type { IconPack } from "./icons/table.ts";
import {
  componentRadiusDefaults,
  componentSpaceDefaults,
  type ColorRole,
  type Theme,
  type ThemeSpec,
} from "./tokens.ts";

export interface ThemeCatalog {
  /** Resolved themes in registration order (built-ins first, then user themes). */
  readonly themes: readonly Theme[];
  /** Refused or suspect themes; the catalog still works without them. */
  readonly problems: readonly string[];
  /** Icon packs from the user folder (the client's own are built in). */
  readonly iconPacks: readonly IconPack[];
  /** Ids the user folder defines: their own themes and the built-ins they edited. */
  readonly userIds: ReadonlySet<string>;
  get(id: string): Theme | undefined;
  /** Swaps the built-in theme of `spec`'s id for `spec`; a catalog that never changes has no such call. */
  replaceBuiltin?(spec: ThemeSpec): void;
}

/**
 * Adds `spec` to `specs`. A user theme with a built-in id replaces it; when it also `extends` its
 * own id it is an edit of that built-in and lays its tokens over it (deleting the file resets it).
 */
export function layer(specs: Map<string, ThemeSpec>, spec: ThemeSpec): void {
  const base = specs.get(spec.id);
  if (spec.extends === spec.id && base !== undefined) {
    const alias = `${spec.id}#built-in`;
    specs.set(alias, base);
    specs.set(spec.id, { ...spec, extends: alias });
  } else specs.set(spec.id, spec);
}

/**
 * Register built-in then user specs (see `layer`). A theme resolves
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
  const specs = new Map<string, ThemeSpec>(builtin.map((spec) => [spec.id, spec]));
  for (const spec of user) layer(specs, spec);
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
    userIds,
    get themes() {
      themes ??= [...specs.keys()]
        .filter((id) => !id.includes("#"))
        .flatMap((id) => outcome(id).theme ?? []);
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

/** The entries of `resolved` that differ from `base`: what a theme stated apart from the scale it would follow. */
const apart = <T extends object>(resolved: T, base: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(resolved).filter(([key, value]) => base[key as keyof T] !== value),
  ) as Partial<T>;

/** `theme` with the user's token overrides laid over it (the `theme.overrides` setting). */
export function applyOverrides(theme: Theme, patch: Omit<ThemeSpec, "id" | "name">): Theme {
  // Only the component tokens and cell-derived colours the theme set apart from their base stay fixed; the rest keep following the base an override may change.
  const derivedCell = deriveCellColors(theme.colors);
  const cellRoleSet = new Set<string>(CELL_COLOR_ROLES);
  const baseColors = Object.fromEntries(
    Object.entries(theme.colors).filter(
      ([role, value]) =>
        !cellRoleSet.has(role) || value !== derivedCell[role as keyof typeof derivedCell],
    ),
  ) as Partial<Record<ColorRole, string>>;
  const specs = new Map<string, ThemeSpec>([
    [
      theme.id,
      {
        id: theme.id,
        name: theme.name,
        scheme: theme.scheme,
        colors: baseColors,
        typography: theme.typography,
        spacing: theme.spacing,
        radius: theme.radius,
        componentRadius: apart(theme.componentRadius, componentRadiusDefaults(theme.radius)),
        space: theme.space,
        componentSpace: apart(theme.componentSpace, componentSpaceDefaults(theme.space)),
        modal: theme.modal,
        elevation: theme.elevation,
        motion: theme.motion,
        icons: theme.icons,
      },
    ],
    ["overridden", { ...patch, id: "overridden", name: theme.name, extends: theme.id }],
  ]);
  return { ...resolveTheme("overridden", specs), id: theme.id };
}
