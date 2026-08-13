import { describe, expect, it } from "vitest";
import {
  composerHelpItems,
  composerHistoryPalette,
  quickControlItems,
} from "../src/modes/interactive/composer-quick-actions.ts";

describe("composer quick actions", () => {
  it("keeps every quick entry point discoverable", () => {
    expect(composerHelpItems().map((item) => item.value)).toEqual([
      "/",
      "$",
      "@",
      "!",
      "!!",
      "controls",
      "history",
    ]);
  });

  it("deduplicates history and narrows to shell entries from a shell draft", () => {
    const palette = composerHistoryPalette(
      ["first prompt", "!npm test", "!!git status", "!npm test"],
      "!",
    );

    expect(palette.title).toBe("shell history");
    expect(palette.items.map((item) => [item.value, item.description])).toEqual([
      ["!npm test", "shell · output included"],
      ["!!git status", "shell · output excluded"],
    ]);
  });

  it("projects live control values without changing them", () => {
    const items = quickControlItems({
      model: "provider/model",
      effort: "high",
      profile: "default",
      plan: "off",
      permissions: "trusted",
      theme: "dark",
      context: "42%",
      usage: "$1.00",
    });

    expect(items.find((item) => item.value === "model")?.description).toBe("provider/model");
    expect(items.find((item) => item.value === "settings")?.label).toBe("all settings");
  });
});
