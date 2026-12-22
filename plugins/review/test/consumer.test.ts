import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { ReviewConsumer, type Request } from "../src/consumer.ts";
import { BASE, makeRepo } from "./repo.ts";

const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "op",
  generation: "generation",
  configRevision: "rev",
} as PluginHostScope;
const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "review" },
} as unknown as PluginHostInstance;

type Node = { nodeId: string; kind: string; text?: string; label?: string; children?: Node[] };
const FINDINGS = [
  {
    severity: "high",
    category: "bugs",
    file: "src/a.ts",
    line: 3,
    title: "Division by zero",
    explanation: "x / 0 is always Infinity.",
    old: "x / 0",
    new: "x",
  },
  {
    severity: "low",
    category: "tests",
    file: "src/b.ts",
    line: 1,
    title: "No test",
    explanation: "b has no test.",
  },
];

let repo: ReturnType<typeof makeRepo>;
let settings: unknown = null;
let reply: () => unknown = () => ({ text: JSON.stringify(FINDINGS) });
let tasks: string[] = [];
let roles: string[] = [];
let published: { view: { root: { children: Node[] } } }[] = [];
let consumer: ReviewConsumer;
let effects: { kind: string; path?: string; line?: number }[] = [];

/** Stands in for the host: records the effect and, for a write, does what the host does once approved. */
function hostWrite(effect: { path?: string; oldText?: string; newText?: string }) {
  const { path = "", oldText, newText = "" } = effect;
  const text =
    oldText === undefined ? newText : readFileSync(path, "utf8").replace(oldText, newText);
  writeFileSync(path, text);
}

const request = (async (method: string, params: Record<string, unknown>) => {
  if (method === "host.configuration.read")
    return { configRevision: "rev", configuration: settings };
  if (method === "host.effect.admit") {
    const effect = params["effect"] as {
      kind: string;
      delivery: (typeof published)[number];
      task?: string;
      roleId?: string;
      path?: string;
      oldText?: string;
      newText?: string;
    };
    effects.push(effect);
    if (effect.kind === "workspace.write") hostWrite(effect);
    if (effect.kind === "presentation.publish") published.push(effect.delivery);
    if (effect.kind === "child.delegate") {
      tasks.push(effect.task ?? "");
      roles.push(effect.roleId ?? "");
    }
    return { actionId: effect.kind, actionRevision: "r", remainingMs: 1000 };
  }
  if (method === "host.effect.execute") {
    if (params["actionId"] === "child.delegate") return { status: "completed", value: reply() };
    return { status: "completed", value: { revision: `v${published.length}` } };
  }
  throw new Error(`Unexpected host call ${method}`);
}) as Request;

beforeEach(() => {
  repo = makeRepo(BASE);
  repo.put("src/a.ts", BASE["src/a.ts"].replace("a = 1", "a = 2"));
  repo.put("src/b.ts", "export const b = 3;\n");
  settings = null;
  reply = () => ({ text: JSON.stringify(FINDINGS) });
  tasks = [];
  roles = [];
  published = [];
  effects = [];
  consumer = new ReviewConsumer(
    instance,
    request,
    { registrationId: "r", revision: "v0" },
    repo.root,
  );
});
afterEach(() => repo.remove());

const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);
const nodes = () => flat(published.at(-1)?.view.root.children ?? []);
const node = (id: string) => nodes().find((n) => n.nodeId === id);
const ids = () => nodes().map((n) => n.nodeId);
const review = (argument = "") => consumer.command("occ", scope, argument, 100_000);
const press = (nodeId: string) =>
  consumer.action({ occurrenceId: "occ", nodeId, value: { kind: "press" }, scope } as never);
const file = (name: string) => readFileSync(join(repo.root, name), "utf8");

describe("/review --ci", () => {
  it("publishes no panel, asks nothing, and returns the findings with a failing verdict", async () => {
    const out = (await review("--ci")) as { verdict: string; findings: { id: string }[] };
    expect(published).toHaveLength(0);
    expect(tasks[0]).toContain("never ask");
    expect(out.verdict).toBe("fail");
    expect(out.findings.map((f) => f.id)).toEqual(["f1", "f2"]);
  });

  it("passes when nothing at high or above is found, and an interactive run is not headless", async () => {
    reply = () => ({ text: JSON.stringify(FINDINGS.slice(1)) });
    expect(((await review("--ci")) as { verdict: string }).verdict).toBe("pass");
    await review();
    expect(tasks.at(-1)).not.toContain("never ask");
    expect(published.length).toBeGreaterThan(0);
  });

  it("a review that could not run is not a pass", async () => {
    reply = () => ({ text: "not json" });
    expect(((await review("--ci")) as { verdict: string }).verdict).toBe("fail");
  });
});

describe("/review", () => {
  it("groups findings by severity with the patch as a diff and the three actions", async () => {
    await review();
    expect(tasks[0]).toContain("+export const b = 3;");
    expect(node("summary")?.text).toContain("2 findings: 1 high, 1 low");
    expect(ids().filter((id) => id.startsWith("severity:"))).toEqual([
      "severity:high",
      "severity:low",
    ]);
    expect(node("finding:f1")?.label).toBe("src/a.ts:3  Division by zero");
    expect(node("patch:f1")?.text).toBe("- x / 0\n+ x");
    expect(ids()).toEqual(
      expect.arrayContaining(["open:f1", "apply:f1", "dismiss:f1", "dismiss:f2"]),
    );
    expect(ids()).not.toContain("apply:f2");
  });

  it("changes nothing on disk until Apply", async () => {
    await review();
    expect(file("src/a.ts")).toContain("x / 0");
  });

  it("Apply writes the suggestion once and marks the finding", async () => {
    await review();
    await press("apply:f1");
    expect(file("src/a.ts")).toContain("return x;");
    expect(node("finding:f1")?.label).toContain("(applied)");
    expect(ids()).not.toContain("apply:f1");
    expect(node("summary")?.text).toContain("(1 applied)");
  });

  it("Apply is refused when the file changed after the review", async () => {
    await review();
    repo.put("src/a.ts", `${file("src/a.ts")}// edited meanwhile\n`);
    await press("apply:f1");
    expect(node("status")?.text).toMatch(/changed after the review/u);
    expect(file("src/a.ts")).toContain("x / 0");
  });

  it("two suggestions in one file both apply, each checked against the file as it then is", async () => {
    repo.put("src/a.ts", "const one = 1;\nconst two = 2;\n");
    reply = () => ({
      text: JSON.stringify(
        [1, 2].map((n) => ({
          ...FINDINGS[0],
          line: n,
          title: `t${n}`,
          old: n === 1 ? "one = 1" : "two = 2",
          new: n === 1 ? "one = 10" : "two = 20",
        })),
      ),
    });
    await review();
    await press("apply:f1");
    await press("apply:f2");
    expect(file("src/a.ts")).toBe("const one = 10;\nconst two = 20;\n");
  });

  it("drops a suggestion whose old text is not in the file", async () => {
    reply = () => ({ text: JSON.stringify([{ ...FINDINGS[0], old: "not there" }]) });
    await review();
    expect(ids()).toContain("finding:f1");
    expect(ids()).not.toContain("patch:f1");
    expect(ids()).not.toContain("apply:f1");
  });

  it("Open shows the code around the line and Hide removes it; Dismiss removes the finding", async () => {
    await review();
    await press("open:f1");
    expect(node("code:f1")?.text).toContain("> 3 |   return x / 0;");
    await press("open:f1");
    expect(ids()).not.toContain("code:f1");
    await press("dismiss:f2");
    expect(ids()).not.toContain("finding:f2");
    expect(node("summary")?.text).toContain("1 finding: 1 high");
  });

  it("a finding for a file outside the diff never reaches the panel", async () => {
    reply = () => ({ text: JSON.stringify([{ ...FINDINGS[0], file: "../secret" }]) });
    await review();
    expect(ids()).not.toContain("finding:f1");
    expect(node("status")?.text).toContain("1 malformed finding was discarded");
  });

  it("reports an unusable reply and nothing to review", async () => {
    reply = () => ({ text: "I cannot do that." });
    await review();
    expect(node("status")?.text).toContain("could not be used");
    expect(node("unreviewed")?.text).toContain("src/a.ts");
    repo.git("add", "-A");
    repo.git("commit", "-qm", "all");
    await review();
    expect(node("status")?.text).toBe("Nothing to review in uncommitted changes.");
  });

  it("outside a repository says so", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-review-")));
    try {
      const lone = new ReviewConsumer(
        instance,
        request,
        { registrationId: "r", revision: "v0" },
        outside,
      );
      await lone.command("occ", scope, "", 100_000);
      expect(node("status")?.text).toMatch(/not inside a git repository/u);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("settings", () => {
  it("maxFindings, focus and role change what is asked and shown", async () => {
    settings = { maxFindings: 1 };
    await review();
    expect(ids().filter((id) => id.startsWith("finding:"))).toEqual(["finding:f1"]);
    settings = { focus: ["bugs", "tests"], role: "other" };
    await review();
    expect(tasks.at(-1)).toContain('"category": "bugs" | "tests"');
    expect(roles).toEqual(["reviewer", "other"]);
    expect(ids().filter((id) => id.startsWith("finding:"))).toHaveLength(2);
  });

  it("rejects values outside the ranges", async () => {
    settings = { maxFindings: 500 };
    await expect(review()).rejects.toThrow(/maxFindings/u);
    settings = { focus: ["nonsense"] };
    await expect(review()).rejects.toThrow(/focus/u);
    settings = { colour: "red" };
    await expect(review()).rejects.toThrow(/unknown colour/u);
  });

  it("contextLines changes how much code Open shows", async () => {
    settings = { contextLines: 1 };
    await review();
    await press("open:f1");
    expect(node("code:f1")?.text?.split("\n")).toHaveLength(3);
  });
});

describe("host effects", () => {
  it("Open also asks the host to show the file at the finding's line, unless openInEditor is off", async () => {
    await review();
    await press("open:f1");
    expect(effects.filter((e) => e.kind === "workspace.open")).toEqual([
      { kind: "workspace.open", path: "src/a.ts", line: 3 },
    ]);
    settings = { openInEditor: false };
    consumer = new ReviewConsumer(
      instance,
      request,
      { registrationId: "r", revision: "v0" },
      repo.root,
    );
    effects = [];
    await review();
    await press("open:f1");
    expect(effects.filter((e) => e.kind === "workspace.open")).toEqual([]);
  });

  it("Apply asks the host to write the change, as the old and new text with the file's digest", async () => {
    await review();
    await press("apply:f1");
    const write = effects.find((e) => e.kind === "workspace.write") as Record<string, unknown>;
    expect(write).toMatchObject({ oldText: "x / 0", newText: "x" });
    expect(write["expectedDigest"]).toMatch(/^[0-9a-f]{64}$/u);
    expect(String(write["path"])).toBe(join(repo.root, "src/a.ts"));
  });
});
