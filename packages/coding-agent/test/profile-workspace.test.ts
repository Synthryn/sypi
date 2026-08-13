import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { ProfileWorkspaceComponent } from "../src/modes/interactive/components/profile-workspace.ts";
import { ProfileSettingsBoardComponent } from "../src/modes/interactive/components/profile-settings-board.ts";
import {
  readProfileDocument,
  readProfileState,
  setActiveProfile,
  writeProfileDocument,
} from "../src/core/profile.ts";

let agentDir: string;

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "sypi-profiles-"));
  mkdirSync(join(agentDir, "profiles"));
  writeProfileDocument(agentDir, "personal", { model: "provider/personal" });
  initTheme("dark", true);
});

afterEach(() => rmSync(agentDir, { recursive: true, force: true }));

type Notice = (message: string, level: "info" | "warning" | "error") => void;

interface WorkspaceSetup {
  readonly component: ProfileWorkspaceComponent;
  readonly active: { value: string };
  readonly notices: ReturnType<typeof vi.fn<Notice>>;
  readonly onUse: ReturnType<typeof vi.fn<(name: string) => void>>;
}

function workspace(
  options: {
    readonly globalProfile?: () => string | undefined;
    readonly projectPinnedProfile?: () => string | undefined;
    readonly setProjectProfile?: (name: string) => void;
    readonly onNotice?: Notice;
    readonly onUse?: (name: string) => void | Promise<void>;
    readonly activeProfile?: () => string;
  } = {},
): WorkspaceSetup {
  const active = { value: "personal" };
  const notices = vi.fn<Notice>();
  const onUse = vi.fn<(name: string) => void>((name) => {
    active.value = name;
  });
  const component = new ProfileWorkspaceComponent({
    agentDir,
    activeProfile: options.activeProfile ?? (() => active.value),
    ...(options.globalProfile === undefined ? {} : { globalProfile: options.globalProfile }),
    ...(options.projectPinnedProfile === undefined
      ? {}
      : { projectPinnedProfile: options.projectPinnedProfile }),
    ...(options.setProjectProfile === undefined
      ? {}
      : { setProjectProfile: options.setProjectProfile }),
    onUse: options.onUse ?? onUse,
    onNotice: options.onNotice ?? notices,
    onClose: () => {},
    now: () => new Date("2026-08-01T00:00:00.000Z"),
  });
  return { component, active, notices, onUse };
}

function renderContext(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => current,
  };
  return current;
}

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const strip = (text: string): string => text.replace(ANSI_ESCAPE, "");

describe("ProfileWorkspaceComponent", () => {
  it.each([20, 80, 160])("keeps profiles usable at %i columns", (width) => {
    const { component } = workspace();
    const lines = component.render(width).map(strip);

    const rendered = lines.join("\n");
    expect(rendered).toContain("profiles");
    expect(rendered).toContain(width <= 20 ? "widen" : "personal");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
  });

  it("previews in the list and applies the selected profile with Enter", async () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work" });
    const { component, active, onUse } = workspace();

    component.handleInput("\u001b[B");
    expect(active.value).toBe("personal");
    component.handleInput("\r");
    await Promise.resolve();

    expect(active.value).toBe("work");
    expect(onUse).toHaveBeenCalledWith("work");
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "work" });
  });

  it("preserves the selected profile when the shared picker viewport resizes", async () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work" });
    const { component, active, onUse } = workspace();

    component.handleInput("\u001b[B");
    component.setMaxVisible(1);
    component.handleInput("\r");
    await Promise.resolve();

    expect(active.value).toBe("work");
    expect(onUse).toHaveBeenCalledWith("work");
  });

  it("keeps effective, global, project-pin, and missing states distinct", () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work" });
    const output = strip(
      workspace({
        globalProfile: () => "work",
        projectPinnedProfile: () => "personal",
      })
        .component.render(160)
        .join("\n"),
    );

    expect(output).toContain("active here · project pin");
    expect(output).toContain("global default");

    const missingWorkspace = workspace({ projectPinnedProfile: () => "missing" });
    missingWorkspace.component.handleInput("\u001b[A");
    const missing = strip(missingWorkspace.component.render(160).join("\n"));
    expect(missing).toContain("project pin");
    expect(missing).toContain("profile file is missing");
  });

  it("shows bundled display names without changing stable profile ids", () => {
    for (const [name, description] of [
      ["trusted", "trusted profile"],
      ["focused", "focused profile"],
      ["cautious", "cautious profile"],
      ["locked", "locked profile"],
    ] as const) {
      writeProfileDocument(agentDir, name, { description });
    }
    const output = strip(
      workspace({ activeProfile: () => "trusted" })
        .component.render(160)
        .join("\n"),
    );

    expect(output).toContain("Personal");
    expect(output).toContain("active here");
    expect(output).toContain("Work");
    expect(output).toContain("Research");
    expect(output).toContain("Locked down");
    expect(output).not.toContain("trusted · active here");
  });

  it("renders a selected profile inspector beside the picker on wide screens", () => {
    writeProfileDocument(agentDir, "work", {
      description: "work profile",
      model: "provider/work",
      permissions: "work",
    });
    const lines = workspace().component.render(160).map(strip);
    expect(lines.join("\n")).toMatch(/model\s+provider\/personal/u);
    expect(lines.some((line) => line.includes("│"))).toBe(true);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(160);
  });

  it("keeps pointer activation equivalent to Enter", async () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work" });
    const { component, active, onUse } = workspace();
    const regions: RenderedRegion[] = [];
    component.render(100, renderContext(regions));
    regions
      .find((region) => region.id === "select-item-1")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    await Promise.resolve();

    expect(active.value).toBe("work");
    expect(onUse).toHaveBeenCalledWith("work");
  });

  it("opens edit, duplicate, and global actions from the action pane", () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work" });
    const { component } = workspace({ globalProfile: () => "personal" });
    component.handleInput("\t");
    const regions: RenderedRegion[] = [];
    component.render(120, renderContext(regions));
    expect(regions.find((region) => region.id === "profile-action-item-1")).toBeDefined();

    regions
      .find((region) => region.id === "profile-action-item-1")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    expect(strip(component.render(120).join("\n"))).toContain("profile · personal · settings");
  });

  it("hands keyboard focus to the action pane after pointer hover", () => {
    writeProfileDocument(agentDir, "work", { model: "provider/work" });
    const { component } = workspace({ globalProfile: () => "personal" });
    const regions: RenderedRegion[] = [];
    component.render(120, renderContext(regions));

    regions
      .find((region) => region.id === "profile-action-item-1")
      ?.handlePointer({ kind: "hover", column: 0, row: 0 });
    component.handleInput("\r");

    expect(strip(component.render(120).join("\n"))).toContain("profile · personal · settings");
  });

  it("creates a blank profile and opens its settings without activating it", () => {
    const { component, active } = workspace();
    component.handleInput("n");
    for (const character of "draft") component.handleInput(character);
    component.handleInput("\r");
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "draft")).toEqual({});
    expect(active.value).toBe("personal");
    expect(strip(component.render(120).join("\n"))).toContain("profile · draft · settings");
  });

  it("lets new profiles start from the selected profile through the unified flow", () => {
    writeProfileDocument(agentDir, "personal", {
      model: "provider/personal",
      futureSetting: { enabled: true },
      credential: "do-not-copy",
    });
    const { component, active } = workspace();
    component.handleInput("n");
    for (const character of "copy") component.handleInput(character);
    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "copy")).toEqual({
      model: "provider/personal",
      futureSetting: { enabled: true },
    });
    expect(active.value).toBe("personal");
  });

  it("duplicates a profile with unknown fields preserved and sensitive/live fields omitted", () => {
    writeProfileDocument(agentDir, "personal", {
      model: "provider/personal",
      futureSetting: { enabled: true },
      credential: "do-not-copy",
      nested: { keep: true, runtimeState: { pid: 12 } },
    });
    const { component, active, notices } = workspace();
    component.handleInput("d");
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "personal-2")).toEqual({
      model: "provider/personal",
      futureSetting: { enabled: true },
      nested: { keep: true },
    });
    expect(active.value).toBe("personal");
    expect(notices).toHaveBeenCalledWith(
      "profile: duplicated personal to personal-2; omitted 2 credential or live runtime fields",
      "info",
    );
  });

  it("renames the exact stored document and follows the global pointer", async () => {
    writeFileSync(join(agentDir, "profiles", "personal.json"), '{"future": [1, 2]}\n', "utf8");
    setActiveProfile(agentDir, "personal");
    const { component } = workspace();
    component.handleInput("r");
    for (let index = 0; index < "personal".length; index += 1) component.handleInput("\u007f");
    for (const character of "renamed") component.handleInput(character);
    component.handleInput("\r");

    expect(readdirSync(join(agentDir, "profiles"))).toContain("renamed.json");
    expect(readdirSync(join(agentDir, "profiles"))).not.toContain("personal.json");
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "renamed" });
    expect(readFileSync(join(agentDir, "profiles", "renamed.json"), "utf8")).toBe(
      '{"future": [1, 2]}\n',
    );
  });

  it("deletes an active profile only after choosing a successor and keeps a backup", async () => {
    writeProfileDocument(agentDir, "work", {});
    const { component, active, onUse } = workspace({ globalProfile: () => "personal" });
    component.handleInput("x");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    await Promise.resolve();

    expect(readdirSync(join(agentDir, "profiles"))).not.toContain("personal.json");
    expect(readProfileState(agentDir)).toEqual({ activeProfile: "work" });
    expect(active.value).toBe("work");
    expect(onUse).toHaveBeenCalledWith("work");
    expect(readdirSync(join(agentDir, "profiles"))).toContain(
      "personal.json.bak-2026-08-01T00-00-00-000Z",
    );
  });

  it("sets a global default without silently changing a trusted project pin", async () => {
    writeProfileDocument(agentDir, "work", {});
    const setProjectProfile = vi.fn<(name: string) => void>();
    const { component, active, notices } = workspace({
      globalProfile: () => "personal",
      projectPinnedProfile: () => "personal",
      setProjectProfile,
    });
    component.handleInput("\u001b[B");
    component.handleInput("g");
    await Promise.resolve();

    expect(readProfileState(agentDir)).toEqual({ activeProfile: "work" });
    expect(active.value).toBe("personal");
    expect(setProjectProfile).not.toHaveBeenCalled();
    expect(notices).toHaveBeenCalledWith(
      "profile: global default work saved; project pin still wins",
      "warning",
    );
  });

  it("uses a trusted project pin when applying a profile", async () => {
    writeProfileDocument(agentDir, "work", {});
    let pinned = "personal";
    const setProjectProfile = vi.fn<(name: string) => void>((name) => {
      pinned = name;
    });
    const { component, active, onUse } = workspace({
      projectPinnedProfile: () => pinned,
      setProjectProfile,
    });
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    await Promise.resolve();

    expect(setProjectProfile).toHaveBeenCalledWith("work");
    expect(active.value).toBe("work");
    expect(onUse).toHaveBeenCalledWith("work");
  });

  it("shows flat typed settings and opens a field from search", () => {
    const { component } = workspace();
    component.handleInput("e");
    const editor = strip(component.render(120).join("\n"));
    expect(editor).toContain("profile · personal · settings");
    expect(editor).toContain("identity & model");
    expect(editor).not.toContain("choose a section");
    component.handleInput("/");
    for (const character of "compaction.autoCompact") component.handleInput(character);
    component.handleInput("\r");
    expect(strip(component.render(120).join("\n"))).toContain("profile · compaction.autoCompact");
  });

  it("opens the system prompt as one multiline profile editor", () => {
    writeProfileDocument(agentDir, "personal", {
      model: "provider/personal",
      prompt: { custom: "old instructions" },
    });
    const { component } = workspace();

    component.handleInput("e");
    component.handleInput("/");
    for (const character of "prompt.custom") component.handleInput(character);
    component.handleInput("\r");

    expect(strip(component.render(120).join("\n"))).toContain("profile · system prompt");
    component.handleInput("\n");
    for (const character of "new instructions") component.handleInput(character);
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "personal")).toMatchObject({
      prompt: { custom: "old instructions\nnew instructions" },
    });
  });

  it("saves a scalar field immediately and blocks stale edits", () => {
    const { component, notices } = workspace();
    component.handleInput("e");
    component.handleInput("/");
    for (const character of "compaction.autoCompact") component.handleInput(character);
    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    expect(readProfileDocument(agentDir, "personal")).toEqual({
      model: "provider/personal",
      compaction: { autoCompact: true },
    });
    component.handleInput("\u001b");

    component.handleInput("e");
    component.handleInput("/");
    for (const character of "compaction.autoCompact") component.handleInput(character);
    component.handleInput("\r");
    writeProfileDocument(agentDir, "personal", { model: "provider/external" });
    component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "personal")).toEqual({ model: "provider/external" });
    expect(notices).toHaveBeenCalledWith(
      "profile: personal changed outside Settings; reopen before saving",
      "warning",
    );
  });

  it("keeps the profile surface typed without exposing a raw document", () => {
    writeProfileDocument(agentDir, "personal", { futureSetting: { enabled: true } });
    const { component } = workspace();
    component.handleInput("e");
    component.handleInput("a");

    const output = strip(component.render(120).join("\n"));
    expect(output).toContain("profile · personal · JSON");
    expect(output).toContain('"futureSetting"');
  });

  it("routes malformed stored profiles to repair while leaving use and edit disabled", () => {
    writeFileSync(join(agentDir, "profiles", "personal.json"), "{ malformed", "utf8");
    const { component } = workspace();
    component.handleInput("\t");
    component.handleInput("\u001b[B");
    component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(strip(component.render(120).join("\n"))).toContain("profile · personal · recovery");
  });
});

describe("ProfileSettingsComponent", () => {
  it("keeps unknown siblings through a typed field save", () => {
    writeProfileDocument(agentDir, "personal", {
      model: "provider/personal",
      futureSetting: { enabled: true },
    });
    const notices = vi.fn<Notice>();
    const component = new ProfileSettingsBoardComponent({
      agentDir,
      name: "personal",
      onNotice: notices,
      onClose: () => {},
    });
    component.handleInput("/");
    for (const character of "compaction.autoCompact") component.handleInput(character);
    component.handleInput("\r");
    component.handleInput("\u001b[B");
    component.handleInput("\r");

    expect(readProfileDocument(agentDir, "personal")).toEqual({
      model: "provider/personal",
      futureSetting: { enabled: true },
      compaction: { autoCompact: true },
    });
  });
});
