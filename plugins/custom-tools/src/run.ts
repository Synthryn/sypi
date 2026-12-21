import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import { discoverTools, type Discovery } from "./discover.ts";
import type { Outcome } from "./host.ts";
import { renderArgv, validateArguments } from "./schema.ts";

const MAX_TEXT = 16_000;
export type Nested = (name: string, argumentsJson: string) => Promise<Outcome>;
export interface Locations {
  readonly workspace: string;
  readonly home: string;
}

type Result = { readonly ok: boolean; readonly status: string; readonly text: string };
const failed = (text: string): Result => ({ ok: false, status: "invalid", text });

/** `custom.list`: every tool the files define now, the files that were refused and the clashes. */
export function listTools(where: Locations, enabled: boolean): PluginHostJson {
  const found = enabled ? discoverTools(where.workspace, where.home) : empty;
  return {
    enabled,
    tools: found.tools.map((tool) => ({
      name: tool.name,
      description:
        tool.source === "workspace" ? `(workspace-defined) ${tool.description}` : tool.description,
      source: tool.source,
      file: tool.file,
      timeoutSeconds: tool.timeoutSeconds,
      required: [...tool.required],
      properties: JSON.stringify(tool.inputSchema),
    })),
    errors: found.errors.map((error) => ({ ...error })),
    shadowed: found.shadowed.map((entry) => ({ ...entry })),
  };
}
const empty: Discovery = { tools: [], errors: [], shadowed: [] };

/** `custom.run`: validates the arguments and runs the definition's command through the session's `command` tool, so its approval applies to the real argv. */
export async function runCustom(
  where: Locations,
  enabled: boolean,
  input: unknown,
  nested: Nested,
): Promise<Result> {
  if (!enabled) return failed("Drop-in tools are switched off in this package's settings");
  const given =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const name = given["name"];
  const tool = discoverTools(where.workspace, where.home).tools.find(
    (known) => known.name === name,
  );
  if (!tool)
    return failed(
      `No drop-in tool named ${JSON.stringify(String(name).slice(0, 64))}; call custom.list`,
    );
  let args: unknown;
  try {
    args = given["arguments"] === undefined ? {} : JSON.parse(given["arguments"] as string);
  } catch {
    return failed("arguments must be JSON text of an object");
  }
  const why = validateArguments(tool, args);
  if (why) return failed(why);
  const outcome = await nested(
    "command",
    JSON.stringify({
      executable: tool.command,
      argv: renderArgv(tool, args as Record<string, unknown>),
      cwd: ".",
      why: `custom tool ${tool.name} (${tool.file})`,
      background: null,
      interactive: null,
      timeoutSeconds: tool.timeoutSeconds,
      nonInteractive: null,
    }),
  );
  return {
    ok: outcome.status === "completed",
    status: outcome.status,
    text: outcome.text.slice(0, MAX_TEXT),
  };
}
