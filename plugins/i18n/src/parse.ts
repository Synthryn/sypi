import { keyOf, yamlEntries, yamlNodes } from "./yaml.ts";

export type Format = "json" | "yaml" | "po" | "properties";

export interface Entry {
  readonly key: string;
  /** The translation; empty when there is none. */
  readonly value: string;
  /** For gettext: the original text (the key's own message), shown when the source has no translation. */
  readonly origin?: string;
  /** For gettext: the plural form of the message. */
  readonly plural?: string;
  /** A gettext entry a translator still has to confirm. */
  readonly fuzzy?: boolean;
}

export interface Parsed {
  readonly entries: Entry[];
  readonly problems: string[];
  /** YAML: the single top-level key, normally the locale (Rails). */
  readonly root?: string;
  /** gettext: how many plural forms the file declares. */
  readonly plurals?: number;
}

export const FORMATS: Readonly<Record<string, Format>> = {
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  po: "po",
  pot: "po",
  properties: "properties",
};

/** Keys of nested JSON joined with dots; list items as `[n]`; numbers and booleans as text. */
function flatten(value: unknown, path: string[], out: Entry[]) {
  if (value !== null && typeof value === "object") {
    for (const [name, child] of Array.isArray(value)
      ? value.map((item, at) => [`[${at}]`, item] as const)
      : Object.entries(value))
      flatten(child, [...path, name], out);
    return;
  }
  out.push({
    key: keyOf(path),
    value: value === null ? "" : `${value as string | number | boolean}`,
  });
}

function parseJson(text: string): Parsed {
  try {
    const tree: unknown = JSON.parse(text.replace(/^\uFEFF/u, ""));
    if (tree === null || typeof tree !== "object" || Array.isArray(tree))
      return { entries: [], problems: ["the top level is not an object"] };
    const entries: Entry[] = [];
    flatten(tree, [], entries);
    return { entries, problems: [] };
  } catch (error) {
    return { entries: [], problems: [`invalid JSON (${String(error).slice(0, 120)})`] };
  }
}

function parseYaml(text: string, isRoot: (name: string) => boolean): Parsed {
  const { nodes, problems } = yamlNodes(text);
  const tops = nodes.filter(
    (node) => node.path.length === 1 && !(node.path[0] ?? "").startsWith("["),
  );
  const single = tops.length === 1 && nodes.some((node) => node.path.length > 1);
  const name = single ? tops[0]?.path[0] : undefined;
  const root = name !== undefined && isRoot(name) ? name : undefined;
  const entries = yamlEntries(nodes, root === undefined ? 0 : 1);
  return { entries, problems: problems.slice(0, 3), ...(root === undefined ? {} : { root }) };
}

const PO_ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  t: "\t",
  r: "\r",
  '"': '"',
  "\\": "\\",
};
const poString = (raw: string) => raw.replace(/\\(.)/gu, (_, c: string) => PO_ESCAPES[c] ?? c);

function parsePo(text: string): Parsed {
  const entries: Entry[] = [];
  let plurals: number | undefined;
  for (const block of text.replace(/\r/gu, "").split(/\n[ \t]*\n/u)) {
    const fields = new Map<string, string>();
    let field = "";
    let fuzzy = false;
    let obsolete = false;
    for (const line of block.split("\n")) {
      if (line.startsWith("#~")) obsolete = true;
      else if (line.startsWith("#,")) fuzzy ||= /\bfuzzy\b/u.test(line);
      else if (line.startsWith("#")) continue;
      else if (line.startsWith('"')) {
        if (field !== "")
          fields.set(field, (fields.get(field) ?? "") + poString(line.trim().slice(1, -1)));
      } else {
        const match = /^(msgctxt|msgid_plural|msgid|msgstr(?:\[\d+\])?)\s+"(.*)"\s*$/u.exec(
          line.trim(),
        );
        if (!match) continue;
        field = match[1] ?? "";
        fields.set(field, poString(match[2] ?? ""));
      }
    }
    if (obsolete || !fields.has("msgid")) continue;
    const id = fields.get("msgid") ?? "";
    const strings = [...fields]
      .filter(([name]) => name.startsWith("msgstr"))
      .map(([, value]) => value);
    if (id === "" && !fields.has("msgctxt")) {
      const header = /nplurals\s*=\s*(\d+)/u.exec(strings[0] ?? "");
      if (header) plurals = Number(header[1]);
      continue;
    }
    const context = fields.get("msgctxt");
    const plural = fields.get("msgid_plural");
    entries.push({
      key: context === undefined ? id : `${context}\u0004${id}`,
      value: strings.length > 0 && strings.every((value) => value !== "") ? (strings[0] ?? "") : "",
      origin: id,
      ...(plural === undefined ? {} : { plural }),
      ...(fuzzy ? { fuzzy } : {}),
    });
  }
  return { entries, problems: [], ...(plurals === undefined ? {} : { plurals }) };
}

const PROPERTY_ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", f: "\f" };
const propertyText = (raw: string) =>
  raw.replace(/\\(u[0-9a-fA-F]{4}|.)/gu, (_, c: string) =>
    c.length === 5
      ? String.fromCharCode(Number.parseInt(c.slice(1), 16))
      : (PROPERTY_ESCAPES[c] ?? c),
  );

function parseProperties(text: string): Parsed {
  const entries: Entry[] = [];
  const logical: string[] = [];
  let carry = "";
  for (const raw of text.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
    const line = raw.trimStart();
    if (carry === "" && (line === "" || line.startsWith("#") || line.startsWith("!"))) continue;
    const slashes = /\\*$/u.exec(line)?.[0].length ?? 0;
    if (slashes % 2 === 1) carry += line.slice(0, -1);
    else {
      logical.push(carry + line);
      carry = "";
    }
  }
  if (carry !== "") logical.push(carry);
  for (const line of logical) {
    const match =
      /^((?:\\.|[^\s=:\\])+)\s*[=:\s]\s*(.*)$/su.exec(line) ?? /^((?:\\.|[^\s=:\\])+)$/u.exec(line);
    if (match)
      entries.push({ key: propertyText(match[1] ?? ""), value: propertyText(match[2] ?? "") });
  }
  return { entries, problems: [] };
}

/** `isRoot`: whether a YAML file's single top-level key is a locale (Rails) and so not part of the keys. */
export function parseLocale(
  format: Format,
  text: string,
  isRoot: (name: string) => boolean,
): Parsed {
  return format === "json"
    ? parseJson(text)
    : format === "yaml"
      ? parseYaml(text, isRoot)
      : format === "po"
        ? parsePo(text)
        : parseProperties(text);
}
