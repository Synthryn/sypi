import { FLAG_LETTERS, type Configuration, type LibraryEntry } from "./config.ts";
import { highlight, oneLine, plural, type Analysis } from "./lab.ts";
import {
  badgesNode,
  button,
  diffNode,
  input,
  tableNode,
  text,
  type Drawn,
  type Node,
  type Tone,
} from "./nodes.ts";

/** What the panel draws; the session builds it from its fields and one analysis. */
export interface PanelState {
  readonly config: Configuration;
  readonly notice: string;
  readonly pattern: string;
  readonly flags: string;
  /** The sample text; `field` is how the text field shows it. */
  readonly sample: string;
  readonly sampleField: string;
  readonly fileField: string;
  /** What the sample is: where it came from and how long. */
  readonly sampleNote: string;
  readonly replacement: string | undefined;
  readonly analysis: Analysis | undefined;
  readonly library: readonly LibraryEntry[];
  readonly picked: number | undefined;
  /** The file the replace would be written to, when the sample is a whole file that the replace changes. */
  readonly applicable: boolean;
  /** The replace preview as a unified diff; empty when nothing changes. */
  readonly diff: string;
  readonly diffLabel: string;
  readonly drawn: Drawn;
}

/** The field lengths the host allows a field. */
const FIELD_BYTES = 4000;
export const PATTERN_BYTES = 1000;

export const literalOf = (pattern: string, flags: string) => `/${pattern}/${flags}`;

function resultNodes(state: PanelState, analysis: Analysis): Node[] {
  const { config, drawn } = state;
  const nodes: Node[] = [];
  const high = analysis.risk.some((risk) => risk.level === "high");
  const badges: { label: string; tone: Tone }[] = [];
  if (analysis.error !== "")
    badges.push({ label: analysis.timedOut ? "Timed out" : "Not valid", tone: "danger" });
  else
    badges.push({
      label: plural(analysis.matches.length, "match") + (analysis.truncated ? " or more" : ""),
      tone: analysis.matches.length > 0 ? "success" : "neutral",
    });
  if (analysis.error === "") badges.push({ label: `${analysis.elapsedMs} ms`, tone: "neutral" });
  if (config.riskWarning && analysis.risk.length > 0)
    badges.push({
      label: high ? "ReDoS risk: high" : "ReDoS risk: medium",
      tone: high ? "danger" : "warning",
    });
  if (analysis.addedGlobal) badges.push({ label: "g added", tone: "info" });
  nodes.push(badgesNode("summary", badges, drawn));
  if (analysis.error !== "") nodes.push(text("error", analysis.error));
  if (config.riskWarning)
    analysis.risk.forEach((risk, at) =>
      nodes.push(text(`risk-${at}`, `Warning (${risk.level}): ${risk.message}`)),
    );
  if (analysis.error !== "") return nodes;
  nodes.push(
    text(
      "highlight",
      state.sample === ""
        ? "Type a sample text below, or name a file in the workspace."
        : highlight(
            state.sample,
            analysis.matches,
            config.markOpen,
            config.markClose,
            config.previewChars,
          ),
    ),
  );
  if (analysis.matches.length > 0) {
    const rows = analysis.matches.slice(0, config.tableRows).map((match, at) => {
      const groups = match.groups
        .map((group) => `${group.name}: ${group.matched ? oneLine(group.text, 60) : "—"}`)
        .join(" · ");
      return [
        String(at + 1),
        String(match.index),
        oneLine(match.text, 120),
        ...(config.showGroups ? [groups] : []),
      ];
    });
    nodes.push(
      tableNode(
        "matches",
        ["#", "Index", "Match", ...(config.showGroups ? ["Groups"] : [])],
        rows,
        drawn,
        [0, 1],
      ),
    );
    if (analysis.matches.length > rows.length)
      nodes.push(
        text(
          "more",
          `${plural(analysis.matches.length - rows.length, "more match")}${analysis.truncated ? " or more" : ""} not listed (settings tableRows and maxMatches).`,
        ),
      );
  }
  return nodes;
}

function explanationNodes(state: PanelState, analysis: Analysis): Node[] {
  const tokens = analysis.parsed.tokens;
  const shown = tokens.slice(0, 64);
  const rows = shown.map((token) => [`${"· ".repeat(token.depth)}${token.text}`, token.meaning]);
  const nodes: Node[] = [
    {
      kind: "group",
      nodeId: "explain",
      label: "What the pattern says",
      children: [tableNode("tokens", ["Token", "Meaning"], rows, state.drawn)],
    },
  ];
  if (tokens.length > shown.length)
    (nodes[0] as Extract<Node, { kind: "group" }>).children.push(
      text("tokens-more", `${plural(tokens.length - shown.length, "more token")} not listed.`),
    );
  return nodes;
}

function replaceNodes(state: PanelState): Node[] {
  const { analysis, config } = state;
  const children: Node[] = [
    input(
      "replacement",
      "Replace with ($1, $<name>, $& and $$ work; empty shows no preview)",
      state.replacement ?? "",
      FIELD_BYTES,
    ),
  ];
  if (state.replacement === undefined && analysis !== undefined && analysis.matches.length > 0)
    children.push(button("replace-empty", "Replace with nothing"));
  if (state.replacement !== undefined && analysis !== undefined && analysis.error === "")
    children.push(
      state.diff === ""
        ? text("diff-none", "This replacement changes nothing.")
        : diffNode("diff", state.diffLabel, state.diff, state.drawn),
    );
  if (state.applicable) children.push(button("apply", config.applyLabel));
  return [{ kind: "group", nodeId: "replace", label: "Replace", children }];
}

/** The /regex panel: pattern, sample, what matched, what the pattern says, the replace preview. */
export function panelChildren(state: PanelState): Node[] {
  const { config, analysis } = state;
  const nodes: Node[] = [];
  if (state.notice !== "") nodes.push(text("notice", state.notice));
  nodes.push(
    input("pattern", "Pattern (without the slashes)", state.pattern, PATTERN_BYTES),
    input("flags", `Flags (${FLAG_LETTERS.split("").join(" ")})`, state.flags, 16),
  );
  // The results come straight under the pattern: the panel scrolls, and what a change did is what matters.
  if (analysis !== undefined) nodes.push(...resultNodes(state, analysis));
  else nodes.push(text("empty", "Type a pattern to see what it matches."));
  nodes.push(
    input(
      "sample",
      "Sample text (\\n is a new line, \\t a tab, \\\\ a backslash)",
      state.sampleField,
      FIELD_BYTES,
    ),
    input("file", "Or a file in the workspace", state.fileField, 400),
  );
  if (state.sampleNote !== "") nodes.push(text("sample-note", state.sampleNote));
  if (analysis !== undefined && analysis.error === "") {
    nodes.push(...replaceNodes(state));
    if (config.showExplanation) nodes.push(...explanationNodes(state, analysis));
  }
  if (state.library.length > 0)
    nodes.push({
      kind: "choice",
      nodeId: "library",
      label: "Pattern library",
      options: state.library.map((entry, at) => ({
        id: `lib:${at}`,
        label: `${entry.name}${entry.description === "" ? "" : `  ·  ${entry.description}`}`.slice(
          0,
          120,
        ),
      })),
      selectedId: state.picked === undefined ? null : `lib:${state.picked}`,
    });
  const buttons: Node[] = [button("run", config.runLabel)];
  if (analysis !== undefined && analysis.error === "") {
    nodes.push(text("payload:regex", literalOf(state.pattern, state.flags)));
    buttons.push(button("client:copy:payload:regex", config.copyLabel));
  }
  nodes.push(...buttons);
  return nodes;
}
