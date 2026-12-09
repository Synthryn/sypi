import type { Rule } from "./rules.ts";

/** The shipped rules: on by default, switched off with `builtinRules` or one at a time with `disabledRules`. */
export const DEFAULT_RULES: readonly Rule[] = [
  {
    id: "secret-in-output",
    watch: "text",
    action: "stop",
    pattern:
      "(sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)",
    ignoreCase: false,
    tools: [],
    paths: [],
    outside: [],
    description: "Stops the turn when a reply contains an API key or private key.",
    message: "A reply contains what looks like a secret. The turn was stopped before it went on.",
    enabled: true,
  },
  {
    id: "todo-mentioned",
    watch: "text",
    action: "remind",
    pattern: "\\bTODO\\b",
    ignoreCase: false,
    tools: [],
    paths: [],
    outside: [],
    description: "Reminds the model to record a TODO it mentioned in the todo list.",
    message: "Your last reply mentions a TODO. Record it in the todo list so it is not forgotten.",
    enabled: true,
  },
];
