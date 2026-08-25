/**
 * {{command}} — a minimal sypi extension.
 *
 * Registers one slash command and one model-facing tool as a working starting
 * point. Replace the bodies with your own behavior. The package stays
 * compliant as long as it imports only the public extension API,
 * @synthryn/sypi-coding-agent/extension-api, @synthryn/sypi-tui, typebox, and
 * node builtins.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { Type } from "typebox";

export default function (sypi: ExtensionAPI): void {
  // Slash command: /{{command}} <name>
  sypi.registerCommand("{{command}}", {
    description: "Greet a person",
    handler: async (_args, ctx) => {
      ctx.ui.notify("Hello from {{command}}!", "info");
    },
  });

  // Model-facing tool: {{command}}_greet
  sypi.registerTool({
    name: "{{command}}_greet",
    label: "Greet",
    description: "Generate a greeting for a person",
    parameters: Type.Object({
      name: Type.String({ description: "Name to greet" }),
    }),
    execute: async (_toolCallId, params, _signal, _onUpdate, _ctx) => ({
      content: [{ type: "text", text: `Hello, ${params.name}!` }],
      details: {},
    }),
  });
}
