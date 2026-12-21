import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  decodePluginHostFrame,
  type PluginHostInstance,
  type PluginHostMethodMap,
  type PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import { everything, type Drawn, type Node } from "../src/nodes.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A one-pixel PNG. */
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** A throwaway workspace holding the given files (text, or bytes). */
export function project(files: Record<string, string | Buffer>): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-docs-preview-")));
  boxes.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "docs-preview" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export interface Options {
  /** What each address answers (default 200). */
  readonly http?: Record<string, number>;
  readonly drawn?: Drawn;
}

/** A consumer over a fake host: settings come from `config`; published panels and effects are collected. */
export function app(root: string, config: unknown = null, options: Options = {}) {
  const panels: Node[][] = [];
  const fallbacks: string[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      // What the plugin sends the host is checked by the host's own frame contract.
      decodePluginHostFrame(
        new TextEncoder().encode(
          `${JSON.stringify({ jsonrpc: "2.0", id: "p:1", method, params })}\n`,
        ),
        {
          direction: "plugin-to-host",
          protocol: { major: 1, minor: 1 },
          features: [
            "host.supervision.v1",
            "host.effects.v1",
            "host.contributions.v1",
            "host.configuration.v1",
          ],
          limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
          contributionMode: {
            protocol: { major: 1, minor: 1 },
            features: ["contribution.registry.v1", "contribution.portable.v1"],
            interactions: [
              "text",
              "group",
              "choice",
              "input",
              "button",
              "table",
              "code",
              "image",
              "progress",
              "badges",
            ],
            limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
          },
        },
      );
      const effect = params["effect"] as {
        kind: string;
        delivery?: { view: { fallback: { text: string }; root: { children: Node[] } } };
      };
      effects.push(effect);
      if (effect.delivery) {
        panels.push(effect.delivery.view.root.children);
        fallbacks.push(effect.delivery.view.fallback.text);
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      const last = effects.at(-1) as { kind: string; url?: string };
      if (last.kind === "workspace.open")
        return { status: "completed", value: { status: "requested" } };
      if (last.kind === "network.request")
        return {
          status: "completed",
          value: { statusCode: options.http?.[String(last.url)] ?? 200, body: "" },
        };
      return { status: "completed", value: { revision: "v2" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(
    instance,
    request,
    { registrationId: "r", revision: "v1" },
    root,
    options.drawn ?? everything,
  );
  const scope = (run = "panel-run") =>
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
  const latest = () => panels.at(-1) ?? [];
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const of = <K extends Node["kind"]>(kind: K) =>
    flat(latest()).filter((node): node is Extract<Node, { kind: K }> => node.kind === kind);
  return {
    consumer,
    effects,
    panels,
    fallback: () => fallbacks.at(-1),
    latest,
    command: (text?: string) => consumer.command("occ", scope(), text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    type: (text: string) => action("filter", { kind: "input", text }),
    tool: (input: unknown = {}) =>
      consumer.invoke("occ", scope("run"), "docs.check", input as never) as Promise<{
        summary: string;
        files: number;
        links: number;
        broken: number;
        external: number;
        fetched: number;
        unchecked: number;
        rows: string[][];
        truncated: boolean;
      }>,
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
    of,
    texts: () => of("text").map((node) => node.text),
    buttons: () => of("button").map((node) => node.nodeId),
    choice: (nodeId: string) => of("choice").find((node) => node.nodeId === nodeId),
    kinds: (kind: string) => effects.filter((effect) => effect.kind === kind),
  };
}
