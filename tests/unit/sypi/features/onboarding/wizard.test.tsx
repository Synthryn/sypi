import { seededSource } from "../models/harness.tsx";
import type { ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import { describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionBundle,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { freshRoot, mountOnboarding } from "./harness.tsx";
import { announced } from "../../../../../apps/sypi/src/features/linear/announce.ts";
import { eventually } from "../../../../helpers/eventually.ts";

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

describe("onboarding wizard", () => {
  it("lists all nine steps in the desktop rail and jumps back to a completed one on click", async () => {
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
    expect(m.frame()).toContain("start");
    expect(m.view.queryByRole("button", { name: /^Next$/u })).toBeNull();
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("next");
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

  it("running onboarding again starts at the first step", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 110,
      rows: 40,
    });
    // Enter, not ArrowRight: on the theme step ArrowRight picks the other column once that step has been
    // drawn, so how many it takes to get through depends on when the screen redraws.
    const finishSteps = async (): Promise<void> => {
      await m.keys("{Enter}".repeat(8));
      await eventually(async () => {
        await m.settle();
        expect(m.frame()).toContain("Connect a provider to start");
      });
    };
    await finishSteps();

    await m.actions.run("onboarding.run");
    await m.settle();
    expect(m.frame()).toContain("Welcome to SyPi");
    expect(m.frame()).not.toContain("Connect a provider to start");

    await finishSteps();
    await m.keys("{Enter}");
    expect(m.frame()).toContain("TRANSCRIPT");

    await m.actions.run("onboarding.run");
    await m.settle();
    expect(m.frame()).toContain("Welcome to SyPi");
    expect(m.frame()).not.toContain("Connect a provider to start");
  });

  it("theme step shows a live preview and a theme search", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 110,
      rows: 44,
    });
    await m.keys("{ArrowRight}".repeat(6));
    const initial = m.frame();
    expect(initial).toContain("workspace · main");
    expect(initial).toContain("The charge call has no retry.");
    expect(initial).toContain("Search themes");

    await m.view.user.press(m.view.getByText(/Paper/u));
    await m.settle();
    expect(m.app.get().themeId).toBe("paper");
  });

  it("bundles step describes capabilities in plain language, never raw keys", async () => {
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

describe("onboarding in linear mode", () => {
  it("says each step's title, text and how to go on as it opens", async () => {
    announced.set(undefined);
    const m = await mountOnboarding(freshRoot("[appearance]\nlinear = true\n"));
    expect(announced.get()?.text).toBe(
      "Welcome to SyPi. A fully customizable agent Setup takes about 5 minutes Press Enter: Get started. Escape: Skip setup.",
    );
    await m.keys("{ArrowRight}");
    expect(announced.get()?.text).toMatch(
      /Press Enter: Continue\..*Press s: Skip\. Escape: Back\.$/u,
    );
  });
});
