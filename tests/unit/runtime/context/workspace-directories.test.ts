import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { openWorkspaceDirectories } from "../../../../packages/runtime/src/context/workspace-directories.ts";
import { workspaceTree } from "../../../../packages/runtime/src/context/workspace-tree.ts";

const boxes: string[] = [];
afterEach(() => boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function open() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-dirs-"));
  boxes.push(root);
  mkdirSync(join(root, "workspace"));
  const state = join(root, "state");
  const directories = openWorkspaceDirectories(state, join(root, "workspace"));
  return { directories, folder: join(state, "directories") };
}

const asides = (file: string): string[] =>
  readdirSync(dirname(file))
    .filter((name) => name.startsWith(`${basename(file)}.bad-`))
    .map((name) => join(dirname(file), name));

function saved() {
  const { directories, folder } = open();
  directories.write(["/saved"]);
  const name = readdirSync(folder).find((entry) => entry.endsWith(".json"));
  return { directories, file: join(folder, name ?? "") };
}

it("reads nothing when nothing is saved", () => {
  expect(open().directories.read()).toEqual([]);
});

it("sets a corrupt file aside instead of reading it as none and overwriting it", () => {
  const { directories, file } = saved();
  writeFileSync(file, "[not json", { mode: 0o600 });
  expect(directories.read()).toEqual([]);
  expect(readFileSync(asides(file)[0] as string, "utf8")).toBe("[not json");
  expect(existsSync(file)).toBe(false);
});

it("keeps both copies when the file is damaged again", () => {
  const { directories, file } = saved();
  writeFileSync(file, "[first", { mode: 0o600 });
  directories.read();
  writeFileSync(file, "[second", { mode: 0o600 });
  directories.read();
  expect(
    asides(file)
      .map((name) => readFileSync(name, "utf8"))
      .toSorted(),
  ).toEqual(["[first", "[second"]);
});

// Root reads a mode-0000 file.
it.skipIf(process.getuid?.() === 0)(
  "refuses an unreadable file rather than report none, and keeps it",
  () => {
    const { directories, file } = saved();
    chmodSync(file, 0o000);
    expect(() => directories.read()).toThrow(/EACCES|mode 0600/);
    chmodSync(file, 0o600);
    expect(directories.read()).toEqual(["/saved"]);
  },
);

it("lists workspace names by depth, skipping hidden entries and build output", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-tree-"));
  boxes.push(root);
  mkdirSync(join(root, "src", "deep", "deeper"), { recursive: true });
  mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, "README.md"), "SECRET CONTENT");
  writeFileSync(join(root, "src", "deep", "deeper", "leaf.ts"), "");
  writeFileSync(join(root, "bad\nname.txt"), "");
  const shallow = await workspaceTree(root, "shallow");
  expect(shallow).toContain("README.md");
  expect(shallow).toContain("src/");
  expect(shallow).not.toContain("deep");
  expect(shallow).not.toContain("SECRET");
  expect(shallow).not.toContain(".git");
  expect(shallow).not.toContain("bad\nname");
  const full = await workspaceTree(root, "full");
  expect(full).toContain("leaf.ts");
  expect(full).toContain("node_modules/");
  expect(full).not.toContain("pkg");
});

it("marks a truncated listing and yields nothing for an empty workspace", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-tree-"));
  boxes.push(root);
  expect(await workspaceTree(root, "shallow")).toBe("");
  for (let index = 0; index < 250; index++) writeFileSync(join(root, `f${index}.txt`), "");
  expect(await workspaceTree(root, "shallow")).toContain("(list truncated)");
});
