import { describe, expect, it } from "vitest";
import { describeScope } from "./scope-text.ts";

describe("describeScope", () => {
  it("names file operations and distinguishes exact paths from patterns", () => {
    expect(
      describeScope({
        family: "file",
        operations: ["read"],
        resource: { kind: "exact", path: "allowed/notes.txt" },
      }),
    ).toBe("read allowed/notes.txt");
    expect(
      describeScope({
        family: "file",
        operations: ["read", "edit"],
        resource: { kind: "glob", path: "src/**" },
      }),
    ).toBe("read and edit paths matching src/**");
  });

  it("states how widely each command mode applies", () => {
    const base = {
      family: "command" as const,
      executable: "/usr/bin/git",
      cwd: { kind: "exact" as const, path: "repo" },
      environmentDigest: "sha256:env",
    };
    expect(describeScope({ ...base, mode: "exact", argv: ["status", "--short"] })).toBe(
      "run /usr/bin/git status --short in repo",
    );
    expect(
      describeScope({
        ...base,
        mode: "positions",
        argv: [
          { kind: "literal", value: "log" },
          { kind: "enum", values: ["-1", "-5"] },
        ],
      }),
    ).toBe("run /usr/bin/git with 2 checked arguments in repo");
    expect(describeScope({ ...base, mode: "program-in-folder" })).toBe(
      "run /usr/bin/git with any arguments in repo",
    );
  });

  it("names the MCP tool and server", () => {
    expect(
      describeScope({
        family: "mcp",
        serverIdentity: "docs-server",
        tool: "search",
        schemaBinding: "sha256:schema",
        argumentsDigest: "sha256:args",
      }),
    ).toBe("call search on docs-server");
  });
});
