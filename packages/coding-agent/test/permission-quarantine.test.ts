import { describe, expect, it } from "vitest";
import {
  highRiskEgress,
  isUntrustedSource,
  quarantineReason,
  SessionQuarantine,
} from "../src/core/permission-quarantine.ts";
import { normalize } from "../src/core/permission-command-guard.ts";

describe("permission quarantine classification", () => {
  it("recognizes untrusted sources only outside project trust", () => {
    expect(isUntrustedSource("web")).toBe(true);
    expect(isUntrustedSource("mcp__mail__list")).toBe(true);
    expect(isUntrustedSource("read", { projectTrusted: false })).toBe(true);
    expect(isUntrustedSource("read", { projectTrusted: true })).toBe(false);
  });

  it("fails closed for high-risk egress and leaves local work open", () => {
    expect(
      highRiskEgress(
        { tool: "bash", command: "git push origin main" },
        normalize("git push origin main"),
      ),
    ).toContain("git push");
    expect(
      highRiskEgress({ tool: "bash", command: "node -e x" }, normalize("node -e x")),
    ).toContain("inline-script");
    expect(
      highRiskEgress({ tool: "bash", command: "npm test" }, normalize("npm test")),
    ).toBeUndefined();
    expect(highRiskEgress({ tool: "mcp__slack__postMessage" }, [])).toContain("MCP");
  });

  it("preserves quarantine remedy wording", () => {
    expect(quarantineReason("network egress via `curl`", "web")).toContain(
      "/settings → Permissions",
    );
  });

  it("owns session-only taint, reset, rearm, and egress gate state", () => {
    const quarantine = new SessionQuarantine();
    expect(quarantine.state).toEqual({ tainted: false });
    expect(quarantine.arm("read", false, { projectTrusted: true })).toBe(false);
    expect(quarantine.arm("read", false, { projectTrusted: false })).toBe(true);
    expect(quarantine.arm("web", false)).toBe(false);
    expect(quarantine.state).toEqual({ tainted: true, source: "read" });
    expect(
      quarantine.highRiskReason({ tool: "bash", command: "git push" }, normalize("git push")),
    ).toContain("via read");
    expect(quarantine.rearm()).toBe(true);
    expect(quarantine.state).toEqual({ tainted: false });
    expect(quarantine.reset()).toBe(false);
  });
});
