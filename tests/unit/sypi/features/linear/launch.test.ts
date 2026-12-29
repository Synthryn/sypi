import { afterEach, describe, expect, it, vi } from "vitest";
import { terminalOptions } from "../../../../../apps/sypi/src/bindings-key.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import {
  linearRefusal,
  rawForLinear,
} from "../../../../../apps/sypi/src/features/linear/support.ts";
import { parseArguments } from "../../../../../apps/sypi/src/runtime/launch-args.ts";
import { testSettings } from "../../../../../apps/sypi/src/testing/settings.ts";

afterEach(() => vi.unstubAllEnvs());

const config = (values: Record<string, Record<string, unknown>>) =>
  configFrom(testSettings(values), "/nonexistent-sypi-home");

describe("starting in linear mode", () => {
  it("is refused for --linear on a SyTUI without it, and only there", () => {
    const { overrides } = parseArguments(["--linear"], {});
    expect(linearRefusal(overrides, false)).toMatch(/needs a newer SyTUI/u);
    expect(linearRefusal(overrides, true)).toBeUndefined();
    expect(linearRefusal(parseArguments([], {}).overrides, false)).toBeUndefined();
  });

  it("holds animations still, whether asked by the setting or by SYTUI_LINEAR=1", () => {
    vi.stubEnv("SYTUI_LINEAR", "");
    expect(config({}).progress.reduceMotion).toBe(false);
    expect(config({ appearance: { linear: true } }).progress.reduceMotion).toBe(true);
    vi.stubEnv("SYTUI_LINEAR", "1");
    expect(config({}).progress.reduceMotion).toBe(true);
  });

  it("takes raw mode while a linear app runs and gives it back", () => {
    const modes: boolean[] = [];
    const input = {
      isTTY: true,
      setRawMode(raw: boolean) {
        modes.push(raw);
        return this as unknown as NodeJS.ReadStream;
      },
    };
    rawForLinear(false, input)();
    expect(modes).toEqual([]);
    rawForLinear(true, input)();
    expect(modes).toEqual([true, false]);
  });

  it("names linear to SyTUI only when asked, so SyTUI's own variable still counts", () => {
    vi.stubEnv("SYTUI_LINEAR", "");
    expect(terminalOptions(config({}))).not.toHaveProperty("linear");
  });
});
