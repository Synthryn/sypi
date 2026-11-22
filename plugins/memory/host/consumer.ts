import { createHash, randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
  PluginHostJson,
} from "sypi/sdk/host";
import type { ContributionDescriptor, ToolSchema } from "sypi/sdk/contributions";
import {
  compareMemoryIds,
  validateMemoryAction,
  worstMemoryRequestId,
  type ApprovedMemoryEnvelopePolicy,
  type MemoryAction,
  type MemoryRecord,
} from "../src/protocol.ts";
import {
  selectMemoryObservation,
  validateMemorySnapshot,
  type MemorySnapshot,
} from "./state-model.ts";

const object = (
  properties: Readonly<Record<string, ToolSchema>>,
  required: string[],
): ToolSchema => ({ type: "object", properties, required, additionalProperties: false });
const id = { type: "string" as const, minLength: 1, maxLength: 256 };
const outputSchema = object({ result: { type: "string" } }, ["result"]);
export const tools = [
  {
    name: "write",
    description: "Store or replace profile memory with source provenance",
    inputSchema: object(
      {
        id,
        text: { type: "string", maxLength: 8192 },
        source: { type: "string", maxLength: 1024 },
      },
      ["id", "text", "source"],
    ),
  },
  {
    name: "read",
    description: "Read one memory in this profile",
    inputSchema: object({ id }, ["id"]),
  },
  {
    name: "search",
    description: "Retrieve memories containing the exact query in text or source label",
    inputSchema: object(
      {
        query: { type: "string", minLength: 1, maxLength: 1024 },
        limit: { type: "integer", minimum: 1, maximum: 32 },
      },
      ["query", "limit"],
    ),
  },
  {
    name: "delete",
    description: "Delete one memory in this profile",
    inputSchema: object({ id }, ["id"]),
  },
].map(({ name, description, inputSchema }) => ({
  kind: "tool" as const,
  contributionId: `memory.${name}`,
  description,
  handler: {
    id: `memory.${name}`,
    inputContract: `memory.${name}.input.v1`,
    outputContract: "memory.result.v1",
  },
  inputSchemaRevision: `memory.${name}.input.v1`,
  outputSchemaRevision: "memory.result.v1",
  inputSchema,
  outputSchema,
  consent: { family: "plugin" as const, capability: "tool.invoke" as const },
}));
const commands = ["list", "delete", "update"].map((name, position) => ({
  kind: "command" as const,
  contributionId: `memory-${name}`,
  name: `memory-${name}`,
  description:
    name === "list"
      ? "List profile memories and provenance"
      : name === "delete"
        ? "Delete a profile memory by id"
        : "Replace the text of a profile memory ({ id, text }); provenance stays",
  handler: { id: `memory-${name}`, inputContract: "json-v1", outputContract: "json-v1" },
  placement: { surface: "command-palette" as const, position },
}));
/** Records per panel page: the view allows 32 children and the count line takes one. */
const LIST_PAGE = 31;
export const declarations: readonly ContributionDescriptor[] = [
  ...tools,
  ...commands,
  {
    kind: "view",
    contributionId: "memory-view",
    viewId: "memory",
    placement: { surface: "session-panel", position: 0 },
    actionHandler: null,
    requiredInteractions: ["group", "text"],
    fallback: {
      kind: "text",
      text: "Use /memory-list to list memories and /memory-delete to delete by id.",
    },
    root: {
      kind: "group",
      nodeId: "memory",
      label: "Profile memories",
      children: [
        {
          kind: "text",
          nodeId: "status",
          text: "Use /memory-list to load this profile's memories.",
        },
      ],
    },
  },
];
export const handlers = [...tools, ...commands].map((entry) => entry.handler);
export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;
const policy: ApprovedMemoryEnvelopePolicy = {
  version: 1,
  frameBytes: 65536,
  identifierBytes: 256,
  collectionEntries: 128,
  nesting: 16,
  envelope: "memory-result-v1",
};

export class MemoryConsumer {
  private readonly viewRevisions = new Map<string, string>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly fitsEffect: (effect: PluginHostEffectSpec) => boolean,
  ) {}
  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }
  async invoke(
    handlerId: string,
    occurrenceId: string,
    scope: PluginHostScope,
    input: unknown,
    outputFits: (output: { result: string }) => boolean,
  ) {
    const fitsOutput = (output: { result: string }) =>
      Buffer.byteLength(output.result) <= 16384 && outputFits(output);
    if (
      scope.profileId !== this.instance.profileId ||
      scope.generation !== this.instance.generation
    )
      throw new Error("Foreign memory scope");
    const stored = await this.effect(occurrenceId, { kind: "state.read", key: "memories" });
    if (
      !stored ||
      typeof stored !== "object" ||
      Array.isArray(stored) ||
      !("revision" in stored) ||
      !("value" in stored)
    )
      throw new Error("Invalid memory state response");
    const snapshot: MemorySnapshot =
      stored["revision"] === null
        ? { revision: null, records: [], lastMutation: null }
        : (stored["value"] as MemorySnapshot);
    validateMemorySnapshot(snapshot, policy);
    const args = input as {
      id?: string;
      text?: string;
      source?: string;
      query?: string;
      limit?: number;
      arguments?: { text?: string; after?: string } | null;
    };
    let action: MemoryAction;
    let kept: MemoryRecord["writtenBy"] | undefined;
    if (handlerId === "memory-list") {
      const after = args?.arguments?.after ?? null;
      if (after !== null && !snapshot.records.some((record) => record.id === after))
        return { result: JSON.stringify({ kind: "refused", reason: "No such memory page" }) };
      action = {
        kind: "export",
        expectedRevision: after === null ? null : snapshot.revision,
        afterId: after,
        limit: LIST_PAGE,
      };
    } else if (handlerId === "memory.write")
      action = {
        kind: "write",
        expectedRevision: snapshot.revision,
        record: {
          id: args?.id as string,
          text: args?.text as string,
          source: { kind: "artifact", label: args?.source as string, reference: scope.operationId },
        },
      };
    else if (handlerId === "memory.read") action = { kind: "read", id: args?.id as string };
    else if (handlerId === "memory.search")
      action = { kind: "retrieve", query: args?.query as string, limit: args?.limit as number };
    else if (handlerId === "memory-update") {
      const target = args?.arguments as { id?: unknown; text?: unknown } | undefined;
      const existing = snapshot.records.find((record) => record.id === target?.id);
      if (!existing || typeof target?.text !== "string")
        return { result: JSON.stringify({ kind: "refused", reason: "No such memory to update" }) };
      kept = existing.writtenBy;
      action = {
        kind: "write",
        expectedRevision: snapshot.revision,
        record: { id: existing.id, text: target.text, source: existing.source },
      };
    } else if (handlerId === "memory.delete" || handlerId === "memory-delete") {
      const memoryId = handlerId === "memory-delete" ? args?.arguments?.text?.trim() : args?.id;
      // Validate even when the store is empty.
      validateMemoryAction({ kind: "read", id: memoryId });
      if (snapshot.revision === null)
        return { result: JSON.stringify({ kind: "deleted", id: memoryId, existed: false }) };
      action = { kind: "delete", expectedRevision: snapshot.revision, id: memoryId as string };
    } else throw new Error("Unknown memory handler");
    validateMemoryAction(action);
    let result: unknown;
    if (action.kind === "write" || action.kind === "delete") {
      const records = snapshot.records.filter(
        (record) => record.id !== (action.kind === "write" ? action.record.id : action.id),
      );
      if (action.kind === "write")
        records.push({
          ...action.record,
          writtenBy: kept ?? {
            runId: scope.runId,
            operationId: scope.operationId,
            occurrenceId,
            packageDigest: this.instance.package.digest,
            generation: this.instance.generation,
            writtenAt: Date.now(),
            sessionId: scope.sessionId,
          },
        } as MemoryRecord);
      records.sort((a, b) => compareMemoryIds(a.id, b.id));
      const revision = randomUUID();
      const next: MemorySnapshot = {
        revision,
        records,
        lastMutation: {
          occurrenceId,
          actionDigest: createHash("sha256").update(JSON.stringify(action)).digest("hex"),
          beforeRevision: snapshot.revision,
          afterRevision: revision,
        },
      };
      if (action.kind === "write" && Buffer.byteLength(JSON.stringify(next)) > 60 * 1024)
        return {
          result: JSON.stringify({
            kind: "refused",
            reason: "Memory store exceeds managed-state headroom",
          }),
        };
      validateMemorySnapshot(next, policy);
      if (action.kind === "write") {
        const record = records.find((entry) => entry.id === action.record.id);
        if (!record) throw new Error("Missing written memory record");
        for (const value of [
          { kind: "read", record },
          { kind: "retrieved", records: [record], more: false },
        ]) {
          if (
            !fitsOutput({
              result: JSON.stringify({
                requestId: worstMemoryRequestId,
                status: "ok",
                revision,
                value,
              }),
            })
          )
            return {
              result: JSON.stringify({
                kind: "refused",
                reason: "Memory record exceeds read/search result envelope",
              }),
            };
        }
      }
      await this.effect(occurrenceId, {
        kind: "state.compare-exchange",
        key: "memories",
        expectedRevision: stored["revision"] as string | null,
        value: next as unknown as PluginHostJson,
      });
      result =
        action.kind === "write"
          ? { kind: "written", id: action.record.id }
          : { kind: "deleted", id: action.id, existed: records.length !== snapshot.records.length };
    } else {
      if (action.kind === "retrieve")
        action.limit = Math.min(action.limit, Math.max(1, snapshot.records.length));
      result = selectMemoryObservation(snapshot, { requestId: occurrenceId, action }, policy);
      // Bound the serialized string AND its actual plugin.invoke response envelope.
      if (action.kind === "retrieve") {
        while (!fitsOutput({ result: JSON.stringify(result) }) && action.limit > 1) {
          action.limit--;
          result = selectMemoryObservation(snapshot, { requestId: occurrenceId, action }, policy);
        }
      }
    }
    if (handlerId === "memory-list") {
      if (action.kind !== "export") throw new Error("Memory list lost its page");
      const key = JSON.stringify([scope.operationId, scope.runId]);
      const listing = selectMemoryObservation(
        snapshot,
        { requestId: occurrenceId, action },
        policy,
      );
      if (listing.status !== "ok" || listing.value.kind !== "exported")
        throw new Error("Memory listing exceeds host envelope");
      const exported = listing.value.export;
      const listed = [...exported.records];
      // Records left for a later page: the store held more, or the envelope forced some out.
      const hasMore = () =>
        listed.length < exported.records.length || exported.nextAfterId !== null;
      const publication = (): PluginHostEffectSpec => ({
        kind: "presentation.publish",
        registrationId: this.view.registrationId,
        expectedRevision: this.viewRevisions.get(key) ?? this.view.revision,
        delivery: {
          kind: "panel",
          view: {
            target: {
              identity: {
                runtimeId: scope.runtimeId,
                historyId: scope.historyId,
                sessionId: scope.sessionId,
              },
              operationId: scope.operationId,
            },
            execution: {
              profileId: scope.profileId,
              runId: scope.runId,
              generation: this.instance.generation,
              configRevision: scope.configRevision,
            },
            scope: {
              pluginId: this.instance.package.id,
              pluginGeneration: this.instance.generation,
              viewId: "memory",
              viewRevision: randomUUID(),
            },
            requiredInteractions: ["group", "text"],
            fallback: {
              kind: "text",
              text: `Showing ${listed.length} of ${snapshot.records.length} memories. Use memory.read for omitted records.`,
            },
            root: {
              kind: "group",
              nodeId: "memory",
              label: `Memories — ${scope.profileId}`,
              children: [
                {
                  kind: "text",
                  nodeId: "count",
                  text: `Showing ${listed.length} of ${snapshot.records.length} memories${hasMore() ? " (more)" : ""}.${hasMore() ? `\nNext: ${listed.at(-1)?.id}` : ""}`,
                },
                ...listed.map((record, index) => ({
                  kind: "group" as const,
                  nodeId: `record-${index}`,
                  label: record.id,
                  children: [
                    { kind: "text" as const, nodeId: `record-${index}-text`, text: record.text },
                    {
                      kind: "text" as const,
                      nodeId: `record-${index}-source`,
                      text: `Source (package-supplied): ${record.source.label}`,
                    },
                    {
                      kind: "text" as const,
                      nodeId: `record-${index}-by`,
                      text: `Written by: ${JSON.stringify(record.writtenBy)}`,
                    },
                  ],
                })),
              ],
            },
          },
        },
      });
      let effect = publication();
      while (!this.fitsEffect(effect) && listed.length) {
        listed.pop();
        effect = publication();
      }
      if (!this.fitsEffect(effect)) throw new Error("Memory listing exceeds host envelope");
      const published = await this.effect(occurrenceId, effect);
      if (
        !published ||
        typeof published !== "object" ||
        !("revision" in published) ||
        typeof published.revision !== "string"
      )
        throw new Error("Invalid presentation response");
      this.viewRevisions.set(key, published.revision);
      result = { kind: "listed", shown: listed.length, total: snapshot.records.length };
    }
    const output = { result: JSON.stringify(result) };
    if (!fitsOutput(output)) throw new Error("Memory result exceeds host envelope");
    return output;
  }
}
