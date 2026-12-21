import type {
  PluginHookTool,
  PluginTextPiece,
  PluginTransformInput,
} from "@synthryn/sypi/sdk/hooks";
import type { Host } from "./host.ts";
import { Vault } from "./vault.ts";

export type Outcome =
  | { readonly status: "unchanged" }
  | {
      readonly status: "replaced";
      readonly value:
        | { readonly messages: readonly []; readonly results: readonly PluginTextPiece[] }
        | { readonly tool: PluginHookTool };
    };
const UNCHANGED: Outcome = { status: "unchanged" };
/** Sessions whose secrets are remembered; the oldest is dropped past this. */
const MAX_SESSIONS = 64;
/** Fields that identify the call; a placeholder is never put back into these. */
const KEEP = new Set([
  "kind",
  "callId",
  "expectedRevision",
  "mode",
  "skillId",
  "range",
  "maxResults",
]);

/** Hides secrets in what goes to the model and puts the real values back before a tool runs. */
export class Guard {
  private readonly vaults = new Map<string, Vault>();
  constructor(private readonly host: Host) {}

  private vault(sessionId: string): Vault {
    let vault = this.vaults.get(sessionId);
    if (!vault) {
      if (this.vaults.size >= MAX_SESSIONS)
        for (const oldest of this.vaults.keys()) {
          this.vaults.delete(oldest);
          break;
        }
      vault = new Vault();
      this.vaults.set(sessionId, vault);
    }
    return vault;
  }

  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    const config = await this.host.settings(occurrenceId, input.scope);
    if (!config.enabled) return UNCHANGED;
    const vault = this.vault(input.scope.sessionId);
    if (input.phase === "message.before_request") {
      if (input.results === undefined) return UNCHANGED;
      const results = input.results.map(({ id, text }) => ({
        id,
        text: vault.conceal(text, config),
      }));
      return results.every(({ text }, at) => text === input.results?.[at]?.text)
        ? UNCHANGED
        : { status: "replaced", value: { messages: [], results } };
    }
    if (input.phase !== "tool.before_effect") return UNCHANGED;
    let changed = false;
    const restore = (value: unknown, key?: string): unknown => {
      if (typeof value === "string") {
        const back = key !== undefined && KEEP.has(key) ? value : vault.reveal(value);
        changed ||= back !== value;
        return back;
      }
      if (Array.isArray(value)) return value.map((item) => restore(item, key));
      if (value !== null && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value).map(([name, item]) => [name, restore(item, name)]),
        );
      return value;
    };
    let tool = restore(input.tool) as PluginHookTool;
    // The values reach the command's environment alone; reviews and records show only the names.
    if (tool.kind === "command" && Object.keys(config.environment).length > 0) {
      tool = { ...tool, secretEnvironment: { ...config.environment, ...tool.secretEnvironment } };
      changed = true;
    }
    return changed ? { status: "replaced", value: { tool } } : UNCHANGED;
  }
}
