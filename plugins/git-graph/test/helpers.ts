import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import { configuration } from "../src/config.ts";
import { Graph } from "../src/consumer.ts";
import type { Host } from "../src/host.ts";
import type { JobReport } from "../src/host-jobs.ts";
import type { Drawn } from "../src/panel.ts";
import { View } from "../src/view.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** The seconds of the fixture's "now": ten days after the first commit. */
export const NOW = 1_700_000_000 + 10 * 86_400;

export function git(cwd: string, args: string[], who = "alice", at = 0): string {
  const when = `${1_700_000_000 + at * 3600} +0000`;
  const ran = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env["PATH"],
      HOME: cwd,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: who,
      GIT_AUTHOR_EMAIL: `${who}@example.test`,
      GIT_COMMITTER_NAME: who,
      GIT_COMMITTER_EMAIL: `${who}@example.test`,
      GIT_AUTHOR_DATE: when,
      GIT_COMMITTER_DATE: when,
    },
  });
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

/**
 * A repository with a merge, a tag, a rename and a binary file:
 *
 *   A root (alice)  a.txt
 *   B (alice)       a.txt, src/b.ts          tag v1
 *   C, D (bob)      f.txt on branch feature
 *   E (alice)       src/b.ts on main
 *   M (alice)       merge of feature into main
 *   R (alice)       rename a.txt -> renamed.txt, add logo.bin
 *   X (carol)       branch clash from A: a.txt edited, conflicts with B
 */
export function fixture() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-git-graph-")));
  boxes.push(root);
  const workspace = join(root, "work");
  const data = join(root, "data");
  mkdirSync(join(workspace, "src"), { recursive: true });
  mkdirSync(data);
  const at = (hours: number, who: string, message: string, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(workspace, name), text);
    git(workspace, ["add", "-A"], who, hours);
    git(workspace, ["commit", "-q", "-m", message], who, hours);
    return git(workspace, ["rev-parse", "HEAD"]);
  };
  git(workspace, ["init", "-q", "-b", "main"]);
  // The plugin's own git runs (cherry-pick, revert) see the person's config, not this helper's
  // variables; a repository identity keeps them from depending on the machine having one.
  git(workspace, ["config", "user.name", "dana"]);
  git(workspace, ["config", "user.email", "dana@example.test"]);
  const sha: Record<string, string> = {};
  sha["A"] = at(0, "alice", "Add a", { "a.txt": "one\ntwo\nthree\n" });
  git(workspace, ["branch", "clash"], "alice", 0);
  sha["B"] = at(1, "alice", "Add b\n\nIt explains the module.", {
    "a.txt": "one\nTWO\nthree\n",
    "src/b.ts": "export const b = 1;\n",
  });
  git(workspace, ["tag", "v1"], "alice", 1);
  git(workspace, ["switch", "-q", "-c", "feature"], "alice", 1);
  sha["C"] = at(2, "bob", "Start f", { "f.txt": "f1\n" });
  sha["D"] = at(3, "bob", "Grow f", { "f.txt": "f1\nf2\n" });
  git(workspace, ["switch", "-q", "main"], "alice", 3);
  sha["E"] = at(4, "alice", "Change b", { "src/b.ts": "export const b = 2;\n" });
  git(workspace, ["merge", "--no-ff", "-q", "-m", "Merge feature", "feature"], "alice", 5);
  sha["M"] = git(workspace, ["rev-parse", "HEAD"]);
  writeFileSync(join(workspace, "logo.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
  git(workspace, ["mv", "a.txt", "renamed.txt"], "alice", 6);
  sha["R"] = at(6, "alice", "Rename a and add logo", {});
  git(workspace, ["switch", "-q", "clash"], "alice", 7);
  sha["X"] = at(7, "carol", "Edit a elsewhere", { "a.txt": "one\ntwo\nCLASH\n" });
  git(workspace, ["switch", "-q", "main"], "alice", 7);
  return { root, workspace, data, sha };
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

export const ALL_DRAWN: Drawn = { badges: true, code: true, image: true, diff: true };
export const NO_DRAWN: Drawn = { badges: false, code: false, image: false, diff: false };

/** The tools and panel over a fake host: settings come from `config`; effects and job reports are collected. */
export function app(
  workspace: string,
  data: string,
  config: unknown = null,
  drawn: Drawn = ALL_DRAWN,
) {
  const effects: { kind: string; [key: string]: unknown }[] = [];
  const jobs: JobReport[] = [];
  const host = {
    instance: {
      instanceId: "instance",
      profileId: "profile",
      generation: "g",
      package: { id: "git-graph" },
    },
    effect: async (_occurrence: string, effect: { kind: string }) => {
      effects.push(effect);
      return { status: "registered", revision: "r1" };
    },
    settings: async () => configuration(config),
  } as unknown as Host;
  const graph = new Graph(host, workspace, data, () => NOW);
  graph.attachHost((report) => jobs.push(report));
  const view = new View(graph, { registrationId: "reg", revision: "r0" }, drawn);
  /** The newest panel the view published, as its node tree. */
  const panel = () => {
    const published = effects.filter((effect) => effect.kind === "presentation.publish").at(-1) as
      | { delivery: { view: { root: { children: Node[] }; requiredInteractions: string[] } } }
      | undefined;
    return published?.delivery.view;
  };
  return { graph, view, host, effects, jobs, panel };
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
