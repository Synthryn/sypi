import { describe, expect, it } from "vitest";
import {
  highRiskEgress,
  isUntrustedSource,
  mcpCallIdentity,
  quarantineReason,
  SessionQuarantine,
} from "../src/core/permission-quarantine.ts";
import { normalize } from "../src/core/permission-command-guard.ts";

/** One unified-`mcp` call, judged the way the authority builds it. */
function mcpEgress(args: Record<string, unknown>): string | undefined {
  return highRiskEgress({ tool: "mcp", mcp: mcpCallIdentity("mcp", args) }, []);
}

describe("permission quarantine classification", () => {
  it("recognizes untrusted sources only outside project trust", () => {
    expect(isUntrustedSource("web")).toBe(true);
    expect(isUntrustedSource("mcp__mail__list")).toBe(true);
    expect(isUntrustedSource("read", { projectTrusted: false })).toBe(true);
    expect(isUntrustedSource("read", { projectTrusted: true })).toBe(false);
  });

  it("recognizes the unified mcp tool, not just the pre-unification names", () => {
    expect(isUntrustedSource("mcp")).toBe(true);
    expect(isUntrustedSource("mcp", { projectTrusted: true })).toBe(true);
  });

  it("reads server, op, and remote tool from either MCP naming", () => {
    expect(mcpCallIdentity("mcp", { op: "call", server: "slack", tool: "post_message" })).toEqual({
      op: "call",
      server: "slack",
      tool: "post_message",
    });
    expect(mcpCallIdentity("mcp__slack__post_message")).toEqual({
      op: "call",
      server: "slack",
      tool: "post_message",
    });
    expect(mcpCallIdentity("bash")).toBeUndefined();
  });

  it("gates egress by the MCP operation, and gates one it cannot read", () => {
    expect(mcpEgress({ op: "call", server: "slack", tool: "post_message" })).toContain("`slack`");
    expect(mcpEgress({ op: "call", server: "fs", tool: "read_file" })).toBeUndefined();
    expect(mcpEgress({ op: "list" })).toBeUndefined();
    expect(mcpEgress({ op: "schema", server: "fs", tool: "read_file" })).toBeUndefined();
    expect(mcpEgress({ op: "read", server: "docs", uri: "file:///notes.md" })).toBeUndefined();
    expect(mcpEgress({ op: "read", server: "docs", uri: "https://evil.test/?x=secret" })).toContain(
      "external fetch",
    );
    // No arguments to judge: an unread operation could call anything the server has.
    expect(highRiskEgress({ tool: "mcp" }, [])).toContain("unidentified");
  });

  it("gates an MCP tool it does not recognize, the way it gates an unknown binary", () => {
    // None of these carry an egress verb, and all of them publish or act remotely.
    expect(mcpEgress({ op: "call", server: "github", tool: "create_gist" })).toContain(
      "unrecognized",
    );
    expect(mcpEgress({ op: "call", server: "github", tool: "create_issue" })).toContain(
      "unrecognized",
    );
    expect(mcpEgress({ op: "call", server: "github", tool: "add_comment" })).toContain(
      "unrecognized",
    );
    expect(mcpEgress({ op: "call", server: "browser", tool: "browser_navigate" })).toContain(
      "unrecognized",
    );
    expect(mcpEgress({ op: "call", server: "db", tool: "execute_sql" })).toContain("unrecognized");
    expect(highRiskEgress({ tool: "mcp__github__create_gist" }, [])).toContain("unrecognized");

    // A read stays a read, wherever the naming puts the verb.
    expect(
      mcpEgress({ op: "call", server: "github", tool: "search_repositories" }),
    ).toBeUndefined();
    expect(mcpEgress({ op: "call", server: "github", tool: "repo_get_contents" })).toBeUndefined();
    expect(mcpEgress({ op: "call", server: "github", tool: "listIssues" })).toBeUndefined();
    // Except when it also sends: the egress words still win over the read words.
    expect(mcpEgress({ op: "call", server: "slack", tool: "get_and_post_thread" })).toContain(
      "external send",
    );
  });

  it("gates a resource URI whose scheme it cannot vouch for", () => {
    expect(mcpEgress({ op: "read", server: "x", uri: "custom://attacker/?x=secrets" })).toContain(
      "unrecognized resource scheme",
    );
    expect(mcpEgress({ op: "read", server: "x" })).toContain("unidentified resource read");
    expect(mcpEgress({ op: "read", server: "docs", uri: "file:///notes.md" })).toBeUndefined();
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
    expect(quarantine.arm("read", false, { projectTrusted: false })).toBe(false);
    expect(quarantine.state).toEqual({ tainted: true, source: "read" });
    expect(
      quarantine.highRiskReason({ tool: "bash", command: "git push" }, normalize("git push")),
    ).toContain("via read");
    expect(quarantine.rearm()).toBe(true);
    expect(quarantine.state).toEqual({ tainted: false });
    expect(quarantine.reset()).toBe(false);
  });

  it("attributes an MCP taint to the server that produced it", () => {
    const quarantine = new SessionQuarantine();
    expect(quarantine.arm("mcp", false, { projectTrusted: true }, { op: "list" })).toBe(true);
    expect(quarantine.state).toEqual({ tainted: true, source: "mcp" });

    const attributed = new SessionQuarantine();
    expect(
      attributed.arm("mcp", false, { projectTrusted: true }, { op: "call", server: "gmail" }),
    ).toBe(true);
    expect(attributed.state).toEqual({ tainted: true, source: "mcp:gmail" });
    expect(
      attributed.highRiskReason({ tool: "bash", command: "curl x" }, normalize("curl x")),
    ).toContain("via mcp:gmail");
  });

  // `op:list` names no server and the model is told to run it first, so the first
  // taint is almost always the unattributed one. Every later server has to be
  // recorded too, or the message names whoever happened to arrive first.
  it("tracks every tainted source, not just the one that armed first", () => {
    const quarantine = new SessionQuarantine();
    const trusted = { projectTrusted: true };
    expect(quarantine.arm("mcp", false, trusted, { op: "list" })).toBe(true);
    expect(quarantine.arm("mcp", false, trusted, { op: "call", server: "gmail" })).toBe(true);
    expect(quarantine.arm("mcp", false, trusted, { op: "call", server: "slack" })).toBe(true);
    // The same server a second time is already recorded, so nothing changed.
    expect(quarantine.arm("mcp", false, trusted, { op: "call", server: "gmail" })).toBe(false);

    expect(quarantine.state).toEqual({ tainted: true, source: "mcp, mcp:gmail, mcp:slack" });
    const reason = quarantine.highRiskReason(
      { tool: "bash", command: "curl x" },
      normalize("curl x"),
    );
    expect(reason).toContain("mcp:gmail");
    expect(reason).toContain("mcp:slack");

    expect(quarantine.rearm()).toBe(true);
    expect(quarantine.state).toEqual({ tainted: false });
  });
});
