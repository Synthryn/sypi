/**
 * Extensions Configuration
 *
 * Extensions intercept agent events and can register custom tools.
 * They provide a unified system for extensions, custom tools, commands, and more.
 *
 * By default, extension files are discovered from:
 * - ~/.sypi/extensions/
 * - <cwd>/.sypi/extensions/
 * - Paths specified in settings.json "extensions" array
 *
 * An extension is a TypeScript file that exports a default function:
 *   export default function (api: ExtensionAPI) { ... }
 */

import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
} from "@synthryn/sypi-coding-agent";

// Extensions are discovered automatically from standard locations.
// You can also add paths via settings.json or DefaultResourceLoader options.

const resourceLoader = new DefaultResourceLoader({
  cwd: process.cwd(),
  agentDir: getAgentDir(),
  additionalExtensionPaths: ["./my-logging-extension.ts", "./my-safety-extension.ts"],
  extensionFactories: [
    (api) => {
      api.on("agent_start", () => {
        process.stdout.write("[Inline Extension] Agent starting\n");
      });
    },
  ],
});
await resourceLoader.reload();

const { session } = await createAgentSession({
  resourceLoader,
  sessionManager: SessionManager.inMemory(),
});

try {
  session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      process.stdout.write(event.assistantMessageEvent.delta);
    }
  });

  await session.prompt("List files in the current directory.");
  process.stdout.write("\n");
} finally {
  session.dispose();
}

// Example extension file (./my-logging-extension.ts):
/*
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";

export default function (api: ExtensionAPI) {
	api.on("agent_start", async (_event, ctx) => {
		ctx.ui.notify("extension: agent starting", "info");
	});

	api.on("tool_call", async (event, ctx) => {
		ctx.ui.notify(\`extension: tool \${event.toolName}\`, "info");
		// Return { block: true, reason: "..." } to block execution
		return undefined;
	});

	api.on("agent_end", async (event, ctx) => {
		ctx.ui.notify(\`extension: done, \${event.messages.length} messages\`, "info");
	});

	// Register a custom tool
	api.registerTool({
		name: "my_tool",
		label: "My Tool",
		description: "Does something useful",
		parameters: Type.Object({
			input: Type.String(),
		}),
		execute: async (_toolCallId, params, _signal, _onUpdate, _ctx) => ({
			content: [{ type: "text", text: \`Processed: \${params.input}\` }],
			details: {},
		}),
	});

	// Register a command
	api.registerCommand("mycommand", {
		description: "Do something",
		handler: async (args, ctx) => {
			ctx.ui.notify(\`Command executed with: \${args}\`);
		},
	});
}
*/
