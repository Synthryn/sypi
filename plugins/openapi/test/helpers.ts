import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isPublicClientNode } from "@synthryn/sypi/sdk/protocol";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { Library } from "../src/library.ts";
import type { Node } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import type { Result } from "../src/tools.ts";

export const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway workspace holding the given files. */
export function workspace(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-openapi-")));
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
  package: { id: "openapi" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

interface Options {
  /** What a request sent from the form answers (the host's network value), or why it failed. */
  answer?: {
    statusCode: number;
    body: string;
    headers?: Record<string, string>;
    truncated?: boolean;
  };
  refuse?: string;
  drawn?: boolean;
  /** What a remote spec's URL answers: its text and status. */
  remote?: { text: string; status?: number };
  now?: () => number;
}

/** A consumer over a fake host: settings come from `config`; effects are recorded. */
export function app(root: string, config: Record<string, unknown> = {}, options: Options = {}) {
  let current: Record<string, unknown> = config;
  let revision = 0;
  const panels: { children: Node[]; fallback: string }[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  const configReads: unknown[] = [];
  let admitted: { kind: string; saveTo?: string; responseHeaders?: true } = { kind: "" };
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read") {
      configReads.push(params);
      return {
        configRevision: `rev-${revision}`,
        configuration: current,
      };
    }
    if (method === "host.effect.admit") {
      const effect = params["effect"] as {
        kind: string;
        saveTo?: string;
        responseHeaders?: true;
        delivery?: { view: { root: Node & { children: Node[] }; fallback: { text: string } } };
      };
      effects.push(effect);
      admitted = effect;
      const view = effect.delivery?.view;
      if (view && !isPublicClientNode(view.root))
        throw new Error(
          `The host would refuse this tree: ${JSON.stringify(view.root).slice(0, 400)}`,
        );
      if (view) panels.push({ children: view.root.children, fallback: view.fallback.text });
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      if (admitted.kind === "network.request" && admitted.responseHeaders) {
        if (options.refuse) return { status: "failed", reason: options.refuse };
        return {
          status: "completed",
          value: options.answer ?? { statusCode: 200, body: "", headers: {} },
        };
      }
      if (admitted.kind === "network.request") {
        const remote = options.remote ?? { text: "", status: 404 };
        const status = remote.status ?? 200;
        if (status < 300 && admitted.saveTo)
          writeFileSync(admitted.saveTo, remote.text, { flag: "wx" });
        return {
          status: "completed",
          value: { statusCode: status, body: "", savedBytes: remote.text.length },
        };
      }
      return { status: "completed", value: { revision: "v2" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const drawn = options.drawn ?? true;
  const host = new Host(instance, request);
  const library = new Library(root, options.now);
  const consumer = new Consumer(
    host,
    library,
    new Publisher(
      host,
      { registrationId: "r", revision: "v1" },
      { badges: drawn, table: drawn, code: drawn },
    ),
  );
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
  const latest = () => panels.at(-1)?.children ?? [];
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    consumer,
    library,
    effects,
    panels,
    latest,
    call: (tool: string, input: unknown = {}) =>
      consumer.invoke("occ", scope(), tool, input as never, 60000) as unknown as Promise<Result>,
    command: (text = "") => consumer.command("occ", scope("panel"), text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    labels: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.label] : [])),
    tableRows: (id?: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "table" && (id === undefined || node.nodeId === id) ? node.rows : [],
      ),
    code: (id?: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "code" && (id === undefined || node.nodeId === id) ? [node.text] : [],
      ),
    badges: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "badges" ? node.items.map((item) => item.label) : [],
      ),
    options: (id: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "choice" && node.nodeId === id ? node.options : [],
      ),
    input: (id: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "input" && node.nodeId === id ? [node.value] : [],
      )[0],
    setConfig: (next: Record<string, unknown>) => {
      current = next;
      revision++;
    },
  };
}

export type App = ReturnType<typeof app>;

/** How many levels of objects and arrays a value nests; the host refuses a published view 16 levels deep, envelope included. */
export const depth = (value: unknown): number =>
  typeof value === "object" && value !== null
    ? 1 + Math.max(0, ...Object.values(value).map(depth))
    : 0;
