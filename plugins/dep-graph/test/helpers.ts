import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostScope } from "sypi/sdk/host";
import { configuration } from "../src/config.ts";
import { Graph } from "../src/consumer.ts";
import type { Host } from "../src/host.ts";
import type { Drawn } from "../src/panel.ts";
import { View } from "../src/view.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway workspace holding `files`, and a data folder beside it. */
export function workspace(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-dep-graph-")));
  boxes.push(root);
  const dir = join(root, "work");
  const data = join(root, "data");
  mkdirSync(dir);
  mkdirSync(data);
  const put = (more: Record<string, string>) => {
    for (const [name, text] of Object.entries(more)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
  };
  put(files);
  return { root, dir, data, put };
}

export const scope = {
  sessionId: "session",
  profileId: "profile",
  configRevision: "rev",
  operationId: "op",
  runId: "run",
  runtimeId: "runtime",
  historyId: "history",
  generation: "g",
} as unknown as PluginHostScope;

export const ALL_DRAWN: Drawn = { badges: true, code: true, image: true, table: true };
export const NO_DRAWN: Drawn = { badges: false, code: false, image: false, table: false };

/** The tool and panel over a fake host: settings come from `config`; effects are collected. */
export function app(dir: string, data: string, config: unknown = null, drawn: Drawn = ALL_DRAWN) {
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let settings = config;
  const host = {
    instance: {
      instanceId: "instance",
      profileId: "profile",
      generation: "g",
      package: { id: "dep-graph" },
    },
    effect: async (_occurrence: string, effect: { kind: string }) => {
      effects.push(effect);
      return { status: "registered", revision: "r1" };
    },
    settings: async () => configuration(settings),
  } as unknown as Host;
  const graph = new Graph(host, dir, data);
  const view = new View(graph, { registrationId: "reg", revision: "r0" }, drawn);
  /** The newest panel the view published, as its node tree. */
  const panel = () => {
    const published = effects.filter((effect) => effect.kind === "presentation.publish").at(-1) as
      | { delivery: { view: { root: { children: Node[] }; requiredInteractions: string[] } } }
      | undefined;
    return published?.delivery.view;
  };
  const query = async (input: Record<string, unknown>) =>
    (await graph.invoke("occ", scope, input as never)) as {
      text: string;
      files: number;
      imports: number;
      truncated: boolean;
    };
  return { graph, view, host, effects, panel, query, set: (next: unknown) => (settings = next) };
}

export interface Node {
  kind: string;
  nodeId: string;
  [key: string]: unknown;
}

/** Every node of a tree, depth first. */
export function flat(nodes: Node[] | undefined): Node[] {
  return (nodes ?? []).flatMap((node) => [node, ...flat(node["children"] as Node[] | undefined)]);
}

/** Import edges `a -> b` of a scan, sorted, for exact comparison. */
export const edgesOf = (deps: { out: ReadonlyMap<string, readonly string[]> }): string[] =>
  [...deps.out].flatMap(([from, to]) => to.map((target) => `${from} -> ${target}`)).toSorted();
