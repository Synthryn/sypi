import { createCommandBackend } from "../../../packages/runtime/src/plugins/backends/command.ts";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Host, type Request } from "../src/host.ts";
import { Panel, type Node } from "../src/panel.ts";
import { TestRunner } from "../src/service.ts";
import { Store } from "../src/state.ts";

export const CALC = `const test = require("node:test");
const assert = require("node:assert");
test.describe("calc", () => {
  test.it("adds", () => { assert.strictEqual(1 + 1, 2); });
  test.it("subtracts wrongly", () => { assert.deepStrictEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] }); });
  test.it("skipped one", { skip: "not yet" }, () => {});
  test.describe("inner", () => {
    test.it("throws", () => { throw new Error("boom"); });
  });
});
`;
export const GREEN = `const test = require("node:test");
test("fine", () => {});
test("also fine", () => {});
`;

export interface Workspace {
  readonly root: string;
  readonly data: string;
  write(path: string, text: string, executable?: boolean): string;
  remove(): void;
}

/** A throwaway node project: package.json whose test script runs `node --test`, plus `files`. */
export function makeWorkspace(files: Record<string, string> = {}, project = true): Workspace {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "sypi-test-runner-")));
  const root = join(base, "project");
  mkdirSync(root);
  const write = (path: string, text: string, executable = false) => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    if (executable) chmodSync(full, 0o755);
    return full;
  };
  if (project) write("package.json", '{"scripts":{"test":"node --test"}}\n');
  for (const [path, text] of Object.entries(files)) write(path, text);
  return {
    root,
    data: join(base, "data"),
    write,
    remove: () => rmSync(base, { recursive: true, force: true }),
  };
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "test-runner" },
} as unknown as PluginHostInstance;

/** The tool result the card is drawn from. */
export interface Result {
  ok: boolean;
  running: boolean;
  summary: string;
  count: number;
  passed: number;
  failed: number;
  skipped: number;
  truncated: boolean;
  meta: { framework: string; command: string; scope: string; duration: string; exit: string };
  entries: { path: string; dir: boolean }[];
  text: string;
}

export interface Published {
  readonly view: { root: { children: Node[] }; fallback: { text: string } };
}

/** The runner wired to a fake host: settings are whatever `configure` last set, panels are collected. */
export function harness(
  workspace: Workspace,
  initial: unknown = {},
  data = `${workspace.data}/${randomUUID()}`,
) {
  let config = initial;
  let revision = 0;
  let views = 0;
  const published: Published[] = [];
  const command = createCommandBackend(workspace.root);
  const admitted = new Map<string, PluginHostEffectSpec>();
  const request = (async (
    method: string,
    params: { effect?: PluginHostEffectSpec; actionId?: string },
  ) => {
    if (method === "host.configuration.read")
      return Promise.resolve({ configRevision: `rev${revision}`, configuration: config });
    if (method === "host.effect.admit") {
      const effect = params.effect as PluginHostEffectSpec;
      if ("delivery" in effect) published.push(effect.delivery as unknown as Published);
      const actionId = `a${admitted.size}`;
      admitted.set(actionId, effect);
      return { actionId, actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      const effect = admitted.get(params.actionId ?? "");
      if (effect?.kind !== "command.prepare")
        return { status: "completed", value: { revision: `v${++views}` } };
      // The host's own backend: the person's command rules and sandbox, as in a session.
      const context = {
        assertCurrent() {},
        occurrence: { instance },
      } as unknown as Parameters<typeof command.prepare>[1];
      const prepared = await command.prepare(effect, context);
      return { status: "completed", value: await prepared.dispatch() };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as unknown as Request;
  const host = new Host(instance, request);
  const store = new Store(data);
  const app = new TestRunner(
    host,
    new Panel(host, { registrationId: "view", revision: "v0" }),
    workspace.root,
    store,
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
      configRevision: `rev${revision}`,
    }) as PluginHostScope;
  return {
    app,
    store,
    published,
    scope,
    /** Replaces the package settings; the next call sees a new configuration revision. */
    configure(next: unknown) {
      config = next;
      revision += 1000;
    },
    invoke: async (
      input: unknown,
      remainingMs = 600_000,
      signal: AbortSignal = new AbortController().signal,
    ): Promise<Result> =>
      (await app.invoke("occ", scope(), input as never, remainingMs, signal)) as unknown as Result,
    command: (text: string, remainingMs = 600_000) =>
      app.command("occ", scope(), text, remainingMs),
    press: (nodeId: string, remainingMs = 600_000) =>
      app.action({
        instanceId: "instance",
        invocationId: "inv",
        occurrenceId: "occ",
        scope: scope(),
        nodeId,
        value: { kind: "press" },
        remainingMs,
      } as PluginHostMethodMap["plugin.view.action"]["params"]),
    /** The text of every node of the latest published panel, flattened. */
    panelText(): string {
      const out: string[] = [];
      const walk = (nodes: readonly Node[]) => {
        for (const node of nodes) {
          if (node.kind === "text") out.push(node.text);
          else if (node.kind === "button") out.push(`[${node.label}]`);
          else {
            out.push(`> ${node.label}`);
            walk(node.children);
          }
        }
      };
      walk(published.at(-1)?.view.root.children ?? []);
      return out.join("\n");
    },
  };
}

const HOLD = `const fs = require("node:fs");
  while (!fs.existsSync("release") && fs.existsSync(__filename))
    await new Promise((resolve) => setTimeout(resolve, 20));`;
/** Two quick tests, then one that runs until the workspace gets a `release` file. */
export const SLOW = `const test = require("node:test");
test("one", () => {});
test("two", () => {});
test("slow", async () => { ${HOLD} });
`;
/** The same, with the quick tests in a suite. */
export const GROUPED = `const test = require("node:test");
test.describe("group", () => {
  test.it("a", () => {});
  test.it("b", () => {});
});
test("slow", async () => { ${HOLD} });
`;
