import type { Configuration, Tone } from "./config.ts";
import { age, type Item } from "./scan.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): Node["kind"][] {
  const kinds = new Set<Node["kind"]>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

export const FILTER_BYTES = 128;
export const ALL = "all";
/** A node id is at most 256 bytes. */
const ID_BYTES = 240;

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

export interface Query {
  readonly tag: string;
  readonly text: string;
  readonly path?: string;
}

const byPlace = (a: Item, b: Item) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line;

/** The items a tag, a path prefix and a text narrow down to, in the configured order. */
export function select(items: readonly Item[], query: Query, config: Configuration): Item[] {
  const needle = query.text.toLowerCase();
  const kept = items.filter(
    (item) =>
      (query.tag === ALL || query.tag === "" || item.tag === query.tag) &&
      (query.path === undefined || query.path === "" || item.path.startsWith(query.path)) &&
      (needle === "" ||
        `${item.tag} ${item.path} ${item.text} ${item.author ?? ""}`
          .toLowerCase()
          .includes(needle)),
  );
  const rank = (item: Item) => {
    const at = config.tags.indexOf(item.tag);
    return at < 0 ? config.tags.length : at;
  };
  return kept.toSorted((a, b) =>
    config.sort === "age"
      ? (a.changedAt ?? Infinity) - (b.changedAt ?? Infinity) || byPlace(a, b)
      : config.sort === "tag"
        ? rank(a) - rank(b) || byPlace(a, b)
        : byPlace(a, b),
  );
}

/** How an item reads in a list: where, what, how old and by whom. */
export function describe(item: Item, config: Configuration, now: number, withPlace: boolean) {
  const facts = [
    ...(config.showAge && item.changedAt !== undefined
      ? [item.uncommitted ? "uncommitted" : age(item.changedAt, now)]
      : []),
    ...(config.showAuthor && item.author && !item.uncommitted ? [item.author] : []),
  ];
  const place = withPlace ? `${item.path}:${item.line}` : `L${item.line} ${item.tag}`;
  const text = clip(item.text === "" ? "(no text)" : item.text, config.textWidth);
  return `${place}  ${text}${facts.length > 0 ? `  ·  ${facts.join(" · ")}` : ""}`;
}

/** The message the fix button inserts, or undefined when it cannot fit a node id. */
export function fixPrompt(item: Item, config: Configuration): string | undefined {
  const fill = (text: string) =>
    config.fixPrompt
      .replaceAll("{tag}", item.tag)
      .replaceAll("{file}", item.path)
      .replaceAll("{line}", String(item.line))
      .replaceAll("{text}", text);
  let text = item.text;
  while (Buffer.byteLength(`client:insert:${fill(text)}`) > ID_BYTES) {
    if (text === "") return undefined;
    text = text.slice(0, Math.max(0, text.length - 20));
  }
  return fill(text);
}

export const openId = (item: Item) => `open:${item.path}:${item.line}`;

function itemNodes(item: Item, config: Configuration, now: number, withPlace: boolean): Node[] {
  const prompt = fixPrompt(item, config);
  return [
    {
      kind: "text",
      nodeId: `item:${item.path}:${item.line}`,
      text: describe(item, config, now, withPlace),
    },
    { kind: "button", nodeId: openId(item), label: config.openLabel },
    ...(prompt === undefined
      ? []
      : [{ kind: "button" as const, nodeId: `client:insert:${prompt}`, label: config.fixLabel }]),
  ];
}

export interface PanelInput {
  readonly config: Configuration;
  /** Everything the scan found. */
  readonly all: readonly Item[];
  /** What the tag and the text narrow it to. */
  readonly shown: readonly Item[];
  readonly files: number;
  readonly capped: boolean;
  readonly tag: string;
  readonly filter: string;
  readonly offset: number;
  readonly notice: string;
  readonly now: number;
}

export function panelChildren(input: PanelInput): Node[] {
  const { config, all, shown, tag, filter, now } = input;
  const page = shown.slice(input.offset, input.offset + config.itemsShown);
  const counts = new Map<string, number>();
  for (const item of all) counts.set(item.tag, (counts.get(item.tag) ?? 0) + 1);
  const tags = [...counts.keys()].toSorted(
    (a, b) => config.tags.indexOf(a) - config.tags.indexOf(b) || (a < b ? -1 : 1),
  );
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  if (tags.length > 0)
    out.push({
      kind: "badges",
      nodeId: "counts",
      items: tags.map((name) => ({
        label: `${name} ${counts.get(name)}`,
        tone: config.tagTones[name] ?? "neutral",
      })),
    });
  const files = new Set(shown.map((item) => item.path)).size;
  out.push({
    kind: "text",
    nodeId: "summary",
    text:
      all.length === 0
        ? `No markers in ${input.files} file${input.files === 1 ? "" : "s"}.`
        : shown.length === 0
          ? "No marker matches the filter."
          : `${shown.length} marker${shown.length === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"}${
              shown.length > page.length
                ? `, showing ${input.offset + 1}-${input.offset + page.length}`
                : ""
            }${input.capped ? ". The scan hit its limits: raise them in the settings." : ""}`,
  });
  if (tags.length > 1)
    out.push({
      kind: "choice",
      nodeId: "tag",
      label: "Tag",
      options: [
        { id: ALL, label: `All (${all.length})` },
        ...tags.map((name) => ({ id: name, label: `${name} (${counts.get(name)})` })),
      ],
      selectedId: tags.includes(tag) ? tag : ALL,
    });
  out.push({
    kind: "input",
    nodeId: "filter",
    label: "Filter",
    value: filter,
    maxBytes: FILTER_BYTES,
  });
  const byFile = config.groupBy === "file";
  const groups = new Map<string, Item[]>();
  for (const item of page) {
    const key = byFile ? item.path : item.tag;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  for (const [key, items] of groups) {
    const total = shown.filter((item) => (byFile ? item.path : item.tag) === key).length;
    out.push({
      kind: "group",
      nodeId: `group:${key}`,
      label: `${key} (${total})`,
      children: items.flatMap((item) => itemNodes(item, config, now, !byFile)),
    });
  }
  if (input.offset > 0) out.push({ kind: "button", nodeId: "prev", label: "Previous" });
  if (input.offset + page.length < shown.length)
    out.push({ kind: "button", nodeId: "next", label: "Next" });
  out.push({ kind: "button", nodeId: "refresh", label: "Rescan" });
  return out;
}
