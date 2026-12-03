import { isHidden, type McpToolFilter } from "../../runtime/mcp.ts";

/** An HTTP header field name (RFC 9110 token); the runtime refuses the ones the transport owns. */
export const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u;

/** A header value the runtime stores: printable ASCII, up to 8192 characters, no outer spaces. */
export const HEADER_VALUE = /^[\x21-\x7e](?:[\x20-\x7e]{0,8190}[\x21-\x7e])?$/u;

/** The longest per-server timeout the runtime accepts, in seconds. */
const MAX_TIMEOUT = 600;

/**
 * The filter after flipping `name` between shown and hidden. A name the filter lists but the server
 * no longer offers is kept. Emptying `include` would mean "everything", so it becomes an
 * `exclude` of all `tools` instead.
 */
export function toggleTool(
  filter: McpToolFilter | undefined,
  name: string,
  tools: readonly string[],
): McpToolFilter | undefined {
  const hidden = isHidden(filter, name);
  let include = filter?.include;
  let exclude = filter?.exclude;
  if (hidden) {
    exclude = exclude?.filter((each) => each !== name);
    if (include !== undefined && !include.includes(name)) include = [...include, name];
  } else if (include !== undefined) {
    include = include.filter((each) => each !== name);
    if (include.length === 0) {
      include = undefined;
      exclude = [...new Set([...(exclude ?? []), ...tools])];
    }
  } else exclude = [...(exclude ?? []), name];
  const kept: McpToolFilter = {
    ...(include === undefined || include.length === 0 ? {} : { include }),
    ...(exclude === undefined || exclude.length === 0 ? {} : { exclude }),
  };
  return Object.keys(kept).length === 0 ? undefined : kept;
}

/**
 * The timeout field as the draft carries it: `undefined` for a new server left empty, `null` to
 * remove a saved one, a whole number of seconds, or the problem.
 */
export function parseTimeout(
  text: string,
  editing: boolean,
): { readonly value: number | null | undefined } | { readonly error: string } {
  const trimmed = text.trim();
  if (trimmed === "") return { value: editing ? null : undefined };
  const seconds = Number(trimmed);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIMEOUT)
    return { error: `the timeout is a whole number of seconds, 1 to ${MAX_TIMEOUT}` };
  return { value: seconds };
}
