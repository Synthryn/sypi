import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { InitConsumer, type Request } from "../src/consumer.ts";
import { makeWorkspace } from "./fixture.ts";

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
  package: { id: "init" },
} as unknown as PluginHostInstance;

const MODEL_FILE =
  "# demo-app\n\n## Commands\n\n- build: `pnpm run build`\n\n## Notes\n\nFrom the model.\n";
type Node = { nodeId: string; text?: string; value?: string; kind: string };

let workspace = makeWorkspace();
let settings: unknown = null;
let reply: () => unknown = () => ({ text: MODEL_FILE });
let tasks: string[] = [];
let published: { view: { root: { children: Node[] }; requiredInteractions: string[] } }[] = [];
let consumer: InitConsumer;
let writes: { kind: string; path?: string; expectedDigest?: string | null }[] = [];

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
      path?: string;
      newText?: string;
    };
    if (effect.kind === "workspace.write") {
      writes.push(effect);
      hostWrite(effect);
    }
    if (effect.kind === "presentation.publish") published.push(effect.delivery);
    if (effect.kind === "child.delegate") tasks.push(effect.task ?? "");
    return { actionId: effect.kind, actionRevision: "r", remainingMs: 1000 };
  }
  if (method === "host.effect.execute") {
    if (params["actionId"] === "child.delegate") return { status: "completed", value: reply() };
    return { status: "completed", value: { revision: `v${published.length}` } };
  }
  throw new Error(`Unexpected host call ${method}`);
}) as Request;

beforeEach(() => {
  workspace = makeWorkspace();
  settings = null;
  reply = () => ({ text: MODEL_FILE });
  tasks = [];
  published = [];
  writes = [];
  consumer = new InitConsumer(
    instance,
    request,
    { registrationId: "r", revision: "v0" },
    workspace.root,
  );
});
afterEach(() => workspace.remove());

const last = () => published.at(-1)?.view.root.children ?? [];
const node = (id: string) => last().find((n) => n.nodeId === id);
const buttons = () =>
  last()
    .filter((n) => n.kind === "button")
    .map((n) => n.nodeId);
const press = (nodeId: string) =>
  consumer.action({ occurrenceId: "occ", nodeId, value: { kind: "press" }, scope } as never);
const type = (text: string) =>
  consumer.action({
    occurrenceId: "occ",
    nodeId: "draft",
    value: { kind: "input", text },
    scope,
  } as never);
const init = () => consumer.command("occ", scope, 100_000);
const target = (name = "AGENTS.md") => join(workspace.root, name);

describe("/init", () => {
  it("previews the model's file as a diff with Save, Edit and Cancel, and writes nothing", async () => {
    await init();
    expect(node("summary")?.text).toMatch(/^New file AGENTS\.md: \d+ lines$/u);
    expect(node("diff")?.text).toContain("+- build: `pnpm run build`");
    expect(buttons()).toEqual(["save", "edit", "cancel"]);
    expect(existsSync(target())).toBe(false);
    expect(tasks[0]).toContain("pnpm run build");
  });

  it("saves only when approved", async () => {
    await init();
    await press("save");
    expect(readFileSync(target(), "utf8")).toBe(MODEL_FILE);
    expect(node("status")?.text).toMatch(/^Saved AGENTS\.md/u);
    expect(buttons()).toEqual([]);
    // The write goes through the host: a new file is a write that expects no file.
    expect(writes).toEqual([
      { kind: "workspace.write", path: target(), expectedDigest: null, newText: MODEL_FILE },
    ]);
  });

  it("cancel writes nothing", async () => {
    await init();
    await press("cancel");
    expect(existsSync(target())).toBe(false);
    expect(node("status")?.text).toContain("nothing was written");
  });

  it("shows a diff against the existing file and sends it to the model", async () => {
    writeFileSync(target(), "# Old\n\n## Commands\n\n- build: `make old`\n\n## Rules\n\nKeep X.\n");
    await init();
    expect(node("summary")?.text).toMatch(/^Changes to AGENTS\.md: \+\d+ −\d+$/u);
    expect(node("diff")?.text).toContain("-- build: `make old`");
    expect(tasks[0]).toContain("Keep X.");
  });

  it("edit shows an input with the draft and review applies the edit to the diff and the file", async () => {
    await init();
    await press("edit");
    expect(node("draft")?.value).toBe(MODEL_FILE);
    expect(buttons()).toEqual(["review", "cancel"]);
    expect(published.at(-1)?.view.requiredInteractions).toContain("input");
    await type(`${MODEL_FILE}\n## Mine\n\nHand written.`);
    await press("review");
    expect(node("diff")?.text).toContain("+Hand written.");
    await press("save");
    expect(readFileSync(target(), "utf8")).toContain("Hand written.");
  });

  it("refuses to save over a file that changed after the preview", async () => {
    await init();
    writeFileSync(target(), "someone else\n");
    await press("save");
    expect(readFileSync(target(), "utf8")).toBe("someone else\n");
    expect(node("status")?.text).toContain("changed after the preview");
  });

  it("falls back to the scan draft and says why when the model fails", async () => {
    reply = () => ({ text: "Sure, here is a file" });
    await init();
    expect(node("status")?.text).toContain("could not refine the draft");
    expect(node("diff")?.text).toContain("+- build: `pnpm run build`");
    expect(buttons()).toContain("save");
  });

  it("refuses a symlinked target and a workspace with nothing to draft from", async () => {
    symlinkSync("/etc/hosts", target());
    await init();
    expect(node("status")?.text).toContain("not a regular file");
    expect(buttons()).toEqual([]);
    settings = { useModel: false };
    const empty = makeWorkspace({ "x.txt": "x" });
    const other = new InitConsumer(
      instance,
      request,
      { registrationId: "r", revision: "v0" },
      empty.root,
    );
    await other.command("occ", scope, 1000);
    expect(node("status")?.text).toContain("Nothing to draft from");
    empty.remove();
  });
});

describe("settings", () => {
  it("fileName chooses the target", async () => {
    settings = { fileName: "GUIDE.md" };
    await init();
    await press("save");
    expect(existsSync(target("GUIDE.md"))).toBe(true);
    expect(existsSync(target())).toBe(false);
  });

  it("useModel false drafts from the scan without a child call", async () => {
    settings = { useModel: false };
    await init();
    expect(tasks).toEqual([]);
    expect(node("diff")?.text).toContain("## Commands");
    expect(node("status")?.text).toContain("model is off");
  });

  it("sections limits the draft", async () => {
    settings = { useModel: false, sections: ["commands"] };
    await init();
    const diff = node("diff")?.text ?? "";
    expect(diff).toContain("## Commands");
    expect(diff).not.toContain("## Project layout");
  });

  it("role names the child role and maxBytes bounds the draft", async () => {
    settings = { role: "reviewer", maxBytes: 2000 };
    reply = () => ({ text: `# T\n\n## A\n\n${"x".repeat(2500)}` });
    await init();
    expect(node("status")?.text).toContain("2000-byte limit");
  });
});
