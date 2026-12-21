import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { Host } from "../src/host.ts";
import type { JobReport } from "../src/host-jobs.ts";
import type { Node } from "../src/panel.ts";
import { Preview } from "../src/preview.ts";
import type { Publisher } from "../src/publish.ts";
import { ENGINE, SERVER } from "./fixtures.ts";

const boxes: Preview[] = [];
const dirs: string[] = [];
export const cleanup = async () => {
  await Promise.all(boxes.splice(0).map((preview) => preview.server.stop()));
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
};

export const scope = {
  sessionId: "session",
  profileId: "profile",
  configRevision: "rev",
} as unknown as PluginHostScope;

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

export interface Box {
  readonly preview: Preview;
  readonly root: string;
  readonly workspace: string;
  readonly data: string;
  readonly effects: { kind: string; [key: string]: unknown }[];
  readonly jobs: JobReport[];
  readonly panels: { children: Node[]; fallback: string }[];
  /** One line of JSON arguments per browser start. */
  engineCalls(): string[][];
  /** Makes the fake browser fail. */
  breakEngine(): void;
}

/** A workspace with the fake server and browser, and a Preview over a fake host; `config` are the package settings. */
export async function app(
  config: Record<string, unknown> = {},
  options: { installed?: string[]; engine?: boolean; bytes?: number } = {},
): Promise<Box> {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-web-preview-")));
  dirs.push(root);
  const workspace = join(root, "work");
  const data = join(root, "data");
  mkdirSync(workspace);
  mkdirSync(data);
  writeFileSync(join(workspace, "server.mjs"), SERVER);
  const log = join(root, "engine.log");
  const engine = join(root, "fake-browser");
  writeFileSync(engine, ENGINE(log, options.bytes ?? 100));
  chmodSync(engine, 0o755);
  const port = await freePort();
  const settings = {
    command: `${process.execPath} server.mjs --port ${port}`,
    startSeconds: 20,
    settleSeconds: 0,
    ...(options.engine === false ? {} : { engine }),
    ...config,
  };
  const effects: Box["effects"] = [];
  const jobs: JobReport[] = [];
  const panels: Box["panels"] = [];
  const instance = {
    instanceId: "instance",
    profileId: "profile",
    generation: "g",
    package: { id: "web-preview" },
  };
  // The host's answers to the requests the plugin makes; admitted effects are recorded.
  const request = (async (method: string, params: { effect?: { kind: string } }) => {
    if (method === "host.effect.admit") {
      effects.push(params.effect as Box["effects"][number]);
      return { actionId: "action", actionRevision: "r", remainingMs: 5000 };
    }
    if (method === "host.effect.execute")
      return { status: "completed", value: { status: "registered", revision: "r1" } };
    return {
      configRevision: "rev",
      configuration: settings,
      installedTools: options.installed ?? [],
    };
  }) as unknown as ConstructorParameters<typeof Host>[1];
  const host = new Host(instance as unknown as ConstructorParameters<typeof Host>[0], request);
  const publisher = {
    panel: async (_o: string, _s: unknown, children: Node[], fallback: string) => {
      panels.push({ children, fallback });
    },
  } as unknown as Publisher;
  const preview = new Preview(host, workspace, data, publisher, {
    code: true,
    image: true,
    badges: true,
  });
  preview.attachHost((report) => jobs.push(report));
  boxes.push(preview);
  return {
    preview,
    root,
    workspace,
    data,
    effects,
    jobs,
    panels,
    engineCalls: () => {
      try {
        return readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as string[]);
      } catch {
        return [];
      }
    },
    breakEngine: () => writeFileSync(`${log}.fail`, ""),
  };
}

export const signal = (): AbortSignal => new AbortController().signal;
export const jobIdOf = (box: Box) => String(box.effects[0]?.["jobId"]);

/** The ids and labels of every node in a panel, flattened. */
export function flat(nodes: readonly Node[]): Node[] {
  return nodes.flatMap((node) => (node.kind === "group" ? [node, ...flat(node.children)] : [node]));
}
export const labels = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => ("label" in node ? [node.label] : []));
export const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => ("text" in node ? [node.text] : []));
