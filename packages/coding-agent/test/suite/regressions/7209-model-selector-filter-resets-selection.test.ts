import { setKeybindings, type TUI, visibleWidth } from "@synthryn/sypi-tui";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../../../src/core/keybindings.ts";
import { ICONS } from "../../../src/core/tui/statusline/hud-types.ts";
import { ModelSelectorComponent } from "../../../src/modes/interactive/components/model-selector.ts";
import { initTheme } from "../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../src/utils/ansi.ts";
import { createHarness, type Harness } from "../harness.ts";

function createFakeTui(): TUI {
  return { requestRender: () => {} } as unknown as TUI;
}

/** Return the model id of the highlighted (→) row in the rendered selector. */
function selectedModelId(rendered: string): string | undefined {
  const line = rendered.split("\n").find((l) => l.startsWith("→ "));
  if (!line) return undefined;
  const rest = line.replace(/^→\s*/, "");
  const id = rest.split(" [")[0];
  return id?.trim() || undefined;
}

describe("model selector filter resets selection to top", () => {
  const harnesses: Harness[] = [];
  let previousOpenRouterApiKey: string | undefined;

  beforeAll(() => {
    initTheme("dark");
    previousOpenRouterApiKey = process.env["OPENROUTER_API_KEY"];
    delete process.env["OPENROUTER_API_KEY"];
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  afterAll(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.cleanup();
    }
    if (previousOpenRouterApiKey === undefined) {
      delete process.env["OPENROUTER_API_KEY"];
    } else {
      process.env["OPENROUTER_API_KEY"] = previousOpenRouterApiKey;
    }
  });

  it("moves selection to the first row in the All tab when typing a query", async () => {
    const harness = await createHarness({
      models: [
        { id: "alpha-1", name: "Alpha One", reasoning: true },
        { id: "alpha-2", name: "Alpha Two", reasoning: true },
        { id: "alpha-3", name: "Alpha Three", reasoning: true },
        { id: "beta-1", name: "Beta One", reasoning: true },
      ],
    });
    harnesses.push(harness);

    const current = harness.getModel("alpha-1");
    if (!current) {
      throw new Error("Expected alpha-1 in harness models");
    }
    const selector = new ModelSelectorComponent(
      createFakeTui(),
      current,
      harness.settingsManager,
      harness.session.modelRuntime,
      () => {},
      () => {},
    );

    await vi.waitFor(() => {
      const rendered = stripAnsi(selector.render(120).join("\n"));
      expect(rendered).toContain("model catalogs refreshed");
    });

    // Current model (alpha-1) is sorted first, so selection starts on row 0.
    expect(selectedModelId(stripAnsi(selector.render(120).join("\n")))).toBe("alpha-1");

    // Move selection down two rows to alpha-3.
    selector.handleInput("\x1b[B");
    selector.handleInput("\x1b[B");
    expect(selectedModelId(stripAnsi(selector.render(120).join("\n")))).toBe("alpha-3");

    // Type a query that matches the three alpha models. The selection must
    // move back to the top row (alpha-1), not stay clamped at index 2.
    for (const char of "alpha") {
      selector.handleInput(char);
    }

    const rendered = stripAnsi(selector.render(120).join("\n"));
    expect(selectedModelId(rendered)).toBe("alpha-1");
    // Sanity: the filter actually narrowed the list.
    expect(rendered).not.toContain("beta-1");
  });

  it("tells the user how to clear a query that matches no model", async () => {
    const harness = await createHarness({
      models: [{ id: "alpha-1", name: "Alpha One", reasoning: true }],
    });
    harnesses.push(harness);

    const current = harness.getModel("alpha-1");
    if (!current) {
      throw new Error("Expected alpha-1 in harness models");
    }
    const selector = new ModelSelectorComponent(
      createFakeTui(),
      current,
      harness.settingsManager,
      harness.session.modelRuntime,
      () => {},
      () => {},
    );

    await vi.waitFor(() => {
      const rendered = stripAnsi(selector.render(120).join("\n"));
      expect(rendered).toContain("model catalogs refreshed");
    });

    for (const char of "zzz") selector.handleInput(char);
    const rendered = stripAnsi(selector.render(120).join("\n"));
    expect(rendered).toContain('no models matching "zzz" — backspace to clear');
  });

  it("preserves wrapped model navigation through the shared picker adapter", async () => {
    const harness = await createHarness({
      models: [
        { id: "alpha-1", name: "Alpha One", reasoning: true },
        { id: "beta-1", name: "Beta One", reasoning: true },
      ],
    });
    harnesses.push(harness);

    const current = harness.getModel("alpha-1");
    if (!current) throw new Error("Expected alpha-1 in harness models");
    const selector = new ModelSelectorComponent(
      createFakeTui(),
      current,
      harness.settingsManager,
      harness.session.modelRuntime,
      () => {},
      () => {},
    );

    await vi.waitFor(() => {
      expect(stripAnsi(selector.render(120).join("\n"))).toContain("model catalogs refreshed");
    });

    selector.handleInput("\x1b[A");
    expect(selectedModelId(stripAnsi(selector.render(120).join("\n")))).toBe("beta-1");
    selector.handleInput("\x1b[B");
    expect(selectedModelId(stripAnsi(selector.render(120).join("\n")))).toBe("alpha-1");
  });

  it("renders the framed picker as provider and model panes", async () => {
    const harness = await createHarness({
      models: [
        { id: "alpha-1", name: "Alpha One", reasoning: true },
        { id: "alpha-2", name: "Alpha Two", reasoning: false },
      ],
    });
    harnesses.push(harness);

    const current = harness.getModel("alpha-1");
    if (!current) {
      throw new Error("Expected alpha-1 in harness models");
    }
    const selector = new ModelSelectorComponent(
      createFakeTui(),
      current,
      harness.settingsManager,
      harness.session.modelRuntime,
      () => {},
      () => {},
      undefined,
      true,
    );

    await vi.waitFor(() => {
      const rendered = stripAnsi(selector.render(120).join("\n"));
      expect(rendered).toContain("model catalogs refreshed");
    });

    const rendered = stripAnsi(selector.render(120).join("\n"));
    expect(rendered).toContain("providers");
    expect(rendered).toContain("models");
    expect(rendered).toContain("all providers");
    expect(rendered).toContain("Alpha One");
    expect(rendered).toContain(ICONS.agent);
    for (const width of [20, 71, 72, 120]) {
      expect(selector.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }

    selector.handleInput("\t");
    expect(stripAnsi(selector.render(120).join("\n"))).toContain("enter/click open provider");
    selector.handleInput("\r");
    expect(stripAnsi(selector.render(120).join("\n"))).toContain("tab/left/click focus providers");
  });
});
