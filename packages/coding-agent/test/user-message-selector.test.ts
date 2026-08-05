import { beforeAll, describe, expect, it } from "vitest";
import { UserMessageSelectorComponent } from "../src/modes/interactive/components/user-message-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("user message selector", () => {
  beforeAll(() => {
    initTheme("dark");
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
});
