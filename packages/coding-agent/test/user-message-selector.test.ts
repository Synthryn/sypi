import { type RenderContext, type RenderedRegion, setKeybindings } from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { UserMessageSelectorComponent } from "../src/modes/interactive/components/user-message-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("user message selector", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  it("shows the lowercase house-style empty state when there are no user messages", () => {
    const selector = new UserMessageSelectorComponent(
      [],
      () => {},
      () => {},
    );
    const rendered = stripAnsi(selector.getMessageList().render(80).join("\n"));
    expect(rendered).toContain("no user messages");
    // House convention: lowercase, no "found"/title-case suffix.
    expect(rendered).not.toContain("No user messages");
  });

  it("supports click and clamped trackpad navigation while arrow keys wrap", () => {
    const selected: string[] = [];
    const selector = new UserMessageSelectorComponent(
      [
        { id: "first", text: "first message" },
        { id: "second", text: "second message" },
      ],
      (id) => {
        selected.push(id);
      },
      () => {},
    );
    const list = selector.getMessageList();
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    selector.render(80, context);
    const firstRegion = regions.find((region) => region.id === "user-message:first");
    expect(selector.pointerPolicy).toBe("full");
    expect(list.pointerPolicy).toBe("full");
    expect(firstRegion).toBeDefined();
    expect(firstRegion?.activateOnRelease).toBe(true);

    firstRegion?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    firstRegion?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    list.handleInput("\r");
    list.handleInput("\x1b[A");
    list.handleInput("\r");
    firstRegion?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(selected).toEqual(["first", "second", "first"]);
  });

  it("ignores a message click after the backing list changes", () => {
    const messages = [
      { id: "first", text: "first message" },
      { id: "second", text: "second message" },
    ];
    const selected: string[] = [];
    const selector = new UserMessageSelectorComponent(
      messages,
      (id): void => {
        selected.push(id);
      },
      () => {},
    );
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    selector.render(80, context);
    const stale = regions.find((region) => region.id === "user-message:first");
    messages.splice(0, 1);

    stale?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(selected).toEqual([]);
  });
});
