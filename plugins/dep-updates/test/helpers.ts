import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import type { JobReport } from "../src/jobs.ts";
import type { Node } from "../src/panel.ts";

export const NPM_OUTDATED = JSON.stringify({
  lodash: { current: "4.17.20", wanted: "4.17.21", latest: "4.17.21", type: "dependencies" },
  react: { current: "17.0.2", wanted: "17.0.2", latest: "19.1.0", type: "dependencies" },
  vitest: { current: "2.0.0", wanted: "2.1.9", latest: "3.2.0", type: "devDependencies" },
  "@scope/pkg": { current: "1.2.3", wanted: "1.3.0", latest: "1.3.0", type: "dependencies" },
});
export const NPM_AUDIT = JSON.stringify({
  vulnerabilities: {
    lodash: {
      name: "lodash",
      severity: "high",
      via: [
        {
          title: "Prototype Pollution in lodash",
          url: "https://example.test/GHSA-1",
          severity: "high",
        },
      ],
    },
    minimist: {
      name: "minimist",
      severity: "moderate",
      via: [
        { title: "Prototype Pollution", url: "https://example.test/GHSA-2", severity: "moderate" },
      ],
    },
  },
});

/** A fake `npm`: the outdated and audit answers real npm gives (both exit 1), and an install that logs and then fixes everything. */
export const fakeNpm = (outdated = NPM_OUTDATED, audit = NPM_AUDIT) => `#!/bin/sh
case "$1" in
  outdated)
    if [ -e "$0.done" ]; then echo "{}"; exit 0; fi
    cat <<'J'
${outdated}
J
    exit 1 ;;
  audit) cat <<'J'
${audit}
J
    exit 1 ;;
  install) echo "$@" >> "$0.log"
    case "$2" in
      *slow*) sleep 30 ;;
      *fail*) echo "npm ERR! 404" >&2; exit 1 ;;
    esac
    touch "$0.done"; echo "added 1 package"; echo "deprecation warning" >&2 ;;
  *) echo "unexpected $@" >&2; exit 9 ;;
esac
`;

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway project and a folder of fake programs (put on the plugin's PATH with `path`). */
export function project(files: Record<string, string>, tools: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-dep-updates-")));
  boxes.push(root);
  const bin = join(root, ".fake-bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, bin, log: join(bin, "npm.log") };
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "dep-updates" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);
export const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => (node.kind === "text" ? [node.text] : []));

type Reply = (effect: Record<string, unknown>) => unknown;

/** A consumer over a fake host: settings come from `config`, published panels and effects are collected. */
export function app(root: string, config: unknown = null, network?: Reply, refuseJobs = false) {
  const panels: { children: Node[]; fallback: string }[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  const admissions = new Map<string, { kind: string; [key: string]: unknown }>();
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const admitted = params["effect"] as { kind: string; [key: string]: unknown };
      const actionId = `a${admissions.size}`;
      admissions.set(actionId, admitted);
      effects.push(admitted);
      const delivery = (admitted as { delivery?: { view: never } }).delivery;
      if (delivery) {
        const view = delivery.view as { root: { children: Node[] }; fallback: { text: string } };
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      }
      return { actionId, actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      const admitted = admissions.get(String(params["actionId"])) ?? { kind: "" };
      if (admitted.kind === "job.register" && refuseJobs)
        return { status: "refused", reason: "not-authorized" };
      if (admitted.kind === "network.request" && network) {
        const value = network(admitted);
        // A reply of `null` is the host refusing the request (consent denied).
        return value === null
          ? { status: "refused", reason: "not-authorized" }
          : { status: "completed", value };
      }
      return { status: "completed", value: { revision: "v2", status: "started" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(instance, request, { registrationId: "r", revision: "v1" }, root);
  const scope = (run = "panel-run") =>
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
  const act = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  return {
    consumer,
    effects,
    panels,
    latest,
    call: (tool: string, input: unknown, remainingMs = 60000, signal?: AbortSignal) =>
      consumer.invoke("occ", scope("run"), tool, input as never, remainingMs, signal) as Promise<
        Record<string, unknown>
      >,
    command: (text = "") => consumer.command("occ", scope("run"), text),
    vulns: (text = "") => consumer.command("occ", scope("run"), text, undefined, "vulns"),
    press: (nodeId: string) => act(nodeId, { kind: "press" }),
    choose: (nodeId: string, optionId: string) => act(nodeId, { kind: "choice", optionId }),
    type: (nodeId: string, text: string) => act(nodeId, { kind: "input", text }),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node] : [])),
    texts: () => texts(latest()),
    groups: () => flat(latest()).flatMap((node) => (node.kind === "group" ? [node.label] : [])),
    chips: () =>
      flat(latest()).flatMap((node) =>
        node.kind === "badges" ? [node.items.map((item) => `${item.label}/${item.tone}`)] : [],
      ),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}

/** Polls until the condition holds; a slow machine gets the time, a broken one fails the test. */
export async function until(condition: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((done) => setTimeout(done, 20));
  }
}

export const PACKAGE = JSON.stringify({ name: "app" });
export type Box = ReturnType<typeof app>;
const live: Box[] = [];
/** Every plugin started with `track` has its running commands stopped. */
export const closeAll = () => live.splice(0).forEach((item) => item.consumer.jobs.shutdown());
export const track = (box: Box): Box => {
  live.push(box);
  return box;
};

/** A running plugin over a project with the fake npm; the host's job reports are collected. */
export function start(config: Record<string, unknown> = {}, npm = fakeNpm()) {
  const { root, bin, log } = project({ "package.json": PACKAGE }, { npm });
  const box = track(app(root, { path: [bin], ...config }));
  const reports: JobReport[] = [];
  box.consumer.attachHost((report) => void reports.push(report));
  return { ...box, root, bin, log, reports };
}
