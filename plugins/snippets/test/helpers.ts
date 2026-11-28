import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/panel.ts";
import { Panel } from "../src/session.ts";
import { Store } from "../src/store.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
export function folder(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-snippets-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "snippets" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

const clock = () => new Date(2026, 10, 28, 9, 5, 7).getTime();

/** A consumer and panel over a fake host; a write effect really writes, as the host does once approved. */
export function app(root: string, config: unknown = null, code = true, approve = true) {
  const panels: Node[][] = [];
  const writes: Record<string, unknown>[] = [];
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
      if (last["kind"] === "presentation.publish") {
        const view = (last["delivery"] as { view: { root: { children: Node[] } } }).view;
        panels.push(view.root.children);
        return { status: "completed", value: { revision: "v2" } };
      }
      writes.push(last);
      if (!approve) return { status: "refused", effects: "none", reason: "declined" };
      writeFileSync(last["path"] as string, last["newText"] as string);
      return { status: "completed", value: { status: "written" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const store = new Store(join(root, "data", "snippets"));
  const panel = new Panel(host, store, { registrationId: "r", revision: "v1" }, root, code, clock);
  const consumer = new Consumer(host, store, panel, root, clock);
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
  return {
    store,
    writes,
    panels,
    read: (path: string) => readFileSync(join(root, path), "utf8"),
    call: (tool: string, input: unknown) =>
      consumer.invoke("occ", scope(), tool, input as never) as Promise<Record<string, unknown>>,
    open: (text = "") =>
      consumer.invoke("occ", scope("panel"), "snip", { arguments: { text } } as never),
    capture: (text: string) =>
      consumer.invoke("occ", scope("panel"), "snip-new", { arguments: { text } } as never),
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
