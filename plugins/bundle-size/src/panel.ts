import { bytesText, findingText, largest, share, signed, signedPercent } from "./analysis.ts";
import type { Configuration } from "./config.ts";
import { over, withDelta, type Analysis } from "./report.ts";
import { groups } from "./treemap.ts";

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
type Align = "left" | "right" | "center";
export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "input"; nodeId: string; label: string; value: string; maxBytes: number }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: Align }[];
      rows: string[][];
    }
  | { kind: "image"; nodeId: string; path: string; alt: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** Which of the optional node kinds the client draws; the others become plainer ones. */
export interface Drawn {
  readonly badges: boolean;
  readonly code: boolean;
  readonly image: boolean;
  readonly table: boolean;
}

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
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
  source: string;
}

export interface PanelInput {
  readonly view: View;
  readonly config: Configuration;
  readonly drawn: Drawn;
  readonly notice: string;
  /** Absent when no build could be read; the notice says why. */
  readonly analysis: Analysis | undefined;
  /** The treemap picture, when one was drawn. */
  readonly picture: string | undefined;
}

/** A node id is at most 256 bytes. */
const ID_BYTES = 250;

/** A button id that puts `value` in the message; a value too long for a node id is cut. */
function insertId(value: string): string {
  let kept = value;
  while (Buffer.byteLength(`client:insert:${kept}`) > ID_BYTES) kept = kept.slice(0, -10);
  return `client:insert:${kept}`;
}

const MAX_CELL = 110;
/** A path cut at the front so the file name stays. */
const cut = (path: string) => (path.length <= MAX_CELL ? path : `..${path.slice(-(MAX_CELL - 2))}`);

function rows(
  input: PanelInput,
  nodeId: string,
  columns: { label: string; align: Align }[],
  cells: string[][],
): Node {
  if (input.drawn.table) return { kind: "table", nodeId, columns, rows: cells };
  const text = cells.map((row) => row.join("  ")).join("\n");
  return input.drawn.code
    ? { kind: "code", nodeId, language: "", text }
    : { kind: "text", nodeId, text };
}

const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});

function summary(input: PanelInput, analysis: Analysis): Node {
  const { bundle, comparison, findings } = analysis;
  const { config } = input;
  const grew = (delta: number | undefined, id: string): Tone => {
    if (findings.some((f) => f.over && (f.id === id || (id === "total" && f.id === "growth"))))
      return "danger";
    return delta === undefined || delta === 0 ? "neutral" : delta > 0 ? "warning" : "success";
  };
  const items: { label: string; tone: Tone }[] = [
    { label: bundle.format, tone: "info" },
    {
      label: `Total ${withDelta(bundle.total, comparison?.total, config)}`,
      tone: grew(comparison?.total, "total"),
    },
    {
      label: `Gzip ${withDelta(bundle.gzip, comparison?.gzip, config)}`,
      tone: grew(comparison?.gzip, "gzip"),
    },
    {
      label: `Brotli ${withDelta(bundle.brotli, comparison?.brotli, config)}`,
      tone: grew(comparison?.brotli, "brotli"),
    },
  ];
  if (comparison)
    items.push({
      label: `${signedPercent(comparison.permille)} vs baseline`,
      tone: grew(comparison.total, "total"),
    });
  if (findings.length > 0) {
    const bad = findings.filter((finding) => finding.over).length;
    items.push({
      label: bad === 0 ? "within budgets" : `${bad} over budget`,
      tone: bad === 0 ? "success" : "danger",
    });
  }
  return input.drawn.badges
    ? { kind: "badges", nodeId: "summary", items }
    : { kind: "text", nodeId: "summary", text: items.map((item) => item.label).join(" · ") };
}

function treemapGroup(input: PanelInput, analysis: Analysis): Node {
  const { config } = input;
  if (input.picture !== undefined && input.drawn.image)
    return group("treemap", "What the bundle is made of", [
      {
        kind: "image",
        nodeId: "image",
        path: input.picture,
        alt: `Treemap of ${analysis.bundle.source}`,
      },
    ]);
  const lines = groups(analysis.bundle, config)
    .slice(0, config.topModules)
    .map(
      (g) =>
        `${bytesText(g.bytes, config.units)}  ${share(g.bytes, analysis.bundle.total)}  ${g.name}`,
    );
  return group("treemap", "Biggest packages and folders", [
    input.drawn.code
      ? { kind: "code", nodeId: "groups", language: "", text: lines.join("\n") }
      : { kind: "text", nodeId: "groups", text: lines.join("\n") },
  ]);
}

function budgetGroup(input: PanelInput, analysis: Analysis): Node {
  const lines = analysis.findings.map((finding) => findingText(finding, input.config.units));
  return group("budgets", over(analysis) ? "Over budget" : "Budgets", [
    input.drawn.code
      ? { kind: "code", nodeId: "budget-lines", language: "", text: lines.join("\n") }
      : { kind: "text", nodeId: "budget-lines", text: lines.join("\n") },
  ]);
}

function changeGroup(input: PanelInput, analysis: Analysis): Node {
  const { config } = input;
  const { comparison } = analysis;
  if (comparison === undefined) return group("changes", "Since the baseline", []);
  const shown = comparison.changes.slice(0, config.topChanges);
  return group(
    "changes",
    `Since the baseline (${comparison.changes.length} module${comparison.changes.length === 1 ? "" : "s"} changed)`,
    [
      comparison.changes.length === 0
        ? { kind: "text", nodeId: "changes-none", text: "No module changed size." }
        : rows(
            input,
            "changes-table",
            [
              { label: "Module", align: "left" },
              { label: "Before", align: "right" },
              { label: "After", align: "right" },
              { label: "Change", align: "right" },
            ],
            shown.map((c) => [
              cut(c.path),
              c.before === 0 ? "new" : bytesText(c.before, config.units),
              c.after === 0 ? "removed" : bytesText(c.after, config.units),
              signed(c.after - c.before, config.units),
            ]),
          ),
    ],
  );
}

export function panelChildren(input: PanelInput): Node[] {
  const out: Node[] = [];
  if (input.notice !== "") out.push({ kind: "text", nodeId: "notice", text: input.notice });
  const { analysis, config } = input;
  const controls = group("controls", "Source and baseline", [
    {
      kind: "input",
      nodeId: "source",
      label: "Stats file or build folder (empty: the first one found)",
      value: input.view.source,
      maxBytes: 512,
    },
    { kind: "button", nodeId: "refresh", label: "Refresh" },
    ...(analysis
      ? [{ kind: "button" as const, nodeId: "baseline-save", label: config.saveLabel }]
      : []),
    ...(analysis?.baseline
      ? [{ kind: "button" as const, nodeId: "baseline-clear", label: config.clearLabel }]
      : []),
    ...(analysis
      ? [{ kind: "button" as const, nodeId: insertId(config.askPrompt), label: config.askLabel }]
      : []),
  ]);
  if (analysis === undefined) return [...out, controls];
  const { bundle } = analysis;
  out.push(summary(input, analysis), treemapGroup(input, analysis));
  if (analysis.findings.length > 0) out.push(budgetGroup(input, analysis));
  if (analysis.comparison) out.push(changeGroup(input, analysis));
  else
    out.push({
      kind: "text",
      nodeId: "no-baseline",
      text: "No baseline saved: use the button below to keep this build and see what changes next time.",
    });
  const withGzip = bundle.gzip !== undefined;
  out.push(
    group("largest", "Largest modules", [
      rows(
        input,
        "largest-table",
        [
          { label: "Module", align: "left" },
          { label: "Size", align: "right" },
          { label: "Share", align: "right" },
          ...(withGzip ? [{ label: "Gzip", align: "right" as const }] : []),
        ],
        largest(bundle, config.topModules).map((module) => [
          cut(module.path),
          bytesText(module.bytes, config.units),
          share(module.bytes, bundle.total),
          ...(withGzip
            ? [module.gzip === undefined ? "" : bytesText(module.gzip, config.units)]
            : []),
        ]),
      ),
    ]),
  );
  if (config.topDuplicates > 0)
    out.push(
      group("duplicates", `Duplicated packages (${analysis.duplicates.length})`, [
        analysis.duplicates.length === 0
          ? { kind: "text", nodeId: "duplicates-none", text: "No package is bundled twice." }
          : rows(
              input,
              "duplicates-table",
              [
                { label: "Package", align: "left" },
                { label: "Copies", align: "right" },
                { label: "Versions", align: "left" },
                { label: "Wasted", align: "right" },
              ],
              analysis.duplicates
                .slice(0, config.topDuplicates)
                .map((dup) => [
                  dup.name,
                  String(dup.copies),
                  dup.versions.slice(0, 60),
                  bytesText(dup.wasted, config.units),
                ]),
            ),
      ]),
    );
  if (config.topFiles > 0)
    out.push(
      group("files", `Output files (${bundle.outputs.length})`, [
        rows(
          input,
          "files-table",
          [
            { label: "File", align: "left" },
            { label: "Size", align: "right" },
            { label: "Gzip", align: "right" },
            { label: "Brotli", align: "right" },
          ],
          bundle.outputs
            .toSorted((a, b) => b.bytes - a.bytes)
            .slice(0, config.topFiles)
            .map((file) => [
              cut(file.name),
              bytesText(file.bytes, config.units),
              file.gzip === undefined ? "-" : bytesText(file.gzip, config.units),
              file.brotli === undefined ? "-" : bytesText(file.brotli, config.units),
            ]),
        ),
      ]),
    );
  out.push(controls);
  return out;
}
