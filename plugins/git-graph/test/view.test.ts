import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { ACTION } from "../src/declarations.ts";
import {
  app,
  cleanup,
  fixture,
  flat,
  git,
  scope,
  NO_DRAWN,
  ALL_DRAWN,
  type Node,
} from "./helpers.ts";
import { decode } from "./png.ts";

afterAll(cleanup);
type App = ReturnType<typeof app>;

const open = (a: App, text?: string) => a.view.command("occ", scope, text);
const act = (a: App, nodeId: string, value: unknown) =>
  a.view.action({
    occurrenceId: "occ",
    scope,
    nodeId,
    value,
    remainingMs: 10_000,
  } as never);
const nodes = (a: App) => flat(a.panel()?.root.children);
const node = (a: App, id: string) => nodes(a).find((entry) => entry.nodeId === id);
const options = (a: App, id: string) =>
  (node(a, id)?.["options"] as { id: string; label: string }[]) ?? [];
const buttons = (a: App) =>
  nodes(a)
    .filter((entry) => entry.kind === "button")
    .map((entry) => entry.nodeId);
const choose = (a: App, id: string, optionId: string) => act(a, id, { kind: "choice", optionId });
const type = (a: App, id: string, text: string) => act(a, id, { kind: "input", text });
const press = (a: App, id: string) => act(a, id, { kind: "press" });

it("shows the graph as a picture in the plugin's data folder with the commits to choose from", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  expect(await open(a)).toEqual({ status: "shown" });
  const image = node(a, "image") as Node;
  const path = image["path"] as string;
  expect(path.startsWith(join(data, "graph"))).toBe(true);
  expect(existsSync(path)).toBe(true);
  expect(decode(readFileSync(path)).width).toBe(960);
  expect(options(a, "commit")).toHaveLength(8);
  expect(
    options(a, "branch")
      .map((option) => option.label)
      .toSorted(),
  ).toEqual(["All branches", "clash", "feature", "main (current)"]);
  expect(a.panel()?.requiredInteractions).toEqual(
    expect.arrayContaining(["group", "image", "choice", "badges", "input", "button"]),
  );
  expect(a.panel()?.requiredInteractions).not.toContain("diff");
});

it("draws box-drawing text when pictures are off or the client cannot show them", async () => {
  const { workspace, data } = fixture();
  const off = app(workspace, data, { image: false });
  await open(off);
  expect(node(off, "image")).toBeUndefined();
  expect(node(off, "lines")).toMatchObject({ kind: "code" });
  expect(node(off, "lines")?.["text"]).toContain("Merge feature");
  const plain = app(workspace, data, null, NO_DRAWN);
  await open(plain);
  expect(node(plain, "lines")).toMatchObject({ kind: "text" });
  expect(node(plain, "summary")).toMatchObject({ kind: "text" });
  expect(plain.panel()?.requiredInteractions.toSorted()).toEqual(
    ["button", "choice", "group", "input", "text"].toSorted(),
  );
});

it("pages with the rows setting", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data, { rows: 3 });
  await open(a);
  const first = options(a, "commit").map((option) => option.id);
  expect(first).toHaveLength(3);
  expect(buttons(a)).toContain("next");
  expect(buttons(a)).not.toContain("prev");
  await press(a, "next");
  const second = options(a, "commit").map((option) => option.id);
  expect(second.some((id) => first.includes(id))).toBe(false);
  expect(buttons(a)).toContain("prev");
  await press(a, "prev");
  expect(options(a, "commit").map((option) => option.id)).toEqual(first);
});

it("filters by branch, author and path, and the filters show as chips", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  await open(a);
  await choose(a, "branch", "b:feature");
  expect(options(a, "commit")).toHaveLength(4);
  expect(node(a, "branch")?.["selectedId"]).toBe("b:feature");
  await choose(a, "branch", "all");
  await type(a, "author", "bob");
  expect(options(a, "commit")).toHaveLength(2);
  expect(JSON.stringify(node(a, "summary"))).toContain("author bob");
  await type(a, "author", "");
  await type(a, "path", "src/b.ts");
  expect(options(a, "commit")).toHaveLength(2);
  await type(a, "path", "");
  await type(a, "range", "main..clash");
  expect(options(a, "commit")).toHaveLength(1);
  expect(node(a, "range")?.["value"]).toBe("main..clash");
});

it("keeps the filters on screen when a range is wrong, so it can be fixed", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  await open(a);
  await type(a, "range", "no-such-branch");
  expect(node(a, "notice")?.["text"]).toContain("bad revision");
  expect(node(a, "range")).toBeDefined();
  await type(a, "range", "main");
  expect(node(a, "notice")).toBeUndefined();
  expect(options(a, "commit").length).toBeGreaterThan(0);
});

it("opens a commit's detail with its files and a diff of the chosen one", async () => {
  const { workspace, data, sha } = fixture();
  const a = app(workspace, data, null, ALL_DRAWN);
  await open(a);
  await choose(a, "commit", sha["B"] as string);
  const group = node(a, "detail") as Node;
  expect(group["label"]).toContain("Add b");
  expect(node(a, "body")?.["text"]).toBe("It explains the module.");
  expect(node(a, "stat")?.["text"]).toContain("2 files changed");
  const files = options(a, "file");
  expect(files.map((option) => option.label.split("  ")[1])).toEqual(["a.txt", "src/b.ts"]);
  expect(node(a, "diff")).toMatchObject({ kind: "diff", label: "a.txt" });
  expect(node(a, "diff")?.["text"]).toContain("+TWO");
  await choose(a, "file", "f1");
  expect(node(a, "diff")).toMatchObject({ label: "src/b.ts" });
  expect(node(a, "diff")?.["text"]).toContain("+export const b = 1;");
  expect(JSON.stringify(node(a, "refs"))).toContain("tag v1");
  await press(a, "close");
  expect(node(a, "detail")).toBeUndefined();
});

it("falls back to a code or text node for the diff", async () => {
  const { workspace, data, sha } = fixture();
  const code = app(workspace, data, null, { ...ALL_DRAWN, diff: false });
  await open(code);
  await choose(code, "commit", sha["B"] as string);
  expect(node(code, "diff")).toMatchObject({ kind: "code", language: "diff" });
  const text = app(workspace, data, null, NO_DRAWN);
  await open(text);
  await choose(text, "commit", sha["B"] as string);
  expect(node(text, "diff")).toMatchObject({ kind: "text" });
});

it("offers the commit's actions: copy, explain, checkout, cherry-pick, revert, new branch", async () => {
  const { workspace, data, sha } = fixture();
  const a = app(workspace, data);
  await open(a);
  await choose(a, "commit", sha["D"] as string);
  const ids = buttons(a);
  const short = (sha["D"] as string).slice(0, 12);
  expect(ids).toContain(`client:copy:${sha["D"]}`);
  expect(ids).toContain("client:insert:/graph checkout feature");
  expect(ids).toContain(`client:insert:/graph cherry-pick ${short}`);
  expect(ids).toContain(`client:insert:/graph revert ${short}`);
  expect(ids.find((id) => id.startsWith("client:insert:Explain commit"))).toContain("Grow f");
  expect(node(a, "newbranch")).toMatchObject({ kind: "input", label: "New branch here" });
  expect(Math.max(...ids.map((id) => Buffer.byteLength(id)))).toBeLessThanOrEqual(256);
});

it("takes the action labels and the explain prompt from the settings", async () => {
  const { workspace, data, sha } = fixture();
  const a = app(workspace, data, {
    explainPrompt: "Why {hash}? {subject}",
    explainLabel: "Ask why",
    pickLabel: "Pick",
    hashLength: 8,
  });
  await open(a);
  await choose(a, "commit", sha["B"] as string);
  const asked = nodes(a).find((entry) => entry.nodeId.startsWith("client:insert:Why"));
  expect(asked).toMatchObject({
    nodeId: `client:insert:Why ${(sha["B"] as string).slice(0, 8)}? Add b`,
    label: "Ask why",
  });
  expect(nodes(a).some((entry) => entry["label"] === "Pick")).toBe(true);
});

it("creates a branch at the open commit without moving HEAD, and says when it cannot", async () => {
  const { workspace, data, sha } = fixture();
  const a = app(workspace, data);
  await open(a);
  await choose(a, "commit", sha["B"] as string);
  await type(a, "newbranch", "from-b");
  expect(git(workspace, ["rev-parse", "from-b"])).toBe(sha["B"]);
  expect(git(workspace, ["branch", "--show-current"])).toBe("main");
  expect(node(a, "notice")?.["text"]).toContain("Created branch from-b");
  expect(options(a, "branch").some((option) => option.id === "b:from-b")).toBe(true);
  await type(a, "newbranch", "from-b");
  expect(node(a, "notice")?.["text"]).toContain("already exists");
});

it("hands a checkout, cherry-pick or revert to the approved tool", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  expect(await open(a, "revert abc123")).toEqual({ status: "started" });
  expect(a.effects.find((effect) => effect.kind === "child.delegate")).toEqual({
    kind: "child.delegate",
    parentRunId: "run",
    tool: "git.graph.apply",
    input: { action: "revert", commit: "abc123" },
  });
  expect(node(a, "notice")?.["text"]).toContain("approve it when asked");
  await expect(open(a, "checkout")).rejects.toThrow("Use /graph");
  expect(git(workspace, ["branch", "--show-current"])).toBe("main");
});

it("opens a commit's detail from the command line, and says when there is no such commit", async () => {
  const { workspace, data, sha } = fixture();
  const a = app(workspace, data);
  await open(a, `show ${(sha["B"] as string).slice(0, 9)}`);
  expect(node(a, "detail")?.["label"]).toContain("Add b");
  expect(options(a, "file")).toHaveLength(2);
  await open(a, "show nothing-here");
  expect(node(a, "notice")?.["text"]).toContain("No commit nothing-here");
  await expect(open(a, "show")).rejects.toThrow("Use /graph");
});

it("sets the filters from the command line", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  await open(a, "feature author:bob path:f.txt");
  expect(options(a, "commit")).toHaveLength(2);
  expect(node(a, "author")?.["value"]).toBe("bob");
  expect(node(a, "path")?.["value"]).toBe("f.txt");
  await expect(open(a, "one two")).rejects.toThrow("Use /graph");
});

it("refuses to run when turned off", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data, { enabled: false });
  await open(a);
  expect(node(a, "notice")?.["text"]).toContain("turned off");
  expect(options(a, "commit")).toEqual([]);
  await choose(a, "branch", "all");
  expect(a.effects.some((effect) => effect.kind === "child.delegate")).toBe(false);
});

it("keeps a huge diff inside one host frame", async () => {
  const { workspace, data } = fixture();
  const lines = Array.from({ length: 6000 }, (_, i) => `line ${i} of a very long generated file`);
  writeFileSync(join(workspace, "big.txt"), `${lines.join("\n")}\n`);
  git(workspace, ["add", "-A"]);
  git(workspace, ["commit", "-q", "-m", "Add big"]);
  const head = git(workspace, ["rev-parse", "HEAD"]);
  const a = app(workspace, data, { diffBytes: 24000 });
  await open(a);
  await choose(a, "commit", head);
  expect(String(node(a, "diff")?.["text"]).length).toBeGreaterThan(1000);
  expect(Buffer.byteLength(JSON.stringify(a.panel()))).toBeLessThan(60_000);
});

it("refreshes an open panel after a tool changed the repository, and only then", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  await a.view.refresh("occ", scope);
  expect(a.effects.some((effect) => effect.kind === "presentation.publish")).toBe(false);
  await open(a);
  const published = a.effects.filter((effect) => effect.kind === "presentation.publish").length;
  await a.view.refresh("occ", scope);
  expect(a.effects.filter((effect) => effect.kind === "presentation.publish")).toHaveLength(
    published + 1,
  );
});

it("prunes old pictures to the keepImages setting", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data, { keepImages: 2 });
  await open(a);
  await press(a, "refresh");
  await press(a, "refresh");
  await press(a, "refresh");
  expect(readdirSync(join(data, "graph"))).toHaveLength(2);
  expect(ACTION.id).toBe("graph-action");
});
