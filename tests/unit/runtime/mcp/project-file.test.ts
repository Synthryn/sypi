import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readMcpProjectFile } from "../../../../packages/runtime/src/mcp/project-file.ts";

function workspace(files: Record<string, unknown>) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-project-mcp-"));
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
  // A relative entry on the PATH is never searched.
  const read = readMcpProjectFile(root, {}, none, `relative-dir:${bin}`);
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

it("refuses a name another scope already uses but accepts the same name saved in this project", () => {
  const { root } = workspace({ one: { command: "/bin/echo" }, two: { command: "/bin/echo" } });
  const read = readMcpProjectFile(root, {}, new Set(["one"]));
  expect(read.entries.map((entry) => entry.candidate.state)).toEqual(["rejected", "pending"]);
});

it("does not read a symlinked file", () => {
  const { root } = workspace({ one: { command: "/bin/echo" } });
  const other = mkdtempSync(join(realpathSync(tmpdir()), "sypi-project-mcp-"));
  symlinkSync(join(root, ".mcp.json"), join(other, ".mcp.json"));
  expect(readMcpProjectFile(other, {}, none)).toMatchObject({
    present: true,
    error: "the file is not a regular file",
    entries: [],
  });
  expect(readMcpProjectFile(root, {}, none).entries).toHaveLength(1);
  expect(
    readMcpProjectFile(mkdtempSync(join(realpathSync(tmpdir()), "sypi-none-")), {}, none),
  ).toEqual({
    present: false,
    entries: [],
  });
});
