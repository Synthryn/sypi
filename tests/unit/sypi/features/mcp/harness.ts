import type { ControlResult } from "../../../../../apps/sypi/src/runtime/control.ts";
import type {
  McpConsent,
  McpContextItem,
  McpContextOutcome,
  McpContextRequest,
  McpContextSource,
  McpGrantDecision,
  McpOriginal,
  McpPromptCommand,
} from "../../../../../apps/sypi/src/runtime/mcp-context.ts";

interface Held {
  readonly item: McpContextItem;
  readonly serverId: string;
  /** What reading or getting it returns. */
  readonly content: string;
}

/** MCP context held in this process. */
export interface MemoryMcpContext extends McpContextSource {
  /** Switch the active profile, as the runtime does when another profile is opened. */
  setOwner(owner: string | undefined): void;
  /** Make the next mapping read fail or wait; `"hold"` returns a release function. */
  mappingMode: "ready" | "failed";
  /** How many operations really read from a server. */
  readonly reads: () => number;
  readonly requests: () => readonly McpContextRequest[];
}

export function inMemoryMcpContext(options: {
  readonly owner?: string;
  readonly items: readonly Held[];
  readonly commands?: readonly (McpPromptCommand & { readonly content: string })[];
  /** Largest stored chunk, in characters. */
  readonly chunk?: number;
  /** Items per page. */
  readonly pageSize?: number;
}): MemoryMcpContext {
  let owner = options.owner;
  let reads = 0;
  const requests: McpContextRequest[] = [];
  const stored = new Map<string, { owner: string; serverId: string; text: string }>();
  const waiting = new Map<string, (decision: McpGrantDecision) => void>();
  const chunk = options.chunk ?? 4096;
  const pageSize = options.pageSize ?? 32;
  const source: MemoryMcpContext = {
    mappingMode: "ready",
    setOwner(next) {
      owner = next;
    },
    reads: () => reads,
    requests: () => requests,
    owner: () => owner,
    mappings: () =>
      Promise.resolve(
        source.mappingMode === "failed"
          ? { ok: false as const, reason: "settings unreadable" }
          : {
              ok: true as const,
              commands: (options.commands ?? []).map(({ serverId, command, prompt }) => ({
                serverId,
                command,
                prompt,
              })),
            },
      ),
    page(serverId, cursor) {
      const mine = options.items.filter((held) => held.serverId === serverId);
      const from = cursor === undefined ? 0 : Number(cursor);
      const items = mine.slice(from, from + pageSize).map((held) => held.item);
      const next = from + pageSize < mine.length ? String(from + pageSize) : undefined;
      return Promise.resolve({ ok: true, items, ...(next === undefined ? {} : { next }) });
    },
    async invoke(request, onConsent): Promise<McpContextOutcome> {
      requests.push(request);
      const started = owner;
      const held = options.items.find((item) => item.item.reference === request.reference);
      const command = options.commands?.find(
        (entry) => `command:${entry.command}` === request.reference,
      );
      const content = held?.content ?? command?.content;
      if (content === undefined || started === undefined) return { status: "unavailable" };
      // The lib target does not expose Promise.withResolvers.
      let decided!: (decision: McpGrantDecision) => void;
      const answer = new Promise<McpGrantDecision>((resolve) => {
        decided = resolve;
      });
      waiting.set(request.operationId, decided);
      const consent: McpConsent = {
        operation:
          held?.item.family === "prompt" || command !== undefined ? "prompt.get" : "resource.read",
        target: held?.item.name ?? command?.prompt ?? request.reference,
        serverId: request.serverId,
        arguments: request.arguments,
        offers: () =>
          Promise.resolve({
            ok: true,
            defaultId: "once",
            offers: [
              { id: "once", scope: "workspace", risk: "reads server content", highRisk: false },
              { id: "all", scope: "all-workspaces", risk: "reads one more server", highRisk: true },
            ],
          }),
        decide(decision): Promise<ControlResult> {
          if (owner !== started)
            return Promise.resolve({ ok: false, reason: "the profile changed" });
          decided(decision);
          return Promise.resolve({ ok: true });
        },
      };
      onConsent(consent);
      const decision = await answer;
      if (owner !== started) return { status: "stale" };
      if (decision === "deny") return { status: "denied" };
      reads += 1;
      stored.set(request.operationId, {
        owner: started,
        serverId: request.serverId,
        text: content,
      });
      return { status: "completed" };
    },
    cancel(operationId) {
      waiting.get(operationId)?.("deny");
      return Promise.resolve({ ok: true });
    },
    original(operationId, offset): Promise<McpOriginal> {
      const entry = stored.get(operationId);
      if (entry === undefined || entry.owner !== owner)
        return Promise.resolve({ status: "unavailable" });
      const text = entry.text.slice(offset, offset + chunk);
      return Promise.resolve({
        status: "available",
        text,
        offset,
        bytes: text.length,
        truncated: offset + chunk < entry.text.length,
        totalBytes: entry.text.length,
        serverId: entry.serverId,
      });
    },
  };
  return source;
}
