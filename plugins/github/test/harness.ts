import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GithubConsumer } from "../src/consumer.ts";
import type { Request } from "../src/network.ts";
import { API } from "./fixtures.ts";

interface Reply {
  readonly status: number;
  readonly body: string;
  readonly truncated?: boolean;
}
export interface Sent {
  readonly method: string;
  readonly destination: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface GitCall {
  readonly argv: string[];
  readonly cwd: string;
}
export interface GhCall {
  readonly host?: string;
  readonly method?: string;
  readonly endpoint?: string;
  readonly body?: string;
  readonly auth?: string[];
}

export const READ = { destinationId: "github-read", destinationRevision: "r1" };
export const writeUrl = (rest: string) => `${API}/repos/acme/app${rest}`;
export const TOKEN_SETTINGS = {
  auth: "token",
  baseUrl: API,
  read: READ,
  writes: [
    {
      destinationId: "post-comment-9",
      destinationRevision: "r1",
      url: writeUrl("/issues/9/comments"),
    },
    { destinationId: "post-pr", destinationRevision: "r1", url: writeUrl("/pulls") },
    {
      destinationId: "patch-pr-7",
      destinationRevision: "r1",
      url: writeUrl("/pulls/7"),
      method: "PATCH",
    },
  ],
};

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
const ids = (node: Node): string[] => [node.nodeId, ...(node.children ?? []).flatMap(ids)];

/** A stand-in for the GitHub CLI: answers `gh api -i` from the routes file and records every call. */
const fakeGh = (state: string, log: string) => `#!${process.execPath}
const fs = require("fs");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, "utf8"));
const log = (entry) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + "\\n");
const args = process.argv.slice(2);
if (args[0] === "auth") {
  log({ auth: args });
  process.exit(state.auth === "ready" ? 0 : 1);
}
let method = "GET", input = false, endpoint = "", host = "", diff = "";
for (let i = 1; i < args.length; i++) {
  const a = args[i];
  if (a === "-X") method = args[++i];
  else if (a === "--hostname") host = args[++i];
  else if (a === "-H") { if (args[++i].includes("vnd.github.diff")) diff = " diff"; }
  else if (a === "--input") { input = true; i++; }
  else if (a !== "-i") endpoint = a;
}
const body = input ? fs.readFileSync(0, "utf8") : "";
log({ host, method, endpoint, body });
const reply = state.routes[method + " /" + endpoint + diff] || { status: 404, body: '{"message":"Not Found"}' };
process.stdout.write("HTTP/2.0 " + reply.status + " X\\r\\ncontent-type: application/json\\r\\n\\r\\n" + reply.body);
if (reply.status >= 400) { process.stderr.write("gh: " + reply.status); process.exit(1); }
`;

/** A stand-in for git: records argv and the folder it ran in; fails the subcommand named in `gitFail`. */
const fakeGit = (state: string, log: string) => `#!${process.execPath}
const fs = require("fs");
const state = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, "utf8"));
const args = process.argv.slice(2);
// Global options come first and harden every call; tests read the command after them.
while (args[0].startsWith("-")) args.splice(0, args[0] === "-c" ? 2 : 1);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: args, cwd: process.cwd() }) + "\\n");
const reply = (state.gitReplies || {})[args.join(" ")];
if (reply) { process.stderr.write(reply.err || ""); process.stdout.write(reply.out || ""); process.exit(reply.code || 0); }
if (state.gitFail === args[0]) { process.stderr.write("fatal: refused"); process.exit(1); }
`;

export interface HarnessOptions {
  /** The largest publication the host accepts; a real plugin frame is 64 KiB. */
  frameBytes?: number;
  /** Makes the fake git fail this subcommand. */
  gitFail?: string;
  /** Canned answers for exact git argv lines (joined by spaces): stdout, stderr and exit code; anything else succeeds silently. */
  gitReplies?: Record<string, { out?: string; err?: string; code?: number }>;
  /** Package settings; the fake `gh` path is added unless `ghCommand` is given. */
  settings?: Record<string, unknown> | null | undefined;
  routes: Record<string, Reply>;
  git?: { config?: string; head?: string } | undefined;
  /** Whether the fake `gh` is signed in (default) or not. */
  gh?: "ready" | "signed-out";
}
export function createHarness(options: HarnessOptions) {
  const sent: Sent[] = [];
  const panels: { root: Node; required: string[] }[] = [];
  const statuses: { root: Node; required: string[] }[] = [];
  const effects: { kind: string }[] = [];
  const workspace = mkdtempSync(join(tmpdir(), "sypi-github-"));
  const bin = join(workspace, "bin");
  mkdirSync(bin);
  const state = join(workspace, "gh-state.json");
  const callLog = join(workspace, "gh-calls.log");
  const gh = join(bin, "gh");
  const gitBin = join(bin, "git");
  const gitLog = join(workspace, "git-calls.log");
  writeFileSync(gitLog, "");
  writeFileSync(callLog, "");
  const publishState = () =>
    writeFileSync(
      state,
      JSON.stringify({
        auth: options.gh ?? "ready",
        routes: options.routes,
        gitFail: options.gitFail,
        gitReplies: options.gitReplies,
      }),
    );
  publishState();
  writeFileSync(gh, fakeGh(state, callLog));
  chmodSync(gh, 0o755);
  writeFileSync(gitBin, fakeGit(state, gitLog));
  chmodSync(gitBin, 0o755);
  if (options.git) {
    mkdirSync(join(workspace, ".git"));
    writeFileSync(join(workspace, ".git", "config"), options.git.config ?? "");
    writeFileSync(join(workspace, ".git", "HEAD"), options.git.head ?? "ref: refs/heads/main\n");
  }
  const settings =
    options.settings === null ? null : { ghCommand: gh, gitCommand: gitBin, ...options.settings };
  const pending = new Map<string, Record<string, unknown>>();
  let serial = 0;
  const host = async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { ...params, configRevision: scope.configRevision, configuration: settings };
    if (method === "host.effect.admit") {
      if (Buffer.byteLength(JSON.stringify(params)) > (options.frameBytes ?? 65_536))
        throw new Error("Host frame refused before sending");
      const actionId = `a${++serial}`;
      pending.set(actionId, params["effect"] as Record<string, unknown>);
      return { actionId, actionRevision: "ar", remainingMs: 5000 };
    }
    if (method !== "host.effect.execute") throw new Error(`unexpected ${method}`);
    const effect = pending.get(String(params["actionId"])) ?? {};
    effects.push({ kind: String(effect["kind"]) });
    if (effect["kind"] === "presentation.publish") {
      const delivery: {
        view: { root: Node; requiredInteractions: string[]; scope: { viewId: string } };
      } = effect["delivery"] as never;
      const { view } = delivery;
      if (view.scope.viewId === "pr") {
        statuses.push({ root: view.root, required: view.requiredInteractions });
        return { status: "completed", value: { revision: `status-${statuses.length}` } };
      }
      panels.push({ root: view.root, required: view.requiredInteractions });
      return { status: "completed", value: { revision: `rev-${panels.length}` } };
    }
    const url = new URL(String(effect["url"]));
    const request = {
      method: String(effect["method"]),
      destination: String(effect["destinationId"]),
      path: `${url.pathname}${url.search}`,
      headers: effect["headers"] as Record<string, string>,
      body: String(effect["body"]),
    };
    sent.push(request);
    const flavor = request.headers["Accept"]?.includes("vnd.github.diff") ? " diff" : "";
    const reply = options.routes[`${request.method} ${request.path}${flavor}`] ?? {
      status: 404,
      body: '{"message":"no such route in the fixture"}',
    };
    return {
      status: "completed",
      value: {
        statusCode: reply.status,
        body: reply.body,
        contentType: "application/json",
        truncated: reply.truncated === true,
      },
    };
  };
  const consumer = new GithubConsumer(
    { instanceId: "i", profileId: "p", generation: "g1", package: { id: "github" } } as never,
    host as unknown as Request,
    { registrationId: "view", revision: "rev-0" },
    { workspace },
    { registrationId: "status-view", revision: "status-0" },
  );
  return {
    consumer,
    sent,
    panels,
    effects,
    workspace,
    statuses,
    /** What the fake git was asked, in order. */
    gitCalls: (): GitCall[] =>
      readFileSync(gitLog, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as GitCall),
    /** What the fake `gh` was asked, in order. */
    ghCalls: (): GhCall[] =>
      readFileSync(callLog, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as GhCall),
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, handler, input as never, remainingMs),
    command: (name: string, text?: string) =>
      consumer.invoke("occ", scope, name, { arguments: text === undefined ? null : { text } }),
    press: (nodeId: string) =>
      consumer.action({
        instanceId: "i",
        invocationId: "inv",
        occurrenceId: "occ-action",
        scope,
        nodeId,
        value: { kind: "press" },
      } as never),
    /** All text in the most recent panel. */
    panel: () => flatten(panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" }).join("\n"),
    panelIds: () => ids(panels.at(-1)?.root ?? { kind: "text", nodeId: "x" }),
    cleanup: () => rmSync(workspace, { recursive: true, force: true }),
  };
}

export type Harness = ReturnType<typeof createHarness>;
