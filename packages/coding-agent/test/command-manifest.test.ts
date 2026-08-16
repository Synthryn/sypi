import { describe, expect, it } from "vitest";
import {
  COMMAND_MANIFEST,
  formatCommandHelp,
  getBuiltinSlashCommandAliases,
  getBuiltinSlashCommandNames,
  getBuiltinSlashCommands,
  resolveCommandInvocation,
} from "../src/core/command-manifest.ts";

describe("command manifest", () => {
  it("generates contextual text help", () => {
    expect(formatCommandHelp(["session"])).toMatchInlineSnapshot(`
      "sypi session - manage sessions

      Usage:
        sypi session <command>

      Commands:
        continue     continue last session
        resume       open another session
        export       save a session file
        import       open a session file
        list         list sessions
        show         show session details
        delete       delete a session

      Output: interactive, text, json"
    `);
  });

  it("generates stable JSON output contracts", () => {
    expect(formatCommandHelp(["models"], "json")).toMatchInlineSnapshot(`
      "{
        "schemaVersion": 1,
        "command": {
          "path": "models",
          "description": "find a model",
          "usage": "sypi models [search] [--provider <provider>] [--mode text|json]",
          "outputModes": [
            "text",
            "json"
          ],
          "subcommands": [
            {
              "name": "list",
              "description": "list models",
              "outputModes": [
                "text",
                "json"
              ]
            }
          ]
        }
      }"
    `);
    expect(
      COMMAND_MANIFEST.flatMap((command) =>
        command.cli === undefined ? [] : [[command.cli.path.join(" "), command.cli.outputModes]],
      ),
    ).toMatchInlineSnapshot(`
			[
			  [
			    "run",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "setup",
			    [
			      "interactive",
			    ],
			  ],
			  [
			    "models",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "models list",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "auth",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "auth print-api-key",
			    [
			      "text",
			    ],
			  ],
			  [
			    "auth print-bearer-token",
			    [
			      "text",
			    ],
			  ],
			  [
			    "auth login",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "auth list",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "auth logout",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "session",
			    [
			      "interactive",
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "session continue",
			    [
			      "interactive",
			      "text",
			      "json",
			      "rpc",
			    ],
			  ],
			  [
			    "session resume",
			    [
			      "interactive",
			      "text",
			      "json",
			      "rpc",
			    ],
			  ],
			  [
			    "session export",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "session import",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "session list",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "session show",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "session delete",
			    [
			      "text",
			      "json",
			    ],
			  ],
			  [
			    "config",
			    [
			      "interactive",
			    ],
			  ],
			  [
			    "presentation",
			    [
			      "interactive",
			    ],
			  ],
			  [
			    "resource",
			    [
			      "interactive",
			      "text",
			    ],
			  ],
			  [
			    "resource install",
			    [
			      "text",
			    ],
			  ],
			  [
			    "resource remove",
			    [
			      "text",
			    ],
			  ],
			  [
			    "resource uninstall",
			    [
			      "text",
			    ],
			  ],
			  [
			    "resource update",
			    [
			      "text",
			    ],
			  ],
			  [
			    "resource list",
			    [
			      "text",
			    ],
			  ],
			  [
			    "resource config",
			    [
			      "interactive",
			    ],
			  ],
			  [
			    "mcp-serve",
			    [
			      "rpc",
			    ],
			  ],
			]
		`);
  });

  it("dispatches hierarchical commands through compatible runtime routes", () => {
    expect(resolveCommandInvocation(["run", "hello"])).toEqual({
      kind: "passthrough",
      args: ["hello"],
    });
    expect(resolveCommandInvocation(["setup"])).toEqual({ kind: "passthrough", args: ["--setup"] });
    expect(resolveCommandInvocation(["presentation"])).toEqual({
      kind: "passthrough",
      args: ["--presentation"],
    });
    expect(resolveCommandInvocation(["presentation", "invalid-choice"])).toEqual({
      kind: "passthrough",
      args: ["--presentation", "invalid-choice"],
    });
    expect(resolveCommandInvocation(["models", "list", "sonnet"])).toEqual({
      kind: "passthrough",
      args: ["--list-models", "sonnet"],
    });
    expect(resolveCommandInvocation(["session", "continue", "hello"])).toEqual({
      kind: "passthrough",
      args: ["--continue", "hello"],
    });
    expect(resolveCommandInvocation(["resource", "list", "-l"])).toEqual({
      kind: "passthrough",
      args: ["list", "-l"],
    });
    expect(
      resolveCommandInvocation(["session", "delete", "daily", "--yes", "--mode=json"]),
    ).toEqual({
      kind: "delegate",
      handler: "session",
      args: ["session", "delete", "daily", "--yes", "--mode=json"],
    });
    expect(resolveCommandInvocation(["session", "unknown"])).toEqual({
      kind: "error",
      message: 'unknown command "unknown" for "session"',
    });
  });

  it("derives interactive metadata from the shared registry", () => {
    const slashCommands = getBuiltinSlashCommands();
    expect(slashCommands).toEqual(
      expect.arrayContaining([
        { name: "settings", description: "change settings" },
        { name: "model", description: "choose a model", argumentHint: "<provider/model>" },
        { name: "resume", description: "open another session" },
      ]),
    );
    expect(slashCommands.map((command) => command.name)).toEqual([
      "settings",
      "model",
      "session",
      "name",
      "trust",
      "login",
      "logout",
      "new",
      "compact",
      "resume",
      "reload",
      "exit",
      "review",
      "effort",
      "usage",
    ]);
  });

  it("keeps hidden slash commands in the manifest and exposes local usage", () => {
    expect(getBuiltinSlashCommandNames()).toContain("debug");
    expect(getBuiltinSlashCommandNames()).toContain("usage");
    expect(getBuiltinSlashCommands().map((command) => command.name)).not.toContain("debug");
    expect(getBuiltinSlashCommands()).toContainEqual({
      name: "usage",
      description: "show local usage history",
      argumentHint: "[provider [<provider>]]",
    });
  });

  it("keeps compatibility aliases hidden and collision-free", () => {
    const commands = getBuiltinSlashCommands().map((command) => command.name);
    const builtinNames = getBuiltinSlashCommandNames();
    const aliases = getBuiltinSlashCommandAliases();
    expect(aliases).toEqual([
      { name: "models", canonicalName: "model" },
      { name: "export", canonicalName: "session", bare: true },
      { name: "import", canonicalName: "session", bare: true },
      { name: "continue", canonicalName: "resume", bare: true },
      { name: "rename", canonicalName: "name" },
      { name: "clone", canonicalName: "fork" },
      { name: "config", canonicalName: "settings", bare: true },
      { name: "profile", canonicalName: "settings", bare: true, route: "profiles" },
      { name: "theme", canonicalName: "settings", bare: true, route: "appearance/theme" },
      {
        name: "presentation",
        canonicalName: "settings",
        bare: true,
        route: "appearance/presentation",
      },
      { name: "provider", canonicalName: "settings", bare: true, route: "models" },
      { name: "providers", canonicalName: "settings", bare: true, route: "models" },
      { name: "setup", canonicalName: "settings", bare: true, route: "models" },
      { name: "code-review", canonicalName: "review" },
      { name: "cost", canonicalName: "usage", route: "provider" },
      { name: "quit", canonicalName: "exit" },
      { name: "q", canonicalName: "exit", bare: true },
    ]);
    expect(new Set(aliases.map((alias) => alias.name)).size).toBe(aliases.length);
    for (const alias of aliases) {
      expect(commands).not.toContain(alias.name);
      expect(builtinNames).toContain(alias.canonicalName);
    }
  });

  it("keeps picker and help descriptions short, plain, and distinct", () => {
    const descriptions = Object.fromEntries(
      COMMAND_MANIFEST.map((command) => [command.id, command.description]),
    );
    expect(descriptions).toMatchObject({
      "session.import": "open a session file",
      "session.export": "save a session file",
      "interactive.reload": "reload app additions",
    });
    expect(descriptions["session.import"]).not.toBe(descriptions["session.export"]);
    for (const description of Object.values(descriptions)) {
      expect(description.split(/\s+/).length).toBeLessThanOrEqual(5);
      expect(description).not.toContain(",");
      expect(description).not.toMatch(
        /\b(authentication|catalogs|clipboard|configured|extensions|interactive|keybindings|optional|packages|provider|resources|RPC|skills|themes)\b/i,
      );
    }
  });
});
