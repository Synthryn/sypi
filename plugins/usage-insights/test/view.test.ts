import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { interactionsOf, type Node } from "../src/panel.ts";
import { panelOf, rig, scopeOf, textOf } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const make = (...args: Parameters<typeof rig>) => {
  const box = rig(...args);
  boxes.push(box);
  return box;
};
const find = (nodes: readonly Node[], id: string): Node | undefined => {
  for (const node of nodes) {
    if (node.nodeId === id) return node;
    if (node.kind === "group") {
      const inner = find(node.children, id);
      if (inner) return inner;
    }
  }
  return undefined;
};
const act = (box: ReturnType<typeof rig>, nodeId: string, value: object) =>
  box.view.action({ occurrenceId: "occ", scope: scopeOf(), nodeId, value } as never);

/** A small session: two models, tools, an approval, a failed call. */
function session(box: ReturnType<typeof rig>) {
  box.event("run.started", { outcome: "pending" });
  box.event("model.requested", { relatedId: "r1", outcome: "pending" });
  box.advance(2000);
  box.usage({ id: "r1", model: "big", input: 5000, output: 800, cached: 2000, costUsd: 0.12 });
  box.usage({ model: "small", input: 300, output: 50, costUsd: 0.01 });
  box.event("tool.finished", {
    tool: { name: "edit", outcome: "completed", durationMs: 30, files: 1, lines: 9 },
  });
  box.event("tool.finished", {
    tool: { name: "command", outcome: "failed", durationMs: 1200, files: 0, lines: 0 },
  });
  box.event("approval.waiting", { relatedId: "ap", outcome: "pending" });
  box.advance(5000);
  box.event("approval.resolved", { relatedId: "ap" });
  box.event("run.settled");
}

it("/insights shows filters, a headline, four chart pictures that exist, cards and the buttons", async () => {
  const box = make();
  session(box);
  await box.view.command("occ", scopeOf(), "");
  const tree = panelOf(box);
  expect(tree.map((node) => node.nodeId)).toEqual([
    "headline",
    "charts",
    "requests",
    "tools",
    "approvals",
    "work",
    "habits",
    "filters",
    "export-csv",
    "export-json",
    "refresh",
  ]);
  const charts = find(tree, "charts");
  const images = charts?.kind === "group" ? charts.children : [];
  expect(images.map((node) => node.kind)).toEqual(["image", "image", "image", "image"]);
  for (const node of images) {
    if (node.kind !== "image") continue;
    expect(node.path.startsWith(join(box.data, "charts"))).toBe(true);
    expect(readFileSync(node.path).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  }
  const text = textOf(tree);
  expect(text).toContain("2 requests");
  expect(text).toContain("5.3k in, 850 out");
  expect(text).toContain("Cache: 38% of input read");
  expect(text).toContain("1 ok, 1 failed, 0 refused");
  expect(text).toContain("1 asked");
  expect(text).toContain("Answered in 5.0 s");
  expect(text).toContain("1 file touched, 9 lines written");
  expect(text).toContain("Speed: 2.0 s a request");
});

it("the declared interactions are exactly the node kinds the tree uses", async () => {
  const box = make();
  session(box);
  await box.view.command("occ", scopeOf(), "");
  const last = box.effects.filter((e) => e.kind === "presentation.publish").at(-1) as unknown as {
    delivery: { view: { requiredInteractions: string[] } };
  };
  expect(last.delivery.view.requiredInteractions.toSorted()).toEqual(
    interactionsOf(panelOf(box)).toSorted(),
  );
});

it("a client without pictures or badges gets text charts and plain headline text", async () => {
  const box = make({}, { badges: false, image: false });
  session(box);
  await box.view.command("occ", scopeOf(), "");
  const tree = panelOf(box);
  expect(interactionsOf(tree).toSorted()).toEqual(["button", "choice", "group", "text"]);
  expect(existsSync(join(box.data, "charts"))).toBe(false);
  const text = textOf(tree);
  expect(text).toContain("big");
  expect(text).toMatch(/█/u);
});

it("choices change the period, model and project, and the numbers follow", async () => {
  const box = make();
  session(box);
  await box.view.command("occ", scopeOf(), "");
  await act(box, "model", { kind: "choice", optionId: "v:big" });
  expect(textOf(panelOf(box))).toContain("1 request");
  expect(textOf(panelOf(box))).toContain("Model: big");
  await act(box, "model", { kind: "choice", optionId: "all" });
  await act(box, "span", { kind: "choice", optionId: "all" });
  expect(textOf(panelOf(box))).toContain("Period: All time");
  expect(textOf(panelOf(box))).toContain("2 requests");
  await act(box, "project", { kind: "choice", optionId: "v:nope" });
  expect(textOf(panelOf(box))).toContain("Nothing recorded for this filter yet");
});

it("the period words of /insights set the period", async () => {
  const box = make();
  session(box);
  await box.view.command("occ", scopeOf(), "month");
  expect(textOf(panelOf(box))).toContain("Period: 30 days");
  await expect(box.view.command("occ", scopeOf(), "banana")).rejects.toThrow(/Use \/insights/u);
});

it("each render draws into its own folder with readable picture names; only the newest few stay", async () => {
  const box = make();
  session(box);
  for (let i = 0; i < 6; i++) await box.view.command("occ", scopeOf(), "");
  const folders = readdirSync(join(box.data, "charts")).toSorted();
  expect(folders).toHaveLength(3);
  expect(readdirSync(join(box.data, "charts", folders[2] as string)).toSorted()).toEqual([
    "approval-wait.png",
    "model-mix.png",
    "time-in-tools.png",
    "tokens-and-cost-per-day.png",
  ]);
});

it("Export CSV asks for an approved workspace write of a new file and says where it went", async () => {
  const box = make({ exportFolder: "out/usage" });
  session(box);
  await box.view.command("occ", scopeOf(), "");
  await act(box, "export-csv", { kind: "press" });
  const write = box.effects.find((e) => e.kind === "workspace.write") as unknown as {
    path: string;
    expectedDigest: null;
    newText: string;
  };
  expect(dirname(write.path)).toBe(join(box.workspace, "out", "usage"));
  expect(basename(write.path)).toMatch(/^usage-2026-11-28-\d{6}\.csv$/u);
  expect(write.expectedDigest).toBeNull();
  expect(write.newText.split("\n")[0]).toMatch(/^day,project,kind/u);
  expect(textOf(panelOf(box))).toMatch(/Saved out\/usage\/usage-2026-11-28-\d{6}\.csv/u);
});

it("/insights json exports JSON, and a declined write says nothing was written", async () => {
  const box = make();
  session(box);
  const out = await box.view.command("occ", scopeOf(), "week json");
  expect(out.status).toMatch(/^Saved \.sypi\/usage\/usage-.*\.json/u);
  const write = box.effects.find((e) => e.kind === "workspace.write") as unknown as {
    newText: string;
  };
  expect(JSON.parse(write.newText).days.length).toBeGreaterThan(0);
  box.refuseWrites("declined");
  const refused = await act(box, "export-csv", { kind: "press" });
  expect(refused.status).toMatch(/declined.*nothing was written/u);
});

it("a different profile is refused and an unknown press is called out", async () => {
  const box = make();
  const other = { ...scopeOf(), profileId: "someone-else" };
  await expect(box.view.command("occ", other, "")).rejects.toThrow(/Profile mismatch/u);
  const out = await act(box, "bogus", { kind: "press" });
  expect(out.status).toMatch(/no longer available/u);
});

it("an empty ledger says so and draws no pictures", async () => {
  const box = make();
  await box.view.command("occ", scopeOf(), "");
  expect(textOf(panelOf(box))).toContain("Nothing recorded for this filter yet");
  expect(existsSync(join(box.data, "charts"))).toBe(false);
});
