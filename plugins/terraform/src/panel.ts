import { fill, type Configuration } from "./config.ts";
import {
  badgesNode,
  codeNode,
  diffNode,
  tableNode,
  type Drawn,
  type Node,
  type Tone,
} from "./nodes.ts";
import { diffText, type Review } from "./review.ts";
import { PLAN_COLUMNS, planRows } from "./tools.ts";

/** The last plan a session made: what the panel reviews. */
export interface Planned {
  readonly review: Review;
  readonly digest: string;
  readonly dir: string;
  readonly workspace: string;
}

/** An apply the person pressed, waiting for Confirm; destroys and protected places need a second one. */
export interface Pending {
  readonly digest: string;
  readonly dir: string;
  readonly workspace: string;
  readonly counts: Review["counts"];
  /** Resources the apply destroys (or replaces). */
  readonly destroys: readonly string[];
  readonly protected: boolean;
  stage: 0 | 1;
}

/** The output of the last read-only action. */
export interface Shown {
  readonly title: string;
  readonly columns: readonly string[];
  readonly rows: readonly string[][];
  readonly text: string;
}

/** Everything the panel draws, gathered by the consumer. */
export interface View {
  readonly notice: string;
  /** `terraform`, `tofu`, or "" when neither is installed. */
  readonly tool: string;
  readonly dir: string;
  readonly workspace: string;
  readonly protected: boolean;
  readonly planned: Planned | undefined;
  readonly selected: string | undefined;
  readonly shown: Shown | undefined;
  /** Root modules found in the workspace (more than one means the person picks). */
  readonly roots: readonly string[];
  readonly page: number;
  readonly pending: Pending | undefined;
  /** Workspace names after Workspaces was pressed. */
  readonly workspaces: readonly string[] | undefined;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string, selected?: boolean): Node => ({
  kind: "button",
  nodeId,
  label,
  ...(selected === undefined ? {} : { selected }),
});
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});
const TONE = { create: "success", update: "warning", delete: "danger", replace: "danger" } as const;

function badges(view: View, config: Configuration, drawn: Drawn): Node {
  const items: { label: string; tone: Tone }[] = [
    { label: view.tool, tone: "info" },
    { label: view.workspace, tone: view.protected ? "danger" : "neutral" },
    { label: view.dir, tone: "neutral" },
  ];
  if (view.protected) items.push({ label: "protected", tone: "danger" });
  if (view.planned)
    for (const kind of ["create", "update", "delete", "replace"] as const) {
      const count = view.planned.review.counts[kind];
      if (count > 0)
        items.push({
          label: fill(config.chipFormat, {
            action: config.actionLabels[kind],
            count: String(count),
          }),
          tone: TONE[kind],
        });
    }
  return badgesNode("where", items, drawn);
}

/** Destroys and replacements, named in the danger tone above the table: the part of a plan to read twice. */
function destroying(planned: Planned, drawn: Drawn): Node[] {
  const names = planned.review.changes
    .filter((change) => change.action === "delete" || change.action === "replace")
    .map((change) => change.address);
  if (names.length === 0) return [];
  const items = names
    .slice(0, 5)
    .map((label) => ({ label: `－ ${label}`, tone: "danger" as Tone }));
  if (names.length > 5) items.push({ label: `… ${names.length - 5} more`, tone: "danger" });
  return [badgesNode("destroying", items, drawn)];
}

function planNodes(planned: Planned, view: View, config: Configuration, drawn: Drawn): Node {
  const { changes } = planned.review;
  const pages = Math.max(1, Math.ceil(changes.length / config.panelRows));
  const at = Math.min(Math.max(1, view.page), pages);
  const first = (at - 1) * config.panelRows;
  const shown = changes.slice(first, first + config.panelRows);
  const picked = changes.find((change) => change.address === view.selected);
  const children: Node[] =
    changes.length === 0
      ? [text("none", "The plan changes nothing.")]
      : [
          ...destroying(planned, drawn),
          tableNode(
            "changes",
            PLAN_COLUMNS,
            planRows({ ...planned.review, changes: shown }, config),
            drawn,
          ),
        ];
  if (pages > 1)
    children.push(
      group("pager", `Page ${at} of ${pages} · ${changes.length} resources`, [
        ...(at > 1 ? [button("page:prev", "Previous")] : []),
        ...(at < pages ? [button("page:next", "Next")] : []),
      ]),
    );
  if (shown.length > 0)
    children.push(
      group(
        "pick",
        "Show attributes of",
        shown.map((change, index) =>
          button(
            `select:${first + index}`,
            change.address.slice(0, 80),
            change.address === picked?.address,
          ),
        ),
      ),
    );
  if (picked)
    children.push(
      diffNode("attributes", picked.address, diffText(picked, config.panelAttributes), drawn),
    );
  return group("plan", "Plan", children);
}

/** The apply waiting for Confirm: the counts first, then (for destroys) the resources, one press at a time. */
function pendingNodes(pending: Pending, config: Configuration, drawn: Drawn): Node {
  // The same words and counts as the chips, so a replacement is not counted twice.
  const words = (["create", "update", "delete", "replace"] as const)
    .filter((kind) => pending.counts[kind] > 0)
    .map((kind) => `${pending.counts[kind]} ${config.actionLabels[kind]}`)
    .join(", ");
  const where = `${pending.dir} (${pending.workspace})`;
  if (pending.stage === 1)
    return group("confirming", "Apply anyway?", [
      badgesNode(
        "danger",
        [
          ...(pending.destroys.length > 0
            ? [{ label: `－ ${pending.destroys.length} destroyed`, tone: "danger" as Tone }]
            : []),
          ...(pending.protected ? [{ label: "protected", tone: "danger" as Tone }] : []),
        ],
        drawn,
      ),
      text(
        "destroys",
        [
          ...pending.destroys.slice(0, 8),
          ...(pending.destroys.length > 8 ? [`… ${pending.destroys.length - 8} more`] : []),
        ].join("\n") || `A protected place: ${where}.`,
      ),
      button("confirm", "Apply anyway"),
      button("cancel", "Cancel"),
    ]);
  return group("confirming", "Apply the saved plan?", [
    text(
      "counts",
      `${words}\nin ${where}. Only this saved plan (${pending.digest.slice(0, 8)}) is applied.`,
    ),
    button("confirm", pending.destroys.length > 0 || pending.protected ? "Review" : "Apply"),
    button("cancel", "Cancel"),
  ]);
}

export function panelChildren(view: View, config: Configuration, drawn: Drawn): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", view.notice.slice(0, 600)));
  if (view.tool === "") {
    out.push(button("refresh", "Refresh"));
    return out;
  }
  out.push(badges(view, config, drawn));
  if (view.pending) out.push(pendingNodes(view.pending, config, drawn));
  if (view.roots.length > 1)
    out.push(
      group(
        "roots",
        "Root module",
        view.roots.slice(0, 12).map((root, at) => button(`root:${at}`, root, root === view.dir)),
      ),
    );
  // The buttons come first: on a phone a long plan would push them off the screen.
  out.push(
    group("run", "Run", [
      button("run:plan", "Plan"),
      ...(view.planned && view.planned.review.changes.length > 0 ? [button("apply", "Apply")] : []),
    ]),
    group("inspect", "Inspect", [
      button("run:validate", "Validate"),
      button("run:fmt", "Check format"),
      button("run:state", "List state"),
      button("run:workspaces", "Workspaces"),
      button("refresh", "Refresh"),
    ]),
  );
  if (view.workspaces)
    out.push(
      group(
        "workspaces",
        "Select a workspace",
        view.workspaces
          .slice(0, 16)
          .map((name, at) => button(`ws:${at}`, name, name === view.workspace)),
      ),
    );
  if (view.planned) out.push(planNodes(view.planned, view, config, drawn));
  if (view.shown) {
    const { title, columns, rows, text: body } = view.shown;
    const label = title.slice(0, 120);
    const lines = body
      .split("\n")
      .slice(0, config.panelAttributes * 3)
      .join("\n");
    out.push(
      rows.length === 0 && body === ""
        ? text("result", label)
        : group("result", label, [
            ...(rows.length === 0
              ? []
              : [tableNode("result-table", columns, rows.slice(0, config.panelRows), drawn)]),
            ...(body === "" ? [] : [codeNode("result-text", "", lines, drawn)]),
          ]),
    );
  }
  out.push({
    kind: "input",
    nodeId: "dir",
    label: "Directory (relative to the workspace, Enter applies)",
    value: view.dir,
    maxBytes: 1024,
  });
  return out;
}
