import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostScope } from "sypi/sdk/host";
import { configuration } from "../src/config.ts";
import { Bundles } from "../src/consumer.ts";
import type { Host } from "../src/host.ts";
import type { Drawn } from "../src/panel.ts";
import { View } from "../src/view.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway workspace holding `files` (objects are written as JSON), and a data folder beside it. */
export function workspace(files: Record<string, string | object>) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-bundle-size-")));
  boxes.push(root);
  const dir = join(root, "work");
  const data = join(root, "data");
  mkdirSync(dir);
  mkdirSync(data);
  const put = (more: Record<string, string | object>) => {
    for (const [name, content] of Object.entries(more)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(
        join(dir, name),
        typeof content === "string" ? content : JSON.stringify(content),
      );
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

export interface Node {
  kind: string;
  nodeId: string;
  [key: string]: unknown;
}

/** The tool and panel over a fake host: settings come from `config`; effects are collected. */
export function app(dir: string, data: string, config: unknown = null, drawn: Drawn = ALL_DRAWN) {
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let settings = config;
  const host = {
    instance: {
      instanceId: "instance",
      profileId: "profile",
      generation: "g",
      package: { id: "bundle-size" },
    },
    effect: async (_occurrence: string, effect: { kind: string }) => {
      effects.push(effect);
      return { status: "registered", revision: "r1" };
    },
    settings: async () => configuration(settings),
  } as unknown as Host;
  const bundles = new Bundles(host, dir, data);
  const view = new View(bundles, { registrationId: "reg", revision: "r0" }, drawn);
  /** The newest panel the view published. */
  const panel = () => {
    const published = effects.filter((effect) => effect.kind === "presentation.publish").at(-1) as
      | { delivery: { view: { root: { children: Node[] }; requiredInteractions: string[] } } }
      | undefined;
    return published?.delivery.view;
  };
  const query = async (input: Record<string, unknown>) =>
    (await bundles.invoke("occ", scope, input as never)) as {
      text: string;
      format: string;
      source: string;
      totalBytes: number;
      gzipBytes: number;
      brotliBytes: number;
      baseline: boolean;
      overBudget: boolean;
      truncated: boolean;
    };
  return { bundles, view, effects, panel, query, set: (next: unknown) => (settings = next) };
}

/** Every node of a tree, depth first. */
export function flat(nodes: Node[] | undefined): Node[] {
  return (nodes ?? []).flatMap((node) => [node, ...flat(node["children"] as Node[] | undefined)]);
}

export const byId = (nodes: Node[], id: string) => nodes.find((node) => node.nodeId === id);

/** The text of a text or code node. */
export const textOf = (nodes: Node[], id: string) => str(byId(nodes, id)?.["text"]);

/** A string field of a node, or "" when it is none. */
export const str = (value: unknown) => (typeof value === "string" ? value : "");

/** An esbuild metafile for an app with a duplicated lodash; `grow` adds bytes to src/main.ts. */
export function metafile(grow = 0) {
  return {
    inputs: {},
    outputs: {
      "dist/app.js": {
        bytes: 9000 + grow,
        inputs: {
          "src/main.ts": { bytesInOutput: 1200 + grow },
          "src/ui/button.ts": { bytesInOutput: 800 },
          "node_modules/react/index.js": { bytesInOutput: 4000 },
          "node_modules/lodash/lodash.js": { bytesInOutput: 2000 },
          "node_modules/a/node_modules/lodash/lodash.js": { bytesInOutput: 1000 },
        },
      },
      "dist/app.js.map": { bytes: 40000, inputs: {} },
    },
  };
}
