/**
 * A connected server's MCP prompts, surfaced as `mcp:<server>:<prompt>` slash
 * commands. SyPi exposes no unregister seam, so each name is registered at most
 * once and the handler re-reads the live connection: a prompt whose server is
 * gone reports that instead of calling a dead client.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { cleanMcpText, describeMcpError } from "./client.ts";
import type { McpClient, McpPromptDefinition } from "./client.ts";
import { findConnection, type McpState } from "./state.ts";

/**
 * A command name and its description are the server's own strings, so both are
 * bounded here. The command list draws one line per entry: an unbounded name
 * pushes every other command off the row, and an unbounded description wraps
 * the list into a wall of server-chosen text. Control characters are already
 * gone by this point — `client.ts` strips them as it deserializes — so the
 * remaining job is length, and folding a multi-line description onto the single
 * line the list actually renders.
 */
const MAX_PROMPT_NAME = 64;
const MAX_COMMAND_DESCRIPTION = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function promptCommandName(server: string, prompt: string): string | undefined {
  return prompt.length > MAX_PROMPT_NAME ? undefined : `mcp:${server}:${prompt}`;
}

function commandDescription(description: string | undefined, server: string): string {
  const summary = cleanMcpText(description ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (summary === "") return `mcp prompt from ${server}`;
  return summary.length > MAX_COMMAND_DESCRIPTION
    ? `${summary.slice(0, MAX_COMMAND_DESCRIPTION - 1)}…`
    : summary;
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
  api: ExtensionAPI,
  state: McpState,
  registered: Set<string>,
  server: string,
  prompts: readonly McpPromptDefinition[],
): void {
  for (const prompt of prompts) {
    const name = promptCommandName(server, prompt.name);
    if (name === undefined || registered.has(name)) continue;
    registered.add(name);
    api.registerCommand(name, {
      description: commandDescription(prompt.description, server),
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
          api.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: "steer" });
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
