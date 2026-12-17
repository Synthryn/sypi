import { seededSource } from "../models/harness.tsx";
import type { ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import { describe, expect, it } from "vitest";
import { contrast } from "../../../../../apps/sypi/src/theme/color.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import {
  inMemoryExtensions,
  type ExtensionBundle,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { freshRoot, mountOnboarding } from "./harness.tsx";

const SUBAGENTS_BUNDLE: readonly ExtensionBundle[] = [
  {
    id: "agents",
    title: "Multi-agent",
    icon: "code",
    description: "Run subtasks in parallel with subagents",
    plugins: ["advisor", "subagents"],
  },
];

const pkg = (id: string, capabilities: readonly string[]): ExtensionDetails => ({
  id,
  name: id,
  version: "1.0.0",
  description: `${id} plugin`,
  permissions: { mode: "required", capabilities },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
});

describe("onboarding 9-step wizard (Wave 3A)", () => {
  it("renders all 9 steps in the desktop left rail with checkmarks and clickable jump-back", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 110,
      rows: 40,
    });
    const first = m.frame();
    for (const label of [
      "Welcome",
      "Starter",
      "Import",
      "Providers",
      "Permissions",
      "Plugins",
      "Theme",
      "Keys",
      "Done",
    ]) {
      expect(first).toContain(label);
    }
    expect(first).not.toMatch(/Step \d+ of 9/u);

    await m.keys("{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Bring your settings");
    // Completed steps show checkmarks and jump back when clicked in the rail.
    await m.view.user.press(m.view.getByRole("button", { name: /Go to step 1: Welcome/u }));
    await m.settle();
    expect(m.frame()).toContain("Welcome to SyPi");
  });

  it("shows Step X of 9, ProgressBar, and tappable footer buttons on a phone", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 45,
      rows: 30,
    });
    expect(m.frame()).toContain("Step 1 of 9");
    expect(m.view.getByRole("button", { name: /Get started/u })).toBeTruthy();
    expect(m.view.getByRole("button", { name: /Skip/u })).toBeTruthy();

    await m.view.user.press(m.view.getByRole("button", { name: /Get started/u }));
    await m.settle();
    expect(m.frame()).toContain("Step 2 of 9");
    expect(m.frame()).toContain("Choose a starter");

    await m.view.user.press(m.view.getByRole("button", { name: /Back$/u }));
    await m.settle();
    expect(m.frame()).toContain("Step 1 of 9");
  });

  it("Zen mode fills the screen, has a key-hint footer instead of buttons, and moves by key", async () => {
    const m = await mountOnboarding(
      freshRoot('[ui]\nmode = "zen"\n'),
      undefined,
      undefined,
      undefined,
      { columns: 45, rows: 30 },
    );
    expect(m.frame()).toContain("Enter next");
    expect(m.view.queryByRole("button", { name: /^Next$/u })).toBeNull();
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a starter");
  });

  it("provider step lists the runtime's providers", async () => {
    const base = seededSource();
    const models: ModelsSource = {
      ...base,
      providers: async () => ({
        ok: true,
        storageWarning: undefined,
        providers: [{ id: "anthropic", label: "Anthropic subscription", accounts: [] }] as never,
      }),
    };
    const m = await mountOnboarding(freshRoot(), models, undefined, undefined, {
      columns: 110,
      rows: 40,
    });
    await m.keys("{ArrowRight}".repeat(3));
    await m.settle();
    expect(m.frame()).toContain("Anthropic subscription");
  });

  it("reopening /onboarding resets cleanly to step 1 instead of staying on step 9", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 110,
      rows: 40,
    });
    await m.keys("{ArrowRight}".repeat(8));
    expect(m.frame()).toContain("You are all set");

    // Reopen directly while on step 9: resets to step 1 (Welcome).
    await m.actions.run("onboarding.run");
    await m.settle();
    expect(m.frame()).toContain("Welcome to SyPi");
    expect(m.frame()).not.toContain("You are all set");

    // Finish step 9, then reopen /onboarding again: starts at step 1 (Welcome).
    await m.keys("{ArrowRight}".repeat(8));
    expect(m.frame()).toContain("You are all set");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("TRANSCRIPT");

    await m.actions.run("onboarding.run");
    await m.settle();
    expect(m.frame()).toContain("Welcome to SyPi");
    expect(m.frame()).not.toContain("You are all set");
  });

  it("theme step renders live preview, All/Dark/Light filter, search, and AA GemMark contrast on Paper light theme", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 110,
      rows: 44,
    });
    await m.keys("{ArrowRight}".repeat(6));
    const initial = m.frame();
    expect(initial).toContain("workspace · main");
    expect(initial).toContain("The charge call has no retry.");
    expect(initial).toContain("Search themes");

    // Switch to Paper light theme and verify live preview + WCAG AA contrast >= 4.5:1.
    await m.view.user.press(m.view.getByText(/Paper/u));
    await m.settle();
    expect(m.app.get().themeId).toBe("paper");
    const paperSpec = builtinThemes().find((t) => t.id === "paper");
    expect(paperSpec?.colors?.ink).toBeDefined();
    expect(paperSpec?.colors?.canvas).toBeDefined();
    const ratio = contrast(paperSpec?.colors?.ink ?? "", paperSpec?.colors?.canvas ?? "");
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(paperSpec?.colors?.ink?.toLowerCase()).not.toBe("#ffffff");
  });

  it("bundles step renders 2-pane plain-language capability preview with zero raw child.* keys", async () => {
    const source = inMemoryExtensions(
      {
        "catalog:advisor": pkg("advisor", ["child.delegate", "child.roles"]),
        "catalog:subagents": pkg("subagents", ["child.start", "child.await"]),
      },
      [
        { id: "advisor", version: "1.0.0", description: "Advisory helper" },
        {
          id: "subagents",
          version: "1.0.0",
          description: "Parallel child agents",
        },
      ],
      SUBAGENTS_BUNDLE,
    );
    const m = await mountOnboarding(freshRoot(), undefined, undefined, source, {
      columns: 115,
      rows: 45,
    });
    await m.keys("{ArrowRight}".repeat(5));
    await m.keys("{ArrowDown}");
    const frame = m.frame();
    expect(frame).toContain("What they may do");
    expect(frame).toContain("Delegate work to subagents");
    expect(frame).toContain("Read subagent roles");
    expect(frame).toContain("Start subagents");
    expect(frame).toContain("Wait for subagents");
    expect(frame).toContain("Needs care");
    expect(frame).toContain("Custom selection");
    for (const raw of ["child.delegate", "child.roles", "child.start", "child.await"]) {
      expect(frame).not.toContain(raw);
    }
  });
});
