import type { Configuration } from "./config.ts";
import {
  badgesNode,
  button,
  codeNode,
  input,
  progressNode,
  text,
  type Drawn,
  type Node,
} from "./nodes.ts";
import { excerpt, languageOf, type Checked, type Listed, type Tour } from "./tour.ts";

export interface Form {
  file: string;
  title: string;
  note: string;
}
export interface PanelState {
  readonly config: Configuration;
  readonly drawn: Drawn;
  readonly notice: string;
  readonly mode: "list" | "play" | "record";
  readonly list: readonly Listed[];
  /** The `client:insert:` button that asks the agent to draft a tour, when there is a topic. */
  readonly ask: string;
  readonly id: string;
  readonly tour: Tour | undefined;
  readonly index: number;
  /** Per step why it is stale; empty text when it is fine. */
  readonly stale: readonly string[];
  /** The current step's file, read afresh. */
  readonly current: Checked | undefined;
  readonly form: Form;
}

export const FIELD_BYTES = 4000;
export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

/** One dot per step: passed, current, to come, or stale. */
export function dots(count: number, index: number, stale: readonly string[]): string {
  return Array.from({ length: count }, (_, at) =>
    (stale[at] ?? "") !== "" ? "⚠" : at === index ? "◉" : at < index ? "●" : "○",
  ).join(" ");
}

/** A note's markdown as plain words: the panel draws text, so emphasis marks would show as typed. */
export const plain = (markdown: string) =>
  markdown
    .replace(/^```.*$/gmu, "")
    .replace(/^#{1,6}\s+/gmu, "")
    .replace(/(\*\*|__)(.+?)\1/gsu, "$2")
    .replace(/`([^`\n]+)`/gu, "$1")
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/gu, "$1")
    .trim();

export const rangeOf = (line: number, endLine: number) =>
  endLine > line ? `${line}-${endLine}` : String(line);

function listNodes(state: PanelState): Node[] {
  const nodes: Node[] = [];
  const { list } = state;
  if (list.length === 0)
    nodes.push(
      text(
        "empty",
        `No tours in ${state.config.toursFolder}. Ask for one with /tour-code new <topic>, or add steps with /tour-code record <file>:<lines>.`,
      ),
    );
  else
    nodes.push({
      kind: "choice",
      nodeId: "tour",
      label: `Tours in ${state.config.toursFolder}`,
      options: list.map((item) => ({
        id: `tour:${item.id}`,
        label: clip(
          item.tour === undefined
            ? `${item.id}  ·  ⚠ ${item.error ?? "not a tour"}`
            : `${item.tour.title}  ·  ${plural(item.tour.steps.length, "step")}`,
          120,
        ),
        ...(item.tour === undefined ? {} : { icon: "book" }),
      })),
      selectedId: null,
    });
  if (state.ask !== "") nodes.push(button(state.ask, "Ask the agent to draft it", "ask"));
  nodes.push(button("record", "Record a step", "plus"), button("run", "Refresh", "refresh"));
  return nodes;
}

function recordNodes(state: PanelState): Node[] {
  const { form } = state;
  return [
    text(
      "record-intro",
      state.tour === undefined
        ? "Adds a step to “Recorded tour” (recorded.json), made if it does not exist."
        : `Adds a step to “${state.tour.title}”.`,
    ),
    input("rec-file", "File and lines, e.g. src/app.ts:10-24", form.file, 400),
    input("rec-title", "Step title (the file name when empty)", form.title, 400),
    input("rec-note", "Note (markdown)", form.note, FIELD_BYTES, 4),
    button("rec-add", "Add step", "plus"),
    button("rec-cancel", "Cancel", "close"),
  ];
}

function stepNodes(state: PanelState, tour: Tour): Node[] {
  const { config, drawn, index } = state;
  const step = tour.steps[index];
  if (step === undefined) return [text("gone", "This tour has no such step.")];
  const stale = state.stale[index] ?? "";
  const staleCount = state.stale.filter((reason) => reason !== "").length;
  const nodes: Node[] = [
    badgesNode(
      "badges",
      [
        { label: `Step ${index + 1} of ${tour.steps.length}`, tone: "info" },
        ...(stale === "" ? [] : [{ label: "Stale step", tone: "danger" as const }]),
        ...(staleCount > 0 && stale === ""
          ? [{ label: plural(staleCount, "stale step"), tone: "warning" as const }]
          : []),
      ],
      drawn,
    ),
  ];
  if (config.showProgress)
    nodes.push(progressNode("progress", "Progress", index + 1, tour.steps.length, drawn));
  if (config.showDots) nodes.push(text("dots", dots(tour.steps.length, index, state.stale)));
  // The controls come first and the next step first among them: the panel scrolls, a button must not hide below the code.
  nodes.push(
    index < tour.steps.length - 1
      ? button("next", config.nextLabel, "down")
      : button("done", "Done", "success"),
  );
  if (index > 0) nodes.push(button("back", config.backLabel, "up"));
  if (stale === "") nodes.push(button("open", config.openLabel, "open"));
  nodes.push(
    text("title", `${index + 1}. ${step.title}`),
    text("where", `${step.file}:${rangeOf(step.line, step.endLine)}`),
  );
  if (plain(step.note) !== "") nodes.push(text("note", plain(step.note)));
  if (stale !== "")
    nodes.push(
      text("stale", `This step no longer matches the code: ${stale} Update ${tour.title}.`),
    );
  else if (state.current !== undefined) {
    const shown = excerpt(state.current.lines, step, config.excerptLines, config.contextLines);
    nodes.push(codeNode("code", languageOf(step.file), shown.text, drawn));
    if (shown.hidden > 0)
      nodes.push(
        text(
          "hidden",
          `${plural(shown.hidden, "more highlighted line")} not shown (excerptLines).`,
        ),
      );
  }
  if (tour.steps.length > 1)
    nodes.push({
      kind: "choice",
      nodeId: "goto",
      label: "Steps",
      options: tour.steps.map((item, at) => ({
        id: `step:${at}`,
        label: clip(`${at + 1}. ${item.title}`, 100),
        ...((state.stale[at] ?? "") === "" ? {} : { icon: "warning" }),
      })),
      selectedId: `step:${index}`,
    });
  nodes.push(button("record", "Record a step", "plus"), button("list", "All tours", "book"));
  return nodes;
}

/** The /tour-code panel: the tour list, a step of a tour, or the form that records a step. */
export function panelChildren(state: PanelState): Node[] {
  const nodes: Node[] = [];
  if (state.notice !== "") nodes.push(text("notice", state.notice));
  if (state.mode === "record") nodes.push(...recordNodes(state));
  else if (state.mode === "play" && state.tour !== undefined)
    nodes.push(...stepNodes(state, state.tour));
  else nodes.push(...listNodes(state));
  return nodes;
}

/** Where the panel is, as the plain text shown where the client cannot draw it. */
export function summaryOf(state: PanelState): string {
  const step = state.tour?.steps[state.index];
  if (state.mode === "play" && state.tour !== undefined && step !== undefined)
    return `${state.tour.title}, step ${state.index + 1} of ${state.tour.steps.length}: ${step.title} (${step.file}:${rangeOf(step.line, step.endLine)})`;
  return state.list.length === 0
    ? "No code tours yet. /tour-code new <topic> asks the agent for one."
    : `${plural(state.list.length, "code tour")}: ${state.list.map((item) => item.id).join(", ")}`;
}
