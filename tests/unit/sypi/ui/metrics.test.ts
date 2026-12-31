import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { metricsFor } from "../../../../apps/sypi/src/ui/metrics.ts";
import { SMALL_CONTROL } from "../../../../apps/sypi/src/ui/control-size.ts";

const at = (columns: number, rows: number, ui: Record<string, unknown> = {}) =>
  metricsFor(testConfig({ ui }), columns, rows);

describe("metrics", () => {
  it("makes regular buttons three rows and compact ones one", () => {
    expect(at(120, 40).buttonRows).toBe(3);
    expect(at(120, 40, { buttonSize: "compact" }).buttonRows).toBe(1);
    expect(at(120, 40, { buttonSize: "compact" }).button).toBe(SMALL_CONTROL);
  });

  it("raises the targets to the minimum on a narrow window, whatever the button size", () => {
    const phone = at(45, 60, { buttonSize: "compact" });
    expect(phone.touch).toBe(true);
    expect(phone.buttonRows).toBe(3);
    expect(phone.minColumns).toBe(6);
    expect(at(120, 40, { buttonSize: "compact" }).touch).toBe(false);
  });

  it("keeps tall controls down to 18 rows, except where a waiting card needs their rows", () => {
    expect([17, 18, 26].map((rows) => at(45, rows).touch)).toEqual([false, true, true]);
    const low = metricsFor(testConfig({}), 45, 20, true);
    expect([low.touch, low.fingers]).toEqual([false, true]);
    expect(metricsFor(testConfig({ ui: { minTarget: "always" } }), 45, 20, true).touch).toBe(true);
  });

  it("follows ui.minTarget and its rows and columns", () => {
    expect(at(120, 40, { minTarget: "always" }).touch).toBe(true);
    expect(at(45, 60, { minTarget: "never" }).touch).toBe(false);
    const large = at(120, 40, { minTarget: "always", minTargetRows: 5, minTargetColumns: 9 });
    expect([large.buttonRows, large.minColumns]).toEqual([5, 9]);
  });

  it("sizes the header by its setting and, on auto, by the window height", () => {
    expect(at(120, 40).headerRows).toBe(2);
    expect(at(120, 20).headerRows).toBe(1);
    expect(at(120, 20, { headerSize: "regular" }).headerRows).toBe(2);
    expect(at(120, 40, { headerSize: "compact" }).headerRows).toBe(1);
  });

  it("pads pages two columns, one on a narrow window", () => {
    expect([at(120, 40).page, at(45, 60).page]).toEqual([2, 1]);
  });
});
