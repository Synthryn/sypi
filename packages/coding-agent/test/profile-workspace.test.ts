import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { ProfileWorkspaceComponent } from "../src/modes/interactive/components/profile-workspace.ts";
import {
  readProfileDocument,
  readProfileState,
  writeProfileDocument,
} from "../src/core/profile.ts";
import { bootstrapStartupSettings, seedStartupProfiles } from "../src/core/startup-bootstrap.ts";

let agentDir: string;

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "sypi-profiles-"));
  mkdirSync(join(agentDir, "profiles"));
  writeProfileDocument(agentDir, "personal", { model: "provider/personal" });
  initTheme("dark", true);
});

afterEach(() => rmSync(agentDir, { recursive: true, force: true }));

function workspace(onUse = vi.fn<(name: string) => void>()): ProfileWorkspaceComponent {
  return new ProfileWorkspaceComponent({
    agentDir,
    activeProfile: () => "personal",
    onUse,
    onNotice: () => {},
    onClose: () => {},
    now: () => new Date("2026-08-01T00:00:00.000Z"),
  });
}

function renderContext(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => current,
  };
  return current;
}

/** Drop ANSI color escapes so row content can be asserted on plain text. */
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const strip = (text: string): string => text.replace(ANSI_ESCAPE, "");

/** Every facet the inspector summarizes, plus keys it must leave to the raw editor. */
const RICH_PROFILE = {
  $schema: "https://synthryn.com/sypi/profile.schema.json",
  description: "your own machine - loose permissions, memory learns as you go",
  model: "provider/frontier",
  effort: "high",
  permissions: "personal",
  approval: { posture: "suggest" },
  sandbox: { mode: "shadow" },
  memory: { aggressiveness: "high", autoCapture: true, reSearch: true },
  scope: { maxFiles: 12, maxLines: 600 },
  statusline: { contextMeter: true },
  verify: { doneGate: true },
} as const;

describe("ProfileWorkspaceComponent", () => {
  it.each([20, 80, 160])("keeps the profile route usable at %i columns", (width) => {
    const component = workspace();
    expect(component.render(width).join("\n")).toContain("profiles");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    for (const character of "work") component.handleInput(character);
    component.handleInput("\r");
    expect(component.render(width).join("\n")).toContain("profile · work");
  });

  it("keeps a profile sidebar beside a provenance inspector on wide terminals", () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work", permissions: "work" });
    const component = workspace();
    const output = strip(component.render(160).join("\n"));

    expect(output).toContain("personal");
    expect(output).toContain("effective profile (global or trusted project pin)");
    expect(output).toMatch(/model\s+provider\/personal/);

    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    expect(strip(component.render(160).join("\n"))).toContain("new profile");
  });

  it("shows familiar labels for bundled profiles while preserving their ids", () => {
    seedStartupProfiles(agentDir);
    const component = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => "trusted",
      onUse: () => {},
      onNotice: () => {},
      onClose: () => {},
    });
    const output = strip(component.render(160).join("\n"));

    expect(output).toContain("Personal (active)");
    expect(output).toContain("Work");
    expect(output).toContain("Research");
    expect(output).toContain("Locked down");
    expect(output).not.toContain("trusted (active)");
  });

  it("confines the profile list to the sidebar so long descriptions cannot cross into the inspector", () => {
    writeProfileDocument(agentDir, "work", {
      description:
        "a very long profile description that previously rendered at full width and pushed the pane separator into the inspector column",
    });
    const component = workspace();
    const lines = component.render(100).map(strip);
    const bodyLines = lines.filter((line) => line.includes("│"));
    expect(bodyLines.length).toBeGreaterThan(0);
    // sidebar width at 100 columns is 40; the separator sits right after it
    // on every row — a drifting index means list text bled between panes.
    for (const line of bodyLines) {
      expect(line.indexOf("│")).toBe(41);
    }
  });

  it("leads the inspector with what a person picks a profile on", () => {
    writeProfileDocument(agentDir, "personal", RICH_PROFILE);
    const output = strip(workspace().render(160).join("\n"));

    expect(output).toContain("your own machine - loose permissions, memory learns as you go");
    expect(output).toMatch(/model\s+provider\/frontier · high effort/u);
    expect(output).toMatch(/permissions\s+personal rules · suggest approvals · shadow sandbox/u);
    expect(output).toMatch(
      /memory\s+high aggressiveness · captures as you go · re-searches after compaction/u,
    );
    expect(output).toMatch(/changes\s+up to 12 files, 600 lines per change/u);
  });

  it("shows the selected memory aggressiveness level", () => {
    writeProfileDocument(agentDir, "personal", {
      description: "remember everything useful",
      memory: { aggressiveness: "max" },
    });
    const output = strip(workspace().render(160).join("\n"));

    expect(output).toMatch(/memory\s+max aggressiveness/u);
  });

  it.each([80, 160])(
    "drops machine-only profile fields at %i columns and keeps the raw document one action away",
    (width) => {
      writeProfileDocument(agentDir, "personal", RICH_PROFILE);
      const lines = workspace().render(width).map(strip);
      const output = lines.join("\n");

      expect(output).toContain("your own machine");
      expect(output).toContain("edit profile shows the raw JSON");
      // Two stored keys (statusline, verify) are not summarized; $schema is not
      // a setting and never counts toward the tally.
      expect(output).toContain("+2 more");
      expect(output).not.toContain("$schema");
      expect(output).not.toContain("raw.githubusercontent.com");

      const separator = width < 100 ? 33 : 57;
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      for (const line of lines.filter((entry) => entry.includes("│")))
        expect(line.indexOf("│")).toBe(separator);
    },
  );

  it("names a deliberately closed posture rather than reporting a session default", () => {
    writeProfileDocument(agentDir, "personal", {
      description: "someone else's codebase",
      memory: { autoCapture: false, dream: false, reSearch: false },
    });
    const output = strip(workspace().render(160).join("\n"));

    expect(output).toMatch(/memory\s+off - nothing captured/u);
    expect(output).toMatch(/model\s+session default/u);
    expect(output).toMatch(/permissions\s+session default/u);
    expect(output).not.toContain("changes");
  });

  it("shows only the selected profile's stored facts in the inspector", () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work", permissions: "work" });
    const component = workspace();
    component.handleInput("\u001b[B");
    const output = strip(component.render(160).join("\n"));

    expect(output).toContain("stored global profile");
    expect(output).toMatch(/model\s+provider\/work/);
    expect(output).toContain("permissions  work");
  });

  it("creates, duplicates, and retires profiles through one focused route", () => {
    const component = workspace();
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    for (const character of "work") component.handleInput(character);
    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    expect(readdirSync(join(agentDir, "profiles"))).toContain("work-2.json");
    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    component.handleInput("\r");
    expect(
      readdirSync(join(agentDir, "profiles")).some((entry) => entry.startsWith("work-2.json.bak-")),
    ).toBe(true);
  });

  it("explains blank creation and saves the current profile as a new copy", () => {
    const component = workspace();
    component.handleInput("\u001b[B");
    expect(strip(component.render(120).join("\n"))).toContain("create profile");
    component.handleInput("\r");
    expect(strip(component.render(120).join("\n"))).toContain(
      "unset settings inherit the defaults",
    );
    component.handleInput("\u001b");

    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    for (const character of "snapshot") component.handleInput(character);
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "snapshot")).toEqual({ model: "provider/personal" });
  });

  it("duplicates through the safe clone core API and reports omitted state", () => {
    writeProfileDocument(agentDir, "personal", {
      model: "provider/personal",
      futureSetting: { enabled: true },
      credential: "do-not-copy",
      nested: { keep: true, runtimeState: { pid: 12 } },
    });
    const onNotice = vi.fn<(message: string, level: "info" | "warning" | "error") => void>();
    const component = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => "personal",
      onUse: () => {},
      onNotice,
      onClose: () => {},
    });

    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "personal-2")).toEqual({
      model: "provider/personal",
      futureSetting: { enabled: true },
      nested: { keep: true },
    });
    expect(onNotice).toHaveBeenCalledWith(
      "profile: duplicated personal to personal-2; omitted 2 credential or live runtime fields",
      "info",
    );
  });

  it("skips duplicate collisions and preserves unknown profile fields", () => {
    writeProfileDocument(agentDir, "personal-2", { existing: true });
    writeProfileDocument(agentDir, "personal", {
      model: "provider/personal",
      unknownSetting: { enabled: true },
    });
    const component = workspace();

    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(readdirSync(join(agentDir, "profiles"))).toContain("personal-3.json");
    expect(readProfileDocument(agentDir, "personal-2")).toEqual({ existing: true });
    expect(readProfileDocument(agentDir, "personal-3")).toEqual({
      model: "provider/personal",
      unknownSetting: { enabled: true },
    });
  });

  it("rejects create collisions without changing the existing profile", () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work", unknown: "kept" });
    const onNotice = vi.fn<(message: string, level: "info" | "warning" | "error") => void>();
    const component = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => "personal",
      onUse: () => {},
      onNotice,
      onClose: () => {},
    });

    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    for (const character of "work") component.handleInput(character);
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "work")).toEqual({
      model: "provider/work",
      unknown: "kept",
    });
    expect(onNotice).toHaveBeenCalledWith(
      "profile: use a unique name with letters, digits, dot, dash, or underscore",
      "warning",
    );
  });

  it("reports malformed duplicate sources without creating a profile", () => {
    writeFileSync(join(agentDir, "profiles", "personal.json"), "{ malformed", "utf8");
    const onNotice = vi.fn<(message: string, level: "info" | "warning" | "error") => void>();
    const component = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => "personal",
      onUse: () => {},
      onNotice,
      onClose: () => {},
    });

    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(readdirSync(join(agentDir, "profiles"))).toEqual(["personal.json"]);
    expect(onNotice).toHaveBeenCalledWith(
      "profile: cannot duplicate personal; repair its JSON before trying again",
      "error",
    );
  });

  it("duplicates and retires profiles through pointer actions", async () => {
    const component = workspace();
    const pickerRegions: RenderedRegion[] = [];
    component.render(80, renderContext(pickerRegions));
    pickerRegions
      .find((region) => region.id === "select-item-0")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });

    const editorRegions: RenderedRegion[] = [];
    component.render(80, renderContext(editorRegions));
    const duplicate = editorRegions.find((region) => region.id === "select-item-1");
    expect(duplicate).toBeDefined();
    duplicate?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(readdirSync(join(agentDir, "profiles"))).toContain("personal-2.json");

    const duplicateEditorRegions: RenderedRegion[] = [];
    component.render(80, renderContext(duplicateEditorRegions));
    const remove = duplicateEditorRegions.find((region) => region.id === "select-item-2");
    expect(remove).toBeDefined();
    remove?.handlePointer({ kind: "activate", column: 0, row: 0 });

    const confirmationRegions: RenderedRegion[] = [];
    component.render(80, renderContext(confirmationRegions));
    const confirm = confirmationRegions.find((region) => region.id === "select-item-0");
    expect(confirm).toBeDefined();
    confirm?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await Promise.resolve();
    expect(readdirSync(join(agentDir, "profiles"))).not.toContain("personal-2.json");
    expect(
      readdirSync(join(agentDir, "profiles")).some((entry) =>
        entry.startsWith("personal-2.json.bak-"),
      ),
    ).toBe(true);
  });

  it("uses the same selected profile action for keyboard confirmation", async () => {
    const onUse = vi.fn<(name: string) => void>();
    const component = workspace(onUse);
    component.handleInput("\r");
    component.handleInput("\r");
    await Promise.resolve();
    expect(onUse).toHaveBeenCalledWith("personal");
  });

  it("uses selected profile through pointer activation as keyboard does", async () => {
    const onUse = vi.fn<(name: string) => void>();
    const component = workspace(onUse);
    const pickerRegions: RenderedRegion[] = [];
    component.render(80, renderContext(pickerRegions));
    const profile = pickerRegions.find((region) => region.id === "select-item-0");
    expect(profile).toBeDefined();
    profile?.handlePointer({ kind: "activate", column: 0, row: 0 });

    const editorRegions: RenderedRegion[] = [];
    component.render(80, renderContext(editorRegions));
    const use = editorRegions.find((region) => region.id === "select-item-0");
    expect(use).toBeDefined();
    use?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await Promise.resolve();
    expect(onUse).toHaveBeenCalledWith("personal");
  });

  it("shows and applies bundled launch profiles through Settings by keyboard and pointer", async () => {
    const projectDir = join(agentDir, "project");
    mkdirSync(projectDir);
    bootstrapStartupSettings(projectDir, agentDir);
    expect(readdirSync(join(agentDir, "profiles")).toSorted()).toEqual([
      "cautious.json",
      "focused.json",
      "locked.json",
      "personal.json",
      "trusted.json",
    ]);

    const applied: string[] = [];
    const onUse = async (): Promise<void> => {
      applied.push(bootstrapStartupSettings(projectDir, agentDir).profileName);
    };
    const keyboard = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => readProfileState(agentDir).activeProfile ?? "trusted",
      onUse,
      onNotice: () => {},
      onClose: () => {},
    });
    // the picker truncates long descriptions to the column width
    expect(keyboard.render(120).join("\n")).toContain("Locked down");
    keyboard.handleInput("\u001b[A");
    keyboard.handleInput("\u001b[A");
    keyboard.handleInput("\r");
    keyboard.handleInput("\r");
    await Promise.resolve();
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "locked" });
    expect(applied).toEqual(["locked"]);

    const pointer = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => readProfileState(agentDir).activeProfile ?? "trusted",
      onUse,
      onNotice: () => {},
      onClose: () => {},
    });
    const pickerRegions: RenderedRegion[] = [];
    pointer.render(120, renderContext(pickerRegions));
    const focused = pickerRegions.find((region) => region.id === "select-item-1");
    expect(focused).toBeDefined();
    focused?.handlePointer({ kind: "activate", column: 0, row: 0 });

    const editorRegions: RenderedRegion[] = [];
    pointer.render(120, renderContext(editorRegions));
    const use = editorRegions.find((region) => region.id === "select-item-0");
    expect(use).toBeDefined();
    use?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await Promise.resolve();
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "focused" });
    expect(applied).toEqual(["locked", "focused"]);
  });

  it("edits arbitrary profile settings through the same keyboard and pointer route", () => {
    const component = workspace();
    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    for (let index = 0; index < 64; index += 1) component.handleInput("\u007f");
    for (const character of '{"settings":{"theme":"maple"}}') component.handleInput(character);
    component.handleInput("\r");
    expect(readProfileDocument(agentDir, "personal")).toEqual({ settings: { theme: "maple" } });

    const pointerComponent = workspace();
    const pickerRegions: RenderedRegion[] = [];
    pointerComponent.render(80, renderContext(pickerRegions));
    pickerRegions
      .find((region) => region.id === "select-item-0")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    const editorRegions: RenderedRegion[] = [];
    pointerComponent.render(80, renderContext(editorRegions));
    const edit = editorRegions.find((region) => region.id === "select-item-3");
    expect(edit).toBeDefined();
    edit?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(pointerComponent.render(80).join("\n")).toContain("edit JSON object");
  });

  it("opens the typed profile field browser and persists a scalar setting", () => {
    const component = workspace();
    component.handleInput("\r");
    for (let index = 0; index < 4; index += 1) component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(strip(component.render(100).join("\n"))).toContain("profile · personal · settings");
    expect(component.render(20).every((line) => visibleWidth(line) <= 20)).toBe(true);
    for (const character of "compaction.autoCompact") component.handleInput(character);
    component.handleInput("\r");
    expect(strip(component.render(80).join("\n"))).toContain("inherit");
    expect(strip(component.render(80).join("\n"))).toContain("on");
    component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "personal")).toEqual({
      model: "provider/personal",
      compaction: { autoCompact: true },
    });
    component.handleInput("\u001b");
    expect(strip(component.render(80).join("\n"))).toContain("profile · personal");
  });

  it("rejects non-object JSON edits without changing the profile", () => {
    const onNotice = vi.fn<(message: string) => void>();
    const component = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => "personal",
      onUse: () => {},
      onNotice,
      onClose: () => {},
    });
    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    for (let index = 0; index < 64; index += 1) component.handleInput("\u007f");
    for (const character of "[]") component.handleInput(character);
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "personal")).toEqual({ model: "provider/personal" });
    expect(onNotice).toHaveBeenCalledWith("profile JSON must be an object", "error");
    // The draft survives the failed submit so the next Enter can retry.
    expect(strip(component.render(80).join("\n"))).toContain("[");
  });

  it("rejects declared profile values outside their schema", () => {
    const onNotice = vi.fn<(message: string) => void>();
    const component = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => "personal",
      onUse: () => {},
      onNotice,
      onClose: () => {},
    });
    component.handleInput("\r");
    for (let index = 0; index < 3; index += 1) component.handleInput("\u001b[B");
    component.handleInput("\r");
    for (let index = 0; index < 64; index += 1) component.handleInput("\u007f");
    for (const character of '{"memory":{"aggressiveness":"turbo"}}') {
      component.handleInput(character);
    }
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "personal")).toEqual({ model: "provider/personal" });
    expect(onNotice).toHaveBeenCalledWith(
      expect.stringContaining("profile JSON memory.aggressiveness"),
      "error",
    );
  });

  it("moves an active profile to a successor when keyboard confirmation deletes it", async () => {
    writeProfileDocument(agentDir, "work", {});
    const onNotice = vi.fn<(message: string) => void>();
    const onUse = vi.fn<(name: string) => void>();
    const component = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => "personal",
      onUse,
      onNotice,
      onClose: () => {},
    });
    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    component.handleInput("\r");
    await Promise.resolve();
    expect(readdirSync(join(agentDir, "profiles"))).not.toContain("personal.json");
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "work" });
    expect(onUse).toHaveBeenCalledWith("work");
    expect(onNotice).toHaveBeenCalledWith(
      expect.stringContaining("profile: deleted personal"),
      "info",
    );
  });

  it("uses the same active-profile deletion path through pointer activation", async () => {
    writeProfileDocument(agentDir, "work", {});
    const onUse = vi.fn<(name: string) => void>();
    const component = workspace(onUse);
    const pickerRegions: RenderedRegion[] = [];
    component.render(80, renderContext(pickerRegions));
    pickerRegions
      .find((region) => region.id === "select-item-0")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });

    const editorRegions: RenderedRegion[] = [];
    component.render(80, renderContext(editorRegions));
    editorRegions
      .find((region) => region.id === "select-item-2")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });

    const confirmationRegions: RenderedRegion[] = [];
    component.render(80, renderContext(confirmationRegions));
    confirmationRegions
      .find((region) => region.id === "select-item-0")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    await Promise.resolve();

    expect(readdirSync(join(agentDir, "profiles"))).not.toContain("personal.json");
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "work" });
    expect(onUse).toHaveBeenCalledWith("work");
  });

  it("reports a trusted project pin after global profile selection reloads", async () => {
    writeProfileDocument(agentDir, "work", {});
    const onNotice = vi.fn<(message: string) => void>();
    const component = new ProfileWorkspaceComponent({
      agentDir,
      activeProfile: () => "pinned",
      onUse: () => {},
      onNotice,
      onClose: () => {},
    });
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    component.handleInput("\r");
    await Promise.resolve();
    expect(onNotice).toHaveBeenCalledWith(
      "profile: work saved; effective profile remains pinned due to project profile pin",
      "warning",
    );
  });
});
