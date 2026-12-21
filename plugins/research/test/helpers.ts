import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import type { JobReport } from "../src/host-jobs.ts";
import type { Node } from "../src/panel.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
export const folder = () => {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-research-")));
  boxes.push(dir);
  return dir;
};

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "research" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export interface Child {
  readonly role: string;
  readonly task: string;
}
/** What a fake child answers; a returned promise lets a test hold it. */
export type Reply = (child: Child) => string | Promise<string>;
export interface Setup {
  readonly config?: unknown;
  /** The roles the host offers, with the tools each is bound to. */
  readonly roles?: Record<string, { kind: string }[]>;
  readonly limits?: { active: number; total: number };
  /** Tool names the host lists as installed; the web tools by default. */
  readonly installed?: readonly string[];
  readonly refuseJobs?: boolean;
}

export const WEB = [{ kind: "extension" }, { kind: "extension" }];

/** The tool target the host would send for a role bound to a tool of this kind. */
const target = ({ kind }: { kind: string }) =>
  kind === "core"
    ? { kind, id: "tool" }
    : kind === "mcp"
      ? { kind, selectionId: "selection", toolId: "tool" }
      : { kind, reference: { registrationId: "registration", expectedRevision: "revision" } };

const ref = {
  identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
  submissionId: "submission",
  execution: { profileId: "profile", runId: "run", generation: "g", configRevision: "c" },
};
const binding = (roleId: string, tools: { kind: string }[]) => ({
  origin: "local:research",
  packageId: "research",
  contributionId: "report",
  roleId,
  revision: "r1",
  label: roleId,
  credentialReference: "credential",
  modelReference: "model",
  effort: null,
  instructions: "",
  tools: tools.map(target),
  fileGrantIds: [],
});
/** A child snapshot as the host answers `child.start`, `child.status`, `child.await` and `child.cancel`. */
const snapshot = (runId: string, rest: Record<string, unknown>) => ({
  child: { ...ref, execution: { ...ref.execution, runId } },
  parent: ref,
  role: binding("researcher", []),
  version: "1",
  lifecycle: "running",
  outcome: null,
  retirement: "active",
  result: null,
  ...rest,
});

export type App = ReturnType<typeof app>;

/** Polls until the condition holds; a slow machine gets the time, a broken one fails the test. */
export async function until(condition: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((done) => setImmediate(done));
  }
}

/** A consumer over a fake host: settings, child work, jobs and published panels are all in memory. */
export function app(reply: Reply, setup: Setup = {}) {
  const data = folder();
  let config = setup.config ?? null;
  let revision = 0;
  const panels: { children: Node[]; fallback: string }[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  const jobs: JobReport[] = [];
  const children: Child[] = [];
  const byRun = new Map<string, Child>();
  const cancelled = new Map<string, PromiseWithResolvers<void>>();
  // Effects are admitted and executed in pieces, and parallel children interleave them.
  const admitted = new Map<string, { kind: string; [key: string]: unknown }>();
  const roles = setup.roles ?? { researcher: WEB, planner: WEB };
  const limits = setup.limits ?? { active: 3, total: 16 };
  const execute = async (effect: { kind: string; [key: string]: unknown }) => {
    switch (effect.kind) {
      case "child.roles":
        return {
          status: "completed",
          value: {
            parentRunId: "run",
            contextRevision: "ctx",
            effectiveLimits: { providerRequests: 2, queued: 8, ...limits },
            roles: Object.entries(roles).map(([roleId, tools]) => binding(roleId, tools)),
          },
        };
      case "child.start": {
        const child = { role: String(effect["roleId"]), task: String(effect["task"]) };
        children.push(child);
        const runId = `child-${children.length}`;
        byRun.set(runId, child);
        cancelled.set(runId, Promise.withResolvers<void>());
        return { status: "completed", value: snapshot(runId, {}) };
      }
      case "child.await": {
        const runId = String(effect["childRunId"]);
        const stopped = cancelled.get(runId)?.promise.then(() => undefined);
        const text = await Promise.race([reply(byRun.get(runId) as Child), stopped]);
        return {
          status: "completed",
          value:
            text === undefined
              ? snapshot(runId, { lifecycle: "terminal", outcome: "interrupted", version: "3" })
              : snapshot(runId, {
                  lifecycle: "terminal",
                  outcome: "completed",
                  version: "2",
                  result: { revision: "v", text },
                }),
        };
      }
      case "child.cancel":
        cancelled.get(String(effect["childRunId"]))?.resolve();
        return {
          status: "completed",
          value: snapshot(String(effect["childRunId"]), { lifecycle: "stopping", version: "3" }),
        };
      case "child.status":
        return { status: "completed", value: snapshot(String(effect["childRunId"]), {}) };
      case "child.delegate":
        return { status: "completed", value: { status: "started" } };
      case "job.register":
        return setup.refuseJobs
          ? { status: "refused", reason: "not-authorized" }
          : { status: "completed", value: { status: "registered" } };
      default:
        return { status: "completed", value: { revision: `v${panels.length + 1}` } };
    }
  };
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return {
        configRevision: `rev-${revision}`,
        configuration: config,
        ...(params["includeInstalledTools"]
          ? { installedTools: setup.installed ?? ["web.search", "web.fetch"] }
          : {}),
      };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as { kind: string; [key: string]: unknown };
      const actionId = `a${admitted.size}`;
      admitted.set(actionId, effect);
      effects.push(effect);
      const view = (effect["delivery"] as { view?: { root: { children: Node[] } } } | undefined)
        ?.view;
      if (view)
        panels.push({
          children: view.root.children,
          fallback: (view as unknown as { fallback: { text: string } }).fallback.text,
        });
      return { actionId, actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute")
      return execute(admitted.get(String(params["actionId"])) as { kind: string });
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(instance, request, { registrationId: "r", revision: "v0" }, data);
  consumer.attachHost((report) => jobs.push(report));
  const scope = (run = "panel-run", operation = "op") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: operation,
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const latest = () => panels.at(-1)?.children ?? [];
  const all = () => flat(latest());
  return {
    consumer,
    data,
    effects,
    panels,
    jobs,
    children,
    latest,
    call: (input: unknown, remainingMs = 60000, signal?: AbortSignal, run = "run") =>
      consumer.invoke(
        "occ",
        scope(run, `op-${run}`),
        "research.report",
        input as never,
        remainingMs,
        `inv-${run}`,
        signal,
      ) as Promise<{ text: string; complete: boolean; sources: number; saved: string }>,
    command: (text = "") => consumer.command("occ", scope(), text),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope(),
        nodeId,
        value: { kind: "press" },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    all,
    buttons: () => all().flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    texts: () => all().flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    kinds: () => all().map((node) => node.kind),
    nextConfig: (next: object | null) => {
      config = next;
      revision++;
    },
  };
}
