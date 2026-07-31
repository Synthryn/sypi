import { describe, expect, it } from "vitest";
import {
	COMMAND_MANIFEST,
	formatCommandHelp,
	getBuiltinSlashCommands,
	resolveCommandInvocation,
} from "../src/core/command-manifest.ts";

describe("command manifest", () => {
	it("generates contextual text help", () => {
		expect(formatCommandHelp(["session"])).toMatchInlineSnapshot(`
			"sypi session - Inspect the current session

			Usage:
			  sypi session <command>

			Commands:
			  continue     Continue the previous session
			  resume       Resume a different session
			  export       Export a session
			  import       Import and resume a session from a JSONL file
			  list         List saved sessions
			  show         Show saved session details
			  delete       Delete a saved session

			Output: interactive, text, json"
		`);
		expect(formatCommandHelp(["server"])).toMatchInlineSnapshot(`
			"sypi server - Manage optional background coding sessions

			Usage:
			  sypi server <command>

			Commands:
			  start        Start a background coding session
			  attach       Attach an RPC stream to a background session
			  status       Show background session status
			  stop         Stop a background coding session

			Output: json, rpc"
		`);
	});

	it("generates stable JSON output contracts", () => {
		expect(formatCommandHelp(["models"], "json")).toMatchInlineSnapshot(`
			"{
			  "schemaVersion": 1,
			  "command": {
			    "path": "models",
			    "description": "List available models",
			    "usage": "sypi models [search] [--provider <provider>] [--mode text|json]",
			    "outputModes": [
			      "text",
			      "json"
			    ],
			    "subcommands": [
			      {
			        "name": "list",
			        "description": "List available models",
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
			    "server",
			    [
			      "json",
			      "rpc",
			    ],
			  ],
			  [
			    "server start",
			    [
			      "json",
			    ],
			  ],
			  [
			    "server attach",
			    [
			      "rpc",
			    ],
			  ],
			  [
			    "server status",
			    [
			      "json",
			    ],
			  ],
			  [
			    "server stop",
			    [
			      "json",
			    ],
			  ],
			]
		`);
	});

	it("dispatches hierarchical commands through compatible runtime routes", () => {
		expect(resolveCommandInvocation(["run", "hello"])).toEqual({ kind: "passthrough", args: ["hello"] });
		expect(resolveCommandInvocation(["setup"])).toEqual({ kind: "passthrough", args: ["--setup"] });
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
		expect(resolveCommandInvocation(["server", "attach", "instance-1"])).toEqual({
			kind: "delegate",
			handler: "server",
			args: ["attach", "instance-1"],
		});
		expect(resolveCommandInvocation(["session", "delete", "daily", "--yes", "--mode=json"])).toEqual({
			kind: "delegate",
			handler: "session",
			args: ["session", "delete", "daily", "--yes", "--mode=json"],
		});
		expect(resolveCommandInvocation(["session", "unknown"])).toEqual({
			kind: "error",
			message: 'Unknown command "unknown" for "session"',
		});
	});

	it("derives interactive metadata from the shared registry", () => {
		const slashCommands = getBuiltinSlashCommands();
		expect(slashCommands).toEqual(
			expect.arrayContaining([
				{ name: "settings", description: "Configure optional resources and session settings" },
				{ name: "model", description: "Select model", argumentHint: "<provider/model>" },
				{ name: "resume", description: "Resume a different session" },
			]),
		);
		expect(slashCommands.map((command) => command.name)).toEqual([
			"settings",
			"model",
			"scoped-models",
			"export",
			"import",
			"copy",
			"name",
			"session",
			"hotkeys",
			"fork",
			"clone",
			"tree",
			"trust",
			"login",
			"logout",
			"new",
			"compact",
			"resume",
			"reload",
			"quit",
		]);
	});
});
