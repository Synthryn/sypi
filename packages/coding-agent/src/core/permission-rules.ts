import { type Static, Type } from "typebox";

export type PermissionDecision = "allow" | "deny" | "ask";

export const PERMISSION_RULE_SCHEMA = Type.Object(
  {
    action: Type.Union([Type.Literal("allow"), Type.Literal("deny"), Type.Literal("ask")]),
    tool: Type.Optional(Type.String()),
    command: Type.Optional(Type.String()),
    path: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export type PermissionRule = Static<typeof PERMISSION_RULE_SCHEMA>;

export interface PermissionQuery {
  tool: string;
  command?: string;
  path?: string;
}

/** Translate a path glob (`*`, `**`, `?`) into an anchored regular expression. */
export function globToRegExp(glob: string): RegExp {
  let out = "^";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*") {
      if (glob[index + 1] === "*") {
        out += ".*";
        index += 1;
      } else {
        out += "[^/]*";
      }
    } else if (character === "?") {
      out += ".";
    } else if (character !== undefined && /[.+^${}()|[\]\\]/.test(character)) {
      out += `\\${character}`;
    } else if (character !== undefined) {
      out += character;
    }
  }
  return new RegExp(`${out}$`);
}

/** Command globs are not path-aware: `*` crosses everything, including `/`. */
function commandGlobToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\?/g, ".")
    .replace(/\*+/g, ".*");
  return new RegExp(`^${escaped}$`);
}

/**
 * Command globs match either the entire command or a command prefix. Reaching
 * past what the glob spells out is only safe where a match restricts - a guarded
 * pattern or a deny. Grants read the same glob through {@link commandGlobGrants}.
 */
export function commandGlobMatches(glob: string, command: string): boolean {
  if (commandGlobToRegExp(glob).test(command)) return true;
  return commandGlobToRegExp(glob.endsWith("*") ? glob : `${glob}*`).test(command);
}

/**
 * The grant reading: the whole command and nothing appended to it, unless the
 * glob says `*` itself. An allow rule is written from, and shown as, one command,
 * so anything that command is a prefix of - another url, another flag, a file
 * handed to `-d` - is a different command and gets its own answer.
 */
export function commandGlobGrants(glob: string, command: string): boolean {
  return commandGlobToRegExp(glob).test(command);
}

export function ruleMatches(rule: PermissionRule, query: PermissionQuery): boolean {
  if (rule.tool !== undefined && rule.tool !== "*" && rule.tool !== query.tool) return false;
  if (rule.command !== undefined) {
    if (query.command === undefined) return false;
    const matches = rule.action === "allow" ? commandGlobGrants : commandGlobMatches;
    if (!matches(rule.command, query.command)) return false;
  }
  if (rule.path !== undefined) {
    if (query.path === undefined) return false;
    if (!globToRegExp(rule.path).test(query.path)) return false;
  }
  return true;
}

/** First matching rule wins; no match asks the caller for a decision. */
export function evaluate(
  rules: readonly PermissionRule[],
  query: PermissionQuery,
): PermissionDecision {
  for (const rule of rules) {
    if (ruleMatches(rule, query)) return rule.action;
  }
  return "ask";
}
