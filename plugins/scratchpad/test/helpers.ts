import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/panel.ts";
import { Panel } from "../src/session.ts";
import { Store } from "../src/store.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
export function folder(): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-scratchpad-")));
  boxes.push(root);
  return root;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "scratchpad" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** A consumer and panel over a fake host that records each published panel. */
export function app(root: string, config: unknown = null) {
  const panels: Node[][] = [];
  let revision = 0;
  let last: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      return { actionId: "a", actionRevision: "r", remainingMs: params["remainingMs"] };
    }
    if (method === "host.effect.execute") {
      panels.push(
        (last["delivery"] as { view: { root: { children: Node[] } } }).view.root.children,
      );
      return { status: "completed", value: { revision: "v2" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const store = new Store(join(root, "pads"));
  const panel = new Panel(host, store, { registrationId: "r", revision: "v1" });
  const consumer = new Consumer(host, store, panel);
  const scope = (run = "run") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const command = (id: string, text: string) =>
    consumer.invoke("occ", scope("panel"), id, { arguments: { text } } as never);
  return {
    store,
    panels,
    call: (tool: string, input: unknown) =>
      consumer.invoke("occ", scope(), tool, input as never) as Promise<Record<string, unknown>>,
    open: (text = "") => command("pad", text),
    add: (text: string) => command("pad-add", text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    choose: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    nodes: () => flat(panels.at(-1) ?? []),
    texts: () =>
      flat(panels.at(-1) ?? []).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () =>
      flat(panels.at(-1) ?? []).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}
