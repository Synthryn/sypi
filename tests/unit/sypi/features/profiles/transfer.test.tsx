import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExportView } from "../../../../../apps/sypi/src/runtime/profile-transfer.ts";
import { PROFILE_TRANSFER_WARNINGS } from "../../../../../packages/runtime/src/profiles/import-export.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mountProfiles>>;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const portable = (text: string): ExportView["document"] => ({
  format: "sypi-core-profile",
  version: 1,
  appearance: { theme: "dark" },
  instructions: { text },
  skills: {},
});

async function openPage(m: Mounted): Promise<void> {
  await m.actions.run("profile.pick");
  await vi.waitFor(async () => {
    await m.settle();
    expect(m.frame()).toContain("Instructions");
  });
}
/** Presses the button, then waits until `effect` holds: what the press causes, not a pause. */
const press = async (m: Mounted, name: string | RegExp, effect: () => void): Promise<void> => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await vi.waitFor(async () => {
    await m.settle();
    effect();
  });
};

describe("portable export preview", () => {
  it("discloses whether a private sidebar layout is left out", async () => {
    const admin = testAdmin({
      exports: {
        main: {
          document: portable("Be brief."),
          warnings: ["auth-bindings-unbound"],
          omittedPrivateFields: ["appearance.sidebar"],
        },
        alpha: { document: portable("Review first."), warnings: [], omittedPrivateFields: [] },
      },
    });
    const m = await mountProfiles(admin, { columns: 80 });
    await openPage(m);
    await m.keys("e");
    expect(m.frame()).toContain("Portable export preview");
    expect(m.frame()).toContain("Private sidebar layout omitted from portable profile v1");
    await m.keys("{Escape}");
    expect(m.frame()).not.toContain("Private sidebar layout omitted");
    await m.keys("{ArrowDown}");
    await m.keys("e");
    expect(m.frame()).toContain("No private sidebar layout to omit");
    expect(m.frame()).not.toContain("omitted from portable");
  });

  it("Escape while the preview is still loading cancels it and keeps the page", async () => {
    const base = testAdmin();
    let answer: (() => void) | undefined;
    const slow = {
      ...base,
      transfer: {
        ...base.transfer,
        exportPreview: async (id: string) => {
          await new Promise<void>((resolve) => (answer = resolve));
          return base.transfer.exportPreview(id);
        },
      },
    } as typeof base;
    const m = await mountProfiles(slow, { columns: 80 });
    await openPage(m);
    await m.keys("e{Escape}"); // no frame between them: the key must see the read the first one began
    expect(m.frame()).toContain("Instructions");
    answer?.();
    await m.settle();
    expect(m.frame()).toContain("Instructions");
    expect(m.frame()).not.toContain("Review export document");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TITLE=");
  });

  it("shows the warnings before the document, by keyboard and by pointer", async () => {
    const admin = testAdmin({
      exports: {
        main: {
          document: portable(""),
          warnings: ["unsafe-instructions-omitted"],
          omittedPrivateFields: [],
        },
      },
    });
    const m = await mountProfiles(admin, { columns: 80 });
    await openPage(m);
    await m.keys("e");
    expect(m.frame()).toContain("Instructions were omitted");
    expect(m.frame()).toContain("exported instruction text is empty");
    expect(m.frame()).not.toContain("sypi-core-profile");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("sypi-core-profile");
    await press(m, /Close export preview/u, () =>
      expect(m.frame()).not.toContain("sypi-core-profile"),
    );
    await press(m, /Portable export preview/u, () =>
      expect(m.frame()).toContain("Instructions were omitted"),
    );
    expect(m.frame()).not.toContain("sypi-core-profile");
    await press(m, /Review export document/u, () =>
      expect(m.frame()).toContain("sypi-core-profile"),
    );
  });

  it("explains every transfer warning, in words that are settings", async () => {
    const admin = testAdmin({
      exports: {
        main: {
          document: portable("x"),
          warnings: PROFILE_TRANSFER_WARNINGS,
          omittedPrivateFields: [],
        },
      },
    });
    const m = await mountProfiles(admin, { columns: 200 });
    await openPage(m);
    await m.keys("e");
    const frame = m.frame().replace(/\s+/gu, " ");
    for (const phrase of [
      "A followed profile is unavailable. The portable copy uses the resolved fallback settings.",
      "Provider and account bindings are not copied. Choose them separately after import.",
      "Instructions were omitted because they contain a known secret or private path. The exported instruction text is empty.",
      "Skills need rebinding after import; selected names do not install or enable Skills.",
      "Plugin and MCP dependencies are not included in the portable profile. Review and configure them separately.",
      "Permissions and approval authority are not copied. Review and grant permissions separately.",
    ])
      expect(frame).toContain(phrase);
    m.config.set((c) => ({
      ...c,
      profileEditor: { ...c.profileEditor, warnSkills: "Rebind skills yourself." },
    }));
    await m.settle();
    expect(m.frame().replace(/\s+/gu, " ")).toContain("Rebind skills yourself.");
  });
});

function scratch(files: Record<string, string>): Record<string, string> {
  const root = mkdtempSync(join(tmpdir(), "sypi-import-"));
  roots.push(root);
  return Object.fromEntries(
    Object.entries(files).map(([name, text]) => {
      const path = join(root, name);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, text);
      return [name, path];
    }),
  );
}
const typePath = async (m: Mounted, path: string): Promise<void> => {
  await m.keys("i");
  await m.view.user.keyboard(path);
  await m.keys("{Enter}");
};

describe("external import", () => {
  it("previews without committing, cancels, then confirms disabled copies and leaves the file alone", async () => {
    const document = JSON.stringify({
      mcpServers: {
        fixture: {
          command: "/usr/bin/example",
          args: ["--read-only"],
          env: { API_KEY: "synthetic-never-import" },
          custom: true,
        },
      },
      hooks: { preCommit: { command: "/usr/bin/true" } },
    });
    const files = scratch({
      "servers.json": document,
      "instructions.md": "refresh_token=opaque123",
    });
    const admin = testAdmin();
    const m = await mountProfiles(admin, { columns: 120 });
    await openPage(m);

    await typePath(m, files["instructions.md"] ?? "");
    expect(m.frame()).toContain("Nothing committed");
    expect(m.frame()).toContain("secret-like content omitted");
    expect(m.frame()).not.toContain("opaque123");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Import cancelled");

    await typePath(m, files["servers.json"] ?? "");
    const frame = m.frame();
    expect(frame).toContain("Nothing committed");
    expect(frame).toContain("mcpServers.fixture");
    expect(frame).toContain("API_KEY");
    expect(frame).toContain("fixture");
    expect(frame).not.toContain("synthetic-never-import");
    expect(admin.transfer.imported).toEqual([]);
    await m.keys("{Escape}");
    expect(admin.transfer.imported).toEqual([]);

    await typePath(m, files["servers.json"] ?? "");
    await m.keys("{Enter}");
    expect(admin.transfer.imported).toHaveLength(1);
    const made = admin.transfer.imported[0];
    expect(made?.name).toBe("Imported");
    expect(made?.view.servers).toEqual([
      {
        id: "fixture",
        name: "fixture",
        enabled: false,
        transport: { kind: "stdio", command: "/usr/bin/example", argv: ["--read-only"] },
      },
    ]);
    expect(m.frame()).toContain("Imported into the profile “Imported”.");
    expect(m.frame()).toContain("Its MCP servers stay disabled");
    expect(readFileSync(files["servers.json"] ?? "", "utf8")).toBe(document);
    expect(admin.editor.saved("imported")).toBeDefined();
  });

  it("says why a file cannot be imported and lets a corrected path go on", async () => {
    const files = scratch({
      "skills/broken/SKILL.md": "no frontmatter here",
      "notes.md": "Always run the formatter.",
    });
    const m = await mountProfiles(testAdmin(), { columns: 120 });
    await openPage(m);
    await typePath(m, "/definitely/not/here.md");
    expect(m.frame()).toContain("choose a readable instruction file");
    expect(m.frame()).not.toContain("Nothing committed");
    await typePath(m, join(files["skills/broken/SKILL.md"] ?? "", "..", ".."));
    expect(m.frame()).toContain("add valid YAML name");
    await typePath(m, files["notes.md"] ?? "");
    expect(m.frame()).toContain("Nothing committed");
    expect(m.frame()).toContain("instruction file");
  });

  it("the imported profile's name and every preview heading are settings", async () => {
    const files = scratch({ "notes.md": "Always run the formatter." });
    const admin = testAdmin();
    const m = await mountProfiles(admin, { columns: 120 });
    await openPage(m);
    m.config.set((c) => ({
      ...c,
      profileEditor: {
        ...c.profileEditor,
        importName: "Brought in",
        nothingCommitted: "Nothing written yet",
        confirmImport: "Go ahead",
      },
    }));
    await m.settle();
    await typePath(m, files["notes.md"] ?? "");
    expect(m.frame()).toContain("Nothing written yet");
    await press(m, /Go ahead/u, () => expect(admin.transfer.imported[0]?.name).toBe("Brought in"));
  });
});
