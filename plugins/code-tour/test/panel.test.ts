import { writeFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { app, cleanup, folder, LINES, tour } from "./helpers.ts";

afterEach(cleanup);

const STEPS = [
  { file: "src/a.ts", line: 2, endLine: 3, title: "Entry", note: "Starts **here**." },
  { file: "src/b.ts", line: 10, title: "Helper" },
  { file: "src/a.ts", line: 30, endLine: 31, title: "Exit" },
];
const files = (extra: Record<string, string> = {}) =>
  folder({
    "src/a.ts": LINES,
    "src/b.ts": LINES,
    ".sypi/tours/auth.json": tour(STEPS, "Auth flow"),
    ...extra,
  });

it("lists the tours and plays one chosen by name, alias word or tap", async () => {
  const t = app(files());
  await t.open();
  expect(t.node("tour")).toMatchObject({
    options: [{ id: "tour:auth", label: "Auth flow  ·  3 steps", icon: "book" }],
  });
  await t.open("auth");
  expect(t.texts()).toContain("1. Entry");
  expect(t.texts()).toContain("Starts here.");
  expect(t.node("code")).toMatchObject({
    language: "ts",
    text: expect.stringContaining("▌ 2 │ line 2\n▌ 3 │ line 3"),
  });
  await t.open("list");
  await t.choose("tour", "tour:auth");
  expect(t.node("badges")).toMatchObject({ items: [{ label: "Step 1 of 3" }] });
  await t.open("nothing");
  expect(t.texts().join("\n")).toContain("No tour “nothing”. Available: auth.");
});

it("steps with next and back, stops at the ends and shows dots and progress", async () => {
  const t = app(files());
  await t.open("auth");
  expect(t.node("dots")).toMatchObject({ text: "◉ ○ ○" });
  expect(t.node("progress")).toMatchObject({ value: 1, max: 3 });
  expect(t.buttons()).toEqual(["Next", "Open in editor", "Record a step", "All tours"]);
  await t.press("next");
  expect(t.node("dots")).toMatchObject({ text: "● ◉ ○" });
  expect(t.texts()).toContain("2. Helper");
  // The step to take next is the primary button: it leads, and the panel scrolls below it.
  expect(t.buttons().slice(0, 2)).toEqual(["Next", "Back"]);
  await t.press("next");
  expect(t.buttons()).toContain("Done");
  expect(t.buttons()).not.toContain("Next");
  await t.press("next");
  expect(t.texts()).toContain("3. Exit");
  await t.press("back");
  await t.press("back");
  await t.press("back");
  expect(t.texts()).toContain("1. Entry");
  await t.choose("goto", "step:2");
  expect(t.texts()).toContain("3. Exit");
  await t.open("back");
  expect(t.texts()).toContain("2. Helper");
  await t.open("step 1");
  expect(t.texts()).toContain("1. Entry");
  await t.open("step x");
  expect(t.texts()).toContain("Use /tour-code step <number>.");
  await t.press("next");
  await t.press("next");
  await t.press("done");
  expect(t.node("tour")).toBeDefined();
});

it("opens the step's file at its first line in the editor", async () => {
  const t = app(files());
  await t.open("auth");
  await t.press("next");
  await t.press("open");
  expect(t.opened).toEqual([{ kind: "workspace.open", path: "src/b.ts", line: 10 }]);
  expect(t.texts()).toContain("Opened src/b.ts:10 in the editor.");
});

it("shows a stale step with its reason, no code and no open button, and re-checks live", async () => {
  const root = files();
  const t = app(root);
  writeFileSync(`${root}/src/b.ts`, "short\n");
  await t.open("auth");
  expect(t.texts().join("\n")).toContain("1 step of Auth flow no longer match the code.");
  expect(t.node("badges")).toMatchObject({
    items: [{ label: "Step 1 of 3" }, { label: "1 stale step" }],
  });
  expect(t.node("dots")).toMatchObject({ text: "◉ ⚠ ○" });
  await t.press("next");
  expect(t.texts().join("\n")).toContain("src/b.ts has 1 lines; the step starts at line 10.");
  expect(t.node("code")).toBeUndefined();
  expect(t.buttons()).not.toContain("Open in editor");
  expect(t.node("badges")).toMatchObject({ items: [{}, { label: "Stale step", tone: "danger" }] });
  // the file is repaired: the step on screen follows it at once
  writeFileSync(`${root}/src/b.ts`, LINES);
  await t.press("back");
  await t.press("next");
  expect(t.node("code")).toBeDefined();
  expect(t.node("dots")).toMatchObject({ text: "● ◉ ○" });
});

it("marks an invalid tour file in the list and refuses to open it", async () => {
  const t = app(files({ ".sypi/tours/broken.json": '{"title":"x"}' }));
  await t.open();
  expect(JSON.stringify(t.node("tour"))).toContain("broken  ·  ⚠ steps must be a list");
  await t.choose("tour", "tour:broken");
  expect(t.texts().join("\n")).toContain("broken.json: steps must be a list");
});

it("draws plain text where the client lacks code and progress, and obeys settings", async () => {
  const t = app(
    files(),
    {
      toursFolder: ".sypi/tours",
      excerptLines: 3,
      contextLines: 0,
      showDots: false,
      nextLabel: "Weiter",
    },
    { badges: false, code: false, progress: false },
  );
  await t.open("auth");
  expect(t.node("dots")).toBeUndefined();
  expect(t.node("progress")).toMatchObject({ kind: "text", text: "Progress: 1 of 3" });
  expect(t.node("code")).toMatchObject({ kind: "text", text: "▌ 2 │ line 2\n▌ 3 │ line 3" });
  expect(t.buttons()).toContain("Weiter");
});

it("new <topic> offers a message for the agent; it is cut to fit a node id", async () => {
  const t = app(files());
  await t.open("new how login works");
  const ask = t.node(
    "client:insert:Read the code and draft a guided code tour about: how login works. Call code_tour_write with 5-10 steps: real files, exact line ranges, short titles, markdown notes.",
  );
  expect(ask).toMatchObject({ kind: "button", icon: "ask" });
  await t.open("new " + "x".repeat(600));
  // The helper's host refuses a tree with an oversized node id, so a published button was cut to fit.
  expect(t.buttons()).toContain("Ask the agent to draft it");
  await t.open("new");
  expect(t.texts()).toContain("Use /tour-code new <topic to walk through>.");
});

it("record adds a file range as a step: to the open tour, or to recorded.json", async () => {
  const t = app(files());
  await t.open("record src/b.ts:5-7 Look here");
  expect(t.writes[0]).toMatchObject({ kind: "workspace.write", expectedDigest: null });
  expect(JSON.parse(t.read(".sypi/tours/recorded.json"))).toEqual({
    title: "Recorded tour",
    steps: [{ file: "src/b.ts", line: 5, endLine: 7, title: "Look here" }],
  });
  expect(t.texts()).toContain("1. Look here");
  await t.press("record");
  await t.type("rec-file", "src/a.ts:12");
  await t.type("rec-note", "Because.");
  await t.press("rec-add");
  expect(JSON.parse(t.read(".sypi/tours/recorded.json")).steps[1]).toEqual({
    file: "src/a.ts",
    line: 12,
    title: "src/a.ts:12",
    note: "Because.",
  });
  expect(t.writes[1]).toMatchObject({ expectedDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) });
  expect(t.texts()).toContain("Added step 2 to .sypi/tours/recorded.json.");
  // with a tour open the step goes to that tour
  await t.open("auth");
  await t.open("record src/b.ts:1");
  expect(JSON.parse(t.read(".sypi/tours/auth.json")).steps).toHaveLength(4);
});

it("record refuses lines that are not there, and a declined write changes nothing", async () => {
  const t = app(files(), null, undefined, false);
  await t.open("record src/a.ts:99");
  expect(t.texts().join("\n")).toContain("has 40 lines; the step starts at line 99");
  await t.open("record nope.ts:1");
  expect(t.texts()).toContain("Nothing at nope.ts in the workspace.");
  await t.open("record src/a.ts:1");
  expect(t.texts().join("\n")).toContain("The write was refused (declined); nothing was changed.");
  await t.open("record");
  await t.type("rec-file", "oops::");
  await t.press("rec-add");
  expect(t.node("rec-file")).toBeDefined();
  await t.press("rec-cancel");
  expect(t.node("tour")).toBeDefined();
});
