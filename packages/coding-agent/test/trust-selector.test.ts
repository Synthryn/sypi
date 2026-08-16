import { type RenderContext, type RenderedRegion, setKeybindings } from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import {
  TrustSelectorComponent,
  type TrustSelection,
} from "../src/modes/interactive/components/trust-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("TrustSelectorComponent", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  it("marks the saved trusted decision", () => {
    const selector = new TrustSelectorComponent({
      cwd: "/project",
      savedDecision: { path: "/project", decision: true },
      projectTrusted: true,
      onSelect: () => {},
      onCancel: () => {},
    });

    const output = stripAnsi(selector.render(120).join("\n"));

    expect(output).not.toContain("─");
    expect(output).toContain("saved decision: trusted (/project)");
    expect(output).toContain("current session: trusted");
    expect(output).toContain("click select");
    // The row prefix keeps this from also matching "do not trust ✓".
    expect(output).toContain("→ trust ✓");
    expect(output).not.toContain("do not trust ✓");
  });

  it("selects a trust decision", () => {
    const onSelect = vi.fn<(selection: TrustSelection) => void>();
    const selector = new TrustSelectorComponent({
      cwd: "/project",
      savedDecision: null,
      projectTrusted: false,
      onSelect,
      onCancel: () => {},
    });

    selector.handleInput("\n");

    expect(onSelect).toHaveBeenCalledWith({
      trusted: true,
      updates: [{ path: "/project", decision: true }],
    });
  });

  it("supports mouse activation and clamped wheel navigation", () => {
    const onSelect = vi.fn<(selection: TrustSelection) => void>();
    const selector = new TrustSelectorComponent({
      cwd: "/project",
      savedDecision: null,
      projectTrusted: false,
      onSelect,
      onCancel: () => {},
    });
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    selector.render(120, context);
    const firstRegion = regions.find((region) => region.id === "trust-option:0");
    const rejectRegion = regions.find((region) => region.id === "trust-option:2");
    expect(selector.pointerPolicy).toBe("full");
    expect(firstRegion).toBeDefined();
    expect(rejectRegion).toBeDefined();
    expect(firstRegion?.activateOnRelease).toBe(true);

    firstRegion?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    expect(stripAnsi(selector.render(120).join("\n"))).toContain("→ trust");
    rejectRegion?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onSelect).toHaveBeenCalledWith({
      trusted: false,
      updates: [{ path: "/project", decision: false }],
    });
  });

  it("labels saved ancestor decisions as inherited", () => {
    const selector = new TrustSelectorComponent({
      cwd: "/parent/project/nested",
      savedDecision: { path: "/parent", decision: true },
      projectTrusted: true,
      onSelect: () => {},
      onCancel: () => {},
    });

    const output = stripAnsi(selector.render(120).join("\n"));

    expect(output).toContain("saved decision: trusted (inherited from /parent)");
  });

  it("adds a trust parent option", () => {
    const onSelect = vi.fn<(selection: TrustSelection) => void>();
    const selector = new TrustSelectorComponent({
      cwd: "/parent/project",
      savedDecision: { path: "/parent", decision: true },
      projectTrusted: true,
      onSelect,
      onCancel: () => {},
    });

    const output = stripAnsi(selector.render(120).join("\n"));
    expect(output).toContain("saved decision: trusted (inherited from /parent)");
    expect(output).toContain("trust parent folder (/parent) ✓");

    selector.handleInput("\n");

    expect(onSelect).toHaveBeenCalledWith({
      trusted: true,
      updates: [
        { path: "/parent", decision: true },
        { path: "/parent/project", decision: null },
      ],
    });
  });
});
