import { describe, expect, it } from "vitest";
import { piSessionEnvironment } from "./fixtures.ts";

describe("bench harness session environment", () => {
  it("passes only runtime variables and blocks inherited credentials", () => {
    const environment = {
      PATH: "/safe/bin",
      LANG: "C",
      PROVIDER_API_KEY: "must-not-reach-child",
      SERVICE_TOKEN: "must-not-reach-child",
    };

    expect(piSessionEnvironment("/tmp/agent", true, environment)).toEqual({
      PATH: "/safe/bin",
      LANG: "C",
      SYPI_CODING_AGENT_DIR: "/tmp/agent",
      PI_CODING_AGENT: "true",
      PI_SKIP_VERSION_CHECK: "1",
      TERM: "xterm-256color",
      PI_OFFLINE: "1",
    });
  });
});
