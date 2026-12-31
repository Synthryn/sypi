import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { captureContributionDelivery } from "../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { SkillsConsumer, type Request } from "../src/consumer.ts";

/** Responses recorded from the live index (skills.sh), trimmed to a few entries. */
export const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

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
  live?: boolean;
  approves?: true;
  children?: Node[];
}
const flatten = (node: Node): string[] => [
  ...(node.text === undefined ? [] : [node.text]),
  ...(node.kind === "group" || node.kind === "button" ? [node.label ?? ""] : []),
  ...(node.children ?? []).flatMap(flatten),
];
const buttons = (node: Node): Node[] =>
  node.kind === "button" ? [node] : (node.children ?? []).flatMap(buttons);
const find = (node: Node, label: string): Node | undefined =>
  buttons(node).find((button) => button.label === label);
const byId = (node: Node, nodeId: string): Node | undefined =>
  node.nodeId === nodeId
    ? node
    : (node.children ?? []).map((child) => byId(child, nodeId)).find(Boolean);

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
export function gitRepository(root: string, files: Record<string, string>, name = "remote") {
  const path = join(root, name);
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

export interface IndexAnswer {
  readonly statusCode: number;
  readonly body: string;
  readonly truncated?: boolean;
}
/** Answers a GET to the skills index: the path below the API root, e.g. `search?q=react`. */
export type FakeIndex = (path: string) => IndexAnswer;
export const GET_DESTINATION = {
  destinationId: "skills-index",
  destinationRevision: "d1",
  method: "GET",
  url: "https://skills.sh/api/",
};

/** A host that records published panels, answers configuration reads and (optionally) GETs to the skills index. */
export function createHarness(initial: unknown = null, index?: FakeIndex) {
  let settings = initial;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-skills-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  const panels: { root: Node }[] = [];
  const requests: string[] = [];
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
    if (effect["kind"] === "network.request") {
      const url = String(effect["url"]);
      requests.push(url.replace("https://skills.sh/api/", ""));
      const answer = index?.(requests.at(-1) ?? "") ?? { statusCode: 404, body: "" };
      return { status: "completed", value: answer };
    }
    const delivery = effect["delivery"] as { view: { root: Node } };
    // The host refuses a view its frame contract rejects: every published panel must pass the check it runs.
    if (captureContributionDelivery(effect["delivery"], portableContributionMode) === undefined)
      throw new Error(
        `The panel breaks the host frame contract:\n${JSON.stringify(delivery.view.root, null, 1)}`,
      );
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
    update: (input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, "skill.update", input as never, remainingMs),
    remove: (input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, "skill.delete", input as never, remainingMs),
    /** What the request hook adds to the prompt. */
    promptLine: () => consumer.skillsLine("occ", scope),
    /** Presses the button with this label in the latest panel. */
    press: (label: string) => {
      const button = find(last(), label);
      if (!button) throw new Error(`No button "${label}" in:\n${flatten(last()).join("\n")}`);
      return action(button.nodeId, { kind: "press" });
    },
    type: (text: string) => action("search", { kind: "input", text }),
    pick: (optionId: string) => action("mode", { kind: "choice", optionId }),
    pressId: (nodeId: string) => action(nodeId, { kind: "press" }),
    node: (nodeId: string) => byId(last(), nodeId),
    /** The index paths requested so far. */
    requests,
    panel: () => flatten(last()).join("\n"),
    hasButton: (label: string) => find(last(), label) !== undefined,
    /** Whether the button with this label approves all the panel says. */
    approves: (label: string) => find(last(), label)?.approves === true,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
