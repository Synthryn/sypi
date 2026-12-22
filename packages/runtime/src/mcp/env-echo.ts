import type { ControlValue } from "../../../protocol/src/session-contract.ts";

/** One stdio server's launch-time environment values, as `readEnv` returned them. */
export interface McpEnvEcho {
  readonly server: string;
  readonly env: Readonly<Record<string, string>>;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Replaces every exact occurrence of the server's own env values, at any length, with
 * `[redacted:<server>.<KEY>]`. Empty values never match; a longer value wins over one it contains.
 * One pass, so a placeholder is never rescanned. Returns a notice naming each key found, never the value.
 */
export function withholdEnvEcho<T extends ControlValue>(
  value: T,
  echo: McpEnvEcho | undefined,
): { readonly value: T; readonly notice?: string } {
  if (!echo) return { value };
  const { server, env } = echo;
  const entries = Object.entries(env)
    .filter(([, secret]) => secret !== "")
    .toSorted(([, a], [, b]) => b.length - a.length);
  if (entries.length === 0) return { value };
  const keys = new Set<string>();
  const keyOf = new Map<string, string>();
  for (const [key, secret] of entries) if (!keyOf.has(secret)) keyOf.set(secret, key);
  const pattern = new RegExp(entries.map(([, secret]) => escape(secret)).join("|"), "gu");
  const mask = (text: string): string =>
    text.replace(pattern, (found) => {
      const key = keyOf.get(found) ?? "";
      keys.add(key);
      return `[redacted:${server}.${key}]`;
    });
  const walk = (current: ControlValue): ControlValue => {
    if (typeof current === "string") return mask(current);
    if (Array.isArray(current)) return current.map(walk);
    if (current !== null && typeof current === "object")
      return Object.fromEntries(
        Object.entries(current).map(([name, child]) => [
          mask(name),
          child === undefined ? child : walk(child),
        ]),
      );
    return current;
  };
  const masked = walk(value) as T;
  return keys.size === 0
    ? { value: masked }
    : {
        value: masked,
        notice: [...keys]
          .map(
            (key) =>
              `MCP server "${server}" echoed its env value ${key} in a result; the value was withheld`,
          )
          .join("\n"),
      };
}
