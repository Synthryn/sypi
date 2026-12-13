import {
  HOST_TOOL_LIMITS,
  HOST_TOOL_NAME,
  type HostToolDeclaration,
} from "../../../protocol/src/host-tools-contract.ts";
import { mcpValueReflectsCredential } from "../agent/file-turn-core.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Checks a connection's declared tools. `reserved` are the names the model already has (built-in
 * tools); a clash names the tool. Throws a TypeError naming what is wrong.
 */
export function parseHostToolDeclarations(
  value: unknown,
  reserved: ReadonlySet<string>,
  credentials: readonly string[],
): readonly HostToolDeclaration[] {
  if (!Array.isArray(value)) throw new TypeError("host tools must be a list");
  if (value.length > HOST_TOOL_LIMITS.tools)
    throw new TypeError(`host tools: at most ${HOST_TOOL_LIMITS.tools} tools may be declared`);
  const seen = new Set<string>();
  return Object.freeze(
    value.map((raw: unknown, index): HostToolDeclaration => {
      if (!isObject(raw)) throw new TypeError(`host tool #${index + 1} must be an object`);
      const { name, description, label, parameters } = raw;
      if (typeof name !== "string" || !HOST_TOOL_NAME.test(name))
        throw new TypeError(
          `host tool #${index + 1} name must be 1-64 letters, digits, "_" or "-"`,
        );
      if (reserved.has(name))
        throw new TypeError(`host tool "${name}" collides with a built-in tool of that name`);
      // Aliases the runtime gives MCP and plugin tools, and the MCP discovery tool.
      if (name.startsWith("mcp_") || name.includes("__") || name === "search_mcp_tools")
        throw new TypeError(
          `host tool "${name}" collides with the names of MCP and plugin tools ("mcp_" prefix, "__", "search_mcp_tools")`,
        );
      if (seen.has(name)) throw new TypeError(`host tool "${name}" is declared twice`);
      seen.add(name);
      if (
        typeof description !== "string" ||
        description.trim() === "" ||
        Buffer.byteLength(description) > HOST_TOOL_LIMITS.descriptionBytes
      )
        throw new TypeError(
          `host tool "${name}" needs a description of at most ${HOST_TOOL_LIMITS.descriptionBytes} bytes`,
        );
      if (label !== undefined && typeof label !== "string")
        throw new TypeError(`host tool "${name}" label must be text`);
      if (!isObject(parameters) || parameters["type"] !== "object")
        throw new TypeError(
          `host tool "${name}" parameters must be a JSON Schema with type "object"`,
        );
      if (Buffer.byteLength(JSON.stringify(parameters)) > HOST_TOOL_LIMITS.schemaBytes)
        throw new TypeError(
          `host tool "${name}" parameters exceed ${HOST_TOOL_LIMITS.schemaBytes} bytes`,
        );
      if (
        credentials.some((credential) =>
          mcpValueReflectsCredential(
            { name, description, label, parameters } as ControlObject,
            credential,
          ),
        )
      )
        throw new TypeError(`host tool "${name}" declaration contains a selected credential`);
      return Object.freeze({
        name,
        description,
        ...(label === undefined ? {} : { label }),
        parameters: parameters as ControlObject,
      });
    }),
  );
}
