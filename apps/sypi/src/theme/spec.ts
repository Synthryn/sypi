import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../config/files.ts";
import { isHexColor } from "./color.ts";
import {
  COLOR_ROLES,
  COMPONENT_RADIUS_KEYS,
  COMPONENT_SPACE_KEYS,
  ICON_IDS,
  MODAL_KEYS,
  SPACE_KEYS,
  type ThemeSpec,
} from "./tokens.ts";

type Rec = Record<string, unknown>;

const STRING_SECTIONS = ["typography", "elevation"] as const;
const SECTION_KEYS: Record<string, readonly string[]> = {
  typography: [
    "chrome",
    "body",
    "title",
    "strong",
    "mono",
    "headline",
    "callout",
    "footnote",
    "caption",
  ],
  radius: ["control", "card", "dialog", "pill"],
  componentRadius: COMPONENT_RADIUS_KEYS,
  space: SPACE_KEYS,
  componentSpace: COMPONENT_SPACE_KEYS,
  modal: MODAL_KEYS,
  elevation: ["card", "popover", "modal"],
  motion: ["message", "card", "popover", "drawer", "micro", "standard", "large"],
  colors: COLOR_ROLES,
  icons: ICON_IDS,
};
const SPACING_KEYS = ["gap", "pad", "padCard"];
const TOP_KEYS = new Set([
  "id",
  "name",
  "extends",
  "scheme",
  ...Object.keys(SECTION_KEYS),
  "spacing",
]);

const isLength = (v: unknown): boolean => typeof v === "string" && /^\d+(\.\d+)?(rem|px)$/u.test(v);

const isModalWidth = (v: unknown): boolean =>
  typeof v === "string" && /^\d+(\.\d+)?(ch|%)$/u.test(v);

function section(
  input: Rec,
  name: string,
  valid: (value: unknown) => boolean,
  expected: string,
  problems: string[],
): void {
  const value = input[name];
  if (value === undefined) return;
  if (!isRecord(value)) return void problems.push(`${name} must be an object`);
  for (const [key, entry] of Object.entries(value)) {
    if (!SECTION_KEYS[name]?.includes(key)) problems.push(`${name}.${key} is not a known token`);
    else if (!valid(entry)) problems.push(`${name}.${key} must be ${expected}`);
  }
}

/** A theme spec from untrusted JSON, or the list of reasons it was refused. */
export function parseThemeSpec(input: unknown): { spec: ThemeSpec } | { problems: string[] } {
  const problems: string[] = [];
  if (!isRecord(input)) return { problems: ["a theme must be a JSON object"] };
  for (const key of Object.keys(input)) {
    if (!TOP_KEYS.has(key)) problems.push(`${key} is not a theme field`);
  }
  if (typeof input["id"] !== "string" || !/^[a-z0-9][a-z0-9-]*$/u.test(input["id"])) {
    problems.push("id must be lowercase letters, digits and dashes");
  }
  if (typeof input["name"] !== "string" || input["name"].length === 0) {
    problems.push("name must be a non-empty string");
  }
  if (input["extends"] !== undefined && typeof input["extends"] !== "string") {
    problems.push("extends must be a theme id");
  }
  if (input["scheme"] !== undefined && input["scheme"] !== "dark" && input["scheme"] !== "light") {
    problems.push('scheme must be "dark" or "light"');
  }
  section(input, "colors", isHexColor, "#rrggbb or #rrggbbaa", problems);
  for (const name of STRING_SECTIONS) {
    section(
      input,
      name,
      (v) => typeof v === "string" && v.length > 0,
      "a non-empty string",
      problems,
    );
  }
  for (const name of ["radius", "componentRadius", "space", "componentSpace"]) {
    section(input, name, isLength, "a CSS length such as 0.5rem or 12px", problems);
  }
  section(input, "modal", isModalWidth, "a width such as 72ch or 100%", problems);
  section(input, "icons", (v) => typeof v === "string", "a string", problems);
  section(
    input,
    "motion",
    (v) => typeof v === "number" && v >= 0 && Number.isFinite(v),
    "milliseconds >= 0",
    problems,
  );
  const spacing = input["spacing"];
  if (spacing !== undefined) {
    if (!isRecord(spacing)) problems.push("spacing must be an object");
    else {
      for (const [density, set] of Object.entries(spacing)) {
        if (density !== "comfortable" && density !== "compact") {
          problems.push(`spacing.${density} is not a density`);
        } else if (!isRecord(set)) problems.push(`spacing.${density} must be an object`);
        else {
          for (const [key, value] of Object.entries(set)) {
            if (!SPACING_KEYS.includes(key) || typeof value !== "string") {
              problems.push(`spacing.${density}.${key} must be a known step name with a string`);
            }
          }
        }
      }
    }
  }
  return problems.length === 0 ? { spec: input as unknown as ThemeSpec } : { problems };
}

export interface LoadedThemes {
  readonly specs: readonly ThemeSpec[];
  /** One line per refused file or theme; a missing directory is not a problem. */
  readonly problems: readonly string[];
}

/** User themes: every `*.json` in `directory`, one theme per file. */
export async function loadUserThemes(directory: string): Promise<LoadedThemes> {
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => name.endsWith(".json")).toSorted();
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") return { specs: [], problems: [] };
    return { specs: [], problems: [`${directory}: ${String(error)}`] };
  }
  const specs: ThemeSpec[] = [];
  const problems: string[] = [];
  for (const name of names) {
    try {
      const parsed = parseThemeSpec(JSON.parse(await readFile(join(directory, name), "utf8")));
      if ("spec" in parsed) specs.push(parsed.spec);
      else problems.push(...parsed.problems.map((p) => `${name}: ${p}`));
    } catch (error) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { specs, problems };
}
