import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-nodes.ts";
import { digest } from "../src/rewrite.ts";
import type { Node } from "../src/rewrite-panel.ts";
import { limitsOf } from "../src/limits.ts";
import { Rewriter, type Request } from "../src/rewriter.ts";

const scope = {
  profileId: "profile",
  sessionId: "session",
  runtimeId: "runtime",
  historyId: "history",
  operationId: "operation",
  runId: "run",
  generation: "generation",
  configRevision: "config",
} as unknown as PluginHostScope;
const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "generation",
  package: { id: "code-intelligence" },
} as unknown as PluginHostInstance;
const rename = { pattern: "oldApi($A)", replacement: "newApi($A)" };

let root = "";
let settings: Record<string, unknown> = {};
let views: { root: Node; interactions: string[] }[] = [];
let asked: string[] = [];
let denied = new Set<string>();
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-rewriter-")));
  mkdirSync(join(root, "src"));
  for (const name of ["a", "b", "c"])
    writeFileSync(join(root, `src/${name}.ts`), `export const ${name} = oldApi(${name});\n`);
  settings = {};
  views = [];
  asked = [];
  denied = new Set();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Stands in for the host: records the panel trees, approves or refuses each write like the person would. */
function rewriter(): Rewriter {
  let admitted: { kind: string; [key: string]: unknown } = { kind: "" };
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: "config", configuration: settings };
    if (method === "host.effect.admit") {
      admitted = params["effect"] as typeof admitted;
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (admitted.kind === "presentation.publish") {
      const view = (
        admitted as never as { delivery: { view: { root: Node; requiredInteractions: string[] } } }
      ).delivery.view;
      views.push({ root: view.root, interactions: view.requiredInteractions });
      return { status: "completed", value: { revision: `rev-${++revision}` } };
    }
    const write = admitted as unknown as { path: string; expectedDigest: string; newText: string };
    asked.push(write.path);
    if (denied.has(write.path)) return { status: "denied", reason: "the user said no" };
    const text = readFileSync(join(root, write.path), "utf8");
    expect(digest(text)).toBe(write.expectedDigest);
    writeFileSync(join(root, write.path), write.newText);
    return { status: "completed", value: null };
  }) as unknown as Request;
  return new Rewriter(instance, request, { registrationId: "view", revision: "rev-0" }, root);
}
const propose = (who: Rewriter, input: object = rename) =>
  who.invoke("o", scope, "code.ast-rewrite", input as never, 1000) as Promise<{
    proposalId: string;
    count: number;
    files: { path: string; matches: number }[];
    diff: string;
  }>;
const press = (who: Rewriter, nodeId: string) =>
  who.action({
    occurrenceId: "o",
    scope,
    nodeId,
    value: { kind: "press" },
    remainingMs: 1000,
  } as never);
const walk = (node: Node): Node[] => [
  node,
  ...(node.kind === "group" ? node.children.flatMap(walk) : []),
];
const last = () => walk(views.at(-1)?.root as Node);
const textOf = (id: string) =>
  (last().find((n) => n.nodeId === id) as { text: string } | undefined)?.text;
const labels = () =>
  last()
    .filter((n) => n.kind === "button")
    .map((n) => (n as { label: string }).label);
const read = (name: string) => readFileSync(join(root, name), "utf8");

describe("the rewrite panel", () => {
  it("ops propose several rewrites as one proposal, and refuse ops mixed with a pattern", async () => {
    writeFileSync(join(root, "src/a.ts"), "export const a = oldApi(a) + legacy(1);\n");
    const who = rewriter();
    const out = await propose(who, {
      ops: [rename, { pattern: "legacy($A)", replacement: "modern($A)" }],
    });
    expect(out.files.find((f) => f.path === "src/a.ts")).toMatchObject({ matches: 2 });
    expect(out.diff).toContain("newApi(a) + modern(1)");
    expect(asked).toEqual([]);
    await press(who, "apply");
    expect(read("src/a.ts")).toBe("export const a = newApi(a) + modern(1);\n");
    await expect(propose(who, { ...rename, ops: [rename] })).rejects.toThrow("not both");
  });

  it("proposes without writing, publishes a tree the host accepts, and applies the selected files", async () => {
    const who = rewriter();
    const out = await propose(who);
    expect(out).toMatchObject({
      count: 3,
      files: [{ path: "src/a.ts", matches: 1 }, { path: "src/b.ts" }, { path: "src/c.ts" }],
    });
    expect(out.diff).toContain("+export const a = newApi(a);");
    expect(asked).toEqual([]);
    expect(textOf("status")).toBe("3 matches in 3 files: `oldApi($A)` → `newApi($A)`");
    expect(labels()).toEqual([
      "Apply (3)",
      "Discard",
      "[x] src/a.ts · 1",
      "[x] src/b.ts · 1",
      "[x] src/c.ts · 1",
    ]);
    const view = views.at(-1);
    expect(getPublicClientNodeInteractions(view?.root)).not.toBeNull();
    expect((view?.interactions ?? []).toSorted()).toEqual(["button", "diff", "group", "text"]);

    await press(who, "toggle:1");
    expect(labels()).toContain("[ ] src/b.ts · 1");
    expect(labels()[0]).toBe("Apply (2)");
    await press(who, "apply");
    expect(asked).toEqual(["src/a.ts", "src/c.ts"]);
    expect(read("src/a.ts")).toContain("newApi(a)");
    expect(read("src/b.ts")).toContain("oldApi(b)");
    expect(textOf("notice")).toBe("Wrote 2 files.");
    expect(labels()).toEqual(["Apply (0)", "Discard", "[ ] src/b.ts · 1"]);
    await press(who, "apply");
    expect(textOf("notice")).toBe("Select at least one file.");
  });

  it("reports a refused file and keeps it listed", async () => {
    const who = rewriter();
    await propose(who);
    writeFileSync(join(root, "src/b.ts"), "export const b = oldApi(0); // moved\n");
    denied.add("src/c.ts");
    await press(who, "apply");
    expect(textOf("notice")).toBe(
      "Wrote 1 file. src/b.ts: changed since the proposal; propose again. src/c.ts: not written (denied: the user said no).",
    );
    expect(labels()).toEqual(["Apply (2)", "Discard", "[x] src/b.ts · 1", "[x] src/c.ts · 1"]);
  });

  it("discards the proposal", async () => {
    const who = rewriter();
    const { proposalId } = await propose(who);
    await press(who, "discard");
    expect(textOf("status")).toMatch(/^No rewrite proposed/u);
    await expect(
      who.invoke("o", scope, "code.ast-rewrite-apply", { proposalId }, 1000),
    ).rejects.toThrow(/Unknown proposal/u);
    expect(asked).toEqual([]);
  });

  it("lets the model apply a proposal, or some of its files, through the same approvals", async () => {
    const who = rewriter();
    const { proposalId } = await propose(who);
    const done = await who.invoke(
      "o",
      scope,
      "code.ast-rewrite-apply",
      { proposalId, paths: ["src/c.ts"] },
      1000,
    );
    expect(done).toEqual({ summary: "Wrote 1 file.", applied: ["src/c.ts"], refused: [] });
    expect(read("src/a.ts")).toContain("oldApi");
    expect(labels()).toEqual(["Apply (2)", "Discard", "[x] src/a.ts · 1", "[x] src/b.ts · 1"]);
  });

  it("pages through files and says when nothing matched", async () => {
    for (let i = 0; i < 6; i++) writeFileSync(join(root, `src/p${i}.ts`), `oldApi(${i});\n`);
    const who = rewriter();
    await propose(who);
    expect(walk(views.at(-1)?.root as Node).filter((n) => n.kind === "diff")).toHaveLength(5);
    await press(who, "next");
    expect(last().find((n) => n.nodeId === "pager")).toMatchObject({ label: "Page 2 of 2" });
    expect(last().filter((n) => n.kind === "diff")).toHaveLength(4);
    await propose(who, { pattern: "missing($A)", replacement: "x($A)" });
    expect(textOf("status")).toBe("Nothing matches `missing($A)`.");
  });

  it("takes its limits from the settings on every proposal", async () => {
    const who = rewriter();
    settings = { maxFiles: 2 };
    await expect(propose(who)).rejects.toThrow(/More than 2 files/u);
    settings = { maxFiles: 3, maxMatches: 2 };
    await expect(propose(who)).rejects.toThrow(/More than 2 matches/u);
    settings = { maxFiles: 3, maxMatches: 3 };
    expect(await propose(who)).toMatchObject({ count: 3 });
  });
});

it("reads limits with defaults and refuses values outside the manifest's range", () => {
  expect(limitsOf(null)).toMatchObject({ maxFiles: 50, maxMatches: 500, snippetLines: 10 });
  expect(limitsOf({ maxFiles: 7 })).toMatchObject({ maxFiles: 7, maxMatches: 500 });
  expect(() => limitsOf({ requestTimeoutSeconds: 121 })).toThrow(/requestTimeoutSeconds/u);
  expect(() => limitsOf({ maxFileBytes: 100 })).toThrow(/maxFileBytes/u);
  expect(() => limitsOf({ snippetLines: 51 })).toThrow(/snippetLines/u);
  expect(() => limitsOf({ maxFiles: 0 })).toThrow(/maxFiles/u);
  expect(() => limitsOf({ maxMatches: 2001 })).toThrow(/maxMatches/u);
  expect(() => limitsOf({ maxMatches: 1.5 })).toThrow(/maxMatches/u);
});
