import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  decodePluginHostFrame,
  type PluginHostInstance,
  type PluginHostMethodMap,
  type PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import type { Request } from "../src/host.ts";
import { everything, type Drawn, type Node } from "../src/nodes.ts";
import type { System } from "../src/system.ts";

export const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** The fixed moment the fake machine runs at: two hours after the Linux fixture's process started. */
export const NOW = Date.parse("Fri Nov 27 11:15:02 2026");

export interface Machine {
  readonly platform: NodeJS.Platform;
  /** The programs found, by name. */
  readonly programs: readonly string[];
  /** What each program prints for its argument list as one string (`lsof -nP -iTCP ...`). */
  readonly output: (program: string, args: string) => { code: number; stdout: string } | undefined;
  /** Working folders where the system keeps them as links. */
  readonly cwd?: Readonly<Record<number, string>>;
  /** The signal that ends each pid (others ignore everything). */
  readonly endedBy?: Readonly<Record<number, "SIGTERM" | "SIGKILL">>;
}

/** The output of a command without the processes that ended: lsof blocks, or ss and netstat lines. */
function drop(text: string, pids: ReadonlySet<number>): string {
  if (pids.size === 0) return text;
  if (text.startsWith("p"))
    return text
      .split(/\n(?=p\d+\n)/u)
      .filter((block) => !pids.has(Number(/^p(\d+)/u.exec(block)?.[1])))
      .join("\n");
  return text
    .split("\n")
    .filter(
      (line) => ![...pids].some((pid) => line.includes(`pid=${pid},`) || line.includes(` ${pid}/`)),
    )
    .join("\n");
}

/** A machine that answers with recorded output, keeps a clock that sleeping moves, and records every signal. */
export function fakeSystem(machine: Machine) {
  let clock = NOW;
  const gone = new Set<number>();
  const signals: [number, string | number][] = [];
  const launched: string[][] = [];
  const ran: string[] = [];
  const system: System = {
    platform: machine.platform,
    find: (name) => (machine.programs.includes(name) ? `/usr/bin/${name}` : undefined),
    run: async (argv) => {
      const [program = "", ...args] = argv;
      ran.push(argv.join(" "));
      const answer = machine.output(basename(program), args.join(" "));
      if (!answer) return { code: null, stdout: "" };
      return { code: answer.code, stdout: drop(answer.stdout, gone) };
    },
    procCwd: (pid) => machine.cwd?.[pid],
    signal(pid, signal) {
      signals.push([pid, signal]);
      if (gone.has(pid)) return "gone";
      if (signal !== 0 && machine.endedBy?.[pid] === signal) gone.add(pid);
      return "sent";
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    launch: async (argv) => {
      launched.push([...argv]);
      return undefined;
    },
  };
  return { system, signals, launched, ran, gone };
}

/** The recorded macOS machine: lsof, ps; a node dev server of the workspace /work/app on 50653. */
export const macos: Machine = {
  platform: "darwin",
  programs: ["lsof", "ps"],
  output: (program, args) => {
    if (program === "lsof" && args.includes("-iTCP"))
      return { code: 0, stdout: fixture("macos-lsof-tcp.txt") };
    if (program === "lsof" && args.includes("-iUDP"))
      return { code: 0, stdout: fixture("macos-lsof-udp.txt") };
    if (program === "lsof" && args.includes("-d cwd"))
      return { code: 0, stdout: fixture("macos-cwd.txt") };
    if (program === "ps") return { code: 0, stdout: fixture("macos-ps.txt") };
    return undefined;
  },
  endedBy: { 3853: "SIGTERM", 5835: "SIGKILL" },
};

/** The recorded Linux machine: ss (or netstat), ps; node on 3000 in /work/app. */
export const linux = (tool: "ss" | "netstat"): Machine => ({
  platform: "linux",
  programs: [tool, "ps"],
  output: (program) => {
    if (program === "ss") return { code: 0, stdout: fixture("linux-ss.txt") };
    if (program === "netstat") return { code: 0, stdout: fixture("linux-netstat.txt") };
    if (program === "ps") return { code: 0, stdout: fixture("linux-ps.txt") };
    return undefined;
  },
  cwd: { 4242: "/work/app" },
  endedBy: { 4242: "SIGTERM" },
});

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "port-manager" },
} as unknown as PluginHostInstance;

export interface Options {
  readonly drawn?: Drawn;
  readonly workspace?: string;
}

/** A consumer over a fake host and the given machine: settings come from `config`; panels and effects are collected. */
export function app(machine: Machine, config: unknown = null, options: Options = {}) {
  const fake = fakeSystem(machine);
  const panels: Node[][] = [];
  const fallbacks: string[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      // What the plugin sends the host is checked by the host's own frame contract.
      decodePluginHostFrame(
        new TextEncoder().encode(
          `${JSON.stringify({ jsonrpc: "2.0", id: "p:1", method, params })}\n`,
        ),
        {
          direction: "plugin-to-host",
          protocol: { major: 1, minor: 1 },
          features: [
            "host.supervision.v1",
            "host.effects.v1",
            "host.contributions.v1",
            "host.configuration.v1",
          ],
          limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
          contributionMode: {
            protocol: { major: 1, minor: 1 },
            features: ["contribution.registry.v1", "contribution.portable.v1"],
            interactions: ["text", "group", "choice", "input", "button", "table", "badges"],
            limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
          },
        },
      );
      const effect = params["effect"] as {
        delivery?: { view: { fallback: { text: string }; root: { children: Node[] } } };
      };
      if (effect.delivery) {
        panels.push(effect.delivery.view.root.children);
        fallbacks.push(effect.delivery.view.fallback.text);
      }
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const consumer = new Consumer(
    instance,
    request,
    { registrationId: "r", revision: "v1" },
    options.workspace ?? "/work/app",
    options.drawn ?? everything,
    fake.system,
  );
  const scope = () =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: "run",
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const latest = () => panels.at(-1) ?? [];
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope(),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const of = <K extends Node["kind"]>(kind: K) =>
    flat(latest()).filter((node): node is Extract<Node, { kind: K }> => node.kind === kind);
  return {
    ...fake,
    consumer,
    latest,
    fallback: () => fallbacks.at(-1),
    command: (text?: string) => consumer.command("occ", scope(), text),
    action,
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    pick: (optionId: string) => action("ports", { kind: "choice", optionId }),
    type: (text: string) => action("filter", { kind: "input", text }),
    tool: (name: string, input: unknown = {}) =>
      consumer.invoke("occ", scope(), name, input as never) as Promise<{
        summary: string;
        status: string;
        source: string;
        columns: string[];
        rows: string[][];
        truncated: boolean;
        refused: boolean;
      }>,
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
    of,
    texts: () => of("text").map((node) => node.text),
    buttons: () => of("button").map((node) => node.nodeId),
    table: () => of("table")[0],
  };
}
