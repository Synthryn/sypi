import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { openWorkspaceDirectories } from "./workspace-directories.ts";

const boxes: string[] = [];
afterEach(() => boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function open() {
  const root = mkdtempSync(join(tmpdir(), "sypi-dirs-"));
  boxes.push(root);
  mkdirSync(join(root, "workspace"));
  const state = join(root, "state");
  const directories = openWorkspaceDirectories(state, join(root, "workspace"));
  return { directories, folder: join(state, "directories") };
}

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
  expect(readFileSync(`${file}.bad`, "utf8")).toBe("[not json");
  expect(existsSync(file)).toBe(false);
});

it("refuses an unreadable file rather than report none, and keeps it", () => {
  const { directories, file } = saved();
  chmodSync(file, 0o000);
  expect(() => directories.read()).toThrow(/EACCES|mode 0600/);
  chmodSync(file, 0o600);
  expect(directories.read()).toEqual(["/saved"]);
});
