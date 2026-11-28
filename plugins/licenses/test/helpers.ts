import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { matchesToolSchema } from "sypi/sdk/contributions";
import { isPublicClientNode } from "sypi/sdk/protocol";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { Inventory } from "../src/inventory.ts";
import type { Node } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import type { Result } from "../src/result.ts";
import { caches, type Fixture } from "./fixture.ts";

/** The moment the tests live at. */
export const NOW = Date.parse("2026-11-28T12:00:00Z");

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "licenses" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

type View = {
  root: Node & { children: Node[] };
  fallback: { text: string };
};
type Spec = { kind: string; [key: string]: unknown };

/** What the host does for a write: check the digest, replace the one place or the whole file. */
function applied(spec: Spec) {
  const path = String(spec["path"]);
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  const digest = before === null ? null : createHash("sha256").update(before).digest("hex");
  if (digest !== spec["expectedDigest"]) throw new Error("file-changed");
  const oldText = spec["oldText"] as string | undefined;
  if (oldText === undefined) writeFileSync(path, String(spec["newText"]));
  else {
    if (before === null || before.split(oldText).length !== 2)
      throw new Error("patch-does-not-match-once");
    writeFileSync(
      path,
      before.replace(oldText, () => String(spec["newText"])),
    );
  }
  return { status: "written" };
}

export interface Options {
  /** Writes after this many are refused (the person denied the next diff). */
  denyAfter?: number;
  drawn?: boolean;
}

/** A consumer over a fake host: settings come from `config` (plus the fixture's caches). */
export function app(box: Fixture, config: Record<string, unknown> = {}, options: Options = {}) {
  let current: Record<string, unknown> = { ...caches(box), ...config };
  let revision = 0;
  const panels: { children: Node[]; fallback: string }[] = [];
  const effects: Spec[] = [];
  let admitted: Spec = { kind: "" };
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: current };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as Spec & { delivery?: { view: View } };
      effects.push(effect);
      admitted = effect;
      const view = effect.delivery?.view;
      if (view && !isPublicClientNode(view.root))
        throw new Error(`The host would refuse this tree: ${JSON.stringify(view.root)}`);
      if (view) panels.push({ children: view.root.children, fallback: view.fallback.text });
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      if (admitted.kind !== "workspace.write")
        return { status: "completed", value: { revision: "v2" } };
      const writes = effects.filter((effect) => effect.kind === "workspace.write").length;
      if (options.denyAfter !== undefined && writes > options.denyAfter)
        return { status: "denied", reason: "denied by the person" };
      return { status: "completed", value: applied(admitted) };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const drawn = options.drawn ?? true;
  const host = new Host(instance, request);
  const consumer = new Consumer(
    host,
    new Inventory(box.root, () => NOW),
    new Publisher(
      host,
      { panel: { registrationId: "r", revision: "v1" } },
      { badges: drawn, table: drawn },
    ),
    box.root,
    () => NOW,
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
  const tool = manifest.tools[0];
  return {
    consumer,
    effects,
    panels,
    latest,
    writes: () => effects.filter((effect) => effect.kind === "workspace.write"),
    /** Calls the tool and checks its result against the manifest's output schema. */
    call: async (input: unknown = {}) => {
      const out = await consumer.invoke("occ", scope(), "licenses.report", input as never);
      if (!matchesToolSchema(tool?.outputSchema as never, out))
        throw new Error(
          `The result breaks the output schema: ${JSON.stringify(out).slice(0, 400)}`,
        );
      return out as unknown as Result;
    },
    command: (text = "") => consumer.command("occ", scope("panel"), text),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope("panel"),
        nodeId,
        value: { kind: "press" },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    labels: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.label] : [])),
    table: (id: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "table" && node.nodeId === id ? node.rows : [],
      ),
    badges: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "badges" ? node.items.map((i) => i.label) : [],
      ),
    setConfig: (next: Record<string, unknown>) => {
      current = { ...caches(box), ...next };
      revision++;
    },
  };
}
