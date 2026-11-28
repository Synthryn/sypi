import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";
import type { Os, Outcome, System } from "../src/system.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway project holding the files. */
export function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-doctor-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** What a fake program prints (a bare string is a successful run), or `undefined` for not installed. */
export type Fake = string | { code: number; output: string };
export interface Machine {
  /** Programs by name (`node`, `python3`, `java`...) and what they print for their version. */
  programs: Record<string, Fake>;
  /** The version managers installed. */
  managers?: string[];
  platform?: Os;
  /** What `docker info` answers; a refusal by default is no daemon. */
  daemon?: Fake;
}

export function machine(spec: Machine) {
  const calls: string[] = [];
  const system: System = {
    platform: spec.platform ?? "macos",
    has: (name) => (spec.managers ?? []).includes(name),
    run: async (argv): Promise<Outcome> => {
      calls.push(argv.join(" "));
      const [program = ""] = argv;
      const fake =
        program === "docker" && argv[1] === "info" ? spec.daemon : spec.programs[program];
      if (fake === undefined) return { missing: true, code: null, output: "", timedOut: false };
      const { code, output } = typeof fake === "string" ? { code: 0, output: fake } : fake;
      return { missing: false, code, output, timedOut: false };
    },
  };
  return { system, calls };
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "env-doctor", origin: "local:sypi-env-doctor" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export interface Spec {
  kind: string;
  [key: string]: unknown;
}

/** A consumer over a fake host and a fake machine; views and notifications are collected. */
export function app(root: string, spec: Machine, config: unknown = null) {
  const published: Node[] = [];
  const effects: Spec[] = [];
  const fake = machine(spec);
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as Spec & {
        delivery?: { kind: string; view?: { root: Node } };
      };
      effects.push(effect);
      if (effect.delivery?.view) published.push(effect.delivery.view.root);
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(
    instance,
    request,
    {
      panel: { registrationId: "p", revision: "v1" },
      notice: { registrationId: "n", revision: "v1" },
    },
    root,
    () => fake.system,
  );
  const scope = (session = "session") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: session,
      profileId: "profile",
      runId: "run",
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const panel = () => {
    const node = published.at(-1);
    return node?.kind === "group" ? node.children : [];
  };
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    calls: fake.calls,
    panel,
    command: (text?: string) => consumer.command("occ", scope(), text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    check: (input: unknown = {}) =>
      consumer.invoke("occ", scope(), "doctor.check", input as never) as Promise<{
        summary: string;
        count: number;
        columns: string[];
        rows: string[][];
        truncated: boolean;
      }>,
    firstMessage: (session = "session") =>
      consumer.hook("occ", {
        phase: "message.before_request",
        scope: scope(session),
      } as unknown as PluginTransformInput),
    notices: () =>
      effects
        .filter(
          (effect) =>
            (effect["delivery"] as { kind?: string } | undefined)?.kind === "notification",
        )
        .map((effect) => effect["delivery"] as { text: string; severity: string }),
    texts: () => flat(panel()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    tables: () => flat(panel()).flatMap((node) => (node.kind === "table" ? [node] : [])),
    buttons: () => flat(panel()).flatMap((node) => (node.kind === "button" ? [node] : [])),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}
