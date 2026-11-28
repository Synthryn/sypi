import { MODEL_NAME, type Listing } from "./api.ts";
import type { Configuration } from "./config.ts";
import {
  badgesNode,
  button,
  choice,
  clip,
  group,
  input,
  tableNode,
  text,
  type Drawn,
  type Node,
} from "./nodes.ts";
import { bytes, type Running } from "./parse.ts";
import { listTable, runningLine } from "./tools.ts";

export const IDLE = "Use /models-local to see the models installed on your local servers.";
export const PULL_BYTES = 200;
/** A node id is at most 256 bytes. */
const ID_BYTES = 256;

/** A button id that asks the client to put `text` in the message; too long a text is not offered. */
const insertId = (message: string): string | undefined =>
  Buffer.byteLength(`client:insert:${message}`) <= ID_BYTES
    ? `client:insert:${message}`
    : undefined;

/** The buttons that fill the message with the command that pulls or removes `name` (the command asks the person). */
function command(verb: "pull" | "remove", name: string, label: string): Node[] {
  const id = MODEL_NAME.test(name) ? insertId(`/models-local ${verb} ${name}`) : undefined;
  return id === undefined ? [] : [button(id, label)];
}

/** What the person chose in one session's panel. */
export interface View {
  selected: string;
  pull: string;
  /** The details of `selected`, as lines of text. */
  detail: string;
}

/** The status line text: the loaded model, with its memory and a count of the others. */
export function statusText(config: Configuration, running: readonly Running[]): string {
  const first = running[0];
  if (!first) return config.statusIdle;
  const more = running.length > 1 ? ` +${running.length - 1}` : "";
  return `${first.name}${more}${config.statusMemory ? ` · ${bytes(first.size, config.sizeUnits)}` : ""}`;
}

/** The panel for a listing, or for the reason there is none. */
export function panelChildren(options: {
  readonly listing: Listing | undefined;
  readonly problem: string;
  readonly view: View;
  readonly config: Configuration;
  readonly drawn: Drawn;
  readonly notice: string;
}): Node[] {
  const { listing, problem, view, config, drawn, notice } = options;
  const pulling: Node[] = [
    input("pullname", "Model to pull (for example llama3.2:3b)", view.pull, PULL_BYTES),
    ...command("pull", view.pull, "Pull"),
  ];
  if (!listing)
    return [
      text("status", notice === "" ? problem : `${notice}\n${problem}`),
      ...(config.ollamaUrl === "" ? [] : pulling),
      button("refresh", "Refresh"),
    ];
  const { columns, rows } = listTable(config, listing);
  const selected = listing.models.find((model) => model.name === view.selected);
  const head = `${listing.models.length} installed model${listing.models.length === 1 ? "" : "s"}; ${runningLine(config, listing.running)}`;
  const lines = [notice, head, ...listing.notes.map((note) => clip(note, 300))].filter(
    (line) => line !== "",
  );
  return [
    text("status", lines.join("\n")),
    ...(listing.running.length === 0
      ? []
      : [
          badgesNode(
            "running",
            listing.running.map((run) => ({
              label: `${run.name} · ${bytes(run.size, config.sizeUnits)}`,
              tone: "success" as const,
            })),
            drawn,
          ),
        ]),
    rows.length === 0
      ? text("empty", "No models are installed. Pull one below.")
      : tableNode("table", columns, rows.slice(0, config.tableRows), drawn),
    ...(rows.length === 0
      ? []
      : [
          choice(
            "model",
            "Details of",
            listing.models.map((model) => ({ id: model.name, label: clip(model.name, 60) })),
            view.selected,
          ),
        ]),
    ...(selected && view.detail !== ""
      ? [group("detail", selected.name, [text("lines", view.detail)])]
      : []),
    ...pulling,
    ...(selected?.server === "ollama"
      ? command("remove", selected.name, `Remove ${clip(selected.name, 40)}`)
      : []),
    button("refresh", "Refresh"),
  ];
}
