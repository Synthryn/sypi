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
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});
const ID_BYTES = 240;
/** A button for the client to fill the message with (it never reaches the package); none when the id would be too long. */
const insert = (value: string, label: string): Node[] => {
  const nodeId = `client:insert:${value}`;
  return Buffer.byteLength(nodeId) > ID_BYTES ? [] : [button(nodeId, label)];
};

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

function planNodes(planned: Planned, view: View, config: Configuration, drawn: Drawn): Node {
  const { changes } = planned.review;
  const shown = changes.slice(0, config.panelRows);
  const picked = changes.find((change) => change.address === view.selected);
  const children: Node[] =
    changes.length === 0
      ? [text("none", "The plan changes nothing.")]
      : [
          tableNode(
            "changes",
            PLAN_COLUMNS,
            planRows({ ...planned.review, changes: shown }, config),
            drawn,
          ),
        ];
  if (changes.length > shown.length)
    children.push(
      text(
        "more",
        `${changes.length - shown.length} more: raise panelRows in the package settings.`,
      ),
    );
  if (shown.length > 0)
    children.push(
      group(
        "pick",
        "Show attributes of",
        shown.map((change, at) =>
          button(
            `select:${at}`,
            `${change.address === picked?.address ? "● " : ""}${change.address}`.slice(0, 80),
          ),
        ),
      ),
    );
  if (picked)
    children.push(
      diffNode("attributes", picked.address, diffText(picked, config.panelAttributes), drawn),
    );
  if (changes.length > 0 && planned.digest !== "")
    children.unshift(
      text(
        "digest",
        `Saved plan ${planned.digest}. It is applied only when you ask the agent to (you approve each apply).`,
      ),
      ...insert(
        `Apply the saved Terraform plan ${planned.digest} in ${planned.dir}`,
        "Ask the agent to apply it",
      ),
    );
  return group("plan", "Plan", children);
}

export function panelChildren(view: View, config: Configuration, drawn: Drawn): Node[] {
  const out: Node[] = [];
  if (view.notice !== "") out.push(text("notice", view.notice.slice(0, 600)));
  if (view.tool === "") {
    out.push(button("refresh", "Refresh"));
    return out;
  }
  out.push(badges(view, config, drawn));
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
  out.push(
    {
      kind: "input",
      nodeId: "dir",
      label: "Directory (relative to the workspace, Enter applies)",
      value: view.dir,
      maxBytes: 1024,
    },
    group("run", "Run", [
      button("run:plan", "Plan"),
      button("run:validate", "Validate"),
      button("run:fmt", "Check format"),
      button("run:state", "List state"),
    ]),
    button("refresh", "Refresh"),
  );
  return out;
}
