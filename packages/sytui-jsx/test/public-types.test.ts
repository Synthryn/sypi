import { describe, expect, it } from "vitest";

import { Text, type StyleClassName, type StyleUtilityToken } from "../src/index.ts";

describe("JSX style authoring types", () => {
  it("accepts bounded utility lists used by the starter", () => {
    const className: StyleClassName =
      "row gap-1 p-1 bg-surface fg-text border-border focus:border-accent";
    const customThemeUtility: StyleUtilityToken<"brand"> = "fg-brand";
    const element = Text({ text: "ready" });

    expect(element.props.text).toBe("ready");
    expect(className).toBe("row gap-1 p-1 bg-surface fg-text border-border focus:border-accent");
    expect(customThemeUtility).toBe("fg-brand");
  });

  it("rejects misspelled utility and theme tokens at declaration time", () => {
    // @ts-expect-error Misspelled structural utility must not enter the facade.
    const misspelledUtility: StyleClassName = "roow";
    // @ts-expect-error Misspelled built-in theme token must not enter the facade.
    const misspelledToken: StyleClassName = "fg-acccent";

    expect(misspelledUtility).toBe("roow");
    expect(misspelledToken).toBe("fg-acccent");
  });
});
