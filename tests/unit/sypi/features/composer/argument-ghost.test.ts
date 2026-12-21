import { describe, expect, it } from "vitest";
import { argumentGhost } from "../../../../../apps/sypi/src/features/composer/ghost.ts";

const hints: Record<string, string> = { review: "<file> [focus]", bare: "" };
const hintOf = (name: string) => hints[name];

describe("argument ghost", () => {
  it("shows the hint after `/name ` while the argument is empty", () => {
    expect(argumentGhost("/review ", "/", hintOf)).toBe("<file> [focus]");
    expect(argumentGhost("/review  ", "/", hintOf)).toBe("<file> [focus]");
  });

  it("goes away as soon as an argument starts, or before the space", () => {
    expect(argumentGhost("/review a", "/", hintOf)).toBeUndefined();
    expect(argumentGhost("/review", "/", hintOf)).toBeUndefined();
    expect(argumentGhost("text /review ", "/", hintOf)).toBeUndefined();
  });

  it("needs a command that has a hint", () => {
    expect(argumentGhost("/bare ", "/", hintOf)).toBeUndefined();
    expect(argumentGhost("/nope ", "/", hintOf)).toBeUndefined();
  });

  it("follows the slash prefix setting", () => {
    expect(argumentGhost(":review ", ":", hintOf)).toBe("<file> [focus]");
    expect(argumentGhost("/review ", ":", hintOf)).toBeUndefined();
  });
});
