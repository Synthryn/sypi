import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { NotesConsumer, type Request } from "../src/consumer.ts";
import { history } from "./repo.ts";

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
  package: { id: "release-notes" },
} as unknown as PluginHostInstance;

type Node = { nodeId: string; kind: string; text?: string; label?: string; children?: Node[] };
type Effect = {
  kind: string;
  task?: string;
  roleId?: string;
  path?: string;
  oldText?: string;
  newText?: string;
  expectedDigest?: string | null;
  delivery?: { view: { root: { children: Node[] } } };
};

let repo = history();
let settings: unknown = null;
let reply: () => unknown = () => ({ text: "{}" });
let effects: Effect[] = [];
let consumer: NotesConsumer;
let refuse = false;

const POLISHED = (ids: string[]) => ({
  text: `Here you go: ${JSON.stringify({
    highlights: "Dark mode lands.",
    entries: ids.map((id) => ({ id, text: `Rewritten ${id}` })),
  })}`,
});

/** Stands in for the host: records the effect and, for a write, does what the host does once approved. */
const request = (async (method: string, params: Record<string, unknown>) => {
  if (method === "host.configuration.read")
    return { configRevision: "rev", configuration: settings };
  if (method === "host.effect.admit") {
    const effect = params["effect"] as Effect;
    effects.push(effect);
    return { actionId: effect.kind, actionRevision: "r", remainingMs: 1000 };
  }
  if (method === "host.effect.execute") {
    const effect = effects.at(-1) as Effect;
    if (effect.kind === "child.delegate") return { status: "completed", value: reply() };
    if (effect.kind === "workspace.write") {
      if (refuse) return { status: "denied", reason: "the person said no" };
      const { path = "", oldText, newText = "" } = effect;
      let current = "";
      try {
        current = readFileSync(path, "utf8");
      } catch {
        // a new file
      }
      writeFileSync(
        path,
        oldText === undefined ? newText : current.replace(oldText, () => newText),
      );
    }
    return { status: "completed", value: { revision: `v${effects.length}` } };
  }
  throw new Error(`Unexpected host call ${method}`);
}) as Request;

const make = () =>
  new NotesConsumer(
    instance,
    request,
    { registrationId: "r", revision: "v0" },
    repo.root,
    () => "2026-04-01",
  );

beforeEach(() => {
  repo = history();
  settings = { polish: false };
  reply = () => POLISHED(["e1", "e2"]);
  effects = [];
  refuse = false;
  consumer = make();
});
afterEach(() => repo.remove());

const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);
const nodes = () =>
  flat(
    effects.findLast((e) => e.kind === "presentation.publish")?.delivery?.view.root.children ?? [],
  );
const node = (id: string) => nodes().find((n) => n.nodeId === id);
const ids = () => nodes().map((n) => n.nodeId);
const notes = (argument = "") => consumer.command("occ", scope, argument, 100_000);
const press = (nodeId: string) =>
  consumer.action({ occurrenceId: "occ", nodeId, value: { kind: "press" }, scope } as never);
const typed = (nodeId: string, text: string) =>
  consumer.action({ occurrenceId: "occ", nodeId, value: { kind: "input", text }, scope } as never);
const file = (name: string) => readFileSync(join(repo.root, name), "utf8");
const writes = () => effects.filter((e) => e.kind === "workspace.write");
const delegations = () => effects.filter((e) => e.kind === "child.delegate");

describe("/release-notes offline", () => {
  it("groups the commits since the latest release without asking a model", async () => {
    await notes();
    expect(delegations()).toEqual([]);
    expect(node("draft:text")?.text).toBe(
      "## 0.3.0 - 2026-04-01\n\n### Features\n\n- **ui:** dark mode (#9)\n\n### Bug fixes\n\n- crash on start",
    );
    expect(node("fact:0")?.text).toBe("v0.2.0..HEAD: 3 commits (1 feat, 1 fix, 1 other)");
    expect(node("fact:1")?.text).toBe(
      "Version: minor bump suggested, for new features -> 0.3.0 (from 0.2.0)",
    );
    expect(node("draft")?.label).toBe("Release notes (offline draft)");
  });

  it("a range argument picks the history, and the range box does the same", async () => {
    await notes("v0.1.0..v0.2.0");
    expect(node("fact:1")?.text).toBe("Notes for the tagged release 0.2.0.");
    expect(node("draft:text")?.text).toContain("## 0.2.0 - 2026-03-02");
    expect(node("draft:text")?.text).toContain(
      "### Breaking changes\n\n- drop the old flag\n  - --old is gone, use --new",
    );
    expect(node("range")).toMatchObject({ kind: "input" });
    await typed("range", "v0.2.0");
    expect(node("draft:text")?.text).toContain("dark mode");
    expect(node("draft:text")?.text).not.toContain("drop the old flag");
  });

  it("a bad range or a folder that is not a repository is reported in the panel", async () => {
    await notes("nope");
    expect(node("status")?.text).toContain('"nope" is not a commit');
    expect(node("draft:text")?.text).toBe("");
    await expect(
      new NotesConsumer(
        instance,
        request,
        { registrationId: "r", revision: "v0" },
        "/private/tmp",
      ).command("occ", scope, "", 100_000),
    ).resolves.toMatchObject({ entries: 0 });
    expect(node("status")?.text).toMatch(/not inside a git repository/u);
  });

  it("settings change what is drafted", async () => {
    settings = { polish: false, include: ["fix"], heading: "unreleased", showHashes: true };
    await notes();
    const text = node("draft:text")?.text ?? "";
    expect(text.startsWith("## Unreleased\n")).toBe(true);
    expect(text).toMatch(/- crash on start \(`[0-9a-f]{7}`\)/u);
    expect(text).not.toContain("dark mode");
    settings = { polish: false, maxCommits: 1 };
    await notes();
    expect(node("fact:0")?.text).toContain("only the newest 1 were read");
    settings = { maxCommits: 0 };
    await expect(notes()).rejects.toThrow(/maxCommits/u);
  });
});

describe("polish", () => {
  beforeEach(() => {
    settings = null;
  });

  it("asks the writer role once and shows its wording, keeping scopes and references", async () => {
    await notes();
    expect(delegations()).toHaveLength(1);
    expect(delegations()[0]).toMatchObject({ roleId: "notes-writer" });
    expect(delegations()[0]?.task).toContain("e1 [Features] (ui) dark mode");
    const text = node("draft:text")?.text ?? "";
    expect(text).toContain("Dark mode lands.");
    expect(text).toContain("- **ui:** Rewritten e1 (#9)");
    expect(node("draft")?.label).toBe("Release notes (polished)");
    expect(node("status")?.text).toContain("Polished 2 of 2 entries.");
  });

  it("falls back to the offline draft when the answer is unusable, and Polish tries again", async () => {
    reply = () => ({ text: "Sorry, no." });
    await notes();
    expect(node("status")?.text).toContain("could not be used");
    expect(node("draft:text")?.text).toContain("- **ui:** dark mode (#9)");
    expect(ids()).toContain("polish");
    reply = () => POLISHED(["e1", "e2"]);
    await press("polish");
    expect(node("draft:text")?.text).toContain("Rewritten e2");
    expect(ids()).not.toContain("polish");
    expect(ids()).toContain("offline");
    await press("offline");
    expect(node("draft:text")?.text).not.toContain("Rewritten");
  });

  it("the polish setting and role setting decide whether and whom to ask", async () => {
    settings = { role: "other-writer", highlights: false };
    await notes();
    expect(delegations()[0]).toMatchObject({ roleId: "other-writer" });
    expect(delegations()[0]?.task).not.toContain('"highlights"');
    expect(node("draft:text")?.text).not.toContain("Dark mode lands.");
  });

  it("no time left skips the model and says so", async () => {
    await consumer.command("occ", scope, "", 1000);
    expect(delegations()).toEqual([]);
    expect(node("status")?.text).toContain("No time was left");
  });
});

describe("Write", () => {
  it("previews the change as a diff, writes only on Write, and the next preview says it is there", async () => {
    repo.put("CHANGELOG.md", "# Changelog\n\n## 0.2.0 - 2026-03-02\n\n- old\n");
    await notes();
    expect(node("changelog:diff")?.text).toContain("+## 0.3.0 - 2026-04-01");
    expect(file("CHANGELOG.md")).not.toContain("0.3.0");
    expect(writes()).toEqual([]);
    await press("write");
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({
      path: join(repo.root, "CHANGELOG.md"),
      oldText: "## 0.2.0 - 2026-03-02",
    });
    expect(writes()[0]?.expectedDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(file("CHANGELOG.md")).toBe(
      "# Changelog\n\n## 0.3.0 - 2026-04-01\n\n### Features\n\n- **ui:** dark mode (#9)\n\n### Bug fixes\n\n- crash on start\n\n## 0.2.0 - 2026-03-02\n\n- old\n",
    );
    expect(node("status")?.text).toBe("Wrote the notes to CHANGELOG.md.");
    expect(node("changelog:diff")?.text).toBe("CHANGELOG.md already holds these notes.");
    expect(ids()).not.toContain("write");
  });

  it("creates the changelog when there is none (the host is told it must not exist)", async () => {
    await notes();
    await press("write");
    expect(writes()[0]).toMatchObject({ expectedDigest: null });
    expect(writes()[0]?.oldText).toBeUndefined();
    expect(file("CHANGELOG.md").startsWith("# Changelog\n\n## 0.3.0")).toBe(true);
  });

  it("writes the polished wording when that is what is shown", async () => {
    settings = null;
    await notes();
    await press("write");
    expect(file("CHANGELOG.md")).toContain("Rewritten e1");
  });

  it("is refused, writing nothing, when the changelog changed after the preview", async () => {
    repo.put("CHANGELOG.md", "# Changelog\n\n## 0.2.0 - 2026-03-02\n\n- old\n");
    await notes();
    repo.put("CHANGELOG.md", "# Changelog\n\n## 0.2.0 - 2026-03-02\n\n- old\n- added meanwhile\n");
    await press("write");
    expect(node("status")?.text).toMatch(/changed after the preview/u);
    expect(writes()).toEqual([]);
    await press("write");
    expect(writes()).toHaveLength(1);
    expect(file("CHANGELOG.md")).toContain("- added meanwhile");
    expect(file("CHANGELOG.md")).toContain("## 0.3.0");
  });

  it("a refusal by the person leaves the file alone and is reported", async () => {
    await notes();
    refuse = true;
    await press("write");
    expect(node("status")?.text).toMatch(/denied/u);
    expect(() => file("CHANGELOG.md")).toThrow(/ENOENT/u);
  });

  it("changelogPath moves the file and the diff header", async () => {
    settings = { polish: false, changelogPath: "docs/NEWS.md", contextLines: 0 };
    repo.put("docs/NEWS.md", "# News\n\n## 0.2.0\n\n- old\n");
    await notes();
    expect(node("changelog:diff")?.text).toContain("--- a/docs/NEWS.md");
    await press("write");
    expect(file("docs/NEWS.md")).toContain("## 0.3.0 - 2026-04-01");
  });

  it("a changelog outside the workspace is refused in the preview", async () => {
    settings = { polish: false, changelogPath: "../x.md" };
    await expect(notes()).rejects.toThrow(/changelogPath/u);
  });

  it("only the panel's own buttons are actions", async () => {
    await notes();
    await press("bogus");
    expect(node("status")?.text).toBe("Unsupported release-notes action");
    await expect(
      make().action({
        occurrenceId: "occ",
        nodeId: "write",
        value: { kind: "press" },
        scope,
      } as never),
    ).rejects.toThrow(/Run \/release-notes first/u);
  });
});
