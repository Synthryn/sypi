import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isPublicClientNode } from "@synthryn/sypi/sdk/protocol";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Drawn, Node } from "../src/nodes.ts";
import { Panel } from "../src/session.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
export function folder(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-code-tour-")));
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
  package: { id: "code-tour" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export const ALL: Drawn = { badges: true, code: true, progress: true };

export const tour = (steps: object[], title = "How it works") => JSON.stringify({ title, steps });
export const LINES = Array.from({ length: 40 }, (_, at) => `line ${at + 1}`).join("\n") + "\n";

const scope = (run = "run") =>
  ({
    runtimeId: "runtime",
    historyId: "history",
    sessionId: "session",
    profileId: "profile",
    runId: run,
    operationId: "op",
    generation: "generation",
    configRevision: "rev",
  }) as PluginHostScope;

/** A consumer and panel over a fake host; a write effect really writes, as the host does once approved. */
export function app(root: string, config: unknown = null, drawn: Drawn = ALL, approve = true) {
  const panels: Node[][] = [];
  const writes: Record<string, unknown>[] = [];
  const opened: Record<string, unknown>[] = [];
  let last: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: "rev", configuration: config };
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      const published = (last["delivery"] as { view?: { root: unknown } } | undefined)?.view;
      if (published && !isPublicClientNode(published.root))
        throw new Error(`The host would refuse this tree: ${JSON.stringify(published.root)}`);
      return { actionId: "a", actionRevision: "r", remainingMs: params["remainingMs"] };
    }
    if (method === "host.effect.execute") {
      if (last["kind"] === "presentation.publish") {
        const view = (last["delivery"] as { view: { root: { children: Node[] } } }).view;
        panels.push(view.root.children);
        return { status: "completed", value: { revision: "v2" } };
      }
      if (last["kind"] === "workspace.open") {
        opened.push(last);
        return { status: "completed", value: { status: "requested" } };
      }
      writes.push(last);
      if (!approve) return { status: "refused", effects: "none", reason: "declined" };
      mkdirSync(dirname(last["path"] as string), { recursive: true });
      writeFileSync(last["path"] as string, last["newText"] as string);
      return { status: "completed", value: { status: "written" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const panel = new Panel(host, { registrationId: "r", revision: "v1" }, root, drawn);
  const consumer = new Consumer(host, panel, root);
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const nodes = () => flat(panels.at(-1) ?? []);
  return {
    writes,
    opened,
    read: (path: string) => readFileSync(join(root, path), "utf8"),
    call: (input: unknown) =>
      consumer.invoke("occ", scope(), "code_tour_write", input as never) as Promise<
        Record<string, unknown>
      >,
    open: (text = "") =>
      consumer.invoke("occ", scope("panel"), "tour-code", { arguments: { text } }),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    choose: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    node: (nodeId: string) => nodes().find((found) => found.nodeId === nodeId),
    texts: () => nodes().flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => nodes().flatMap((node) => (node.kind === "button" ? [node.label] : [])),
  };
}
