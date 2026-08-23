import { describe, expect, it } from "vitest";
import { defineTheme } from "@sytui/core";

import {
  Text,
  type StyleClassName,
  type StyleClassNameForTheme,
  type StyleUtilityToken,
} from "../src/index.ts";

const literalTheme = defineTheme({
  id: "literal-theme",
  mode: "dark",
  colorDepth: "truecolor",
  tokens: { surface: "surface", brand: "brand" },
  tokenAliases: { primary: "brand" },
  utilityAliases: { card: "bg-brand" },
  glyphs: {},
});

describe("JSX style authoring types", () => {
  it("accepts bounded utility lists used by the starter", () => {
    const className: StyleClassName =
      "row gap-1 p-1 bg-surface fg-text border-border focus:border-accent";
    const compoundClassName: StyleClassName = "focus:selected:bg-accent";
    const customThemeUtility: StyleUtilityToken<"brand"> = "fg-brand";
    const element = Text({ text: "ready" });

    expect(element.props.text).toBe("ready");
    expect(className).toBe("row gap-1 p-1 bg-surface fg-text border-border focus:border-accent");
    expect(compoundClassName).toBe("focus:selected:bg-accent");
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

  it("can opt a component library into literal theme utility aliases", () => {
    const className: StyleClassNameForTheme<typeof literalTheme> = "focus:mouse:card fg-primary";

    // @ts-expect-error An alias outside the literal theme must not enter the opted-in contract.
    const misspelledAlias: StyleClassNameForTheme<typeof literalTheme> = "crad";
    // @ts-expect-error A token alias is only valid as a color utility, not as an alias utility.
    const tokenAliasUtility: StyleClassNameForTheme<typeof literalTheme> = "primary";

    expect(className).toBe("focus:mouse:card fg-primary");
    expect(misspelledAlias).toBe("crad");
    expect(tokenAliasUtility).toBe("primary");
  });
});
