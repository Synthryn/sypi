import type { Configuration, Ecosystem, Jump, Tone } from "./config.ts";
import type { Level } from "./cvss.ts";
import { linkOf } from "./links.ts";
import type { Outdated } from "./parse.ts";
import type { Scan } from "./scan.ts";
import { vulnChildren } from "./vuln-panel.ts";
import type { Report } from "./vulns.ts";
import {
  advisoryText,
  countOf,
  idOf,
  select,
  unlisted,
  worst,
  type Query,
  type Unlisted,
} from "./tools.ts";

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

/** What the person has chosen in the panel; one per session. */
export interface View {
  ecosystem: Ecosystem | "";
  jump: Jump | "";
  security: boolean;
  filter: string;
  offset: number;
  /** Which list the panel draws: outdated packages or OSV advisories. */
  mode: "outdated" | "vulns";
  /** The smallest advisory severity shown. */
  floor: Level;
  /** The last vulnerability lookup, or why there is none. */
  report: Report | undefined;
  error: string;
}
export const FILTER_BYTES = 128;
/** A node id is at most 256 bytes. */
const ID_BYTES = 250;
/** A host panel holds 128 nodes: 12 rows of at most 7 nodes (see `rowsShown`) and the fixed ones fit. */
const MAX_FLAGGED = 4;

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

const fill = (template: string, values: Readonly<Record<string, string>>) =>
  Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, value),
    template,
  );

/** A button id that puts `text` in the message; too long a text is cut to fit a node id. */
export function insertId(text: string): string {
  let kept = text;
  while (Buffer.byteLength(`client:insert:${kept}`) > ID_BYTES) kept = kept.slice(0, -10);
  return `client:insert:${kept}`;
}

/** The version steps as a person reads them: the wanted version only when it differs. */
export function stepText(item: Pick<Outdated, "current" | "wanted" | "latest">): string {
  const between = item.wanted !== "" && item.wanted !== item.latest && item.wanted !== item.current;
  return between
    ? `${item.current} → ${item.wanted} → ${item.latest}`
    : `${item.current} → ${item.latest}`;
}

export const ALL = "all";
const JUMP_CHOICES: readonly [string, string][] = [
  ["patch", "All"],
  ["minor", "Minor and up"],
  ["major", "Major only"],
];

export interface PanelInput {
  readonly scan: Scan | undefined;
  readonly view: View;
  readonly config: Configuration;
  readonly workspace: string;
  readonly notice: string;
}

export const queryOf = (view: View, config: Configuration): Query => ({
  ecosystem: view.ecosystem,
  text: view.filter,
  jump: view.jump === "" ? config.minJump : view.jump,
  security: view.security,
});

function itemNodes(item: Outdated, input: PanelInput): Node[] {
  const { config } = input;
  const id = idOf(item);
  const chips = [
    { label: item.jump, tone: config.jumpTones[item.jump] },
    ...(item.kind === "" ? [] : [{ label: item.kind, tone: "neutral" as const }]),
    ...(item.advisories.length === 0
      ? []
      : [
          {
            label: `${worst(item.advisories)} advisory${item.advisories.length > 1 ? ` x${item.advisories.length}` : ""}`,
            tone: config.securityTone,
          },
        ]),
  ];
  const values = {
    name: item.name,
    ecosystem: item.ecosystem,
    current: item.current,
    wanted: item.wanted || item.latest,
    latest: item.latest,
    jump: item.jump,
  };
  return [
    { kind: "text", nodeId: `item:${id}`, text: clip(`${item.name}  ${stepText(item)}`, 200) },
    { kind: "badges", nodeId: `chips:${id}`, items: chips },
    ...(item.advisories.length === 0
      ? []
      : [
          {
            kind: "text" as const,
            nodeId: `advisory:${id}`,
            text: clip(`security ${advisoryText(item.advisories)}`, 200),
          },
        ]),
    ...(config.showLinks
      ? [
          {
            kind: "text" as const,
            nodeId: `link:${id}`,
            text: clip(linkOf(item, input.workspace), 200),
          },
        ]
      : []),
    { kind: "button", nodeId: insertId(fill(config.askPrompt, values)), label: config.askLabel },
    {
      kind: "button",
      nodeId: insertId(`/deps upgrade ${id} ${config.upgradeTo}`),
      label: config.upgradeLabel,
    },
  ];
}

function flaggedNodes(item: Unlisted, input: PanelInput): Node[] {
  const { config } = input;
  const id = idOf(item);
  const summary = advisoryText(item.advisories);
  return [
    { kind: "text", nodeId: `flag:${id}`, text: clip(`${item.name}  security ${summary}`, 200) },
    {
      kind: "button",
      nodeId: insertId(
        fill(config.advisoryPrompt, {
          name: item.name,
          ecosystem: item.ecosystem,
          advisory: summary,
        }),
      ),
      label: config.askLabel,
    },
  ];
}

function controls(input: PanelInput, scan: Scan): Node[] {
  const { view, config } = input;
  const out: Node[] = [];
  const floor = Math.max(
    JUMP_CHOICES.findIndex(([id]) => id === config.minJump),
    0,
  );
  const jump = view.jump === "" ? config.minJump : view.jump;
  out.push({
    kind: "choice",
    nodeId: "jump",
    label: "Size of the jump",
    options: JUMP_CHOICES.slice(floor).map(([id, label]) => ({ id, label })),
    selectedId: jump,
  });
  if (scan.ecosystems.length > 1)
    out.push({
      kind: "choice",
      nodeId: "ecosystem",
      label: "Ecosystem",
      options: [
        { id: ALL, label: "All" },
        ...scan.ecosystems.map((one) => ({
          id: one.id,
          label: `${one.id} (${one.items.length})`,
        })),
      ],
      selectedId: view.ecosystem === "" ? ALL : view.ecosystem,
    });
  out.push({
    kind: "choice",
    nodeId: "security",
    label: "Show",
    options: [
      { id: ALL, label: "Everything" },
      { id: "security", label: "Security only" },
    ],
    selectedId: view.security ? "security" : ALL,
  });
  out.push({
    kind: "input",
    nodeId: "filter",
    label: "Filter by name",
    value: view.filter,
    maxBytes: FILTER_BYTES,
  });
  return out;
}

export function panelChildren(input: PanelInput): Node[] {
  const { scan, view, config } = input;
  if (view.mode === "vulns") return vulnChildren(input);
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  if (scan === undefined) {
    out.push({ kind: "button", nodeId: "refresh", label: "Rescan" });
    return out;
  }
  const query = queryOf(view, config);
  const items = select(scan, query, config);
  const flagged = unlisted(scan, query);
  const whole: Query = { ecosystem: "", text: "", jump: "patch", security: false };
  const everything = select(scan, whole, config);
  const counts = countOf(everything);
  out.push({
    kind: "badges",
    nodeId: "counts",
    items: [
      ...(["major", "minor", "patch"] as const).map((jump) => ({
        label: `${jump} ${counts[jump]}`,
        tone: config.jumpTones[jump],
      })),
      {
        label: `security ${everything.filter((item) => item.advisories.length > 0).length + unlisted(scan, whole).length}`,
        tone: config.securityTone,
      },
    ],
  });
  for (const one of scan.ecosystems)
    if (one.note !== "")
      out.push({
        kind: "text",
        nodeId: `note:${one.id}`,
        text: clip(`${one.id}: ${one.note}`, 240),
      });
  if (scan.ecosystems.length === 0)
    out.push({
      kind: "text",
      nodeId: "none",
      text: "No package.json, Cargo.toml, Python project files or go.mod in this workspace.",
    });
  else out.push(...controls(input, scan));
  // The list can be shorter than where the person paged to (a filter, a setting, an upgrade).
  if (view.offset >= items.length) view.offset = 0;
  const page = items.slice(view.offset, view.offset + config.rowsShown);
  const byEcosystem = new Map<Ecosystem, Outdated[]>();
  for (const item of page)
    byEcosystem.set(item.ecosystem, [...(byEcosystem.get(item.ecosystem) ?? []), item]);
  for (const [id, rows] of byEcosystem) {
    const manager = scan.ecosystems.find((one) => one.id === id)?.manager ?? id;
    const total = items.filter((item) => item.ecosystem === id).length;
    out.push({
      kind: "group",
      nodeId: `group:${id}`,
      label: `${manager} (${total})`,
      children: rows.flatMap((item) => itemNodes(item, input)),
    });
  }
  if (
    scan.ecosystems.some((one) => one.status === "ok") &&
    items.length === 0 &&
    flagged.length === 0
  )
    out.push({
      kind: "text",
      nodeId: "clean",
      text:
        view.filter !== "" || view.security || view.ecosystem !== "" || view.jump !== ""
          ? "No package matches the filters."
          : "Everything is up to date.",
    });
  const extra = flagged.slice(0, MAX_FLAGGED).flatMap((item) => flaggedNodes(item, input));
  if (extra.length > 0)
    out.push({
      kind: "group",
      nodeId: "flagged",
      label: `Security advisories, not behind (${flagged.length})`,
      children: extra,
    });
  const end = view.offset + page.length;
  if (items.length > end)
    out.push({
      kind: "text",
      nodeId: "more",
      text: `${items.length} packages, showing ${view.offset + 1}-${end}. Use Next, or narrow the list with the filters.`,
    });
  if (view.offset > 0) out.push({ kind: "button", nodeId: "prev", label: "Previous" });
  if (items.length > end) out.push({ kind: "button", nodeId: "next", label: "Next" });
  out.push({ kind: "button", nodeId: "refresh", label: "Rescan" });
  out.push({ kind: "button", nodeId: "mode:vulns", label: "Vulnerabilities" });
  return out;
}
