import type { Units } from "./config.ts";
import { isRecord } from "./guards.ts";

export type Server = "ollama" | "openai";

/** One installed model as a server lists it. */
export interface Model {
  readonly server: Server;
  readonly name: string;
  readonly size: number | null;
  readonly family: string;
  readonly params: string;
  readonly quant: string;
  readonly format: string;
  readonly context: number | null;
  readonly modified: string;
  readonly digest: string;
}

/** A model loaded in memory now. */
export interface Running {
  readonly name: string;
  readonly size: number;
  readonly vram: number;
  readonly context: number | null;
  readonly expires: string;
}

const text = (value: unknown, limit = 200): string =>
  typeof value === "string" ? value.slice(0, limit) : "";
const whole = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Where the value that starts at `at` ends (exclusive), or -1 while the text stops inside it. */
function valueEnd(body: string, at: number): number {
  const first = body[at];
  if (first === '"') {
    for (let i = at + 1; i < body.length; i++) {
      if (body[i] === "\\") i++;
      else if (body[i] === '"') return i + 1;
    }
    return -1;
  }
  if (first === "{" || first === "[") {
    let depth = 0;
    for (let i = at; i < body.length; i++) {
      const char = body[i];
      if (char === '"') {
        const end = valueEnd(body, i);
        if (end < 0) return -1;
        i = end - 1;
      } else if (char === "{" || char === "[") depth++;
      else if ((char === "}" || char === "]") && --depth === 0) return i + 1;
    }
    return -1;
  }
  let i = at;
  while (i < body.length && !",}] \n\r\t".includes(body[i] ?? "")) i++;
  return i < body.length ? i : -1;
}

const skip = (body: string, at: number): number => {
  let i = at;
  while (i < body.length && " \n\r\t".includes(body[i] ?? "")) i++;
  return i;
};

/** The complete elements of the array that starts at `at`, however far the text got. */
function elements(body: string, at: number): unknown[] {
  const out: unknown[] = [];
  let i = skip(body, at + 1);
  while (i < body.length && body[i] !== "]") {
    const end = valueEnd(body, i);
    if (end < 0) break;
    out.push(JSON.parse(body.slice(i, end)));
    i = skip(body, end);
    if (body[i] === ",") i = skip(body, i + 1);
  }
  return out;
}

/**
 * A JSON object the host may have cut at its size cap: the fields that arrived whole, and the
 * complete elements of an array that was cut in the middle. `cut` names the field the text stopped in.
 */
export function lenient(body: string): { fields: Record<string, unknown>; cut: string | null } {
  const fields: Record<string, unknown> = {};
  if (body.trim() === "") return { fields, cut: null };
  let i = skip(body, 0);
  if (body[i] !== "{") return { fields, cut: "" };
  i = skip(body, i + 1);
  while (i < body.length && body[i] !== "}") {
    const keyEnd = valueEnd(body, i);
    if (keyEnd < 0 || body[i] !== '"') return { fields, cut: "" };
    const key = JSON.parse(body.slice(i, keyEnd)) as string;
    i = skip(body, keyEnd);
    if (body[i] !== ":") return { fields, cut: key };
    i = skip(body, i + 1);
    const end = valueEnd(body, i);
    if (end < 0) {
      if (body[i] === "[") fields[key] = elements(body, i);
      return { fields, cut: key };
    }
    fields[key] = JSON.parse(body.slice(i, end));
    i = skip(body, end);
    if (body[i] === ",") i = skip(body, i + 1);
  }
  return { fields, cut: null };
}

/** The parsed object of an answer, whole or cut. */
export function readBody(body: string): { fields: Record<string, unknown>; cut: boolean } {
  try {
    const parsed: unknown = JSON.parse(body);
    return { fields: isRecord(parsed) ? parsed : {}, cut: false };
  } catch {
    const partial = lenient(body);
    return { fields: partial.fields, cut: true };
  }
}

/** `/api/tags`: the installed models. */
export function parseTags(fields: Record<string, unknown>): Model[] {
  const listed = fields["models"];
  return (Array.isArray(listed) ? listed : []).flatMap((entry): Model[] => {
    if (!isRecord(entry)) return [];
    const name = text(entry["name"] ?? entry["model"]);
    if (name === "") return [];
    const details = isRecord(entry["details"]) ? entry["details"] : {};
    return [
      {
        server: "ollama",
        name,
        size: whole(entry["size"]),
        family: text(details["family"], 40),
        params: text(details["parameter_size"], 20),
        quant: text(details["quantization_level"], 20),
        format: text(details["format"], 20),
        context: null,
        modified: text(entry["modified_at"], 40),
        digest: text(entry["digest"], 80),
      },
    ];
  });
}

/** `/api/ps`: the models loaded in memory. */
export function parsePs(fields: Record<string, unknown>): Running[] {
  const listed = fields["models"];
  return (Array.isArray(listed) ? listed : []).flatMap((entry): Running[] => {
    if (!isRecord(entry)) return [];
    const name = text(entry["name"] ?? entry["model"]);
    if (name === "") return [];
    return [
      {
        name,
        size: whole(entry["size"]) ?? 0,
        vram: whole(entry["size_vram"]) ?? 0,
        context: whole(entry["context_length"]),
        expires: text(entry["expires_at"], 40),
      },
    ];
  });
}

/** `/v1/models` of an OpenAI-compatible server (some add a `meta` block with the size and training context). */
export function parseOpenai(fields: Record<string, unknown>): Model[] {
  const listed = fields["data"];
  return (Array.isArray(listed) ? listed : []).flatMap((entry): Model[] => {
    if (!isRecord(entry)) return [];
    const name = text(entry["id"]);
    if (name === "") return [];
    const meta = isRecord(entry["meta"]) ? entry["meta"] : {};
    const params = whole(meta["n_params"]);
    const created = whole(entry["created"]);
    return [
      {
        server: "openai",
        name,
        size: whole(meta["size"]),
        family: text(entry["owned_by"], 40),
        params: params === null ? "" : count(params),
        quant: "",
        format: "",
        context: whole(meta["n_ctx_train"]),
        modified: created === null ? "" : new Date(created * 1000).toISOString(),
        digest: "",
      },
    ];
  });
}

export interface Details {
  readonly family: string;
  readonly params: string;
  readonly quant: string;
  readonly format: string;
  readonly context: number | null;
  readonly capabilities: string[];
  readonly parameters: string;
  readonly template: string;
  /** The server's answer was cut before the end (a long license comes first). */
  readonly cut: boolean;
}

/** `/api/show`; fields that did not arrive before the host's size cap are left blank. */
export function parseShow(body: string): Details {
  const { fields, cut } = readBody(body);
  const details = isRecord(fields["details"]) ? fields["details"] : {};
  const info = isRecord(fields["model_info"]) ? fields["model_info"] : {};
  const key = Object.keys(info).find((name) => name.endsWith(".context_length"));
  const capabilities = fields["capabilities"];
  return {
    family: text(details["family"], 40),
    params: text(details["parameter_size"], 20),
    quant: text(details["quantization_level"], 20),
    format: text(details["format"], 20),
    context: key === undefined ? null : whole(info[key]),
    capabilities: Array.isArray(capabilities)
      ? capabilities.filter((item): item is string => typeof item === "string").slice(0, 12)
      : [],
    parameters: text(fields["parameters"], 1000),
    template: text(fields["template"], 1000),
    cut,
  };
}

/** The server's own words for a refusal (`{"error": "..."}`), else the HTTP status. */
export function errorOf(body: string, status: number): string {
  const { fields } = readBody(body);
  const said = text(fields["error"], 300);
  return said === "" ? `the server answered ${status}` : said;
}

/** A byte count as text: 4.7 GB (decimal) or 4.4 GiB (binary). */
export function bytes(value: number | null, units: Units): string {
  if (value === null) return "";
  const base = units === "binary" ? 1024 : 1000;
  const names =
    units === "binary" ? ["B", "KiB", "MiB", "GiB", "TiB"] : ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let at = 0;
  while (size >= base && at < names.length - 1) {
    size /= base;
    at++;
  }
  return `${at === 0 ? size : size.toFixed(size >= 100 ? 0 : 1)} ${names[at]}`;
}

/** A parameter count as 3.2B, 560M. */
export function count(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (value >= 1e6) return `${Math.round(value / 1e6)}M`;
  return String(value);
}

/** A token count as 8K, 128K, 1M tokens, or the plain number when it is not a round K. */
export function tokens(value: number | null): string {
  if (value === null) return "";
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1024 && value % 1024 === 0) return `${value / 1024}K`;
  return String(value);
}

/** `2025-01-10T12:00:00-08:00` as `2025-01-10`: the day is what a person scans. */
export const day = (stamp: string): string => stamp.slice(0, 10);
