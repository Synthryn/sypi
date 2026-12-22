import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";

/** A stand-in for `make` found first on the task PATH (the workspace's node_modules/.bin). */
const FAKE_MAKE = `#!/bin/sh
case "$1" in
  ok) echo "built $*"; echo "warned" >&2 ;;
  fail) echo "boom" >&2; exit 3 ;;
  slow) echo started; sleep 30; echo late ;;
  daemon) (trap '' TERM; exec sleep 300) & echo $! > "$2"; echo "daemon up"; wait ;;
  quiet) (trap '' TERM; exec sleep 300 >/dev/null 2>&1) & echo $! > "$2"; echo "quiet up"; wait ;;
  noisy) i=0; while [ $i -lt 400 ]; do echo "line $i"; i=$((i+1)); done ;;
  *) echo "unknown target $1" >&2; exit 2 ;;
esac
`;
export const MAKEFILE = [
  "## Build everything",
  "ok:",
  "\t@echo ok",
  "fail: ok",
  "slow:",
  "noisy: ## Print a lot",
  ".PHONY: ok",
  "CC := cc",
  "",
].join("\n");

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

/** A throwaway project: the given files and a fake `make`. */
export function project(files: Record<string, string> = { Makefile: MAKEFILE }): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-task-runner-")));
  boxes.push(root);
  const bin = join(root, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "make"), FAKE_MAKE);
  chmodSync(join(bin, "make"), 0o755);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "task-runner" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);
export const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => (node.kind === "text" ? [node.text] : []));

/** A consumer over a fake host: settings come from `config`, published panels are collected. */
export function app(root: string, config: unknown = null, refuseJobs = false) {
  const panels: { children: Node[]; fallback: string }[] = [];
  /** Every effect the plugin asked the host for, in order. */
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let admittedKind = "";
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as { kind: string };
      effects.push(effect);
      admittedKind = effect.kind;
      const delivery = (params["effect"] as { delivery?: { view: never } }).delivery;
      if (delivery) {
        const view = delivery.view as { root: { children: Node[] }; fallback: { text: string } };
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute")
      return admittedKind === "job.register" && refuseJobs
        ? { status: "refused", reason: "not-authorized" }
        : { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(instance, request, { registrationId: "r", revision: "v1" }, root);
  const scope = (run = "panel-run", session = "session") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: session,
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const latest = () => panels.at(-1)?.children ?? [];
  return {
    consumer,
    effects,
    panels,
    latest,
    call: (
      tool: string,
      input: unknown,
      remainingMs = 60000,
      signal?: AbortSignal,
      session = "session",
    ) =>
      consumer.invoke(
        "occ",
        scope("run", session),
        tool,
        input as never,
        remainingMs,
        signal,
      ) as Promise<Record<string, unknown>>,
    /** The host telling the plugin a client attached to or left a session. */
    session: (phase: "session.attached" | "session.detached", session: string) =>
      consumer.observe("occ", {
        phase,
        context: {
          kind: "session",
          runtimeId: "runtime",
          historyId: "history",
          sessionId: session,
        },
      } as never),
    command: (text = "") => consumer.command("occ", scope(), text),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope(),
        nodeId,
        value: { kind: "press" },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    type: (nodeId: string, text: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope(),
        nodeId,
        value: { kind: "input", text },
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    hook: (requestId: string, instructions: string[] = []) =>
      consumer.hook("occ", {
        phase: "model.before_request",
        requestId,
        instructions,
        scope: scope("run"),
      } as never),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    texts: () => texts(latest()),
    groups: () => flat(latest()).flatMap((node) => (node.kind === "group" ? [node.label] : [])),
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
    // node:timers/promises stays real when a test fakes the product's timers.
    await sleep(20);
  }
}
