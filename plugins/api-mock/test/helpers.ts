import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostJson, PluginHostScope } from "sypi/sdk/host";
import type { Node } from "../../openapi/src/nodes.ts";
import { Consumer } from "../src/consumer.ts";
import { Host } from "../src/host.ts";
import type { JobReport } from "../src/host-jobs.ts";
import type { Publisher } from "../src/publish.ts";

export const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

const dirs: string[] = [];
const boxes: Consumer[] = [];
export const cleanup = async () => {
  await Promise.all(boxes.splice(0).map((consumer) => consumer.server.stop()));
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
};

export interface Result {
  status: "ok" | "refused";
  text: string;
  url: string;
  running: boolean;
  routes: number;
  requests: number;
}

export interface Box {
  readonly consumer: Consumer;
  readonly root: string;
  readonly effects: { kind: string; [key: string]: unknown }[];
  readonly jobs: JobReport[];
  readonly panels: { children: Node[]; fallback: string }[];
  /** Replaces the package settings (a new configuration revision). */
  set(config: Record<string, unknown>): void;
  /** Writes workspace files. */
  write(files: Record<string, string>): void;
  tool(name: string, input?: Record<string, unknown>): Promise<Result>;
  command(text?: string): Promise<PluginHostJson>;
  press(nodeId: string): Promise<PluginHostJson>;
  choose(nodeId: string, optionId: string): Promise<PluginHostJson>;
  /** A request to the running mock; resolves to the status and body. */
  call(
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: string; headers: Headers }>;
}

/** A workspace holding `files` and a Consumer over a fake host; `config` are the package settings. */
export function app(
  files: Record<string, string> = { "openapi.yaml": fixture("petstore.yaml") },
  config: Record<string, unknown> = {},
  options: { drawn?: boolean } = {},
): Box {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-api-mock-")));
  dirs.push(root);
  let settings = config;
  let revision = 0;
  const write = (more: Record<string, string>) => {
    for (const [path, text] of Object.entries(more)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
  };
  write(files);
  const effects: Box["effects"] = [];
  const jobs: JobReport[] = [];
  const panels: Box["panels"] = [];
  const instance = {
    instanceId: "instance",
    profileId: "profile",
    generation: "g",
    package: { id: "api-mock" },
  };
  const request = (async (method: string, params: { effect?: { kind: string } }) => {
    if (method === "host.effect.admit") {
      effects.push(params.effect as Box["effects"][number]);
      return { actionId: "action", actionRevision: "r", remainingMs: 5000 };
    }
    if (method === "host.effect.execute")
      return { status: "completed", value: { status: "registered", revision: "r1" } };
    return { configRevision: `rev${revision}`, configuration: settings };
  }) as unknown as ConstructorParameters<typeof Host>[1];
  const host = new Host(instance as unknown as ConstructorParameters<typeof Host>[0], request);
  const publisher = {
    panel: async (_o: string, _s: unknown, children: Node[], fallback: string) => {
      panels.push({ children, fallback });
    },
  } as unknown as Publisher;
  const drawn = options.drawn ?? true;
  const consumer = new Consumer(host, root, publisher, {
    badges: drawn,
    table: drawn,
    code: drawn,
  });
  consumer.attachHost((report) => jobs.push(report));
  boxes.push(consumer);
  const scope = () =>
    ({
      sessionId: "session",
      profileId: "profile",
      configRevision: `rev${revision}`,
    }) as unknown as PluginHostScope;
  const action = (nodeId: string, value: unknown) =>
    consumer.action({ occurrenceId: "occurrence", scope: scope(), nodeId, value } as never);
  return {
    consumer,
    root,
    effects,
    jobs,
    panels,
    set: (next) => {
      settings = next;
      revision++;
    },
    write,
    tool: async (name, input = {}) =>
      (await consumer.invoke(
        "occurrence",
        scope(),
        name,
        input as PluginHostJson,
      )) as unknown as Result,
    command: (text = "") => consumer.command("occurrence", scope(), text),
    press: (nodeId) => action(nodeId, { kind: "press" }),
    choose: (nodeId, optionId) => action(nodeId, { kind: "choice", optionId }),
    call: async (path, init) => {
      const response = await fetch(`${consumer.server.url}${path}`, init);
      return { status: response.status, body: await response.text(), headers: response.headers };
    },
  };
}

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);
export const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => ("text" in node ? [node.text] : []));
export const last = (box: Box) => box.panels.at(-1)?.children ?? [];
