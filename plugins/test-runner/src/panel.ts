import { randomUUID } from "node:crypto";
import type { ContributionDelivery, ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginHostScope } from "sypi/sdk/host";
import type { Settings } from "./config.ts";
import { clip, failedOf, type Run, type TestCase } from "./model.ts";
import { failureText, succeeded, summaryLine } from "./report.ts";
import { earlierLine, type Earlier } from "./state.ts";
import type { Host } from "./host.ts";

export const VIEW = "tests";
export const IDLE = "Use /tests, then Run all tests, to run the project's tests.";
export const ACTION = { id: "tests-action", inputContract: "json-v1", outputContract: "json-v1" };

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** A run that has not finished, as far as the panel can tell. */
export interface Running {
  readonly framework: string;
  readonly scope: string;
  readonly startedAt: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface View {
  readonly run: Run | undefined;
  readonly history: readonly Earlier[];
  readonly running: Running | undefined;
  readonly notice: string;
  readonly config: Settings;
}

const BUDGET = 56_000;
const FILE_BUTTONS = 4;
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });

export const root = {
  kind: "group" as const,
  nodeId: "tests",
  label: "Tests",
  children: [text("status", IDLE), button("run:all", "Run all tests")],
};

export const viewDeclaration: ContributionDescriptor = {
  kind: "view",
  contributionId: "tests-view",
  viewId: VIEW,
  placement: { surface: "session-panel", position: 0 },
  requiredInteractions: ["group", "text", "button"],
  fallback: { kind: "text", text: IDLE },
  root,
  actionHandler: ACTION,
};

/** The failed tests of a run in panel order; button `run:test:<i>` runs the i-th. */
export const failedTests = (run: Run | undefined): readonly TestCase[] =>
  run ? failedOf(run) : [];

/** The files with failures; button `run:file:<i>` runs the i-th. */
export const failedFiles = (run: Run | undefined): readonly string[] => [
  ...new Set(failedTests(run).flatMap((test) => (test.file === "" ? [] : [test.file]))),
];

function statusLine(view: View): string {
  const { run, running } = view;
  if (running) {
    const seconds = Math.floor((Date.now() - running.startedAt) / 1000);
    const so = [
      `${running.passed} passed`,
      `${running.failed} failed`,
      `${running.skipped} skipped`,
    ].join(", ");
    return `… Running ${running.framework} (${running.scope}) for ${seconds} s: ${so} so far`;
  }
  return run ? `${succeeded(run) ? "✓" : "✗"} ${summaryLine(run)} (${run.scope})` : IDLE;
}

function build(view: View, failures: number): Node[] {
  const { run, running, config } = view;
  const failed = failedTests(run);
  const files = failedFiles(run);
  const shown = failed.slice(0, Math.min(failures, config.panelFailures));
  const settled = run !== undefined && !running;
  const nodes: Node[] = [text("status", statusLine(view))];
  if (view.notice !== "") nodes.push(text("notice", view.notice));
  // The buttons come first: the panel is short, and the failures below it can be long.
  if (running) nodes.push(button("stop", "Stop the run"));
  else {
    nodes.push(button("run:all", "Run all tests"));
    if (failed.length > 0)
      nodes.push(button("run:failed", `Run the ${failed.length} failed again`));
    for (const [at, file] of files.slice(0, FILE_BUTTONS).entries())
      nodes.push(button(`run:file:${at}`, `Run ${clip(file, 120)}`));
  }
  nodes.push(button("refresh", "Refresh"));
  if (settled) {
    nodes.push(text("command", `$ ${run.command}`));
    for (const [at, error] of run.errors.slice(0, 5).entries())
      nodes.push(text(`error:${at}`, clip(error, 600)));
  }
  if (settled && failed.length > 0)
    nodes.push({
      kind: "group",
      nodeId: "failed",
      label: `Failed tests (${failed.length})`,
      children: [
        ...shown.map(
          (test, at): Node => ({
            kind: "group",
            nodeId: `test:${at}`,
            label: clip([...test.suite.slice(-2), test.name].join(" › "), 300),
            children: [
              // The group's label is the title line failureText starts with.
              text(
                `why:${at}`,
                failureText(test, config.panelDetailLines).split("\n").slice(1).join("\n"),
              ),
              button(`run:test:${at}`, "Run this test"),
            ],
          }),
        ),
        ...(failed.length > shown.length
          ? [text("more", `${failed.length - shown.length} more failed tests not listed.`)]
          : []),
      ],
    });
  if (view.history.length > 0 && config.panelHistory > 0)
    nodes.push({
      kind: "group",
      nodeId: "earlier",
      label: "Earlier runs",
      children: view.history
        .slice(0, config.panelHistory)
        .map((item, at) => text(`run:${at}`, clip(earlierLine(item), 400))),
    });
  return nodes;
}

/** The panel's tree; the failures shrink until the whole delivery fits one host frame. */
export function panelChildren(view: View): Node[] {
  let failures = view.config.panelFailures;
  let nodes = build(view, failures);
  while (Buffer.byteLength(JSON.stringify(nodes)) > BUDGET && failures > 0) {
    failures = Math.floor(failures / 2);
    nodes = build(view, failures);
  }
  return nodes;
}

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): ("text" | "button" | "group")[] {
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

/** Publishes the panel of one operation; a later publish of the same operation updates it. */
export class Panel {
  private readonly revisions = new Map<string, string>();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  async show(occurrenceId: string, scope: PluginHostScope, view: View) {
    const children = panelChildren(view);
    const status = children[0]?.kind === "text" ? children[0].text : IDLE;
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.host.instance.package.id,
          pluginGeneration: this.host.instance.generation,
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: clip(status, 1024) },
        root: { ...root, children } as never,
      },
    };
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = (await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    })) as { revision?: unknown } | null;
    if (typeof result?.revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, result.revision);
  }
}
