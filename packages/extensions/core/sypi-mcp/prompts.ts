/**
 * A connected server's MCP prompts, surfaced as `mcp:<server>:<prompt>` slash
 * commands. SyPi exposes no unregister seam, so each name is registered at most
 * once and the handler re-reads the live connection: a prompt whose server is
 * gone reports that instead of calling a dead client.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { describeMcpError } from "./client.ts";
import type { McpClient, McpPromptDefinition } from "./client.ts";
import { findConnection, type McpState } from "./state.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function promptCommandName(server: string, prompt: string): string {
  return `mcp:${server}:${prompt}`;
}

function promptArguments(
  definition: McpPromptDefinition,
  raw: string,
): Record<string, string> | undefined {
  const values = raw.trim() === "" ? [] : raw.trim().split(/\s+/);
  const required = definition.arguments.filter((argument) => argument.required).length;
  if (values.length < required || values.length > definition.arguments.length) return undefined;
  return Object.fromEntries(
    definition.arguments
      .slice(0, values.length)
      .map((argument, index) => [argument.name, values[index] ?? ""]),
  );
}

function promptText(result: Awaited<ReturnType<McpClient["getPrompt"]>>): string {
  const text = result.messages.flatMap((message) => {
    if (!isRecord(message.content) || typeof message.content["text"] !== "string") return [];
    return [`${message.role}: ${message.content["text"]}`];
  });
  return text.join("\n\n");
}

export function registerPromptCommands(
  pi: ExtensionAPI,
  state: McpState,
  registered: Set<string>,
  server: string,
  prompts: readonly McpPromptDefinition[],
): void {
  for (const prompt of prompts) {
    const name = promptCommandName(server, prompt.name);
    if (registered.has(name)) continue;
    registered.add(name);
    pi.registerCommand(name, {
      description: prompt.description ?? `MCP prompt from ${server}`,
      handler: async (raw, ctx): Promise<void> => {
        const connection = findConnection(state, server);
        const current = connection?.prompts.find((entry) => entry.name === prompt.name);
        if (connection === undefined || current === undefined) {
          ctx.ui.notify(
            `mcp: prompt ${server}/${prompt.name} unavailable - reconnect server`,
            "warning",
          );
          return;
        }
        const args = promptArguments(current, raw);
        if (args === undefined) {
          const hint = current.arguments
            .map((argument) => (argument.required ? `<${argument.name}>` : `[${argument.name}]`))
            .join(" ");
          ctx.ui.notify(
            `mcp: prompt ${server}/${prompt.name} expects ${hint || "no arguments"}`,
            "warning",
          );
          return;
        }
        try {
          const text = promptText(await connection.client.getPrompt(current.name, args));
          if (text === "") {
            ctx.ui.notify(`mcp: prompt ${server}/${prompt.name} returned no text`, "warning");
            return;
          }
          pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "steer" });
        } catch (error) {
          ctx.ui.notify(
            `mcp: prompt ${server}/${prompt.name} failed: ${describeMcpError(error)}`,
            "warning",
          );
        }
      },
    });
  }
}
