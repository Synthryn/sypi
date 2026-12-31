import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readMcpProjectFile } from "../../../../packages/runtime/src/mcp/project-file.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temporary() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-project-mcp-"));
  roots.push(root);
  return root;
}

function workspace(files: Record<string, unknown>) {
  const root = temporary();
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "tool"), "#!/bin/sh\n");
  chmodSync(join(bin, "tool"), 0o755);
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: files }));
  return { root, bin };
}
const none = new Set<string>();

it("shows a bare command name as the absolute program it resolves to, and rejects a workspace-relative one", () => {
  const { root, bin } = workspace({
    bare: { command: "tool" },
    missing: { command: "no-such-tool" },
    relative: { command: "./tool" },
  });
  // A relative entry on the PATH is never searched, even when it holds the program and comes first.
  const shadow = relative(process.cwd(), workspace({}).bin);
  const read = readMcpProjectFile(root, {}, none, [shadow, bin].join(delimiter));
  const by = (id: string) => read.entries.find((entry) => entry.candidate.id === id)?.candidate;
  expect(by("bare")).toMatchObject({ state: "pending", resolvedCommand: join(bin, "tool") });
  expect(by("missing")).toMatchObject({
    state: "rejected",
    reason: "the command was not found on the PATH",
  });
  expect(by("relative")?.state).toBe("rejected");
  expect(
    read.entries.find((entry) => entry.candidate.id === "relative")?.definition,
  ).toBeUndefined();
});

it("refuses a name another scope already uses", () => {
  const { root } = workspace({ one: { command: "/bin/echo" }, two: { command: "/bin/echo" } });
  const read = readMcpProjectFile(root, {}, new Set(["one"]));
  expect(read.entries.map((entry) => entry.candidate.state)).toEqual(["rejected", "pending"]);
});

it("does not read a symlinked file", () => {
  const { root } = workspace({ one: { command: "/bin/echo" } });
  const other = temporary();
  symlinkSync(join(root, ".mcp.json"), join(other, ".mcp.json"));
  expect(readMcpProjectFile(other, {}, none)).toMatchObject({
    present: true,
    error: "the file is not a regular file",
    entries: [],
  });
  expect(readMcpProjectFile(root, {}, none).entries).toHaveLength(1);
  expect(readMcpProjectFile(temporary(), {}, none)).toEqual({
    present: false,
    entries: [],
  });
});

it("lists every server of a file with more than 64", () => {
  const names = Array.from({ length: 70 }, (_, at) => `server-${at}`);
  const { root, bin } = workspace(
    Object.fromEntries(names.map((name) => [name, { command: "tool" }])),
  );
  const { entries } = readMcpProjectFile(root, {}, none, bin);
  expect(entries.map((entry) => entry.candidate.id)).toEqual(names);
});
