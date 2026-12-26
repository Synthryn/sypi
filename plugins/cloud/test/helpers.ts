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
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-nodes.ts";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { Card } from "../src/card.ts";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";
import { REPLIES, type Replies } from "./replies.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export function folder(): string {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-cloud-")));
  boxes.push(dir);
  return dir;
}

/**
 * A stand-in for the three clients (aws, gcloud, az): answers from `fixtures/<client>.json`, a list of
 * `{when, out, code?, err?}` where `when` is the start of the arguments; appends every call's arguments and
 * the environment that points it at an account to `calls.log` as one JSON line.
 */
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const prog = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const keys = Object.keys(process.env).filter((key) => /^(AWS_(PROFILE|REGION|PAGER)|CLOUDSDK_(CORE_PROJECT|ACTIVE_CONFIG_NAME|COMPUTE_REGION)|AZURE_CORE_NO_COLOR)$/.test(key));
fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify({ prog, args, env: Object.fromEntries(keys.map((key) => [key, process.env[key]])) }) + "\\n");
let table = [];
try { table = JSON.parse(fs.readFileSync(path.join(dir, "fixtures", prog + ".json"), "utf8")); } catch {}
const line = args.join(" ");
const hit = table.find((entry) => line.startsWith(entry.when));
if (!hit) { process.stderr.write("unmatched: " + line + "\\n"); process.exit(2); }
if (hit.err) process.stderr.write(hit.err);
process.stdout.write(typeof hit.out === "string" ? hit.out : JSON.stringify(hit.out ?? {}));
process.exit(hit.code ?? 0);
`;

export { REPLIES, type Replies } from "./replies.ts";

export function clients(replies: Replies = REPLIES): {
  dir: string;
  paths: Record<string, string>;
} {
  const dir = folder();
  const bin = join(dir, "bin");
  mkdirSync(join(bin, "fixtures"), { recursive: true });
  const paths: Record<string, string> = {};
  for (const [name, table] of Object.entries(replies)) {
    const file = join(bin, name);
    writeFileSync(file, FAKE);
    chmodSync(file, 0o755);
    writeFileSync(join(bin, "fixtures", `${name}.json`), JSON.stringify(table));
    paths[name] = file;
  }
  return { dir, paths };
}

export interface Logged {
  prog: string;
  args: string[];
  env: Record<string, string>;
}
export const calls = (dir: string): Logged[] => {
  try {
    return readFileSync(join(dir, "bin", "calls.log"), "utf8")
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Logged);
  } catch {
    return [];
  }
};
export const lines = (dir: string) =>
  calls(dir).map((call) => `${call.prog} ${call.args.join(" ")}`);

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);
export const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => (node.kind === "text" ? [node.text] : []));

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "cloud" },
} as unknown as PluginHostInstance;

export function app(
  paths: Record<string, string>,
  config: Record<string, unknown> = {},
  now: () => number = Date.now,
) {
  // A client the test did not fake is absent, whatever is installed on this machine.
  const absent = { aws: "/nonexistent/aws", gcloud: "/nonexistent/gcloud", az: "/nonexistent/az" };
  let settings: Record<string, unknown> = { ...absent, ...paths, ...config };
  /** Every dialog the plugin raised; `confirm` is what the person answers. */
  const dialogs: string[] = [];
  const person = { confirm: false };
  const panels: { children: Node[]; fallback: string; required: string[] }[] = [];
  const statuses: { text: string; tone: string }[] = [];
  let revision = 0;
  let asked: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: settings };
    if (method === "host.effect.admit") {
      asked = params["effect"] as Record<string, unknown>;
      const delivery = (params["effect"] as { delivery?: { view: never } }).delivery;
      if (delivery) {
        const view = delivery.view as {
          root: {
            kind: string;
            children?: Node[];
            items?: { label: string; tone: string }[];
            text?: string;
          };
          fallback: { text: string };
          requiredInteractions: string[];
          scope: { viewId: string };
        };
        // What the host checks of a publication: a valid tree that uses exactly the interactions declared.
        const used = getPublicClientNodeInteractions(view.root);
        if (used === null || used.toSorted().join() !== view.requiredInteractions.toSorted().join())
          throw new Error(
            `invalid view: ${JSON.stringify(view.requiredInteractions)} vs ${JSON.stringify(used)}`,
          );
        if (view.scope.viewId === "cloud-status")
          statuses.push({
            text:
              view.root.kind === "badges"
                ? (view.root.items?.[0]?.label ?? "")
                : (view.root.text ?? ""),
            tone: view.root.kind === "badges" ? (view.root.items?.[0]?.tone ?? "") : "neutral",
          });
        else
          panels.push({
            children: view.root.children ?? [],
            fallback: view.fallback.text,
            required: view.requiredInteractions,
          });
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute" && asked["kind"] === "dialog.ask") {
      dialogs.push(`${String(asked["title"])} ${String(asked["message"])}`);
      return {
        status: "completed",
        value: { outcome: "answered", selected: [], text: null, confirmed: person.confirm },
      };
    }
    if (method === "host.effect.execute")
      return { status: "completed", value: { revision: `v${++revision}` } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const registration = { registrationId: "r", revision: "v1" };
  const consumer = new Consumer(
    instance,
    request,
    { panel: registration, status: registration },
    now,
  );
  const scope = (run = "run") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const latest = () => panels.at(-1)?.children ?? [];
  const act = (nodeId: string, value: object) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    consumer,
    panels,
    dialogs,
    person,
    statuses,
    latest,
    call: (tool: string, input: unknown, signal?: AbortSignal) =>
      consumer.invoke(
        "occ",
        scope(),
        tool,
        input as never,
        5000,
        signal,
      ) as unknown as Promise<Card>,
    command: (text?: string) => consumer.command("occ", scope("panel"), text),
    press: (nodeId: string) => act(nodeId, { kind: "press" }),
    choose: (nodeId: string, optionId: string) => act(nodeId, { kind: "choice", optionId }),
    type: (nodeId: string, text: string) => act(nodeId, { kind: "input", text }),
    /** A committed message: refreshes the status segment. */
    message: () =>
      consumer.observe({
        occurrenceId: "occ",
        event: { phase: "message.committed", context: { kind: "operation", scope: scope() } },
      } as unknown as PluginHostMethodMap["plugin.observe"]["params"]),
    /** The next model request of a run. */
    request: (run: string) =>
      consumer.hook("occ", {
        phase: "model.before_request",
        requestId: "r",
        instructions: [],
        scope: { ...scope(), runId: run },
      } as never),
    nextConfig: (next: Record<string, unknown>) => {
      settings = { ...absent, ...paths, ...next };
      revision++;
    },
    texts: () => texts(latest()),
    nodes: () => flat(latest()),
  };
}
export type Harness = ReturnType<typeof app>;

export async function refusal(call: Promise<unknown>): Promise<string> {
  const failed = await call.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(failed instanceof Error)) throw new Error("the call was expected to fail");
  return failed.message;
}
