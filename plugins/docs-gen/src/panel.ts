import type { Configuration } from "./config.ts";
import { unified } from "./diff.ts";
import {
  badgesNode,
  button,
  diffNode,
  input,
  tableNode,
  text,
  type Drawn,
  type Node,
} from "./nodes.ts";
import { MODES, type Mode, type Run } from "./run.ts";

/** What the panel draws; the session builds it from the last run. */
export interface PanelState {
  readonly config: Configuration;
  readonly notice: string;
  readonly run: Run | undefined;
  /** The subcommand the choice shows as picked. */
  readonly mode: Mode | undefined;
  readonly pathField: string;
  readonly drawn: Drawn;
}

const LABELS: Record<Mode, string> = {
  readme: "README",
  api: "API docs",
  "changelog-entry": "Changelog entry",
  explain: "Explain folder",
};
export const FIELD_BYTES = 400;
export const COPY_BYTES = 4000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const applyId = (index: number) => `apply:${index}`;

/** The /docs-gen panel: the pick of subcommand, the path, then each draft as a diff with its own apply button. */
export function panelChildren(state: PanelState): Node[] {
  const { config, run, drawn } = state;
  const nodes: Node[] = [];
  if (state.notice !== "") nodes.push(text("notice", state.notice));
  nodes.push({
    kind: "choice",
    nodeId: "mode",
    label: "Draft",
    options: MODES.map((mode) => ({ id: mode, label: LABELS[mode] })),
    selectedId: state.mode ?? null,
  });
  nodes.push(input("path", "File or folder in the workspace", state.pathField, FIELD_BYTES));
  if (run === undefined) {
    nodes.push(
      text(
        "empty",
        "Pick what to draft, name a path where one is needed, and the draft appears here as a diff.",
      ),
    );
    return nodes;
  }
  const ready = run.drafts.filter((draft) => draft.problem === "" && draft.before !== draft.after);
  const blocked = run.drafts.filter((draft) => draft.problem !== "").length;
  const unchanged = run.drafts.filter(
    (draft) => draft.problem === "" && draft.before === draft.after,
  ).length;
  nodes.push(
    text("source", run.summary),
    badgesNode(
      "summary",
      [
        {
          label: plural(run.drafts.length, "draft"),
          tone: run.drafts.length === 0 ? "success" : "info",
        },
        ...(run.mode === "api"
          ? [{ label: plural(run.symbols.length, "comment"), tone: "neutral" as const }]
          : []),
        ...(blocked > 0
          ? [{ label: `${blocked} cannot be written`, tone: "warning" as const }]
          : []),
        ...(unchanged > 0
          ? [{ label: `${unchanged} already up to date`, tone: "neutral" as const }]
          : []),
      ],
      drawn,
    ),
  );
  for (const [at, note] of run.notes.entries()) nodes.push(text(`note-${at}`, note));
  if (run.mode === "api" && run.symbols.length > 0)
    nodes.push(
      tableNode(
        "symbols",
        ["File", "Line", "Symbol", "Kind"],
        run.symbols.slice(0, config.tableRows).map((row) => [...row]),
        drawn,
        [1],
      ),
    );
  run.drafts.forEach((draft, at) => {
    const body = unified(draft.before, draft.after, 2, config.diffKiB * 1024);
    // A single draft's note is the summary already shown above.
    const children: Node[] =
      draft.note === run.summary ? [] : [text(`draft-note:${at}`, draft.note)];
    if (draft.problem !== "") children.push(text(`draft-problem:${at}`, draft.problem));
    else if (body === "")
      children.push(text(`draft-same:${at}`, "Nothing to change: the file is already as drafted."));
    else {
      children.push(diffNode(`diff:${at}`, draft.label, body, drawn));
      children.push(button(applyId(at), `Apply to ${draft.label}`));
    }
    nodes.push({ kind: "group", nodeId: `draft:${at}`, label: draft.label, children });
  });
  const first = run.drafts[0];
  const buttons: Node[] = [button("run", config.runLabel)];
  if (ready.length > 1)
    buttons.push(button("apply-all", `${config.applyAllLabel} (${ready.length})`));
  if (first !== undefined && first.before !== first.after) {
    nodes.push(text("payload:draft", first.after.slice(0, COPY_BYTES)));
    buttons.push(button("client:copy:payload:draft", config.copyLabel));
  }
  nodes.push(...buttons);
  return nodes;
}
