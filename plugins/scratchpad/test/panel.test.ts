import { afterEach, expect, it } from "vitest";
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

type App = ReturnType<typeof app>;
const node = (t: App, nodeId: string) => t.nodes().find((found) => found.nodeId === nodeId);
const held = (t: App, id: string) => {
  const found = node(t, `payload:${id}`);
  return found?.kind === "text" ? found.text : undefined;
};

it("opens empty with how to start, then shows a pad the model writes", async () => {
  const t = app(folder());
  await t.open();
  expect(t.texts().join("\n")).toContain("No pads yet");
  expect(t.buttons()).toEqual(
    expect.arrayContaining(["new", "client:selection:pad-add", "client:clipboard:pad-add"]),
  );
  await t.call("pad.write", { name: "plan", text: "hello" });
  expect(node(t, "pick")).toMatchObject({ kind: "choice", label: "Pads (1)", selectedId: "p1" });
  expect(node(t, "chosen")).toMatchObject({ label: "plan" });
});

it("an unknown name opens the new-pad form with it; Save creates the pad with the typed text", async () => {
  const t = app(folder());
  await t.open("ideas");
  expect(node(t, "ed-name")).toMatchObject({ value: "ideas" });
  await t.type("ed-text", "# Ideas\n- one");
  await t.press("ed-save");
  expect(t.store.find("ideas")?.text).toBe("# Ideas\n- one");
  expect(node(t, "chosen")).toMatchObject({ label: "ideas" });
  expect(t.texts()).toContain("Created “ideas”.");
});

it("/pad <part of a name> selects that pad; Edit renames and rewrites it", async () => {
  const t = app(folder());
  await t.call("pad.write", { name: "alpha", text: "a" });
  await t.call("pad.write", { name: "beta", text: "b" });
  await t.open("alp");
  expect(node(t, "chosen")).toMatchObject({ label: "alpha" });
  await t.press("edit");
  await t.type("ed-name", "gamma");
  await t.type("ed-text", "changed");
  await t.press("ed-save");
  expect(t.store.all().map((pad) => pad.name)).toEqual(expect.arrayContaining(["gamma", "beta"]));
  expect(t.store.find("alpha")).toBeUndefined();
  expect(t.store.find("gamma")?.text).toBe("changed");
});

it("renaming onto another pad is refused with the reason and nothing changes", async () => {
  const t = app(folder());
  await t.call("pad.write", { name: "alpha", text: "a" });
  await t.call("pad.write", { name: "beta", text: "b" });
  await t.open("alpha");
  await t.press("edit");
  await t.type("ed-name", "beta");
  await t.press("ed-save");
  expect(t.texts()).toContain("There is already a pad “beta”.");
  expect(t.store.find("alpha")?.text).toBe("a");
});

it("a multi-line text typed under the pad is appended as it is", async () => {
  const t = app(folder());
  await t.call("pad.write", { name: "log", text: "first" });
  await t.open("log");
  expect(node(t, "add")).toMatchObject({ multiline: true, rows: 3 });
  await t.type("add", "second\nthird");
  expect(t.store.find("log")?.text).toBe("first\nsecond\nthird");
});

it("the editor shows the pad's own lines in a text area and saves them unchanged", async () => {
  const t = app(folder());
  await t.call("pad.write", { name: "plan", text: "a\nb" });
  await t.open("plan");
  await t.press("edit");
  expect(node(t, "ed-text")).toMatchObject({ multiline: true, value: "a\nb" });
  await t.type("ed-text", "a\nb\nc");
  await t.press("ed-save");
  expect(t.store.find("plan")?.text).toBe("a\nb\nc");
});

it("a pinned pad stays above the list while another is selected, cut at pinnedLines", async () => {
  const t = app(folder(), { pinnedLines: 2 });
  await t.call("pad.write", { name: "todo", text: "one\n\ntwo\n\nthree" });
  await t.call("pad.write", { name: "other", text: "x" });
  await t.open("todo");
  await t.press("pin");
  await t.open("other");
  expect(node(t, "pinned")).toMatchObject({ label: "◆ todo" });
  expect(node(t, "chosen")).toMatchObject({ label: "other" });
  expect(node(t, "pick")).toMatchObject({
    options: expect.arrayContaining([{ id: expect.any(String), label: "◆ todo" }]),
  });
  expect(t.texts()).toContain("3 more lines not shown.");
  t.nextConfig({ pinnedLines: 40, pinGlyph: "PIN" });
  await t.press("refresh");
  expect(node(t, "pinned")).toMatchObject({ label: "PIN todo" });
  expect(t.texts().join("\n")).not.toContain("more lines not shown");
});

it("a session that has chosen nothing starts on the pinned pad; Unpin releases it", async () => {
  const root = folder();
  const first = app(root);
  await first.call("pad.write", { name: "a", text: "x" });
  await first.call("pad.write", { name: "b", text: "x" });
  await first.open("a");
  await first.press("pin");
  const t = app(root);
  await t.open();
  expect(node(t, "chosen")).toMatchObject({ label: "a" });
  expect(t.buttons()).toContain("unpin");
  await t.press("unpin");
  expect(node(t, "pinned")).toBeUndefined();
  expect(t.store.pinned()).toBeUndefined();
});

it("Attach to message holds the pad's text for the client, worded by the template and label", async () => {
  const t = app(folder(), { attachTemplate: "From {name}: {text}", attachLabel: "Send along" });
  await t.call("pad.write", { name: "notes", text: "Keep it small.\n" });
  await t.open("notes");
  expect(t.buttons()).toEqual(
    expect.arrayContaining(["client:insert:payload:pad", "client:copy:payload:pad"]),
  );
  expect(held(t, "pad")).toBe("From notes: Keep it small.");
  expect(node(t, "client:insert:payload:pad")).toMatchObject({ label: "Send along" });
  t.nextConfig({});
  await t.press("refresh");
  expect(held(t, "pad")).toBe("My notes from the pad “notes”:\n\nKeep it small.");
});

it("an empty pad has nothing to attach", async () => {
  const t = app(folder());
  await t.open("blank");
  await t.press("ed-save");
  expect(t.texts()).toContain("This pad is empty.");
  expect(t.buttons().filter((id) => id.startsWith("client:insert:"))).toEqual([]);
});

it("the pad is shown as formatted notes, and as written when renderMarkdown is off", async () => {
  const text =
    "# Title\n\n- [x] done\n- [ ] todo\n- item with **bold** and [a link](http://x.io)\n\n> quoted\n\n```ts\nlet a = 1;\n```";
  const t = app(folder());
  await t.call("pad.write", { name: "md", text });
  await t.open("md");
  expect(t.texts().filter((line) => !line.startsWith("payload"))).toEqual(
    expect.arrayContaining([
      "Title",
      "[x] done\n[ ] todo\n• item with bold and a link (http://x.io)",
      "│ quoted",
      "```ts\nlet a = 1;\n```",
    ]),
  );
  t.nextConfig({ renderMarkdown: false });
  await t.press("refresh");
  expect(t.texts()).toContain(text);
  t.nextConfig({ bulletGlyph: "-", doneGlyph: "DONE" });
  await t.press("refresh");
  expect(t.texts().join("\n")).toContain("DONE done\n[ ] todo\n- item");
});

it("Delete asks first and keeps the pad when declined", async () => {
  const t = app(folder());
  await t.call("pad.write", { name: "a", text: "x" });
  await t.open("a");
  await t.press("delete");
  expect(t.buttons()).toEqual(expect.arrayContaining(["delete-yes", "cancel"]));
  await t.press("cancel");
  expect(t.store.find("a")).toBeDefined();
  await t.press("delete");
  await t.press("delete-yes");
  expect(t.store.all()).toEqual([]);
  expect(t.texts().join("\n")).toContain("Deleted “a”.");
});

it("labels follow their settings", async () => {
  const t = app(folder(), { editLabel: "Modify", newLabel: "Fresh", selectionLabel: "Grab" });
  await t.call("pad.write", { name: "a", text: "x" });
  await t.open("a");
  expect(node(t, "edit")).toMatchObject({ label: "Modify" });
  expect(node(t, "new")).toMatchObject({ label: "Fresh" });
  expect(node(t, "client:selection:pad-add")).toMatchObject({ label: "Grab" });
});

it("Add to pad puts handed text in the pinned pad, else the inbox, shaped by the template", async () => {
  const t = app(folder(), { captureTemplate: "- {text}" });
  await t.add("  first thought ");
  expect(t.store.find("inbox")?.text).toBe("- first thought");
  expect(t.texts()).toContain("Created “inbox”.");
  await t.call("pad.write", { name: "work", text: "w" });
  await t.open("work");
  await t.press("pin");
  await t.add("second");
  expect(t.store.find("work")?.text).toBe("w\n- second");
  t.nextConfig({ captureToPinned: false, capturePad: "misc", captureTemplate: "{text}" });
  await t.add("third");
  expect(t.store.find("misc")?.text).toBe("third");
  expect(t.store.find("work")?.text).toBe("w\n- second");
});

it("Add to pad with nothing handed over says so and writes nothing", async () => {
  const t = app(folder());
  await t.add("   ");
  expect(t.texts()).toContain("Nothing was handed over to add.");
  expect(t.store.all()).toEqual([]);
});
