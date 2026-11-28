import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostScope } from "sypi/sdk/host";
import { configuration } from "../src/config.ts";
import { Metrics } from "../src/consumer.ts";
import type { Host } from "../src/host.ts";
import type { Drawn } from "../src/nodes.ts";
import { View } from "../src/view.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway workspace holding `files`, and a data folder beside it. */
export function workspace(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-code-metrics-")));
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

/** Runs git in `dir`, with an author and no signing, whatever the machine's own settings are. */
export function git(dir: string, args: string[], date?: string) {
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    stdio: "ignore",
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      ...(date === undefined ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }),
    },
  });
}

/** Commits everything in `dir`; the first call makes the repository. */
export function commit(dir: string, message: string, date?: string) {
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message, "--allow-empty"], date);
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

export const ALL_DRAWN: Drawn = { badges: true, image: true, table: true };
export const NO_DRAWN: Drawn = { badges: false, image: false, table: false };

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
      package: { id: "code-metrics" },
    },
    effect: async (_occurrence: string, effect: { kind: string }) => {
      effects.push(effect);
      return { status: "registered", revision: "r1" };
    },
    settings: async () => configuration(settings),
  } as unknown as Host;
  const metrics = new Metrics(host, dir, data);
  const view = new View(metrics, { registrationId: "reg", revision: "r0" }, drawn);
  /** The newest panel the view published. */
  const panel = () => {
    const published = effects.filter((effect) => effect.kind === "presentation.publish").at(-1) as
      | { delivery: { view: { root: { children: Node[] }; requiredInteractions: string[] } } }
      | undefined;
    return published?.delivery.view;
  };
  const query = async (input: Record<string, unknown>) =>
    (await metrics.invoke("occ", scope, input as never)) as {
      text: string;
      files: number;
      codeLines: number;
      hotspots: number;
      truncated: boolean;
    };
  return { metrics, view, host, effects, panel, query, set: (next: unknown) => (settings = next) };
}

/** Every node of a tree, depth first. */
export function flat(nodes: Node[] | undefined): Node[] {
  return (nodes ?? []).flatMap((node) => [node, ...flat(node["children"] as Node[] | undefined)]);
}
