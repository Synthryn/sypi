import { afterEach, describe, expect, it, vi } from "vitest";
import { terminalOptions } from "../../../../../apps/sypi/src/bindings-key.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { testSettings } from "../../../../../apps/sypi/src/testing/settings.ts";

afterEach(() => vi.unstubAllEnvs());

const config = (values: Record<string, Record<string, unknown>>) =>
  configFrom(testSettings(values), "/nonexistent-sypi-home");

describe("starting in linear mode", () => {
  it("holds animations still, whether asked by the setting or by SYTUI_LINEAR=1", () => {
    vi.stubEnv("SYTUI_LINEAR", "");
    expect(config({}).progress.reduceMotion).toBe(false);
    expect(config({ appearance: { linear: true } }).progress.reduceMotion).toBe(true);
    vi.stubEnv("SYTUI_LINEAR", "1");
    expect(config({}).progress.reduceMotion).toBe(true);
  });

  it("names linear to SyTUI only when asked, so SyTUI's own variable still counts", () => {
    vi.stubEnv("SYTUI_LINEAR", "");
    expect(terminalOptions(config({}))).not.toHaveProperty("linear");
  });
});
