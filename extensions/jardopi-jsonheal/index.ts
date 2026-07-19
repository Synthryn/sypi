/**
 * jardopi-jsonheal — heal malformed tool-argument JSON before execution.
 *
 * Weak fallback providers (effort-decay routing to Kimi/MiniMax/etc.) author
 * malformed tool-call JSON more than a frontier model. Pi already repairs the
 * *top-level* arguments at the streaming layer, so at the `tool_call` seam
 * `event.input` is always a parsed object — the residual failure that survives
 * is a *double-encoded* argument: a property the tool's schema types as an
 * object/array arrives as a JSON *string*, often truncated. Pi never unwraps it
 * (the string is valid JSON), so the tool's schema validation fails and a whole
 * turn is wasted on the retry.
 *
 * This hook mutates `event.input` in place (per `types.d.ts:766` — hooks may
 * patch tool arguments there) to unwrap and, if needed, repair such strings.
 * It is schema-guided: it only ever touches a property the tool declares as an
 * object/array, so a genuine string argument (a `content` that happens to start
 * with `{`, say) is never corrupted. FAIL-OPEN throughout — it never blocks, and
 * anything it cannot confidently heal passes through byte-for-byte unchanged.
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
