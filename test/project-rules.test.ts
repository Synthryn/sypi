/**
 * Project rules discovery: every rules file a directory holds is inlined, not
 * just the first one, and a rules directory expands to its files. This is the
 * host's job — no extension re-injects rules as a message.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProjectContextFiles } from "@synthryn/sypi-coding-agent";
import { beforeEach, describe, expect, it } from "vitest";

describe("project rules discovery", () => {
  let root: string;
  let agentDir: string;

  const paths = (cwd: string): string[] =>
    loadProjectContextFiles({ cwd, agentDir }).map((file) => file.path);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sypi-rules-"));
    agentDir = mkdtempSync(join(tmpdir(), "sypi-agent-"));
  });

  it("takes every instruction file in a directory, AGENTS.md leading", () => {
    writeFileSync(join(root, "AGENTS.md"), "agents rule");
    writeFileSync(join(root, "CLAUDE.md"), "claude rule");
    writeFileSync(join(root, "GEMINI.md"), "gemini rule");
    writeFileSync(join(root, "CODEX.md"), "codex rule");
    const found = paths(root);
    expect(found).toContain(join(root, "AGENTS.md"));
    expect(found).toContain(join(root, "CLAUDE.md"));
    expect(found).toContain(join(root, "GEMINI.md"));
    expect(found).toContain(join(root, "CODEX.md"));
    expect(found.indexOf(join(root, "AGENTS.md"))).toBeLessThan(
      found.indexOf(join(root, "CLAUDE.md")),
    );
  });

  it("expands a rules directory into its sorted *.md / *.mdc files", () => {
    const rulesDir = join(root, ".cursor", "rules");
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(join(rulesDir, "b-testing.md"), "write tests first");
    writeFileSync(join(rulesDir, "a-style.mdc"), "prefer tabs");
    writeFileSync(join(rulesDir, "ignore.txt"), "not a rule file");
    const found = paths(root);
    expect(found).toContain(join(rulesDir, "a-style.mdc"));
    expect(found).toContain(join(rulesDir, "b-testing.md"));
    expect(found).not.toContain(join(rulesDir, "ignore.txt"));
    expect(found.indexOf(join(rulesDir, "a-style.mdc"))).toBeLessThan(
      found.indexOf(join(rulesDir, "b-testing.md")),
    );
  });

  it("inlines mirrored files once and empty files never", () => {
    writeFileSync(join(root, "AGENTS.md"), "# shared\nbe careful\n");
    writeFileSync(join(root, "CLAUDE.md"), "# shared\r\nbe careful\r\n");
    writeFileSync(join(root, "GEMINI.md"), "   \n");
    const found = paths(root);
    expect(found).toContain(join(root, "AGENTS.md"));
    expect(found).not.toContain(join(root, "CLAUDE.md"));
    expect(found).not.toContain(join(root, "GEMINI.md"));
  });

  it("walks ancestors nearest-last", () => {
    const leaf = join(root, "a", "b");
    mkdirSync(leaf, { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "root rule");
    writeFileSync(join(leaf, "AGENTS.md"), "leaf rule");
    const found = paths(leaf);
    expect(found.indexOf(join(root, "CLAUDE.md"))).toBeLessThan(
      found.indexOf(join(leaf, "AGENTS.md")),
    );
  });

  it("finds nothing, and throws nothing, in a bare directory", () => {
    expect(paths(root)).toEqual([]);
  });
});
