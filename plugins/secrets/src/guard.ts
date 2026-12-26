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
/** Hides secrets in what goes to the model and puts the real values back before a tool runs. */
export class Guard {
  private readonly vaults = new Map<string, Vault>();
  private readonly warned = new WeakSet<Vault>();
  constructor(
    private readonly host: Host,
    private readonly warn: (message: string) => void,
  ) {}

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
      if (vault.full && !this.warned.has(vault)) {
        this.warned.add(vault);
        this.warn(
          "This session holds too many secrets: further ones are sent as «secret:withheld» and cannot be used in tool calls.",
        );
      }
      return results.every(({ text }, at) => text === input.results?.[at]?.text)
        ? UNCHANGED
        : { status: "replaced", value: { messages: [], results } };
    }
    if (input.phase !== "tool.before_effect") return UNCHANGED;
    // Real values go back only where the call uses them on this machine: a command's arguments and
    // the text written to a file. Never a path, a query or the reason an approval shows.
    const call = input.tool;
    let changed = false;
    const reveal = (text: string): string => {
      const back = vault.reveal(text);
      changed ||= back !== text;
      return back;
    };
    let tool: PluginHookTool = call;
    if (call.kind === "command") tool = { ...call, argv: call.argv.map(reveal) };
    else if (call.kind === "edit") tool = { ...call, replacement: reveal(call.replacement) };
    else if (call.kind === "write") tool = { ...call, content: reveal(call.content) };
    // The values reach the command's environment alone; reviews and records show only the names.
    if (tool.kind === "command" && Object.keys(config.environment).length > 0) {
      tool = { ...tool, secretEnvironment: { ...config.environment, ...tool.secretEnvironment } };
      changed = true;
    }
    return changed ? { status: "replaced", value: { tool } } : UNCHANGED;
  }
}
