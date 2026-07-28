/**
 * jardopi-jsonheal — heals malformed tool-argument JSON before execution.
 *
 * Weak fallback models double-encode: a property the tool schema types as an
 * object/array arrives as a JSON *string* (often truncated), which Pi's own
 * top-level repair never unwraps. This hook mutates `event.input` in place,
 * schema-guided so a genuine string arg is never touched, and fails open.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { expectedStructuredType, healArgValue } from "./repair.ts";

interface ToolCallLike {
  toolName: string;
  input: Record<string, unknown>;
}

/** The `properties` map of a tool's parameter schema, when discoverable. */
function toolProperties(pi: ExtensionAPI, toolName: string): Record<string, unknown> | undefined {
  if (typeof pi.getAllTools !== "function") return undefined; // host without the API
  const tool = pi.getAllTools().find((candidate) => candidate.name === toolName);
  const parameters = tool?.parameters;
  if (typeof parameters !== "object" || parameters === null) return undefined;
  const properties = (parameters as { properties?: unknown }).properties;
  if (typeof properties !== "object" || properties === null) return undefined;
  return properties as Record<string, unknown>;
}

/**
 * Heal every double-encoded structural argument in `input`, mutating in place.
 * Returns true when at least one value was healed (for observability in tests).
 */
export function healInput(
  input: Record<string, unknown>,
  properties: Record<string, unknown>,
): boolean {
  let healed = false;
  for (const key of Object.keys(input)) {
    const value = input[key];
    if (typeof value !== "string") continue;
    const expected = expectedStructuredType(properties[key]);
    if (expected === undefined) continue; // schema wants a string/primitive — never touch
    const repaired = healArgValue(value, expected);
    if (repaired === undefined) continue; // not JSON-shaped or unrepairable — pass through
    input[key] = repaired;
    healed = true;
  }
  return healed;
}

export default function (pi: ExtensionAPI): void {
  pi.on("tool_call", (event, _ctx): undefined => {
    const typed = event as unknown as ToolCallLike;
    const properties = toolProperties(pi, typed.toolName);
    if (properties === undefined) return undefined; // no schema — nothing safe to do
    healInput(typed.input, properties);
    return undefined; // never block: healing is best-effort, fail-open
  });
}
