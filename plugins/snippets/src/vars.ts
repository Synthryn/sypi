import type { Configuration } from "./config.ts";

/** `{{name}}` or `{{name|fallback}}`; the fallback cannot contain braces. */
const VARIABLE = /\{\{\s*([A-Za-z_][\w.-]*)\s*(?:\|([^{}]*))?\}\}/gu;
/** Names the plugin fills in itself. */
export const BUILTINS = ["date", "time", "datetime", "timestamp", "workspace"] as const;

export interface Variable {
  readonly name: string;
  /** What `{{name|fallback}}` falls back to. */
  readonly fallback: string | undefined;
}

const isBuiltin = (name: string) => BUILTINS.some((known) => known === name);
const pad = (value: number, width = 2) => String(value).padStart(width, "0");

function stamp(format: string, at: Date): string {
  const parts: Record<string, string> = {
    YYYY: pad(at.getFullYear(), 4),
    YY: pad(at.getFullYear() % 100),
    MM: pad(at.getMonth() + 1),
    DD: pad(at.getDate()),
    HH: pad(at.getHours()),
    mm: pad(at.getMinutes()),
    ss: pad(at.getSeconds()),
  };
  return format.replace(/YYYY|YY|MM|DD|HH|mm|ss/gu, (token) => parts[token] ?? token);
}

/** The values of the built-in names at `now`. */
export function builtins(config: Configuration, now: number, workspace: string) {
  const at = new Date(now);
  const date = stamp(config.dateFormat, at);
  const time = stamp(config.timeFormat, at);
  return {
    date,
    time,
    datetime: `${date} ${time}`,
    timestamp: at.toISOString(),
    workspace: workspace.split("/").filter(Boolean).at(-1) ?? "",
  } as const satisfies Record<(typeof BUILTINS)[number], string>;
}

/** Every distinct name a body uses, in order of appearance, built-ins included. */
export function variablesOf(body: string): Variable[] {
  const found = new Map<string, Variable>();
  for (const match of body.matchAll(VARIABLE)) {
    const name = match[1] as string;
    const fallback = match[2];
    const known = found.get(name);
    if (known === undefined || (known.fallback === undefined && fallback !== undefined))
      found.set(name, { name, fallback });
  }
  return [...found.values()];
}

/** The variables the person fills in: everything the plugin does not know. */
export const promptedOf = (body: string): Variable[] =>
  variablesOf(body).filter((variable) => !isBuiltin(variable.name));

/**
 * The body with every variable replaced: a given value first, then a built-in, then the fallback.
 * A name with none of these stays as written and is reported in `missing`.
 */
export function render(
  body: string,
  values: Readonly<Record<string, string>>,
  known: Readonly<Record<string, string>>,
): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const text = body.replace(VARIABLE, (whole, name: string, fallback: string | undefined) => {
    const given = values[name];
    if (given !== undefined && given !== "") return given;
    const own = known[name];
    if (own !== undefined) return own;
    if (fallback !== undefined) return fallback;
    missing.add(name);
    return whole;
  });
  return { text, missing: [...missing] };
}
