import { join } from "node:path";
import { parseThemeSpec } from "../theme/spec.ts";
import { DEFAULT_THEME_ID } from "../theme/themes/builtin.ts";
import type { Density, ThemeSpec } from "../theme/tokens.ts";

/** What the user can change. Every value here is a default, never a constant in a view. */
export interface SypiConfig {
  readonly theme: {
    readonly id: string;
    /** User themes: one `*.json` per theme. */
    readonly directory: string;
    /** Token overrides laid over the active theme: fonts, spacing, radius, icons, colours... */
    readonly overrides: Omit<ThemeSpec, "id" | "name">;
  };
  readonly density: Density;
  readonly gem: {
    readonly enabled: boolean;
    /** Height of the drawn mark in terminal rows (Kitty route). */
    readonly rows: number;
    /** What the cell route shows instead; empty falls back to the theme's `gem` icon. */
    readonly glyph: string;
    /** Seam colour between facets, `#rrggbb`; empty keeps the brand paper colour. */
    readonly seam: string;
  };
  readonly labels: {
    readonly title: string;
    readonly emptyTranscript: string;
    readonly composerPlaceholder: string;
    readonly statusPlaceholder: string;
  };
  readonly keys: {
    readonly themeNext: string;
    readonly quit: string;
  };
}

export function defaultConfig(home: string): SypiConfig {
  return {
    theme: { id: DEFAULT_THEME_ID, directory: join(home, "themes"), overrides: {} },
    density: "comfortable",
    gem: { enabled: true, rows: 5, glyph: "", seam: "" },
    labels: {
      title: "SyPi",
      emptyTranscript: "Nothing here yet. Start a conversation below.",
      composerPlaceholder: "Message SyPi",
      statusPlaceholder: "status line",
    },
    keys: { themeNext: "ctrl+t", quit: "ctrl+q" },
  };
}

export interface ResolvedConfig {
  readonly config: SypiConfig;
  /** One line per ignored value; the rest of the input still applies. */
  readonly problems: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Defaults with `input` (parsed JSON) laid over them; invalid values are reported and ignored. */
export function resolveConfig(defaults: SypiConfig, input: unknown): ResolvedConfig {
  const problems: string[] = [];
  const out = structuredClone(defaults) as {
    -readonly [K in keyof SypiConfig]: { -readonly [P in keyof SypiConfig[K]]: SypiConfig[K][P] };
  } & { density: Density };
  if (input === undefined) return { config: defaults, problems };
  if (!isRecord(input)) return { config: defaults, problems: ["config must be a JSON object"] };

  const text = (path: string, value: unknown, set: (v: string) => void, allowEmpty = false) => {
    if (typeof value === "string" && (allowEmpty || value.length > 0)) set(value);
    else problems.push(`${path} must be ${allowEmpty ? "a string" : "a non-empty string"}`);
  };
  const group = (name: string, apply: (key: string, value: unknown) => boolean) => {
    const value = input[name];
    if (value === undefined) return;
    if (!isRecord(value)) return void problems.push(`${name} must be an object`);
    for (const [key, entry] of Object.entries(value)) {
      if (!apply(key, entry)) problems.push(`${name}.${key} is not a setting`);
    }
  };

  for (const key of Object.keys(input)) {
    if (!["theme", "density", "gem", "labels", "keys"].includes(key)) {
      problems.push(`${key} is not a setting`);
    }
  }
  group("theme", (key, value) => {
    if (key === "id") text("theme.id", value, (v) => (out.theme.id = v));
    else if (key === "directory") text("theme.directory", value, (v) => (out.theme.directory = v));
    else if (key === "overrides") {
      const parsed = parseThemeSpec({
        id: "overrides",
        name: "overrides",
        ...(isRecord(value) ? value : { invalid: 1 }),
      });
      if ("spec" in parsed) {
        const { id: _id, name: _name, ...patch } = parsed.spec;
        out.theme.overrides = patch;
      } else problems.push(...parsed.problems.map((p) => `theme.overrides: ${p}`));
    } else return false;
    return true;
  });
  if (input["density"] !== undefined) {
    if (input["density"] === "comfortable" || input["density"] === "compact") {
      out.density = input["density"];
    } else problems.push('density must be "comfortable" or "compact"');
  }
  group("gem", (key, value) => {
    if (key === "enabled") {
      if (typeof value === "boolean") out.gem.enabled = value;
      else problems.push("gem.enabled must be true or false");
    } else if (key === "rows") {
      if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 24) {
        out.gem.rows = value;
      } else problems.push("gem.rows must be a whole number from 1 to 24");
    } else if (key === "glyph") text("gem.glyph", value, (v) => (out.gem.glyph = v), true);
    else if (key === "seam") {
      if (value === "" || (typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value))) {
        out.gem.seam = value;
      } else problems.push("gem.seam must be #rrggbb or empty");
    } else return false;
    return true;
  });
  group("labels", (key, value) => {
    if (!(key in out.labels)) return false;
    const labels = out.labels as Record<string, string>;
    text(`labels.${key}`, value, (v) => (labels[key] = v), true);
    return true;
  });
  group("keys", (key, value) => {
    if (!(key in out.keys)) return false;
    const keys = out.keys as Record<string, string>;
    text(`keys.${key}`, value, (v) => (keys[key] = v));
    return true;
  });
  return { config: out, problems };
}
