import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SkillsConsumer, type Request } from "../src/consumer.ts";

export const scope = {
  runtimeId: "rt",
  historyId: "h",
  sessionId: "s",
  profileId: "p",
  runId: "run-1",
  operationId: "op-1",
  generation: "g1",
  configRevision: "c1",
};

export interface Node {
  kind: string;
  nodeId: string;
  text?: string;
  label?: string;
  children?: Node[];
}
const flatten = (node: Node): string[] => [
  ...(node.text === undefined ? [] : [node.text]),
  ...(node.kind === "group" || node.kind === "button" ? [node.label ?? ""] : []),
  ...(node.children ?? []).flatMap(flatten),
];
const find = (node: Node, label: string): Node | undefined =>
  node.kind === "button" && node.label === label
    ? node
    : (node.children ?? []).map((child) => find(child, label)).find(Boolean);

/** Writes `files` (path to text) under `root`. */
export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}
export const skillFile = (name: string, description: string, body = "Do the thing.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "pipe",
  });
/** A git repository with `files` committed; returns its `file://` URL and a way to commit more. */
export function gitRepository(root: string, files: Record<string, string>) {
  const path = join(root, "remote");
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  const commit = (next: Record<string, string>) => {
    write(path, next);
    git(path, "add", "-A");
    git(path, "commit", "-q", "-m", "change");
  };
  commit(files);
  return { url: `file://${path}`, path, commit };
}

/** A host that records published panels and answers configuration reads. */
export function createHarness(initial: unknown = null) {
  let settings = initial;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-skills-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  const panels: { root: Node }[] = [];
  const pending = new Map<string, Record<string, unknown>>();
  let serial = 0;
  const host = async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { ...params, configRevision: scope.configRevision, configuration: settings };
    if (method === "host.effect.admit") {
      const actionId = `a${++serial}`;
      pending.set(actionId, params["effect"] as Record<string, unknown>);
      return { actionId, actionRevision: "ar", remainingMs: 5000 };
    }
    if (method !== "host.effect.execute") throw new Error(`unexpected ${method}`);
    const effect = pending.get(String(params["actionId"])) ?? {};
    const delivery = effect["delivery"] as { view: { root: Node } };
    panels.push({ root: delivery.view.root });
    return { status: "completed", value: { revision: `rev-${panels.length}` } };
  };
  const consumer = new SkillsConsumer(
    {
      instanceId: "i",
      profileId: "p",
      generation: "g1",
      package: { id: "skills-registry" },
    } as never,
    host as unknown as Request,
    { registrationId: "view", revision: "rev-0" },
    { workspace, stateDirectory },
  );
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      instanceId: "i",
      invocationId: "inv",
      occurrenceId: "occ-action",
      scope,
      nodeId,
      value,
    } as never);
  const last = (): Node => panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" };
  return {
    root,
    workspace,
    panels,
    /** Changes the package settings the next call reads. */
    configure: (next: unknown) => {
      settings = next;
    },
    skills: join(workspace, ".agents/skills"),
    command: (text?: string) =>
      consumer.invoke("occ", scope, "skills", { arguments: text === undefined ? null : { text } }),
    create: (input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, "skill.create", input as never, remainingMs),
    /** Presses the button with this label in the latest panel. */
    press: (label: string) => {
      const button = find(last(), label);
      if (!button) throw new Error(`No button "${label}" in:\n${flatten(last()).join("\n")}`);
      return action(button.nodeId, { kind: "press" });
    },
    type: (text: string) => action("search", { kind: "input", text }),
    panel: () => flatten(last()).join("\n"),
    hasButton: (label: string) => find(last(), label) !== undefined,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
