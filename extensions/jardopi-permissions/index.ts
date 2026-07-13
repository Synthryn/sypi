/**
 * jardopi-permissions — conditional command blocking (PLAN ext #9, E4).
 *
 * A `tool_call` gate that consults the active profile's ruleset via
 * core/perm-client: allow → pass, deny → block, ask → interactive prompt
 * (allow once / deny once / always-allow / always-deny, persisted per profile).
 * Headless/subagent contexts deny-by-default. Secret files are NOT blocked
 * here — jardopi-redact masks them (SEC5); permissions passes them through.
 * A `/permissions` command lists and hand-edits the active ruleset.
 */
import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  check,
  evaluate,
  isSecretFile,
  loadRuleset,
  readProfile,
  rulesetFor,
  rulesetPath,
  type PermissionQuery,
  type PermissionRule,
} from "../../core/index.ts";

/** Extract a permission query from a tool-call event. */
export function queryFromToolCall(
  toolName: string,
  input: Record<string, unknown>,
): PermissionQuery {
  const query: PermissionQuery = { tool: toolName };
  const command = input["command"];
  if (typeof command === "string") query.command = command;
  const path = input["path"] ?? input["file"] ?? input["filePath"];
  if (typeof path === "string") query.path = path;
  return query;
}

/** Which ruleset is active for this cwd. */
function activeRuleset(cwd: string): string {
  return rulesetFor(readProfile(activeProfile(cwd)));
}

/** Append an "always" decision to the active ruleset (persists across sessions). */
export function persistRule(ruleset: string, rule: PermissionRule): void {
  appendFileSync(rulesetPath(ruleset), `${JSON.stringify(rule)}\n`);
}

interface ToolCallEvent {
  toolName: string;
  input: Record<string, unknown>;
}

interface PromptUi {
  hasUI: boolean;
  ui: {
    select: (title: string, options: readonly string[]) => Promise<string | undefined>;
    notify: (message: string, level?: string) => void;
  };
}

export default function (pi: ExtensionAPI): void {
  pi.on("tool_call", async (event, ctx) => {
    const typed = event as unknown as ToolCallEvent;
    const query = queryFromToolCall(typed.toolName, typed.input);

    // SEC5: secret files are redact's domain — never blocked here.
    if (query.path !== undefined && isSecretFile(query.path)) return undefined;

    const cwd = (ctx as { cwd: string }).cwd;
    const ruleset = activeRuleset(cwd);
    // Resolve the raw decision; handle the headless "ask" downgrade here so the
    // block reason names the real cause (no UI) rather than a phantom rule.
    const decision = check(query, { ruleset, cwd });

    if (decision === "allow") return undefined;
    if (decision === "deny") {
      return {
        block: true,
        reason: `blocked by jardopi-permissions (ruleset "${ruleset}"): ${describeQuery(query)}`,
      };
    }

    // ask — interactive only; headless already downgraded to deny above.
    const prompt = ctx as unknown as PromptUi;
    if (!prompt.hasUI) {
      return { block: true, reason: "denied (no interactive UI to confirm)" };
    }
    const choice = await prompt.ui.select(`Allow ${describeQuery(query)}?`, [
      "allow once",
      "deny once",
      "always allow",
      "always deny",
    ]);
    if (choice === "always allow") {
      persistRule(ruleset, ruleFor(query, "allow"));
      return undefined;
    }
    if (choice === "always deny") {
      persistRule(ruleset, ruleFor(query, "deny"));
      return { block: true, reason: "denied and remembered" };
    }
    if (choice === "allow once") return undefined;
    return { block: true, reason: "denied" };
  });

  pi.registerCommand("permissions", {
    description: "Show the active permission ruleset (and its file path to edit)",
    handler: async (_args, ctx) => {
      const cwd = (ctx as { cwd: string }).cwd;
      const ruleset = activeRuleset(cwd);
      const rules = loadRuleset(ruleset);
      const lines = rules.map((rule, i) => `${i + 1}. ${JSON.stringify(rule)}`);
      const body =
        `ruleset "${ruleset}" (${rulesetPath(ruleset)})\n` +
        (lines.length > 0 ? lines.join("\n") : "(no rules — everything prompts)");
      (ctx as { ui: { notify: (m: string, l?: string) => void } }).ui.notify(body, "info");
    },
  });
}

function ruleFor(query: PermissionQuery, action: "allow" | "deny"): PermissionRule {
  const rule: PermissionRule = { action, tool: query.tool };
  if (query.command !== undefined) rule.command = `${firstWord(query.command)}*`;
  if (query.path !== undefined) rule.path = query.path;
  return rule;
}

function firstWord(command: string): string {
  const trimmed = command.trim();
  const space = trimmed.indexOf(" ");
  return space === -1 ? trimmed : trimmed.slice(0, space);
}

function describeQuery(query: PermissionQuery): string {
  if (query.command !== undefined) return `\`${query.command}\``;
  if (query.path !== undefined) return `${query.tool} ${query.path}`;
  return query.tool;
}

// Re-export the pure evaluator so tests can exercise it without a harness.
export { evaluate };
