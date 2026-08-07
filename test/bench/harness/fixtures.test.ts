import { describe, expect, it } from "vitest";
import { sypiSessionEnvironment } from "./fixtures.ts";

describe("bench harness session environment", () => {
  it("passes only runtime variables and blocks inherited credentials", () => {
    const environment = {
      PATH: "/safe/bin",
      LANG: "C",
      PROVIDER_API_KEY: "must-not-reach-child",
      SERVICE_TOKEN: "must-not-reach-child",
    };

    expect(sypiSessionEnvironment("/tmp/agent", true, environment)).toEqual({
      PATH: "/safe/bin",
      LANG: "C",
      SYPI_CODING_AGENT_DIR: "/tmp/agent",
      SYPI_CODING_AGENT: "true",
      TERM: "xterm-256color",
      SYPI_OFFLINE: "1",
    });
  });
});
