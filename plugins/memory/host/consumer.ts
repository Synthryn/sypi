import { createHash, randomUUID } from "node:crypto";
import {
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostMethodMap,
  type PluginHostObserveParams,
  type PluginHostScope,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import {
  compareMemoryIds,
  validateMemoryAction,
  worstMemoryRequestId,
  type ApprovedMemoryEnvelopePolicy,
  type MemoryAction,
  type MemoryRecord,
} from "../src/protocol.ts";
import { ADDRESS_CONTRIBUTION_ID, type AddressReply } from "@synthryn/sypi/sdk/addresses";
import { memoryAddress } from "./address.ts";
import { Publisher, textNode } from "./panel.ts";
import { AutoMemory } from "./auto-memory.ts";
import { AutoLearn } from "./auto-learn.ts";
import { AutoSummarize } from "./auto-summarize.ts";
import { ProjectMemory, projectKey } from "./project.ts";
import { AutoRecall, type Outcome } from "./auto-recall.ts";
import { inScope, refused, Recall, type Fits, type Output, type Port } from "./recall.ts";
import { AUTO_PHASES } from "./declarations.ts";
import { Reflection } from "./reflect.ts";
import { Review } from "./review.ts";
import { settings, type Settings } from "./settings.ts";
import {
  selectMemoryObservation,
  validateMemorySnapshot,
  type MemorySnapshot,
} from "./state-model.ts";

/** Records per panel page: the view allows 32 children; the count line and a pending summary take two. */
const LIST_PAGE = 30;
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

export class MemoryConsumer implements Port {
  readonly publisher: Publisher;
  private readonly recall: Recall;
  private readonly autoRecall: AutoRecall;
  private readonly autoMemory: AutoMemory;
  private readonly autoLearn: AutoLearn;
  private readonly autoSummarize: AutoSummarize;
  private readonly project: ProjectMemory;
  private readonly reflection: Reflection;
  private readonly review: Review;
  readonly projectId: string;
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    view: { registrationId: string; revision: string },
    private readonly fitsEffect: (effect: PluginHostEffectSpec) => boolean,
    workspace: string,
  ) {
    this.publisher = new Publisher(instance, view, (occurrenceId, effect, remainingMs) =>
      this.effect(occurrenceId, effect, remainingMs),
    );
    this.recall = new Recall(this);
    this.autoRecall = new AutoRecall(this, this.recall);
    this.autoMemory = new AutoMemory(this);
    this.review = new Review(this);
    this.autoLearn = new AutoLearn(this, this.review);
    this.autoSummarize = new AutoSummarize(this);
    this.project = new ProjectMemory(this, workspace);
    this.projectId = projectKey(workspace);
    this.reflection = new Reflection(this, this.recall);
  }
  async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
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
  /** A press in the memory panel: only the review list has buttons. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"], fits: Fits) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (
      scope.profileId !== this.instance.profileId ||
      scope.generation !== this.instance.generation
    )
      throw new Error("Foreign memory scope");
    if (value.kind !== "press") throw new Error("Unknown memory button");
    return this.review.press(occurrenceId, scope, nodeId, fits);
  }
  async invoke(
    handlerId: string,
    occurrenceId: string,
    scope: PluginHostScope,
    input: unknown,
    outputFits: Fits,
    remainingMs = 5000,
  ) {
    const fitsOutput = (output: { result: string }) =>
      Buffer.byteLength(output.result) <= 16384 && outputFits(output);
    if (
      scope.profileId !== this.instance.profileId ||
      scope.generation !== this.instance.generation
    )
      throw new Error("Foreign memory scope");
    const routed = await this.route(handlerId, occurrenceId, scope, input, fitsOutput, remainingMs);
    if (routed) return routed;
    const { stored, snapshot } = await this.read(occurrenceId);
    const args = input as {
      id?: string;
      text?: string;
      source?: string;
      global?: boolean;
      query?: string;
      limit?: number;
      arguments?: { text?: string; after?: string } | null;
    };
    let action: MemoryAction;
    let kept: MemoryRecord["writtenBy"] | undefined;
    let project: string | undefined;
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
    } else if (handlerId === "memory.write") {
      if (args?.global !== true && (await this.settings(occurrenceId, scope)).scope === "project")
        project = this.projectId;
      action = {
        kind: "write",
        expectedRevision: snapshot.revision,
        record: {
          id: args?.id as string,
          text: args?.text as string,
          source: { kind: "artifact", label: args?.source as string, reference: scope.operationId },
        },
      };
    } else if (handlerId === "memory.read") action = { kind: "read", id: args?.id as string };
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
            ...(project === undefined ? {} : { project }),
          },
        });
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
      // The host also has to frame the value in a worst-case read response of 64 KiB, which leaves about 60 000 bytes.
      if (action.kind === "write" && Buffer.byteLength(JSON.stringify(next)) > 58 * 1024)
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
        value: toHostJson(next),
      });
      this.recall.snapshot = next;
      result =
        action.kind === "write"
          ? { kind: "written", id: action.record.id }
          : { kind: "deleted", id: action.id, existed: records.length !== snapshot.records.length };
    } else {
      // Search, like recall, leaves out other projects' memories; read by id and listing do not.
      const shown =
        action.kind === "retrieve"
          ? {
              ...snapshot,
              records: [
                ...inScope(
                  snapshot.records,
                  await this.settings(occurrenceId, scope),
                  this.projectId,
                ),
              ],
            }
          : snapshot;
      if (action.kind === "retrieve")
        action.limit = Math.min(action.limit, Math.max(1, shown.records.length));
      result = selectMemoryObservation(shown, { requestId: occurrenceId, action }, policy);
      // Bound the serialized string AND its actual plugin.invoke response envelope.
      if (action.kind === "retrieve") {
        while (!fitsOutput({ result: JSON.stringify(result) }) && action.limit > 1) {
          action.limit--;
          result = selectMemoryObservation(shown, { requestId: occurrenceId, action }, policy);
        }
      }
    }
    if (handlerId === "memory-list") {
      if (action.kind !== "export") throw new Error("Memory list lost its page");
      const listing = selectMemoryObservation(
        snapshot,
        { requestId: occurrenceId, action },
        policy,
      );
      if (listing.status !== "ok" || listing.value.kind !== "exported")
        throw new Error("Memory listing exceeds host envelope");
      const exported = listing.value.export;
      const proposal = args?.arguments?.after ? null : await this.reflection.pending(occurrenceId);
      const listed = [...exported.records];
      // Records left for a later page: the store held more, or the envelope forced some out.
      const hasMore = () =>
        listed.length < exported.records.length || exported.nextAfterId !== null;
      const publication = () =>
        this.publisher.spec(
          scope,
          `Memories — ${scope.profileId}`,
          [
            textNode(
              "count",
              `Showing ${listed.length} of ${snapshot.records.length} memories${hasMore() ? " (more)" : ""}.${hasMore() ? `\nNext: ${listed.at(-1)?.id}` : ""}`,
            ),
            ...(proposal
              ? [
                  {
                    kind: "group" as const,
                    nodeId: "pending",
                    label: proposal.id,
                    children: [
                      textNode("pending-text", proposal.text),
                      textNode("pending-sources", `From: ${proposal.sources.join(", ")}`),
                    ],
                  },
                ]
              : []),
            ...listed.map((record, index) => ({
              kind: "group" as const,
              nodeId: `record-${index}`,
              label: record.id,
              children: [
                textNode(`record-${index}-text`, record.text),
                textNode(
                  `record-${index}-source`,
                  `Source (package-supplied): ${record.source.label}`,
                ),
                ...(record.writtenBy.writtenAt === undefined
                  ? []
                  : [
                      textNode(
                        `record-${index}-by`,
                        `Saved ${savedAt(record.writtenBy.writtenAt)}`,
                      ),
                    ]),
              ],
            })),
          ],
          `Showing ${listed.length} of ${snapshot.records.length} memories. Use memory.read for omitted records.`,
        );
      let effect = publication();
      while (!this.fitsEffect(effect) && listed.length) {
        listed.pop();
        effect = publication();
      }
      if (!this.fitsEffect(effect)) throw new Error("Memory listing exceeds host envelope");
      await this.publisher.publish(occurrenceId, scope, effect);
      result = { kind: "listed", shown: listed.length, total: snapshot.records.length };
    }
    const output = { result: JSON.stringify(result) };
    if (!fitsOutput(output)) throw new Error("Memory result exceeds host envelope");
    return output;
  }

  private async read(occurrenceId: string) {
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
    this.recall.snapshot = snapshot;
    return { stored, snapshot };
  }

  async load(occurrenceId: string): Promise<MemorySnapshot> {
    return (await this.read(occurrenceId)).snapshot;
  }

  async settings(occurrenceId: string, scope: PluginHostScope): Promise<Settings> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    return settings(captured.configuration);
  }

  write(
    occurrenceId: string,
    scope: PluginHostScope,
    input: { id: string; text: string; source: string },
    fits: Fits,
  ) {
    // Only the address handler answers with an AddressReply; a write never does.
    return this.invoke("memory.write", occurrenceId, scope, input, fits) as Promise<Output>;
  }

  remove(occurrenceId: string, scope: PluginHostScope, id: string, fits: Fits) {
    return this.invoke("memory.delete", occurrenceId, scope, { id }, fits) as Promise<Output>;
  }

  /**
   * Edits a memory this project can see by id. Update keeps its source and provenance; forget and
   * invalidate both remove it (the store has no soft state), invalidate also naming what replaces it.
   */
  private async edit(
    occurrenceId: string,
    scope: PluginHostScope,
    input: {
      id: string;
      op: "update" | "forget" | "invalidate";
      text?: string;
      replacedBy?: string;
    },
    fits: Fits,
  ): Promise<Output> {
    const { snapshot } = await this.read(occurrenceId);
    const config = await this.settings(occurrenceId, scope);
    const visible = new Set(inScope(snapshot.records, config, this.projectId).map(({ id }) => id));
    if (!visible.has(input.id)) return refused(`No such memory in this project: ${input.id}`);
    if (input.op === "update") {
      if (typeof input.text !== "string" || input.text === "")
        return refused("update needs the full replacement text");
      return this.invoke(
        "memory-update",
        occurrenceId,
        scope,
        { arguments: { id: input.id, text: input.text } },
        fits,
      ) as Promise<Output>;
    }
    if (
      input.replacedBy !== undefined &&
      (input.replacedBy === input.id || !visible.has(input.replacedBy))
    )
      return refused(`No such replacement memory in this project: ${input.replacedBy}`);
    return this.remove(occurrenceId, scope, input.id, fits);
  }

  /** Handlers `invoke` does not treat as a store action; undefined for the rest. */
  private async route(
    handlerId: string,
    occurrenceId: string,
    scope: PluginHostScope,
    input: unknown,
    fits: Fits,
    remainingMs: number,
  ): Promise<Output | Pick<AddressReply, "text"> | undefined> {
    const args = input as {
      id?: string;
      query?: string;
      limit?: number;
      pinned?: boolean;
      topic?: string;
      arguments?: { text?: string } | null;
    };
    switch (handlerId) {
      case ADDRESS_CONTRIBUTION_ID:
        return memoryAddress(input, (await this.read(occurrenceId)).snapshot);
      case "memory.recall":
        return this.recall.recall(occurrenceId, scope, args as { query: string }, fits);
      case "memory.edit":
        return this.edit(occurrenceId, scope, args as never, fits);
      case "memory.pin":
        return this.recall.pin(occurrenceId, args as { id: string; pinned: boolean });
      case "memory.reflect":
        return this.reflection.propose(
          occurrenceId,
          scope,
          args.topic ?? "",
          this.reflection.asChild(occurrenceId, scope, remainingMs),
        );
      case "memory-reflect":
        return this.reflection.propose(
          occurrenceId,
          scope,
          args.arguments?.text?.trim() ?? "",
          this.reflection.asDelegate(occurrenceId, scope, remainingMs),
        );
      case "memory-reflect-apply":
        return this.reflection.apply(occurrenceId, scope, args.arguments?.text?.trim() ?? "", fits);
      case "memory-review":
        return this.review.list(occurrenceId, scope);
      case "memory-accept":
        return this.review.accept(occurrenceId, scope, args.arguments?.text?.trim() ?? "", fits);
      case "memory-reject":
        return this.review.reject(occurrenceId, args.arguments?.text?.trim() ?? "");
      case "memory-reflect-discard":
        return this.reflection.discard(occurrenceId);
      default:
        return undefined;
    }
  }

  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    if (
      input.scope.profileId !== this.instance.profileId ||
      input.scope.generation !== this.instance.generation
    )
      return { status: "unchanged" };
    const project = await this.project.hook(occurrenceId, input);
    const next =
      project.status === "replaced"
        ? ({ ...input, instructions: project.value.instructions } as PluginTransformInput)
        : input;
    const recalled = await this.autoRecall.hook(occurrenceId, next);
    return recalled.status === "replaced" ? recalled : project;
  }

  async observe(params: PluginHostObserveParams) {
    if (!AUTO_PHASES.includes(params.event.phase as never)) {
      // Kept on the recall, so a request hook that overtakes this observer can wait for the read.
      const reading = (async () => {
        if (params.origin.profileId === this.instance.profileId)
          await this.project.prime(params.occurrenceId);
        await this.autoRecall.observe(params);
      })();
      this.recall.priming = reading;
      return reading;
    }
    await this.autoMemory.observe(params);
    await this.autoLearn.observe(params);
    await this.autoSummarize.observe(params);
    await this.project.observe(params);
  }
}

/** A saved time a person reads: UTC date and minute, the same on every machine. */
function savedAt(writtenAt: number): string {
  return `${new Date(writtenAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
