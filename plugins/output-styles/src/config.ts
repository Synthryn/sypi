/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** The style a session uses until the user picks one with /style ("default" adds nothing). */
  readonly defaultStyle: string;
  /** Folder of user style files (`*.md`); the package data folder's `styles` folder when absent. */
  readonly stylesFolder: string | undefined;
  /** Built-in styles left out of the picker and refused by /style. */
  readonly hiddenStyles: readonly string[];
  /** Whether the active style shows in the status line. */
  readonly statusSegment: boolean;
  /** Whether the "default" style (no extra instructions) shows in the status line too. */
  readonly showDefaultInStatus: boolean;
  /** Status line text: {glyph} {style}. */
  readonly statusFormat: string;
  readonly glyph: string;
  /** Lines of a style's instructions shown as its preview. */
  readonly previewLines: number;
}

export const DEFAULTS: Configuration = {
  defaultStyle: "default",
  stylesFolder: undefined,
  hiddenStyles: [],
  statusSegment: true,
  showDefaultInStatus: false,
  statusFormat: "{glyph} {style}",
  glyph: "◆",
  previewLines: 8,
};

const KNOWN = new Set(Object.keys(DEFAULTS));
export const STYLE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const fail = (why: string) => new Error(`Invalid output-styles configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.has(key)) throw fail(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  const text = (key: string, min: number, max: number) => {
    const given = input[key];
    if (given === undefined) return;
    if (typeof given !== "string" || given.length < min || given.length > max)
      throw fail(`${key} must be ${min}-${max} characters`);
    out[key] = given;
  };
  text("defaultStyle", 1, 40);
  text("stylesFolder", 1, 1024);
  text("statusFormat", 1, 120);
  text("glyph", 0, 4);
  for (const key of ["statusSegment", "showDefaultInStatus"]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  const lines = input["previewLines"];
  if (lines !== undefined) {
    if (typeof lines !== "number" || !Number.isSafeInteger(lines) || lines < 1 || lines > 40)
      throw fail("previewLines must be a whole number from 1 to 40");
    out["previewLines"] = lines;
  }
  const hidden = input["hiddenStyles"];
  if (hidden !== undefined) {
    if (
      !Array.isArray(hidden) ||
      hidden.length > 16 ||
      !hidden.every((item) => typeof item === "string" && STYLE_NAME.test(item))
    )
      throw fail("hiddenStyles must be up to 16 style names");
    out["hiddenStyles"] = [...new Set(hidden as string[])];
  }
  if (!STYLE_NAME.test(out["defaultStyle"] as string))
    throw fail("defaultStyle must be a style name (lowercase letters, digits and dashes)");
  return out as unknown as Configuration;
}
