import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Component,
  type RenderContext,
  type RenderedRegion,
  type TUI,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_NAME, CONFIG_DIR_NAME } from "../src/config.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { ExtensionUIContext, ProjectTrustContext } from "../src/core/extensions/types.ts";
import { createProjectTrustPicker, resolveProjectTrusted } from "../src/core/project-trust.ts";
import type { PickerTheme } from "../src/core/tui/picker.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";
import { ProjectTrustStore, type ProjectTrustOption } from "../src/core/trust-manager.ts";

const PICKER_THEME: PickerTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
  title: (text) => text,
  legend: (text) => text,
  emptyState: (text) => text,
};

const IDENTITY_THEME = {
  fg: (_color: string, text: string): string => text,
  bg: (_color: string, text: string): string => text,
  bold: (text: string): string => text,
};

type CustomFactory<T> = (
  tui: TUI,
  theme: Theme,
  keybindings: KeybindingsManager,
  done: (result: T) => void,
) => (Component & { dispose?(): void }) | Promise<Component & { dispose?(): void }>;

let root: string;
let cwd: string;
let trustStore: ProjectTrustStore;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-project-trust-"));
  cwd = join(root, "project");
  const configDir = join(cwd, ".sypi");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "settings.json"), "{}\n", "utf8");
  trustStore = new ProjectTrustStore(join(root, "state"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function context(
  ui: ProjectTrustContext["ui"],
  overrides: Partial<ProjectTrustContext> = {},
): ProjectTrustContext {
  return {
    cwd,
    mode: "tui",
    hasUI: true,
    ui,
    ...overrides,
  };
}

function nativeUi(selection: string | undefined): ProjectTrustContext["ui"] {
  return {
    select: vi.fn<ProjectTrustContext["ui"]["select"]>(async () => selection),
    confirm: vi.fn<ProjectTrustContext["ui"]["confirm"]>(async () => false),
    input: vi.fn<ProjectTrustContext["ui"]["input"]>(async () => undefined),
    notify: vi.fn<ProjectTrustContext["ui"]["notify"]>(),
  };
}

function customUi(
  drive: (component: Component) => void,
): ProjectTrustContext["ui"] & Pick<ExtensionUIContext, "custom"> {
  const custom = <T>(factory: CustomFactory<T>): Promise<T> =>
    new Promise<T>((resolve) => {
      void Promise.resolve(
        factory(
          { requestRender: (): void => {} } as unknown as TUI,
          IDENTITY_THEME as never,
          new KeybindingsManager(),
          resolve,
        ),
      ).then(drive);
    });
  return {
    ...nativeUi(undefined),
    custom,
  };
}

function regions(): { readonly context: RenderContext; readonly values: RenderedRegion[] } {
  const values: RenderedRegion[] = [];
  const at = (row: number, column: number): RenderContext => ({
    publish: (region): void => {
      values.push({ ...region, row: region.row + row, column: region.column + column });
    },
    offset: (moreRows, moreColumns = 0): RenderContext => at(row + moreRows, column + moreColumns),
  });
  return { context: at(0, 0), values };
}

describe("project trust shared picker", () => {
  const choices: readonly ProjectTrustOption[] = [
    { label: "trust", trusted: true, updates: [] },
    { label: "do not trust", trusted: false, updates: [] },
  ];

  it("preserves typed keyboard and pointer selection", () => {
    const selected: ProjectTrustOption[] = [];
    const picker = createProjectTrustPicker(choices, PICKER_THEME, (choice) => {
      if (choice !== undefined) selected.push(choice);
    });
    const rendered = regions();

    picker.render(40, rendered.context);
    expect(rendered.values.map((region) => region.id)).toEqual([
      "project-trust-option-0",
      "project-trust-option-1",
    ]);
    picker.handleInput("\x1b[B");
    picker.handleInput("\r");
    expect(selected).toEqual([choices[1]]);

    rendered.values[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(selected).toEqual([choices[1], choices[0]]);
  });

  it("uses shared modal chrome when the TUI host exposes custom boards", async () => {
    const ui = customUi((component) => {
      expect(component.render(20).every((line) => visibleWidth(line) <= 20)).toBe(true);
      const rendered = regions();
      const lines = component.render(80, rendered.context);
      expect(lines.join("\n")).toContain("Trust project folder?");
      expect(lines.join("\n")).toContain(cwd);
      expect(lines.join("\n")).toContain("execute project extensions");
      expect(lines.join("\n")).toContain("q/esc");
      rendered.values
        .find((region) => region.id === "project-trust-option-0")
        ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    });

    await expect(
      resolveProjectTrusted({ cwd, trustStore, projectTrustContext: context(ui) }),
    ).resolves.toBe(true);
    expect(trustStore.get(cwd)).toBe(true);
    expect(ui.select).not.toHaveBeenCalled();
  });

  it("cancels the shared trust modal closed and fails safe", async () => {
    const ui = customUi((component) => component.handleInput?.("\x1b"));

    await expect(
      resolveProjectTrusted({ cwd, trustStore, projectTrustContext: context(ui) }),
    ).resolves.toBe(false);
    expect(trustStore.get(cwd)).toBeNull();
  });
});

describe("project trust host fallbacks", () => {
  it("retains the startup selector and its exact prompt when custom boards are unavailable", async () => {
    const ui = nativeUi("trust (this session only)");

    await expect(
      resolveProjectTrusted({ cwd, trustStore, projectTrustContext: context(ui) }),
    ).resolves.toBe(true);
    expect(ui.select).toHaveBeenCalledWith(
      `Trust project folder?\n${cwd}\n\nThis allows ${APP_NAME} to load ${CONFIG_DIR_NAME} settings and resources, install missing project packages, and execute project extensions.`,
      expect.arrayContaining(["trust", "trust (this session only)", "do not trust"]),
    );
    expect(trustStore.get(cwd)).toBeNull();
  });

  it("never prompts or trusts when the host has no UI", async () => {
    const ui = nativeUi("trust");

    await expect(
      resolveProjectTrusted({
        cwd,
        trustStore,
        projectTrustContext: context(ui, { mode: "print", hasUI: false }),
      }),
    ).resolves.toBe(false);
    expect(ui.select).not.toHaveBeenCalled();
    expect(trustStore.get(cwd)).toBeNull();
  });
});
