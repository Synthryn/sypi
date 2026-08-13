/**
 * The subagent side of the authority ceiling: a child's argv allowlist and the
 * ceiling it is handed must be the same list, derived once. These assert the
 * seam between `core/subagents/child` and the enforcement in the agent loop —
 * the loop's own contract is covered beside it, in the package that owns it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeProfileDocument } from "../src/core/profile.ts";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE } from "../src/core/session-style.ts";
import {
  allowedToolsFor,
  buildChildPrompt,
  childArgs,
  childEnv,
  DEFAULT_CHILD_TOOLS,
  subagentLaunchCommand,
  SUBAGENT_PROFILE_IDENTITY_ENV,
  type SubagentProfileIdentity,
} from "../src/core/subagent-child.ts";
import type { SubagentAgentDef as AgentDef, SubagentProfile } from "../src/core/subagent-facade.ts";
import {
  AUTHORITY_CEILING_ENV,
  authorityCeiling,
  resetToolAuthority,
  setSessionPosture,
} from "../src/core/tool-authority.ts";

const SUBAGENT_ENV = "SYPI_SUBAGENT";

/** The `--tools` value `childArgs` put on the child's command line. */
function argvTools(
  agent: AgentDef,
  profile?: string,
  effectiveProfile?: SubagentProfile,
): string[] {
  const args = childArgs(agent, profile, effectiveProfile);
  const at = args.indexOf("--tools");
  const encoded = args[at + 1] ?? "";
  return encoded === "" ? [] : encoded.split(",");
}

/** The ceiling `childEnv` published, parsed back off the wire. */
function publishedCeiling(
  agent: AgentDef,
  profile?: string,
  effectiveProfile?: SubagentProfile,
): Record<string, unknown> {
  const env = childEnv({}, agent, "/reply", profile, undefined, effectiveProfile);
  return JSON.parse(env[AUTHORITY_CEILING_ENV] ?? "") as Record<string, unknown>;
}

function publishedProfileIdentity(
  baseEnv: NodeJS.ProcessEnv,
  agent: AgentDef,
  identity?: SubagentProfileIdentity,
): Record<string, unknown> | undefined {
  const encoded = childEnv(baseEnv, agent, "/reply", undefined, identity)[
    SUBAGENT_PROFILE_IDENTITY_ENV
  ];
  return encoded === undefined ? undefined : (JSON.parse(encoded) as Record<string, unknown>);
}

function def(over: Partial<AgentDef>): AgentDef {
  return { name: "child", description: "", prompt: "p", ...over };
}

afterEach(() => {
  Reflect.deleteProperty(process.env, AUTHORITY_CEILING_ENV);
  Reflect.deleteProperty(process.env, SUBAGENT_ENV);
  setSessionPosture("suggest");
  resetToolAuthority();
});

describe("subagent authority ceiling", () => {
  it("reuses the running CLI instead of requiring sypi on PATH", () => {
    expect(
      subagentLaunchCommand({
        environment: {},
        executablePath: "/usr/bin/node",
        entryPath: "/opt/sypi/dist/cli.js",
        bunBinary: false,
      }),
    ).toEqual({ command: "/usr/bin/node", prefixArgs: ["/opt/sypi/dist/cli.js"] });
    expect(
      subagentLaunchCommand({
        environment: {},
        executablePath: "/opt/sypi/sypi",
        bunBinary: true,
      }),
    ).toEqual({ command: "/opt/sypi/sypi", prefixArgs: [] });
    expect(
      subagentLaunchCommand({
        environment: { SYPI_SUBAGENT_CMD: "/tmp/test-sypi" },
        executablePath: "/usr/bin/node",
        entryPath: "/opt/sypi/dist/cli.js",
        bunBinary: false,
      }),
    ).toEqual({ command: "/tmp/test-sypi", prefixArgs: [] });
  });

  it("resolves named profile style switches through package state", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-subagent-profile-"));
    const previous = process.env["SYPI_CODING_AGENT_DIR"];
    process.env["SYPI_CODING_AGENT_DIR"] = agentDir;
    try {
      writeProfileDocument(agentDir, "quiet", { style: { terseOutput: false } });
      const prompt = buildChildPrompt(def({}), "quiet");
      expect(prompt).not.toContain(TERSE_OUTPUT_RULE);
      expect(prompt).toContain(MINIMAL_SOLUTION_RULE);
    } finally {
      if (previous === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = previous;
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("publishes the same allowlist the child's argv carries", () => {
    resetToolAuthority();
    const d = def({ tools: ["read", "grep", "bash"] });
    expect(argvTools(d)).toEqual(["read", "grep", "bash"]);
    expect(publishedCeiling(d)["tools"]).toEqual(argvTools(d));
    expect(publishedCeiling(d)["tools"]).toEqual(allowedToolsFor(d));
  });

  it("publishes the read-only default when a def declares no tools", () => {
    resetToolAuthority();
    const ceiling = publishedCeiling(def({}));
    expect(ceiling["tools"]).toEqual([...DEFAULT_CHILD_TOOLS]);
    expect(argvTools(def({}))).toEqual([...DEFAULT_CHILD_TOOLS]);
  });

  it("applies both profile tool ceilings to child argv and enforcement", () => {
    const profile: SubagentProfile = {
      name: "work-safe",
      body: {},
      tools: ["read", "grep", "bash", "agent"],
      subagentTools: ["read", "agent"],
    };
    const child = def({ tools: ["read", "grep", "bash", "agent"], delegate: true });

    expect(argvTools(child, profile.name, profile)).toEqual(["read", "agent"]);
    expect(publishedCeiling(child, profile.name, profile)).toMatchObject({
      tools: ["read", "agent"],
      bypassAllowed: false,
    });
  });

  it("keeps an explicit empty subagent ceiling empty", () => {
    const profile: SubagentProfile = {
      name: "locked",
      body: {},
      subagentTools: [],
    };
    const child = def({ tools: ["read", "bash"] });

    expect(argvTools(child, profile.name, profile)).toEqual([]);
    expect(publishedCeiling(child, profile.name, profile)["tools"]).toEqual([]);
  });

  it("leaves child argv and environment unchanged without a profile identity", () => {
    const d = def({ tools: ["read"] });
    expect(childArgs(d)).toEqual(["--tools", "read"]);
    expect(childEnv({}, d, "/reply")[SUBAGENT_PROFILE_IDENTITY_ENV]).toBeUndefined();
  });

  it("publishes only an explicit non-secret profile identity", () => {
    const identity: SubagentProfileIdentity = {
      name: "work-safe",
      revision: "revision-7",
      runtimeGeneration: 12,
    };
    expect(publishedProfileIdentity({}, def({ tools: ["read"] }), identity)).toEqual(identity);
  });

  it("pins a child launch to the parent's profile", () => {
    expect(childArgs(def({ tools: ["read"] }), "work-safe")).toEqual([
      "--profile",
      "work-safe",
      "--tools",
      "read",
    ]);
  });

  it("strips the agent tool from both halves unless the def may delegate", () => {
    resetToolAuthority();
    const leaf = def({ tools: ["read", "agent"] });
    expect(argvTools(leaf)).toEqual(["read"]);
    expect(publishedCeiling(leaf)["tools"]).toEqual(["read"]);

    const delegator = def({ tools: ["read", "agent"], delegate: true });
    expect(argvTools(delegator)).toEqual(["read", "agent"]);
    expect(publishedCeiling(delegator)["tools"]).toEqual(["read", "agent"]);
  });

  it("gives bundled handoff roles only the parent ping capability", () => {
    resetToolAuthority();
    const leaf = def({ tools: ["read"], handoffRequired: true });
    expect(argvTools(leaf)).toEqual(["read", "agent"]);
    expect(publishedCeiling(leaf)["tools"]).toEqual(["read", "agent"]);
    expect(childEnv({}, leaf, "/reply")["SYPI_SUBAGENT_AGENT_OPS"]).toBe("ping");
  });

  it("never passes the bypass down, whatever the parent holds", () => {
    resetToolAuthority();
    expect(authorityCeiling().bypassAllowed).toBe(true); // an unconstrained owner session
    expect(publishedCeiling(def({ tools: ["read"] }))["bypassAllowed"]).toBe(false);
  });

  it("intersects with the parent's ceiling, so a child of a child only narrows", () => {
    process.env[SUBAGENT_ENV] = "1";
    process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
      bypassAllowed: false,
      posture: "suggest",
      tools: ["read", "grep"],
    });
    resetToolAuthority();
    // The def asks for more than this process was granted; only the overlap survives.
    const nested = def({ tools: ["read", "bash", "write"] });
    const ceiling = publishedCeiling(nested);
    expect(argvTools(nested)).toEqual(["read"]);
    expect(ceiling["tools"]).toEqual(["read"]);
  });

  it("inherits a nested profile identity without letting it widen the ceiling", () => {
    process.env[SUBAGENT_ENV] = "1";
    process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
      bypassAllowed: false,
      posture: "suggest",
      tools: ["read"],
    });
    resetToolAuthority();
    const inherited: SubagentProfileIdentity = {
      name: "work-safe",
      revision: "revision-7",
      runtimeGeneration: 12,
    };
    const nestedBase = {
      [SUBAGENT_PROFILE_IDENTITY_ENV]: JSON.stringify(inherited),
    };
    const child = def({ tools: ["read", "bash"], delegate: true });

    expect(publishedProfileIdentity(nestedBase, child)).toEqual(inherited);
    expect(
      JSON.parse(childEnv(nestedBase, child, "/reply")[AUTHORITY_CEILING_ENV] ?? ""),
    ).toMatchObject({
      tools: ["read"],
      bypassAllowed: false,
    });
  });

  it("hands a child the least when the parent's own grant is malformed", () => {
    process.env[SUBAGENT_ENV] = "1";
    process.env[AUTHORITY_CEILING_ENV] = "{not json";
    resetToolAuthority();
    expect(authorityCeiling().bypassAllowed).toBe(false);
    expect(authorityCeiling().posture).toBe("suggest");
    const nested = def({ tools: ["bash"] });
    expect(argvTools(nested)).toEqual([]);
    expect(publishedCeiling(nested)["posture"]).toBe("suggest");
  });

  it("clamps the published posture to the parent's, never above it", () => {
    process.env[SUBAGENT_ENV] = "1";
    process.env[AUTHORITY_CEILING_ENV] = JSON.stringify({
      bypassAllowed: false,
      posture: "copilot",
    });
    resetToolAuthority();
    setSessionPosture("autopilot");
    expect(publishedCeiling(def({ tools: ["read"] }))["posture"]).toBe("copilot");
  });
});
