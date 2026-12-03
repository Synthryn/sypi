import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import type { Backend } from "./backend.ts";
import type { EditedFiles } from "./check.ts";
import type { Limits } from "./limits.ts";
import { publishPanel, type Request } from "./panel.ts";
import { diagnosticsTable, findings } from "./present.ts";
import type { Node } from "./rewrite-panel.ts";
import { Workspace, type Obj } from "./shape.ts";

export const DIAGNOSTICS_COMMAND = "diagnostics";
export const DIAGNOSTICS_VIEW = "diagnostics";
export const USAGE = "Use /diagnostics [files...] [--all] [--new]";
export const diagnosticsRoot = {
  kind: "group" as const,
  nodeId: "diagnostics",
  label: "Diagnostics",
  children: [{ kind: "text" as const, nodeId: "status", text: USAGE }],
};

export interface Arguments {
  files: string[];
  severity: "error" | "all";
  onlyNew: boolean;
}

/** `/diagnostics [files...] [-a|--all] [-n|--new]`; a message (never a throw) says what to fix. shortcut: no quoted paths, so a file name with a space cannot be named. */
export function parseArguments(text: unknown): Arguments | string {
  if (text === undefined || text === null) text = "";
  if (typeof text !== "string" || text.length > 4096) return USAGE;
  const out: Arguments = { files: [], severity: "error", onlyNew: false };
  for (const word of text.split(/\s+/u).filter((w) => w !== "")) {
    if (word === "-a" || word === "--all") out.severity = "all";
    else if (word === "-n" || word === "--new") out.onlyNew = true;
    else if (word.startsWith("-")) return `Unknown option ${word}. ${USAGE}`;
    else out.files.push(word);
  }
  if (out.onlyNew && out.files.length === 0)
    return "--new compares with the last check of a file: name the files. " + USAGE;
  return out;
}
/** The table as a panel: a heading line, then one section per file whose rows the client draws as a table. */
export function diagnosticsChildren(table: Obj): Node[] {
  const rows = (table["rows"] as string[][]) ?? [];
  const head: Node = {
    kind: "text",
    nodeId: "status",
    text: `${String(table["summary"])}${table["truncated"] === true ? " (more than shown)" : ""}`,
  };
  const groups: Extract<Node, { kind: "group" }>[] = [];
  for (const [file = "", line = "", severity = "", message = ""] of rows) {
    if (file !== "" || groups.length === 0)
      groups.push({
        kind: "group",
        nodeId: `f${String(groups.length)}`,
        label: file,
        children: [],
      });
    const group = groups[groups.length - 1];
    group?.children.push({
      kind: "text",
      nodeId: `r${String(groups.length - 1)}.${String(group.children.length)}`,
      text: `${line}  ${severity}  ${message.replace(/\s+/gu, " ").replace(/ · /gu, " – ")}`,
    });
  }
  return [head, ...groups];
}

/** `/diagnostics`: runs the same check as `code.diagnostics` and shows the result in a panel. */
export class DiagnosticsCommand {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly revisions = new Map<string, string>();
  constructor(
    private readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly backend: Pick<Backend, "workspace" | "invoke">,
    private readonly edited: EditedFiles,
  ) {}

  private async table(args: Arguments, signal: AbortSignal, limits: Limits): Promise<Obj> {
    if (args.files.length > 0) return this.edited.check(this.backend, args, signal, limits);
    const raw = await this.backend.invoke("diagnostics", {}, signal, limits);
    const all = findings(raw, new Workspace(this.backend.workspace), undefined);
    return diagnosticsTable(
      args.severity === "error" ? all.filter((f) => f.severity === "error") : all,
    );
  }

  /** Shows the result (or why there is none) and answers the command. */
  async run(
    occurrenceId: string,
    scope: PluginHostScope,
    input: unknown,
    signal: AbortSignal,
    limits: Limits,
  ) {
    const given =
      typeof input === "object" && input !== null && "arguments" in input
        ? input.arguments
        : undefined;
    const args = parseArguments(
      typeof given === "object" && given !== null && "text" in given ? given.text : undefined,
    );
    let children: Node[];
    if (typeof args === "string") children = [{ kind: "text", nodeId: "status", text: args }];
    else
      try {
        children = diagnosticsChildren(await this.table(args, signal, limits));
      } catch (error) {
        if (signal.aborted) throw error;
        children = [
          {
            kind: "text",
            nodeId: "status",
            text: (error instanceof Error ? error.message : String(error)).slice(0, 1024),
          },
        ];
      }
    const first = children[0] as { text: string };
    const run = this.queue.then(() =>
      publishPanel(
        {
          instance: this.instance,
          request: this.request,
          view: this.view,
          revisions: this.revisions,
        },
        occurrenceId,
        scope,
        DIAGNOSTICS_VIEW,
        diagnosticsRoot,
        children,
        first.text,
      ),
    );
    this.queue = run.catch(() => undefined);
    await run;
    return { status: "shown" };
  }
}
