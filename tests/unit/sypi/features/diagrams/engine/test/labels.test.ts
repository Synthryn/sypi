import { describe, expect, it } from "vitest";
import { render } from "../../../../../../../apps/sypi/src/features/diagrams/engine/render.ts";
import { optionsOf, paletteOf, scratch } from "./helpers.ts";

const draw = (source: string) =>
  render(
    { source, kind: undefined },
    optionsOf(),
    paletteOf("synthryn"),
    scratch("labels"),
    undefined,
  );

describe("labels of the built-in renderer", () => {
  it("draws accented, Greek and Cyrillic labels, and refuses a script its font lacks", async () => {
    const flow = "flowchart TD\n %% 漢字\n A[Привет] --> B{Größe Ωμέγα ✓…}";
    await expect(draw(flow)).resolves.toBeTruthy();
    await expect(draw(`${flow}\n B --> C[漢字]`)).rejects.toThrow(
      /Greek and Cyrillic letters.*漢/u,
    );
  });

  it("draws a letter written as a base letter and a combining mark as the one letter", async () => {
    // Long enough to be wrapped: the marks must not count toward the line length.
    const label = "Re\u0301sume\u0301 de la soire\u0301e a\u0300 Orle\u0301ans";
    const split = await draw(`flowchart TD\n A[${label}] --> B`);
    const whole = await draw(`flowchart TD\n A[${label.normalize("NFC")}] --> B`);
    expect(split.engine).toBe("builtin");
    expect(Buffer.from(split.bytes).equals(whole.bytes)).toBe(true);
  });
});
