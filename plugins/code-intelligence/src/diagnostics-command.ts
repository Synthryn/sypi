import { join } from "node:path";
import {
  confirmDialog,
  expectDialogValue,
  plural,
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { Backend } from "./backend.ts";
import type { EditedFiles } from "./check.ts";
import { fixFleet, groupByFile, type Row } from "./fleet.ts";
import { hostEffect, hostWriter } from "./host-effect.ts";
import { limitsOf, type Limits } from "./limits.ts";
import { publishPanel, type Request } from "./panel.ts";
import { diagnosticsTable, findings } from "./present.ts";
import { readText } from "./rewrite.ts";
import type { Node } from "./rewrite-panel.ts";
import { Workspace, type Obj } from "./shape.ts";
import { tscExecutable } from "./tsc-binary.ts";
import {
  DOWNLOAD_TYPESCRIPT,
  TypescriptDownload,
  typescriptChildren,
  typescriptNodes,
} from "./typescript-panel.ts";

export const DIAGNOSTICS_COMMAND = "diagnostics";
export const DIAGNOSTICS_VIEW = "diagnostics";
export const FIX_ALL = "fix-all";
export const DIAGNOSTICS_ACTION = {
  id: "diagnostics-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const USAGE = "Use /diagnostics [files...] [--all] [--new]";
export const diagnosticsRoot = {
  kind: "group" as const,
  nodeId: "diagnostics",
  label: "Diagnostics",
  children: [
    ...typescriptNodes,
    { kind: "text" as const, nodeId: "status", text: USAGE },
    { kind: "button" as const, nodeId: FIX_ALL, label: "Fix all" },
  ],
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
export function diagnosticsChildren(table: Obj, fixable = false): Node[] {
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
  // The first button of a view is drawn as its primary one.
  return [
    head,
    ...(fixable && table["count"] !== 0
      ? [{ kind: "button" as const, nodeId: FIX_ALL, label: "Fix all" }]
      : []),
    ...groups,
  ];
}

/** What the panel shows while the fix fleet works and after it: one section per file with its state. */
export function fleetChildren(rows: readonly Row[], notice: string): Node[] {
  const waiting = rows.filter(
    (row) => row.phase === "queued" || row.phase === "fixing" || row.phase === "approval",
  );
  return [
    {
      kind: "text",
      nodeId: "status",
      text: notice || `Fixing ${String(rows.length)} files, ${String(waiting.length)} still open`,
    },
    ...rows.map((row, index): Node => ({
      kind: "group",
      nodeId: `f${String(index)}`,
      label: row.path,
      children: [
        { kind: "text", nodeId: `s${String(index)}`, text: `${row.phase}: ${row.detail}` },
      ],
    })),
  ];
}

/** `/diagnostics`: runs the same check as `code.diagnostics` and shows the result in a panel. */
export class DiagnosticsCommand {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly revisions = new Map<string, string>();
  /** Sessions with a fix fleet running: one press at a time per session. */
  private readonly fleets = new Set<string>();
  constructor(
    private readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly backend: Pick<Backend, "workspace" | "invoke">,
    private readonly edited: EditedFiles,
    private readonly typescript = new TypescriptDownload(),
    private readonly tsc: () => string | undefined = tscExecutable,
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
        children = diagnosticsChildren(
          await this.table(args, signal, limits),
          limits.diagnosticsFixAll,
        );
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
    await this.publish(occurrenceId, scope, [...typescriptChildren("", this.tsc), ...children]);
    return { status: "shown" };
  }

  /** One publication at a time: each needs the revision the last one made. */
  private publish(occurrenceId: string, scope: PluginHostScope, children: Node[]) {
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
    return run;
  }

  /**
   * The Fix all press. The fleet is bound to the pressing run's session, profile and occurrence: its
   * helpers are children of that run, and every file change is a host write the person approves.
   */
  async action(
    params: PluginHostMethodMap["plugin.view.action"]["params"],
    signal: AbortSignal,
  ): Promise<PluginHostJson> {
    const { occurrenceId, scope, nodeId, value, remainingMs } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (value.kind !== "press" || (nodeId !== FIX_ALL && nodeId !== DOWNLOAD_TYPESCRIPT))
      throw new Error("Unsupported action");
    if (nodeId === DOWNLOAD_TYPESCRIPT) {
      let last = "";
      await this.typescript.press((text) => {
        last = text;
        return this.publish(occurrenceId, scope, typescriptChildren(text));
      }, signal);
      return { status: last.slice(0, 256) };
    }
    const say = async (text: string) => {
      await this.publish(occurrenceId, scope, [{ kind: "text", nodeId: "status", text }]);
      return { status: text.slice(0, 256) };
    };
    const { configuration } = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    const limits = limitsOf(configuration);
    if (!limits.diagnosticsFixAll) return say("Fix all is off (diagnosticsFixAll setting).");
    if (this.fleets.has(scope.sessionId)) return say("A fix is already running in this session.");
    this.fleets.add(scope.sessionId);
    const end = Date.now() + remainingMs;
    const left = () => Math.max(1, end - Date.now());
    let rows: readonly Row[] = [];
    try {
      const raw = await this.backend.invoke("diagnostics", {}, signal, limits);
      const items = findings(raw, new Workspace(this.backend.workspace), undefined).filter(
        (item) => item.severity === "error" || item.severity === "warning",
      );
      const effect = async (spec: Parameters<typeof hostEffect>[3]) => {
        const done = await hostEffect(
          this.request,
          this.instance.instanceId,
          occurrenceId,
          spec,
          left(),
        );
        if (done.status !== "completed")
          throw new Error(`${spec.kind}: ${done.status}${done.reason ? ` (${done.reason})` : ""}`);
        return done.value;
      };
      const { groups } = groupByFile(items, limits.diagnosticsFixMaxFiles);
      if (groups.length === 0) return say("No diagnostics to fix.");
      // Helpers are model calls; nothing starts until the person agrees to this exact count.
      const asked = await effect(
        confirmDialog(`Fix ${plural(groups.length, "file")} with helper agents?`, {
          message: `Starts one read-only helper per file (${plural(
            groups.reduce((n, g) => n + g.findings.length, 0),
            "finding",
          )}), each a model call. Every change is still shown as a diff and written only when you approve it.`,
          confirmLabel: "Fix",
          declineLabel: "Cancel",
        }),
      );
      if (expectDialogValue(asked).confirmed !== true)
        return say("Fix all cancelled; no helper started.");
      const summary = await fixFleet(
        {
          effect,
          write: (write) =>
            hostWriter(this.request, this.instance.instanceId, occurrenceId, left())(write),
          read: (path) => readText(join(this.backend.workspace, path), limits.maxFileBytes),
          show: (now, notice) => {
            rows = now.map((row) => ({ ...row }));
            return this.publish(occurrenceId, scope, fleetChildren(rows, notice));
          },
        },
        scope.runId,
        params.invocationId,
        items,
        limits,
        signal,
      );
      await this.publish(occurrenceId, scope, fleetChildren(rows, summary));
      return { status: summary.slice(0, 256) };
    } finally {
      this.fleets.delete(scope.sessionId);
    }
  }
}
