import { describe, expect, it } from "vitest";
import { defineTheme } from "@sytui/core";

import {
  Text,
  cx,
  jsx,
  type StyleClassName,
  type StyleClassNameForTheme,
  type StyleUtilityToken,
  type TextProps,
  type UIComponent,
  type UICommonPropsForTheme,
  type UIStyleForTheme,
  type UIStyleTokenName,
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
    const hoverClassName: StyleClassName = "hover:bg-accent";
    const customThemeUtility: StyleUtilityToken<"brand"> = "fg-brand";
    const element = Text({ text: "ready" });

    expect(element.props.text).toBe("ready");
    expect(className).toBe("row gap-1 p-1 bg-surface fg-text border-border focus:border-accent");
    expect(compoundClassName).toBe("focus:selected:bg-accent");
    expect(hoverClassName).toBe("hover:bg-accent");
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

  it("keeps variant separators out of custom utility names", () => {
    // @ts-expect-error A token separator belongs to the utility grammar, not a token name.
    const invalidToken: StyleUtilityToken<"brand:light"> = "fg-brand:light";
    // @ts-expect-error A theme alias separator belongs to the utility grammar, not an alias name.
    const invalidAlias: StyleClassName<UIStyleTokenName, "card:compact"> = "card:compact";

    expect(invalidToken).toBe("fg-brand:light");
    expect(invalidAlias).toBe("card:compact");
  });

  it("can opt a component library into literal theme utility aliases", () => {
    const className: StyleClassNameForTheme<typeof literalTheme> = "focus:mouse:card fg-primary";
    const common: UICommonPropsForTheme<typeof literalTheme> = {
      className: "card fg-primary",
    };

    // @ts-expect-error An alias outside the literal theme must not enter the opted-in contract.
    const misspelledAlias: StyleClassNameForTheme<typeof literalTheme> = "crad";
    // @ts-expect-error A token alias is only valid as a color utility, not as an alias utility.
    const tokenAliasUtility: StyleClassNameForTheme<typeof literalTheme> = "primary";

    expect(className).toBe("focus:mouse:card fg-primary");
    expect(common.className).toBe("card fg-primary");
    expect(misspelledAlias).toBe("crad");
    expect(tokenAliasUtility).toBe("primary");
  });

  it("specializes recipes and utility arrays without widening the theme contract", () => {
    const themeWithRecipe = {
      ...literalTheme,
      recipes: { card: { base: { paint: { background: "surface" } } } },
    } as const;
    const style: UIStyleForTheme<typeof themeWithRecipe> = {
      recipe: "card",
      utilities: ["hover:card", "fg-primary"],
    };

    // @ts-expect-error A recipe absent from the literal theme must not enter the facade.
    const unknownRecipe: UIStyleForTheme<typeof themeWithRecipe> = { recipe: "missing" };
    // @ts-expect-error Unknown utility tokens remain rejected in theme-specialized arrays.
    const unknownUtility: UIStyleForTheme<typeof themeWithRecipe> = { utilities: ["hover:crad"] };

    expect(style.recipe).toBe("card");
    expect(style.utilities).toEqual(["hover:card", "fg-primary"]);
    expect(unknownRecipe).toEqual({ recipe: "missing" });
    expect(unknownUtility).toEqual({ utilities: ["hover:crad"] });
  });

  it("keeps custom component calls exact even when props come from a variable", () => {
    const exactText: UIComponent<TextProps> = Text;
    const valid = { text: "ready" };
    const element = exactText(valid);
    const factoryElement = jsx(Text, valid);
    const composedElement = exactText({
      className: cx("row gap-1", "fg-accent", [false, "p-1"]),
      text: "styled",
    });
    const typo = { text: "ready", texxt: "typo" };

    // @ts-expect-error Exact component contracts reject unknown variable keys.
    exactText(typo);
    // @ts-expect-error JSX factories preserve the component's exact prop shape.
    jsx(Text, typo);

    expect(element.props.text).toBe("ready");
    expect(factoryElement.props.text).toBe("ready");
    expect(composedElement.props.className).toBe("row gap-1 fg-accent p-1");
  });
});
