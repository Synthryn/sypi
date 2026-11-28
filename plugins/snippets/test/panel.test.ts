import { afterEach, expect, it } from "vitest";
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const node = (t: ReturnType<typeof app>, nodeId: string) =>
  t.nodes().find((found) => found.nodeId === nodeId);
const insert = (t: ReturnType<typeof app>) =>
  t.buttons().find((id) => id.startsWith("client:insert:"));

it("opens empty with how to start, then follows what a tool saves", async () => {
  const t = app(folder());
  await t.open();
  expect(t.texts().join("\n")).toContain("No snippets yet");
  expect(t.buttons()).toEqual(expect.arrayContaining(["new", "refresh"]));
  await t.call("snippets.save", { name: "hello", body: "Hello" });
  expect(node(t, "pick")).toMatchObject({ kind: "choice", label: "Snippets (1)" });
});

it("/snip <name> selects it; a form asks for what only the person knows, then Insert carries the filled text", async () => {
  const t = app(folder());
  await t.call("snippets.save", {
    name: "bug",
    body: "Bug in {{file}}: {{what}} on {{date}} ({{severity|minor}})",
  });
  await t.open("bug");
  expect(node(t, "chosen")).toMatchObject({ label: "bug" });
  expect(
    t
      .nodes()
      .filter((found) => found.nodeId.startsWith("var:"))
      .map((found) => found.nodeId),
  ).toEqual(["var:file", "var:what", "var:severity"]);
  expect(insert(t)).toBeUndefined();
  expect(t.texts().join("\n")).toContain("Fill in file, what to insert it.");
  await t.type("var:file", "src/a.ts");
  await t.type("var:what", "crash");
  expect(insert(t)).toBe("client:insert:Bug in src/a.ts: crash on 2026-11-28 (minor)");
  expect(t.buttons()).toContain("client:copy:Bug in src/a.ts: crash on 2026-11-28 (minor)");
  await t.type("var:severity", "major");
  expect(insert(t)).toContain("(major)");
});

it("the preview shows the snippet as a code node, as text where the client draws none, cut at previewLines", async () => {
  const body = ["a", "b", "c", "d"].join("\n");
  const t = app(folder(), { previewLines: 2 });
  await t.call("snippets.save", { name: "lines", body, language: "ts" });
  await t.open("lines");
  expect(node(t, "preview-code")).toEqual({
    kind: "code",
    nodeId: "preview-code",
    language: "ts",
    text: "a\nb",
  });
  expect(t.texts().join("\n")).toContain("2 more lines not shown.");
  t.nextConfig({ previewLines: 4 });
  await t.press("refresh");
  expect(node(t, "preview-code")).toMatchObject({ text: body });
  const plain = app(folder(), null, false);
  await plain.call("snippets.save", { name: "lines", body });
  await plain.open("lines");
  expect(node(plain, "preview-code")).toMatchObject({ kind: "text", text: body });
});

it("a snippet too long for a button id is held by the view, so it inserts and copies whole", async () => {
  const body = "word ".repeat(2000);
  const t = app(folder());
  await t.call("snippets.save", { name: "long", folder: "docs", body });
  await t.open("docs/long");
  expect(t.buttons()).toEqual(
    expect.arrayContaining(["client:insert:payload:whole", "client:copy:payload:whole"]),
  );
  expect(node(t, "payload:whole")).toMatchObject({ kind: "text", text: body });
  expect(node(t, "long")).toBeUndefined();
});

it("a snippet whose filled text is beyond what a view may hold is offered as a reference the model can read, worded by a setting", async () => {
  const t = app(folder(), { referenceLabel: "Point to it", referenceTemplate: "Use “{name}”." });
  const names = Array.from({ length: 40 }, (_, at) => `v${at}`);
  await t.call("snippets.save", {
    name: "huge",
    folder: "docs",
    body: names.map((name) => `{{${name}}}`).join(" "),
  });
  await t.open("docs/huge");
  for (const name of names) await t.type(`var:${name}`, "x".repeat(1000));
  expect(t.buttons().some((id) => id.startsWith("client:copy:"))).toBe(false);
  expect(insert(t)).toBe("client:insert:Use “docs/huge”.");
  expect(node(t, "long")).toBeDefined();
  expect(
    t.nodes().find((found) => found.kind === "button" && found.label === "Point to it"),
  ).toBeDefined();
});

it("text handed over by the client opens the new-snippet form with it as the body", async () => {
  const t = app(folder());
  await t.capture("line one\nline two");
  expect(node(t, "ed-body")).toMatchObject({ value: "line one\\nline two" });
  await t.type("ed-name", "pair");
  await t.press("ed-save");
  expect(t.store.find("pair")?.body).toBe("line one\nline two");
  await t.capture("   ");
  expect(t.texts().join("\n")).toContain("Nothing was handed over");
});

it("offers buttons that ask the client for the selection or clipboard, worded by settings", async () => {
  const t = app(folder(), { selectionLabel: "Grab selection" });
  await t.open();
  expect(t.buttons()).toEqual(
    expect.arrayContaining(["client:selection:snip-new", "client:clipboard:snip-new"]),
  );
  expect(
    t.nodes().find((found) => found.kind === "button" && found.label === "Grab selection"),
  ).toBeDefined();
});

it("button labels are settings", async () => {
  const t = app(folder(), { insertLabel: "Use", copyLabel: "Grab" });
  await t.call("snippets.save", { name: "s", body: "short" });
  await t.open("s");
  const labels = t.nodes().flatMap((found) => (found.kind === "button" ? [found.label] : []));
  expect(labels).toEqual(expect.arrayContaining(["Use", "Grab"]));
});

it("searches, narrows by folder or tag, and picks from the list", async () => {
  const t = app(folder());
  await t.call("snippets.save", { name: "one", folder: "a", body: "x", tags: ["t1"] });
  await t.call("snippets.save", { name: "two", folder: "b", body: "y", tags: ["t2"] });
  await t.open();
  await t.choose("filter", "f:b");
  expect(node(t, "pick")).toMatchObject({ label: "Snippets (1 of 2)" });
  await t.choose("filter", "all");
  await t.choose("filter", "t:t1");
  expect(node(t, "pick")).toMatchObject({ options: [{ id: "s1", label: "a/one  ·  #t1" }] });
  await t.choose("filter", "all");
  await t.type("search", "zzz");
  expect(t.texts().join("\n")).toContain("No snippet matches.");
  await t.type("search", "y");
  await t.choose("pick", "s1");
  expect(node(t, "chosen")).toMatchObject({ label: "b/two" });
});

it("creates and edits a snippet in the panel, with \\n for new lines, and deletes it after asking", async () => {
  const t = app(folder());
  await t.open();
  await t.press("new");
  await t.type("ed-name", "note");
  await t.type("ed-folder", "misc");
  await t.type("ed-tags", "a, b");
  await t.type("ed-body", "first\\nsecond");
  await t.press("ed-save");
  expect(t.store.find("misc/note")).toMatchObject({ body: "first\nsecond", tags: ["a", "b"] });
  await t.press("edit");
  expect(node(t, "ed-body")).toMatchObject({ value: "first\\nsecond" });
  await t.type("ed-name", "note2");
  await t.press("ed-save");
  expect(t.store.all().snippets.map((s) => s.name)).toEqual(["note2"]);
  await t.press("delete");
  expect(t.texts().join("\n")).toContain("Delete “misc/note2”?");
  await t.press("cancel");
  expect(t.store.all().snippets).toHaveLength(1);
  await t.press("delete");
  await t.press("delete-yes");
  expect(t.store.all().snippets).toHaveLength(0);
  await t.press("new");
  await t.press("ed-save");
  expect(t.texts().join("\n")).toContain("Name “” is not allowed");
});

it("/snip save keeps the text after the name, and a name that is taken is refused", async () => {
  const t = app(folder());
  await t.open("save work/greet Hello {{who}},\nthanks");
  expect(t.store.find("work/greet")?.body).toBe("Hello {{who}},\nthanks");
  expect(t.texts().join("\n")).toContain("Saved “work/greet”.");
  await t.open('save "my note" text');
  expect(t.store.find("my note")).toBeDefined();
  await t.open("save work/greet again");
  expect(t.texts().join("\n")).toContain("already a snippet");
  await t.open("save lonely");
  expect(t.texts().join("\n")).toContain("Use /snip save");
});

it("imports markdown files from the workspace and exports a bundle only after the host approves", async () => {
  const root = folder({
    "notes/a.md": "---\ntags: x\n---\nalpha text\n",
    "notes/b.md": "plain beta\n",
    "outside.txt": "no",
  });
  const t = app(root);
  await t.open("import notes");
  expect(t.store.all().snippets.map((s) => s.name)).toEqual(["a", "b"]);
  await t.open("import ../x");
  expect(t.texts().join("\n")).toMatch(/Nothing at|inside the workspace/u);
  await t.open("export");
  expect(t.read("snippets-export.md")).toContain("---\nname: a\ntags: x\n---\nalpha text\n");
  expect(t.writes[0]).toMatchObject({ kind: "workspace.write", expectedDigest: null });
  const declined = app(folder(), null, true, false);
  await declined.call("snippets.save", { name: "k", body: "v" });
  await declined.open("export");
  expect(declined.texts().join("\n")).toContain("nothing was written");
  await t.open("export snippets-export.md");
  expect(t.writes[1]).toMatchObject({ expectedDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) });
});
