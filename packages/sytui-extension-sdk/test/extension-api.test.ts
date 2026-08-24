import { describe, expect, it } from "vitest";

import {
  isValidExtensionApiRange,
  isValidExtensionApiVersion,
  satisfiesExtensionApi,
  SYTUI_EXTENSION_API_RANGE,
  SYTUI_EXTENSION_API_VERSION,
} from "../src/index.ts";

describe("SyTUI extension API compatibility", () => {
  it("keeps the host version in the published same-family range", () => {
    expect(SYTUI_EXTENSION_API_VERSION).toBe("0.4");
    expect(isValidExtensionApiRange(SYTUI_EXTENSION_API_RANGE)).toBe(true);
    expect(satisfiesExtensionApi(SYTUI_EXTENSION_API_VERSION, SYTUI_EXTENSION_API_RANGE)).toBe(
      true,
    );
  });

  it("accepts only the major.minor comparator grammar", () => {
    expect(isValidExtensionApiRange("0.4")).toBe(true);
    expect(isValidExtensionApiRange(">=0.4 <0.5")).toBe(true);
    expect(isValidExtensionApiRange("~0.4")).toBe(false);
    expect(isValidExtensionApiRange("0.4.0")).toBe(false);
    expect(isValidExtensionApiRange("0.*")).toBe(false);
    expect(isValidExtensionApiRange(" ")).toBe(false);
    expect(isValidExtensionApiRange(undefined)).toBe(false);
    expect(isValidExtensionApiVersion("0.4")).toBe(true);
    expect(isValidExtensionApiVersion("0.4.0")).toBe(false);
    expect(isValidExtensionApiVersion("0.4\u0000")).toBe(false);
  });

  it("refuses incompatible ranges without numeric precision loss", () => {
    expect(satisfiesExtensionApi("0.4", ">=0.5")).toBe(false);
    expect(satisfiesExtensionApi("0.4", ">=0.4 <0.5")).toBe(true);
    expect(
      satisfiesExtensionApi("9007199254740993.1", ">=9007199254740993.0 <9007199254740994.0"),
    ).toBe(true);
    expect(satisfiesExtensionApi("0.4", "0.4\u0000")).toBe(false);
  });
});
