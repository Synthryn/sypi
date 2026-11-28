import { parseLocale, type Format } from "./parse.ts";
import { yamlNodes } from "./yaml.ts";

/** A key to put in a file: the key as the file spells it (no namespace) and what to give it. */
export interface Addition {
  readonly key: string;
  readonly value: string;
  /** gettext: the plural form of the message. */
  readonly plural?: string | undefined;
}

export interface Target {
  readonly format: Format;
  /** The file as it is now; empty for a file to be created. */
  readonly text: string;
  /** A YAML file's top-level locale key. */
  readonly root: string | undefined;
  /** The locale, for a new .po header. */
  readonly locale: string;
  readonly plurals: number | undefined;
  /** JSON: whether keys nest (`{"a": {"b": ""}}`) in a file that has none to tell by. */
  readonly nested: boolean;
}

export interface Inserted {
  readonly text: string;
  /** Keys that could not be placed, with why. */
  readonly skipped: readonly { key: string; why: string }[];
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** An empty translation is filled in; anything else stays. */
const fill = (map: Record<string, unknown>, key: string, value: string) => {
  if (map[key] !== "") return false;
  map[key] = value;
  return true;
};
function insertJson(target: Target, additions: readonly Addition[]): Inserted {
  const tree = (
    target.text.trim() === "" ? {} : JSON.parse(target.text.replace(/^\uFEFF/u, ""))
  ) as Record<string, unknown>;
  const nested =
    Object.keys(tree).length === 0
      ? target.nested
      : Object.values(tree).some((value) => value !== null && typeof value === "object");
  const skipped: { key: string; why: string }[] = [];
  const place = (map: Record<string, unknown>, rest: string, value: string): boolean => {
    const holder = Object.keys(map)
      .filter((name) => isMap(map[name]) && rest.startsWith(`${name}.`))
      .toSorted((a, b) => b.length - a.length)[0];
    if (holder !== undefined)
      return place(map[holder] as Record<string, unknown>, rest.slice(holder.length + 1), value);
    if (Object.hasOwn(map, rest)) return fill(map, rest, value);
    if (!rest.includes(".")) {
      map[rest] = value;
      return true;
    }
    const first = rest.slice(0, rest.indexOf("."));
    if (Object.hasOwn(map, first)) {
      map[rest] = value;
      return true;
    }
    map[first] = {};
    return place(map[first] as Record<string, unknown>, rest.slice(first.length + 1), value);
  };
  const put = (key: string, value: string) => {
    if (!nested) {
      if (Object.hasOwn(tree, key)) return fill(tree, key, value);
      tree[key] = value;
      return true;
    }
    return place(tree, key, value);
  };
  for (const add of additions) {
    if (add.key.includes("[")) skipped.push({ key: add.key, why: "list items are not added" });
    else if (!put(add.key, add.value))
      skipped.push({ key: add.key, why: "a different value is in its way" });
  }
  const indent = /^([ \t]+)"/mu.exec(target.text)?.[1] ?? "  ";
  return {
    text: `${JSON.stringify(tree, null, indent)}${target.text === "" || target.text.endsWith("\n") ? "\n" : ""}`,
    skipped,
  };
}

const YAML_PLAIN = /^[A-Za-z_][\w-]*$/u;
const YAML_RESERVED = /^(?:y|n|yes|no|on|off|true|false|null)$/iu;
const yamlKey = (key: string) =>
  YAML_PLAIN.test(key) && !YAML_RESERVED.test(key) ? key : JSON.stringify(key);

function insertYaml(target: Target, additions: readonly Addition[]): Inserted {
  let text = target.text;
  const skipped: { key: string; why: string }[] = [];
  for (const add of additions) {
    if (add.key.includes("[")) {
      skipped.push({ key: add.key, why: "list items are not added" });
      continue;
    }
    const path = [...(target.root === undefined ? [] : [target.root]), ...add.key.split(".")];
    const { nodes } = yamlNodes(text);
    const find = (at: number) =>
      nodes.find(
        (node) => node.path.length === at && node.path.every((part, i) => part === path[i]),
      );
    const existing = find(path.length);
    if (existing) {
      if (existing.value !== "" || existing.end !== existing.line + 1) {
        skipped.push({ key: add.key, why: "a different value is in its way" });
        continue;
      }
      const lines = text.split("\n");
      lines[existing.line] =
        `${" ".repeat(existing.indent)}${yamlKey(path.at(-1) ?? "")}: ${JSON.stringify(add.value)}`;
      text = lines.join("\n");
      continue;
    }
    let depth = path.length - 1;
    while (depth > 0 && !find(depth)) depth--;
    const parent = depth > 0 ? find(depth) : undefined;
    if (parent?.value !== undefined) {
      skipped.push({ key: add.key, why: "a value is in its way" });
      continue;
    }
    const lines = text.split("\n");
    const child = nodes.find(
      (node) =>
        parent &&
        node.path.length === depth + 1 &&
        node.path.slice(0, depth).every((part, i) => part === parent.path[i]),
    );
    const siblings = nodes.filter((node) => node.path.length === 1);
    const step = parent ? (child ? child.indent - parent.indent : 2) : 0;
    const base = parent ? (child ? child.indent : parent.indent + 2) : (siblings[0]?.indent ?? 0);
    const at = parent ? parent.end : nodes.reduce((end, node) => Math.max(end, node.end), 0);
    const made = path.slice(depth).map((part, i, all) => {
      const pad = " ".repeat(base + i * (step || 2));
      return i === all.length - 1
        ? `${pad}${yamlKey(part)}: ${JSON.stringify(add.value)}`
        : `${pad}${yamlKey(part)}:`;
    });
    const fresh = text.trim() === "" ? [] : lines;
    fresh.splice(text.trim() === "" ? 0 : at, 0, ...made);
    text = fresh.join("\n");
    if (!text.endsWith("\n")) text += "\n";
  }
  return { text, skipped };
}

const quoted = (text: string) => JSON.stringify(text);

/** A gettext block with its translation put in: the old msgstr lines go, the fuzzy mark with them. */
function filled(block: string, add: Addition, forms: number): string {
  const kept: string[] = [];
  let skipping = false;
  for (const line of block.split("\n")) {
    if (line.startsWith("#,")) {
      const flags = line
        .slice(2)
        .split(",")
        .map((flag) => flag.trim())
        .filter((flag) => flag !== "" && flag !== "fuzzy");
      if (flags.length > 0) kept.push(`#, ${flags.join(", ")}`);
    } else if (line.startsWith("msgstr")) skipping = true;
    else if (!(skipping && line.startsWith('"'))) {
      skipping = false;
      kept.push(line);
    }
  }
  return [
    ...kept,
    ...(add.plural === undefined
      ? [`msgstr ${quoted(add.value)}`]
      : Array.from({ length: forms }, (_, n) => `msgstr[${n}] ${quoted(add.value)}`)),
  ].join("\n");
}

function insertPo(target: Target, additions: readonly Addition[]): Inserted {
  const header =
    target.text.trim() === ""
      ? `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: ${target.locale}\\n"\n\n`
      : "";
  const forms = target.plurals ?? 2;
  const skipped: { key: string; why: string }[] = [];
  const have = new Map(
    parseLocale("po", target.text, () => false).entries.map((entry) => [entry.key, entry]),
  );
  const fresh: Addition[] = [];
  let text = target.text;
  for (const add of additions) {
    const old = have.get(add.key);
    if (!old) fresh.push(add);
    else if (old.value !== "" && old.fuzzy !== true)
      skipped.push({ key: add.key, why: "a different value is in its way" });
    else
      text = text
        .split(/(\n[ \t]*\n)/u)
        .map((block) =>
          parseLocale("po", block, () => false).entries[0]?.key === add.key
            ? filled(block, add, forms)
            : block,
        )
        .join("");
  }
  const blocks = fresh.map((add) => {
    const at = add.key.indexOf("\u0004");
    const lines = [
      ...(at >= 0 ? [`msgctxt ${quoted(add.key.slice(0, at))}`] : []),
      `msgid ${quoted(add.key.slice(at + 1))}`,
      ...(add.plural === undefined
        ? [`msgstr ${quoted(add.value)}`]
        : [
            `msgid_plural ${quoted(add.plural)}`,
            ...Array.from({ length: forms }, (_, n) => `msgstr[${n}] ${quoted(add.value)}`),
          ]),
    ];
    return `${lines.join("\n")}\n`;
  });
  if (blocks.length === 0) return { text, skipped };
  const before = text === "" ? "" : `${text.replace(/\n*$/u, "")}\n\n`;
  return { text: `${before}${header}${blocks.join("\n")}`, skipped };
}

const escapeProperty = (text: string, key: boolean) =>
  text
    .replace(/\\/gu, "\\\\")
    .replace(/\n/gu, "\\n")
    .replace(/\t/gu, "\\t")
    .replace(key ? /[ =:#!]/gu : /^ /u, (c) => `\\${c}`);

function insertProperties(target: Target, additions: readonly Addition[]): Inserted {
  const skipped: { key: string; why: string }[] = [];
  const have = new Map(
    parseLocale("properties", target.text, () => false).entries.map((entry) => [
      entry.key,
      entry.value,
    ]),
  );
  let text = target.text;
  const lines: string[] = [];
  for (const add of additions) {
    const line = `${escapeProperty(add.key, true)}=${escapeProperty(add.value, false)}`;
    if (!have.has(add.key)) lines.push(line);
    else if (have.get(add.key) !== "")
      skipped.push({ key: add.key, why: "a different value is in its way" });
    else {
      const own = new RegExp(
        `^[ \\t]*${escapeProperty(add.key, true).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}[ \\t]*[=:]?[ \\t]*$`,
        "mu",
      );
      text = text.replace(own, () => line);
    }
  }
  if (lines.length === 0) return { text, skipped };
  const before = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  return { text: `${before}${lines.join("\n")}\n`, skipped };
}

/** The file's text with the keys added at the end of the part they belong to. */
export function insertKeys(target: Target, additions: readonly Addition[]): Inserted {
  return target.format === "json"
    ? insertJson(target, additions)
    : target.format === "yaml"
      ? insertYaml(target, additions)
      : target.format === "po"
        ? insertPo(target, additions)
        : insertProperties(target, additions);
}
