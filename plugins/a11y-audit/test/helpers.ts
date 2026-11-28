import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostScope } from "sypi/sdk/host";
import { A11y } from "../src/a11y.ts";
import { Host } from "../src/host.ts";
import type { Node } from "../src/panel.ts";
import type { Publisher } from "../src/publish.ts";
import { ENGINE, SAMPLE, type Planted } from "./fixtures.ts";

const dirs: string[] = [];
export const cleanup = () =>
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export const scope = {
  sessionId: "session",
  profileId: "profile",
  configRevision: "rev",
} as unknown as PluginHostScope;

export interface Box {
  readonly a11y: A11y;
  readonly root: string;
  readonly workspace: string;
  readonly effects: { kind: string; [key: string]: unknown }[];
  readonly panels: { children: Node[]; fallback: string }[];
  /** The arguments of each browser start. */
  engineCalls(): string[][];
  /** The addresses the browser was sent to. */
  navigations(): string[];
  /** The options the page code was given on the last evaluation. */
  pageOptions(): {
    rules: string[];
    nodes: number;
    snippet: number;
    contrastNormal: number;
    contrastLarge: number;
  };
  plant(result: Planted): void;
  /** Make the fake browser exit at start, never answer, or end up at another address. */
  flag(kind: "fail" | "slow" | "moves", content?: string): void;
}

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

/** A workspace with an html file and the fake browser, and an A11y over a fake host; `config` are the package settings. */
export function app(
  config: Record<string, unknown> = {},
  options: { engine?: boolean; drawn?: { code: boolean; badges: boolean } } = {},
): Box {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-a11y-audit-")));
  dirs.push(root);
  const workspace = join(root, "work");
  mkdirSync(join(workspace, "public"), { recursive: true });
  writeFileSync(
    join(workspace, "public", "index.html"),
    "<!doctype html><title>t</title><p>hi</p>",
  );
  const log = join(root, "engine.log");
  const engine = join(root, "fake-browser");
  writeFileSync(engine, ENGINE(log));
  chmodSync(engine, 0o755);
  const settings = {
    settleSeconds: 0,
    ...(options.engine === false ? { engine: join(root, "missing") } : { engine }),
    ...config,
  };
  const effects: Box["effects"] = [];
  const panels: Box["panels"] = [];
  const instance = {
    instanceId: "instance",
    profileId: "profile",
    generation: "g",
    package: { id: "a11y-audit" },
  };
  const request = (async (method: string, params: { effect?: { kind: string } }) => {
    if (method === "host.effect.admit") {
      effects.push(params.effect as Box["effects"][number]);
      return { actionId: "action", actionRevision: "r", remainingMs: 5000 };
    }
    if (method === "host.effect.execute")
      return { status: "completed", value: { status: "registered", revision: "r1" } };
    return { configRevision: "rev", configuration: settings };
  }) as unknown as ConstructorParameters<typeof Host>[1];
  const host = new Host(instance as unknown as ConstructorParameters<typeof Host>[0], request);
  const publisher = {
    panel: async (_o: string, _s: unknown, children: Node[], fallback: string) => {
      panels.push({ children, fallback });
    },
  } as unknown as Publisher;
  const box: Box = {
    a11y: new A11y(host, workspace, publisher, options.drawn ?? { code: true, badges: true }),
    root,
    workspace,
    effects,
    panels,
    engineCalls: () => read(log).map((line) => JSON.parse(line) as string[]),
    navigations: () =>
      read(`${log}.calls`)
        .map((line) => JSON.parse(line) as { method: string; params: { url?: string } })
        .filter((call) => call.method === "Page.navigate")
        .map((call) => call.params.url ?? ""),
    pageOptions: () => {
      const evaluation = read(`${log}.calls`)
        .map((line) => JSON.parse(line) as { method: string; params: { expression?: string } })
        .filter((call) => call.method === "Runtime.evaluate")
        .at(-1);
      const text = /\nconst options = (.*);\n/u.exec(evaluation?.params.expression ?? "")?.[1];
      return JSON.parse(text ?? "null");
    },
    plant: (result) =>
      writeFileSync(
        `${log}.result`,
        JSON.stringify({ href: "HREF", failed: [], elements: 10, title: "", ...result }),
      ),
    flag: (kind, content = "") => writeFileSync(`${log}.${kind}`, content),
  };
  box.plant(SAMPLE);
  return box;
}

export const signal = (): AbortSignal => new AbortController().signal;

/** The ids and labels of every node in a panel, flattened. */
export function flat(nodes: readonly Node[]): Node[] {
  return nodes.flatMap((node) => (node.kind === "group" ? [node, ...flat(node.children)] : [node]));
}
export const labels = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => ("label" in node ? [node.label] : []));
export const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => ("text" in node ? [node.text] : []));
