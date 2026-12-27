import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Host, type JobReport, type Request } from "../src/host.ts";
import type { Node } from "../src/nodes.ts";
import { Scheduler } from "../src/schedule.ts";
import { Store } from "../src/store.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
export const folder = (): string => {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-scheduler-")));
  boxes.push(dir);
  return dir;
};

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "scheduler", origin: "local:sypi-scheduler" },
} as unknown as PluginHostInstance;
const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "op",
  generation: "generation",
  configRevision: "rev",
} as PluginHostScope;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** A local time, so the tests mean the same in every time zone. */
export const at = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime();

interface Behaviour {
  /** The answer to `model.submit`, or an Error to refuse it. */
  answer?: string | Error;
  /** What the submitted turn used, also when it fails. */
  usage?: { tokens: number; costUsd: number; unpriced: boolean };
  /** The model never answers, as when the process stops in the middle of a run. */
  hangs?: boolean;
  settings?: Record<string, unknown>;
  /** Whether the Jobs tray takes the registration. */
  tray?: boolean;
}

/** A scheduler over a fake host, a data folder and a clock the test moves. */
export function app(dir: string, start: number, behaviour: Behaviour = {}) {
  const panels: { children: Node[]; fallback: string }[] = [];
  const notices: string[] = [];
  const effects: Record<string, unknown>[] = [];
  const reports: JobReport[] = [];
  let last: Record<string, unknown> = {};
  let now = start;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      return { actionId: "a", actionRevision: "r", remainingMs: params["remainingMs"] };
    }
    if (method === "host.configuration.read") return { configuration: behaviour.settings ?? {} };
    if (method !== "host.effect.execute") throw new Error(`Unexpected host call ${method}`);
    effects.push(last);
    if (last["kind"] === "presentation.publish") {
      const delivery = last["delivery"] as {
        kind: string;
        text?: string;
        view?: { root: { children: Node[] }; fallback: { text: string } };
      };
      if (delivery.kind === "notification") notices.push(delivery.text ?? "");
      else
        panels.push({
          children: delivery.view?.root.children ?? [],
          fallback: delivery.view?.fallback.text ?? "",
        });
      return { status: "completed", value: { revision: `v${effects.length}` } };
    }
    if (last["kind"] === "job.register")
      return behaviour.tray === false
        ? { status: "refused", effects: "none", reason: "no tray" }
        : { status: "completed", value: { status: "registered" } };
    if (last["kind"] === "model.submit") {
      if (behaviour.hangs) return new Promise(() => {});
      if (behaviour.answer instanceof Error)
        return {
          status: "failed",
          effects: "known",
          reason: behaviour.answer.message,
          value: { usage: behaviour.usage },
        };
      return {
        status: "completed",
        value: { text: behaviour.answer ?? "Three PRs are open.", usage: behaviour.usage },
      };
    }
    throw new Error(`Unexpected effect ${String(last["kind"])}`);
  }) as Request;
  const host = new Host(instance, request, (report) => reports.push(report));
  const store = new Store(dir);
  const scheduler = new Scheduler(
    host,
    {
      panel: { registrationId: "p", revision: "v0" },
      notice: { registrationId: "n", revision: "v0" },
    },
    store,
    () => now,
  );
  const nodes = () => flat(panels.at(-1)?.children ?? []);
  const action = (nodeId: string, value: unknown) =>
    scheduler.action({
      occurrenceId: "occ",
      scope,
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    effects,
    reports,
    notices,
    panels,
    at: (time: number) => void (now = time),
    run: (text: string) => scheduler.invoke("occ", scope, text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    node: (nodeId: string) => nodes().find((found) => found.nodeId === nodeId),
    texts: () => nodes().flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => nodes().flatMap((node) => (node.kind === "button" ? [node.label] : [])),
    wake: () => nodes().find((node) => node.nodeId.startsWith("wake:")),
  };
}
