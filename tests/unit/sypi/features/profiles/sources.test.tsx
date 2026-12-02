import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mountProfiles>>;

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

const SERVER = { command: "/usr/bin/example", args: ["--read-only"] };
const FILES = {
  home: {
    ".cursor/mcp.json": JSON.stringify({ mcpServers: { files: SERVER } }),
    ".gemini/settings.json": JSON.stringify({
      mcpServers: { web: { httpUrl: "https://example.invalid/mcp" } },
    }),
    ".codex/config.toml": `[mcp_servers.search]\ncommand = "/usr/bin/example"\n`,
  },
  project: {
    ".cursorrules": "Always run the formatter.\nKeep commits small.",
    ".github/copilot-instructions.md": "Prefer small functions.",
    "CLAUDE.md": "token=opaque123456789",
  },
};

/** A home and a project holding other tools' files; returns the admin that scans them. */
function scene(files: { home: Record<string, string>; project: Record<string, string> } = FILES) {
  const base = mkdtempSync(join(tmpdir(), "sypi-sheet-"));
  bases.push(base);
  const roots = { home: join(base, "home"), project: join(base, "project") };
  for (const [root, set] of [
    [roots.home, files.home],
    [roots.project, files.project],
  ] as const) {
    mkdirSync(root, { recursive: true });
    for (const [name, text] of Object.entries(set)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
  }
  return { roots, admin: testAdmin({ roots }) };
}

async function openSheet(m: Mounted): Promise<void> {
  await m.actions.run("profile.pick");
  await vi.waitFor(
    async () => {
      await m.settle();
      expect(m.frame()).toContain("Instructions");
    },
    { timeout: 10_000 },
  );
  await m.keys("o");
  // The scan reads files: wait for its result, a sheet or a notice.
  await vi.waitFor(
    async () => {
      await m.settle();
      expect(m.frame()).toMatch(/Found in other tools|No other tool/u);
    },
    { timeout: 10_000 },
  );
}

describe("import sheet from other tools", () => {
  it("lists what each tool left, previews it, and imports only what is checked, disabled", async () => {
    const { roots, admin } = scene();
    const m = await mountProfiles(admin, { columns: 120 });
    await openSheet(m);
    const listed = m.frame();
    for (const text of ["Cursor", "files", ".cursorrules", "Gemini CLI", "web", "Codex CLI"])
      expect(listed).toContain(text);
    expect(listed).toContain("GitHub Copilot");
    expect(listed).toContain("☐");
    expect(listed).not.toContain("☑");
    expect(listed).toContain("+ command: /usr/bin/example --read-only");
    expect(admin.transfer.imported).toEqual([]);

    await m.keys(" ");
    expect(m.frame()).toContain("☑");
    expect(m.frame()).toContain("1 chosen");
    await m.keys("{ArrowDown}");
    await m.keys(" ");
    expect(m.frame()).toContain("+ Always run the formatter.");
    expect(m.frame()).toContain("2 chosen");
    await m.keys("{Enter}");

    expect(admin.transfer.imported).toHaveLength(1);
    const made = admin.transfer.imported[0];
    expect(made?.serve).toBe(false);
    expect(made?.view.servers.map((s) => [s.id, s.enabled])).toEqual([["files", false]]);
    expect(made?.view.document.instructions.text).toBe(
      "Always run the formatter.\nKeep commits small.",
    );
    expect(m.frame()).toContain("nothing is turned on");
    expect(readFileSync(join(roots.project, ".cursorrules"), "utf8")).toContain("formatter");
  });

  it("a blocked item shows why and cannot be checked; nothing checked imports nothing", async () => {
    const { admin } = scene();
    const m = await mountProfiles(admin, { columns: 120 });
    await openSheet(m);
    await m.keys("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
    await m.keys(" ");
    expect(m.frame()).toContain("⊘");
    expect(m.frame()).toContain("secret-like content omitted");
    expect(m.frame()).not.toContain("opaque123456789");
    expect(m.frame()).toContain("0 chosen");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Check at least one item");
    expect(admin.transfer.imported).toEqual([]);
  });

  it("Esc leaves the sheet and imports nothing", async () => {
    const { admin } = scene();
    const m = await mountProfiles(admin, { columns: 120 });
    await openSheet(m);
    await m.keys(" ");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Import cancelled");
    expect(m.frame()).not.toContain("Found in other tools");
    expect(admin.transfer.imported).toEqual([]);
  });

  it("says so when no other tool left anything", async () => {
    const { admin } = scene({ home: {}, project: {} });
    const m = await mountProfiles(admin, { columns: 120 });
    await openSheet(m);
    expect(m.frame()).toContain("No other tool's MCP servers");
  });

  it("shows a bare command resolved on the PATH and imports it disabled; a missing one is blocked", async () => {
    const bin = realpathSync(mkdtempSync(join(tmpdir(), "sypi-bin-")));
    bases.push(bin);
    writeFileSync(join(bin, "npx"), "#!/bin/sh\n", { mode: 0o755 });
    const { roots } = scene({
      home: {
        ".cursor/mcp.json": JSON.stringify({
          mcpServers: {
            fetch: { command: "npx", args: ["-y", "fetch-server"] },
            lost: { command: "uvx", args: ["lost-server"] },
          },
        }),
      },
      project: {},
    });
    const admin = testAdmin({ roots: { ...roots, path: bin } });
    const m = await mountProfiles(admin, { columns: 120 });
    await openSheet(m);
    expect(m.frame()).toContain(`+ command: npx -> ${join(bin, "npx")} -y fetch-server`);
    await m.keys("{ArrowDown}");
    expect(m.frame()).toContain("uvx: not found on PATH");
    await m.keys("{ArrowUp}");
    await m.keys(" ");
    await m.keys("{Enter}");
    const made = admin.transfer.imported[0];
    expect(made?.view.servers.map((s) => [s.id, s.enabled, s.transport])).toEqual([
      ["fetch", false, { kind: "stdio", command: join(bin, "npx"), argv: ["-y", "fetch-server"] }],
    ]);
  });

  it("the marks and the preview length are settings", async () => {
    const { admin } = scene();
    const m = await mountProfiles(admin, { columns: 120 });
    await openSheet(m);
    await m.keys("{ArrowDown}");
    expect(m.frame()).toContain("+ Keep commits small.");
    m.settings.set(SETTINGS.get("importSheet.previewLines") as never, 1);
    m.settings.set(SETTINGS.get("importSheet.uncheckedMark") as never, "( )");
    m.settings.set(SETTINGS.get("importSheet.addedMark") as never, ">");
    await m.settle();
    const frame = m.frame();
    expect(frame).toContain("( )");
    expect(frame).toContain("> Always run the formatter.");
    expect(frame).not.toContain("Keep commits small.");
    expect(frame).toContain("1 more lines");
  });
});
