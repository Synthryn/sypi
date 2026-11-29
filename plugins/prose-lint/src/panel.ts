import { ICON, plural, reportOf, type Checked } from "./check.ts";
import type { Configuration } from "./config.ts";
import {
  badgesNode,
  button,
  input,
  tableNode,
  text,
  type Drawn,
  type Node,
  type Tone,
} from "./nodes.ts";

/** What the panel draws; the session builds it from its source and one check. */
export interface PanelState {
  readonly config: Configuration;
  readonly notice: string;
  /** Where the text came from: a file, the last reply or pasted text. */
  readonly sourceNote: string;
  readonly checked: Checked | undefined;
  readonly fileField: string;
  readonly textField: string;
  /** Empty when the suggestions can be written to the file, else why they cannot. */
  readonly applyProblem: string;
  readonly drawn: Drawn;
}

export const FIELD_BYTES = 4000;
/** The most suggestions the picker lists. */
const PICKS = 20;
const TONE: Record<"error" | "warning" | "info", Tone> = {
  error: "danger",
  warning: "warning",
  info: "info",
};

export const fixId = (rule: string, offset: number) => `fix:${offset}:${rule}`;
const shown = (suggestion: string) => (suggestion === "" ? "(remove)" : suggestion);

function results(state: PanelState, checked: Checked): Node[] {
  const { config, drawn } = state;
  const nodes: Node[] = [];
  const badges: { label: string; tone: Tone }[] = [];
  for (const severity of ["error", "warning", "info"] as const)
    if (checked.counts[severity] > 0)
      badges.push({
        label: `${ICON[severity]} ${plural(checked.counts[severity], severity === "info" ? "note" : severity)}`,
        tone: TONE[severity],
      });
  if (badges.length === 0) badges.push({ label: "No findings", tone: "success" });
  badges.push({ label: plural(checked.words, "word"), tone: "neutral" });
  nodes.push(badgesNode("summary", badges, drawn));
  if (checked.findings.length > 0) {
    const rows = checked.findings.slice(0, config.tableRows).map((finding) => [
      ICON[finding.severity],
      `${finding.line}:${finding.column}`,
      // Three columns so the last one has room on a phone-width terminal.
      `${finding.rule}: ${finding.message}${finding.edit === undefined ? "" : ` → ${shown(finding.edit.text)}`}`,
    ]);
    nodes.push(tableNode("findings", ["", "Line", "Finding"], rows, drawn, [1]));
    const unlisted = checked.total - rows.length;
    if (unlisted > 0)
      nodes.push(
        text(
          "more",
          `${plural(unlisted, "more finding")} not listed (settings tableRows and maxFindings).`,
        ),
      );
  }
  return nodes;
}

function suggestions(state: PanelState, checked: Checked): Node[] {
  const fixable = checked.findings.filter((finding) => finding.edit !== undefined);
  if (fixable.length === 0) return [];
  if (state.applyProblem !== "") return [text("apply-note", state.applyProblem)];
  return [
    {
      kind: "choice",
      nodeId: "fix",
      label: "Apply a suggestion to the file",
      options: fixable.slice(0, PICKS).map((finding) => ({
        id: fixId(finding.rule, finding.offset),
        label:
          `${finding.line}:${finding.column}  ·  ${finding.excerpt} → ${shown(finding.edit?.text ?? "")}`.slice(
            0,
            120,
          ),
      })),
      selectedId: null,
    },
    button("apply-all", `${state.config.applyAllLabel} (${fixable.length})`),
  ];
}

/** The /prose panel: what was checked, the findings, the suggestions that can be applied, the fields. */
export function panelChildren(state: PanelState): Node[] {
  const { config, checked } = state;
  const nodes: Node[] = [];
  if (state.notice !== "") nodes.push(text("notice", state.notice));
  if (state.sourceNote !== "") nodes.push(text("source", state.sourceNote));
  if (checked !== undefined) {
    nodes.push(...results(state, checked), ...suggestions(state, checked));
    for (const [at, note] of checked.notes.entries()) nodes.push(text(`note-${at}`, note));
    nodes.push(
      text(
        "rules",
        `Rules: ${config.rules.join(", ") || "none"} · sentences over ${config.sentenceWords} words are long.`,
      ),
    );
  } else nodes.push(text("empty", "Nothing checked yet: name a file, or paste a passage below."));
  nodes.push(
    input("file", "A file in the workspace", state.fileField, 400),
    input("text", "Or paste text", state.textField, FIELD_BYTES, 6),
  );
  const buttons: Node[] = [button("run", config.runLabel)];
  if (checked !== undefined && checked.total > 0) {
    nodes.push(text("payload:report", reportOf(checked).slice(0, 4000)));
    buttons.push(button("client:copy:payload:report", config.copyLabel));
  }
  nodes.push(...buttons);
  return nodes;
}
