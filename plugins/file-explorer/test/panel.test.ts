import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, flat, project } from "./helpers.ts";

afterEach(cleanup);

const FILES = {
  "README.md": "# Hello\n",
  "src/index.ts": "export const a = 1;\nexport const b = 2;\n",
  "src/util/deep.ts": "export {};\n",
  "docs/guide.md": "guide\n",
  ".hidden": "h",
};

describe("/files", () => {
  it("lists the top folder with folders first and opens one on a choice", async () => {
    const run = app(project(FILES));
    await run.command();
    expect(run.rows()).toEqual(["▸ docs/", "▸ src/", "README.md"]);
    await run.pick("src");
    expect(run.rows()).toEqual(["▸ docs/", "▾ src/", "▸ util/", "index.ts", "README.md"]);
    // A folder is not "selected": the file whose card is open stays.
    expect(run.selected()).toBeNull();
    await run.pick("src/util");
    expect(run.ids()).toContain("src/util/deep.ts");
    // Choosing an open folder closes it again.
    await run.pick("src");
    expect(run.ids()).toEqual(["docs", "src", "README.md"]);
    await run.pick("src");
    await run.press("collapse");
    expect(run.ids()).toEqual(["docs", "src", "README.md"]);
  });

  it("filters by path, and /files with text starts filtered", async () => {
    const run = app(project(FILES));
    await run.command();
    await run.type("deep");
    expect(run.ids()).toEqual(["src/util/deep.ts"]);
    expect(run.texts()[0]).toContain('1 files match "deep"');
    await run.type("zzz");
    expect(run.ids()).toEqual([]);
    expect(run.texts().join("\n")).toContain('No file matches "zzz"');
    await run.type("");
    expect(run.ids()).toEqual(["docs", "src", "README.md"]);
    await run.command("guide");
    expect(run.ids()).toEqual(["docs/guide.md"]);
  });

  it("follows the settings: hidden files, ignore globs, sort and depth", async () => {
    const run = app(project(FILES), { showHidden: true, ignore: ["docs"] });
    await run.command();
    expect(run.ids()).toEqual(["src", ".hidden", "README.md"]);
    run.nextConfig({ maxDepth: 1 });
    await run.pick("src");
    await run.pick("src/util");
    // Folders at the depth limit stay closed.
    expect(run.ids()).toContain("src/util");
    expect(run.ids()).not.toContain("src/util/deep.ts");
  });

  it("pages a long list by rowsShown and says where it is", async () => {
    const files = Object.fromEntries(Array.from({ length: 7 }, (_, at) => [`f${at}.txt`, ""]));
    const run = app(project(files), { rowsShown: 3 });
    await run.command();
    expect(run.ids()).toEqual(["f0.txt", "f1.txt", "f2.txt"]);
    expect(run.buttons()).toContain("next");
    expect(run.buttons()).not.toContain("prev");
    await run.press("next");
    expect(run.ids()).toEqual(["f3.txt", "f4.txt", "f5.txt"]);
    expect(run.texts().join("\n")).toContain("Rows 4-6 of 7  ·  page 2/3");
    await run.press("next");
    expect(run.ids()).toEqual(["f6.txt"]);
    expect(run.buttons()).not.toContain("next");
    await run.press("prev");
    expect(run.ids()).toEqual(["f3.txt", "f4.txt", "f5.txt"]);
  });

  it("stays bounded in a huge folder: the first entries and a line saying how many are not shown", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 300 }, (_, at) => [`f${String(at).padStart(3, "0")}.txt`, ""]),
    );
    const run = app(project(files), { maxEntries: 50, rowsShown: 30 });
    await run.command();
    await run.press("next");
    expect(run.ids().at(-1)).toBe("more:");
    expect(run.rows().at(-1)).toContain("… 250 more here");
    await run.pick("more:");
    expect(run.texts().join("\n")).toContain("type in the filter");
  });
});

describe("git markers and the agent's changes", () => {
  const REPO = { "a.txt": "a\n", "src/b.ts": "b\n", "src/c.ts": "c\n", "keep.txt": "k\n" };

  async function dirty() {
    const root = project(REPO, true);
    writeFileSync(join(root, "a.txt"), "changed\n");
    writeFileSync(join(root, "new.txt"), "n\n");
    writeFileSync(join(root, "src", "b.ts"), "changed\n");
    return root;
  }

  it("marks modified, untracked and the folder that holds a change", async () => {
    const run = app(await dirty());
    await run.command();
    expect(run.rows()).toEqual(["▸ src/  •", "a.txt  M", "keep.txt", "new.txt  ?"]);
    expect(run.texts()[0]).toContain("3 changed");
    await run.pick("src");
    expect(run.rows()).toContain("b.ts  M");
  });

  it("changes the marker style, or draws none, by setting", async () => {
    const run = app(await dirty(), { markerStyle: "symbols" });
    await run.command();
    expect(run.rows()).toContain("a.txt  ●");
    run.nextConfig({ markers: false });
    await run.press("refresh");
    expect(run.rows()).toEqual(["▸ src/", "a.txt", "keep.txt", "new.txt"]);
  });

  it("highlights what the agent edited for recentMinutes, with its folders", async () => {
    const run = app(project(REPO), { recentMinutes: 10 });
    await run.command();
    await run.edit("src/c.ts");
    await run.edit("/outside/elsewhere.ts");
    await run.press("refresh");
    expect(run.rows()).toEqual(["▸ src/  ◆", "a.txt", "keep.txt"]);
    await run.pick("src");
    expect(run.rows()).toContain("c.ts  ◆");
    run.advance(11 * 60_000);
    await run.press("refresh");
    expect(run.rows().join("|")).not.toContain("◆");
    run.nextConfig({ highlightAgent: false, agentGlyph: "*" });
    await run.edit("a.txt");
    await run.press("refresh");
    expect(run.rows().join("|")).not.toContain("*");
  });

  it("redraws an open panel at the next model request after the agent changed a file", async () => {
    const run = app(project(REPO));
    await run.request();
    const before = run.panels.length;
    await run.edit("a.txt");
    // Nothing is drawn for a person who never opened /files.
    await run.request();
    expect(run.panels.length).toBe(before);
    await run.command();
    await run.edit("a.txt");
    const opened = run.panels.length;
    await run.request();
    expect(run.panels.length).toBe(opened + 1);
    expect(run.rows()).toContain("a.txt  ◆");
    await run.request();
    expect(run.panels.length).toBe(opened + 1);
  });
});

describe("a selected file", () => {
  it("offers attach, editor and copy buttons for the client, and a preview of its own", async () => {
    const run = app(project({ "my notes.md": "x\n", "a.ts": "const a = 1;\n" }));
    await run.command();
    await run.pick("a.ts");
    expect(run.buttons().filter((id) => id.startsWith("client:") || id === "preview")).toEqual([
      "client:insert:@a.ts",
      "client:edit:a.ts",
      "client:copy:a.ts",
      "preview",
    ]);
    await run.pick("my notes.md");
    expect(run.buttons()).toContain('client:insert:@"my notes.md"');
    const group = flat(run.latest()).find(
      (node) => node.kind === "group" && node.nodeId === "detail",
    );
    expect(group?.kind === "group" && group.label).toBe("my notes.md");
  });

  it("offers only the buttons the setting lists, in its order", async () => {
    const run = app(project({ "a.ts": "" }), { actions: ["copy", "attach"] });
    await run.command();
    await run.pick("a.ts");
    expect(run.buttons().filter((id) => id.startsWith("client:") || id === "preview")).toEqual([
      "client:copy:a.ts",
      "client:insert:@a.ts",
    ]);
  });

  it("previews as highlighted code with its first line number, and pages through a long file", async () => {
    const lines = Array.from({ length: 25 }, (_, at) => `line ${at + 1}`).join("\n");
    const run = app(project({ "long.ts": lines }), { previewLines: 10 });
    await run.command();
    await run.pick("long.ts");
    await run.press("preview");
    const code = () => run.texts().find((text) => text.startsWith("```")) ?? "";
    expect(code().startsWith("```ts 1\nline 1\n")).toBe(true);
    expect(code()).toContain("line 10\n```");
    expect(run.buttons()).toContain("pv-more");
    expect(run.buttons()).not.toContain("pv-back");
    await run.press("pv-more");
    expect(code().startsWith("```ts 11\nline 11\n")).toBe(true);
    await run.press("pv-back");
    expect(code().startsWith("```ts 1\n")).toBe(true);
    await run.press("preview");
    expect(code()).toBe("");
  });

  it("keeps a fence inside the file from ending the preview, and refuses binaries", async () => {
    const root = project({ "doc.md": "a\n```\nb\n" });
    writeFileSync(join(root, "bin.dat"), Buffer.from([1, 0, 2]));
    const run = app(root);
    await run.command();
    await run.pick("doc.md");
    await run.press("preview");
    expect(run.texts().find((text) => text.startsWith("```"))).toBe(
      "```markdown 1\na\n'''\nb\n\n```",
    );
    await run.pick("bin.dat");
    await run.press("preview");
    expect(run.texts().join("\n")).toContain("Binary file: no preview.");
  });

  it("shows the preview a file's size limit allows, and opening a folder keeps the file's card", async () => {
    const run = app(project({ "big.txt": "x".repeat(5000), "d/e.txt": "" }), {
      previewBytes: 1000,
      previewLines: 200,
    });
    await run.command();
    await run.pick("big.txt");
    await run.press("preview");
    const code = run.texts().find((text) => text.startsWith("```")) ?? "";
    expect(code.length).toBeLessThan(1100);
    await run.pick("d");
    // Opening a folder leaves the selected file's card (and its preview) as it was.
    expect(run.ids()).toContain("d/e.txt");
    expect(run.buttons()).toContain("client:insert:@big.txt");
    expect(run.buttons()).toContain("preview");
  });

  it("refuses paths outside the workspace and the ones that are gone", async () => {
    const run = app(project({ "a.txt": "" }));
    await run.command();
    await run.pick("../etc/passwd");
    expect(run.texts()[0]).toBe("That path is no longer available.");
    await run.pick(".git/config");
    expect(run.texts()[0]).toBe("That path is no longer available.");
  });

  it("explains a client button that reached the package", async () => {
    const run = app(project({ "a.txt": "" }));
    await run.command();
    await run.press("client:insert:@a.txt");
    expect(run.texts()[0]).toContain("Buttons that fill the message");
  });

  it("does nothing while turned off in its settings", async () => {
    const run = app(project({ "a.txt": "" }), { enabled: false });
    await expect(run.command()).rejects.toThrow("turned off");
  });
});
