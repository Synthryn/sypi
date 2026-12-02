import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

const environment = (values: Record<string, unknown>) =>
  testConfig({ environment: values }).environment;

describe("terminal environment settings", () => {
  it("default to what the terminal library decides, leaving depth and locale unset", () => {
    expect(environment({})).toMatchObject({
      mouse: "auto",
      hyperlinks: "auto",
      frameBudgetMs: 16,
      renderer: "auto",
      notifications: "auto",
      copyHosts: ["tmux", "rex", "herdr"],
    });
    expect("colorDepth" in environment({})).toBe(false);
    expect("locale" in environment({})).toBe(false);
  });

  it("turns the on/off choice into the library's boolean and reads the host list", () => {
    expect(environment({ hyperlinks: "on" }).hyperlinks).toBe(true);
    expect(environment({ hyperlinks: "off" }).hyperlinks).toBe(false);
    expect(
      environment({ colorDepth: "ansi16", locale: "de-DE", copyHosts: " zellij , screen" }),
    ).toMatchObject({ colorDepth: "ansi16", locale: "de-DE", copyHosts: ["zellij", "screen"] });
  });

  it("refuses a frame budget outside 4 to 100 and an unknown host", () => {
    expect(SETTINGS.get("environment.frameBudgetMs")?.parse(3)).toHaveProperty("error");
    expect(SETTINGS.get("environment.frameBudgetMs")?.parse(100)).toEqual({ value: 100 });
    expect(SETTINGS.get("environment.copyHosts")?.parse("tmux,vim")).toHaveProperty("error");
  });
});
