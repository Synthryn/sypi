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
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { isPublicClientNode } from "@synthryn/sypi/sdk/protocol";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { samplePng } from "../../../apps/sypi/src/testing/fixture/png.ts";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/panel.ts";
import { Publisher } from "../src/publish.ts";

/**
 * Stands in for every capture program: records its name and arguments, writes a 64x48 picture to its last
 * argument, and `slurp` prints a rectangle. A `cancel` file makes them leave without a picture, `fail` makes
 * them complain, `slow` makes them wait.
 */
const script = (box: string) => `#!/bin/sh
NAME=\${0##*/}
{ printf '%s' "$NAME"; for a in "$@"; do printf ' %s' "$a"; done; echo; } >> '${box}/calls.log'
if [ -e '${box}/slow' ]; then exec /bin/sleep 30; fi
if [ -e '${box}/fail' ]; then echo "could not create image from display" >&2; exit 1; fi
if [ -e '${box}/cancel' ]; then if [ "$NAME" = slurp ]; then exit 1; fi; exit 0; fi
if [ "$NAME" = slurp ]; then echo "10,20 300x200"; exit 0; fi
for a in "$@"; do last="$a"; done
case "$NAME" in sips|magick|convert) /bin/cp '${box}/small.png' "$last" ;; *) /bin/cp '${box}/picture.png' "$last" ;; esac
`;

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

export interface Box {
  readonly root: string;
  readonly bin: string;
  /** The folder the plugin saves into. */
  readonly data: string;
  /** Every program the plugin ran: its name and arguments, one line each. */
  calls(): string[];
  /** Makes the fake programs behave as `how` from now on (`cancel`, `fail`, `slow`), or normally. */
  behave(how?: "cancel" | "fail" | "slow"): void;
}

/** A throwaway machine with fake capture programs named `programs` in a bin folder. */
export function machine(
  programs: readonly string[] = ["screencapture"],
  size: readonly [number, number] = [64, 48],
): Box {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-screenshot-")));
  boxes.push(root);
  const bin = join(root, "bin");
  const data = join(root, "data");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(root, "picture.png"), samplePng(...size));
  writeFileSync(join(root, "small.png"), samplePng(16, 12));
  writeFileSync(join(root, "calls.log"), "");
  for (const name of programs) {
    writeFileSync(join(bin, name), script(root));
    chmodSync(join(bin, name), 0o755);
  }
  return {
    root,
    bin,
    data,
    calls: () => readFileSync(join(root, "calls.log"), "utf8").split("\n").filter(Boolean),
    behave(how) {
      for (const marker of ["cancel", "fail", "slow"]) rmSync(join(root, marker), { force: true });
      if (how) writeFileSync(join(root, how), "");
    },
  };
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "screenshot" },
} as unknown as PluginHostInstance;

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

interface View {
  root: Node & { children: Node[] };
  fallback: { text: string };
  requiredInteractions: string[];
}

/** A consumer over a fake host: settings come from `config` (plus the fake programs' folder as `path`). */
export function app(
  box: Box,
  config: Record<string, unknown> = {},
  options: { image?: boolean } = {},
) {
  let current: Record<string, unknown> = {
    path: [box.bin],
    systemPath: false,
    backend: "screencapture",
    ...config,
  };
  let revision = 0;
  const panels: View[] = [];
  const effects: { kind: string }[] = [];
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: current };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as { kind: string; delivery?: { view: View } };
      effects.push(effect);
      const view = effect.delivery?.view;
      if (view && !isPublicClientNode(view.root))
        throw new Error(`The host would refuse this tree: ${JSON.stringify(view.root)}`);
      if (view) panels.push(view);
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const consumer = new Consumer(
    host,
    box.data,
    new Publisher(host, { registrationId: "r", revision: "v1" }, options.image ?? true),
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
  const latest = () => flat(panels.at(-1)?.root.children ?? []);
  return {
    consumer,
    panels,
    effects,
    call: (input: unknown = {}, signal?: AbortSignal, remainingMs = 60000) =>
      consumer.invoke("occ", scope(), input as never, remainingMs, signal) as Promise<{
        status: string;
        text: string;
        paths: string[];
        [key: string]: unknown;
      }>,
    command: (text = "", id = "shot", remainingMs = 120000, signal?: AbortSignal) =>
      consumer.command("occ", scope("panel"), id, text, remainingMs, signal),
    press: (nodeId: string) =>
      consumer.action({
        occurrenceId: "occ",
        scope: scope("panel"),
        nodeId,
        value: { kind: "press" },
        remainingMs: 30000,
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    texts: () => latest().flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => latest().flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    labels: () => latest().flatMap((node) => (node.kind === "button" ? [node.label] : [])),
    images: () => latest().flatMap((node) => (node.kind === "image" ? [node.path] : [])),
    setConfig: (next: Record<string, unknown>) => {
      current = { path: [box.bin], systemPath: false, backend: "screencapture", ...next };
      revision++;
    },
  };
}

/** Polls until the condition holds. */
export async function until(condition: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(20);
  }
}
