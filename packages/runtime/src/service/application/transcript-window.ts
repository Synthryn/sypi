import type { TurnRows } from "./history-tools.ts";
import { configureRunTools, inFlightKey, RunTools, runToolsFor } from "../../agent/run-tools.ts";
import { HostToolRegistry } from "../../host-tools/registry.ts";
import { TodoStore, todoSessionKey } from "../../tools/todo.ts";
import { createOriginalStore, isExpiredOriginal } from "../../artifacts/originals.ts";
import { interleaveRounds } from "../round-entries.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  MAX_ACTIVITY_TEXT,
  type EventHistoryIdentity,
} from "../../../../protocol/src/event-contract.ts";
import type { ControlValue } from "../../../../protocol/src/session-contract.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import type { openPrivateProfileCatalog } from "../../profiles/private-store.ts";
import type { ToolCard } from "../../storage/conversation.ts";
import type { ConversationScope, JournalDiscoveryBatch } from "../../storage/journal.ts";
import type { SavedMarker, SessionViewStore } from "../../storage/session-views.ts";
import type { ConversationTextPage } from "../../storage/conversation-text.ts";
import { issueClientSelectionToken } from "../../sessions/client-submit.ts";
import { shownText } from "../../sessions/user-context.ts";
import { placeUserCommands, UserShellLog } from "../../sessions/user-shell.ts";
import {
  pluginToolLabel,
  readableOutput,
  retainedCall,
  type RetainedCall,
} from "../../sessions/retained-call.ts";
import { retainedFileEditOriginal } from "../../tools/managed-files/retained.ts";
import type {
  PrivateRuntimeSnapshot,
  PrivateRuntimeProvider,
  PrivateRuntimeApproval,
} from "./types.ts";
import { classifyUsageRequest, sessionIdentity, makeSnapshotFor } from "./session-state.ts";
import { liveKey } from "../plugin-contributions.ts";
import { MAX_HISTORY_TEXT, MAX_HISTORY_ENTRIES, type SessionContext } from "./runtime-state.ts";
import {
  assistantDisplayKey,
  visibleTranscriptEntries,
  withCompactionMarkers,
} from "./transcript.ts";
import type { RecordedTurn } from "../../sessions/recorded-turns.ts";
import type { RuntimeContext } from "./context.ts";
import { folderShowing, ownersOfAdmitted } from "./folder-owners.ts";
import { realPath } from "../../../../protocol/src/real-path.ts";

/** A display readback gives up after this long rather than hold up the turn. */
async function withinDisplayDeadline<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("display read timed out")), 500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function firstUserText(page: ConversationTextPage | undefined): string {
  const first = page?.messages.find((part) => part.kind === "user-message");
  let text = "";
  for (const part of page?.messages ?? []) {
    if (part.kind !== "user-message" || part.sequence !== first?.sequence) break;
    text += part.text;
  }
  return text;
}

/** An imported call's row: it has no effect here, only the card its result carries. */
const cardRow = (
  scope: ConversationScope,
  effectId: string,
  card: ToolCard,
): PrivateRuntimeSnapshot["transcript"][number] => ({
  id: `tool-${scope.submissionId}-${effectId}`,
  kind: "tool",
  status: card.status,
  title: effectId,
  content: card.content,
  ...(card.noResult === undefined ? {} : { noResult: card.noResult }),
  ...(card.tool === undefined ? {} : { tool: card.tool }),
  ...(card.input === undefined ? {} : { input: card.input }),
  ...(card.exitCode === undefined ? {} : { exitCode: card.exitCode }),
  ...(card.durationMs === undefined ? {} : { durationMs: card.durationMs }),
});

export async function installTranscriptWindow(ctx: RuntimeContext): Promise<void> {
  ctx.childEntries = childEntries;
  ctx.toolCards = toolCards;
  ctx.turnRows = turnRows;
  ctx.recordedTurns = recordedTurns;
  ctx.refreshAssistantWindow = refreshAssistantWindow;
  ctx.refreshRunningWindow = refreshRunningWindow;
  ctx.snapshotFor = snapshotFor;

  const runTools = new RunTools({
    todos: new TodoStore(join(ctx.stateDirectory, "todos")),
    redactor: ctx.redactor,
    ...(ctx.options.jobs === undefined ? {} : { jobs: ctx.options.jobs }),
    ...(ctx.options.toolHeartbeatMs === undefined
      ? {}
      : { heartbeatMs: ctx.options.toolHeartbeatMs }),
  });
  ctx.runTools = runTools;
  ctx.hostTools = new HostToolRegistry((connectionId) => ctx.savedNoticeChannels.get(connectionId));
  configureRunTools(ctx.journal, runTools);
  const saveMarker = (identity: EventHistoryIdentity, marker: SavedMarker) => {
    try {
      ctx.views.saveMarker(identity, marker);
    } catch {
      // The marker is a transcript convenience; failing to save it changes nothing else.
    }
  };
  runTools.onContinued = ({ scope, profileId, ordinal, source, reason }) =>
    saveMarker(scope.identity, {
      id: `continued-${scope.submissionId}-${ordinal}`,
      profileId,
      submissionId: scope.submissionId,
      replaced: 0,
      summary: `continued by ${source}: ${reason}`,
      title: "continuation",
    });
  runTools.onSettleSkipped = ({ scope, profileId, source, why }) =>
    saveMarker(scope.identity, {
      id: `settle-skipped-${scope.submissionId}`,
      profileId,
      submissionId: scope.submissionId,
      replaced: 0,
      summary: `could not ask ${source} whether to continue: ${why}; the turn ended`,
      title: "continuation",
    });
  /** A visible line in the transcript about a continuation allowance. */
  ctx.noteAllowance = (identity, profileId, summary) =>
    saveMarker(identity, {
      id: `allowance-${randomUUID()}`,
      profileId,
      submissionId: null,
      replaced: 0,
      summary,
      title: "continuation",
    });
  /** Prompts asking the person to allow a package to keep working; closing the runtime withdraws them. */
  const consentPrompts = new Map<AbortController, EventHistoryIdentity>();
  ctx.consentPrompts = consentPrompts;
  runTools.timings = ctx.toolTimings;
  runTools.asks.attached = () => ctx.controllingUsers.size > 0;
  const assistantText = new Map<string, string>();
  const userText = new Map<string, string>();
  const toolResults = new Map<string, PrivateRuntimeSnapshot["transcript"]>();
  const partialReplies = new Map<string, string>();
  ctx.partialReplies = partialReplies;
  const userShell = new UserShellLog();
  ctx.userShell = userShell;
  /** Per shown session: a newer refresh of the same session makes an older one's reads stale. */
  const windowGenerations = new Map<string, number>();
  const isCurrent = (scope: ConversationScope, generation: number): boolean =>
    windowGenerations.get(scope.identity.sessionId) === generation;
  /** The name, arguments and output so far of a call that has not settled, so its card is named from the start. */
  function inFlightCall(
    submissionId: string,
    effect: { readonly effectId: string; readonly outcome: unknown },
  ): {
    readonly named: { readonly tool?: string; readonly input?: string };
    readonly content?: string;
  } {
    const flying =
      effect.outcome === null
        ? runToolsFor(ctx.journal)?.inFlight.get(inFlightKey(submissionId, effect.effectId))
        : undefined;
    if (flying === undefined) return { named: {} };
    return flying.plugin === undefined
      ? {
          named: {
            tool: flying.mcp ?? flying.kind,
            input: JSON.stringify(flying.arguments ?? {}),
          },
          // A running command shows what it has printed, not a word about its missing outcome.
          ...(flying.kind === "command" ? { content: readableOutput(flying.tail?.() ?? "") } : {}),
        }
      : {
          named: {
            tool: pluginToolLabel(flying.plugin.packageId, flying.plugin.contributionId),
            input: JSON.stringify(flying.arguments ?? {}),
          },
        };
  }
  /** The tool calls recorded for one submission, as transcript entries. */
  async function toolEntries(
    scope: ConversationScope,
  ): Promise<PrivateRuntimeSnapshot["transcript"]> {
    const submission = await ctx.journal.readSubmission(scope);
    const results: PrivateRuntimeSnapshot["transcript"][number][] = [];
    // Recorded calls are read against the folder their run worked in.
    const folder =
      submission && submission.effects.length > 0
        ? await ownersOfAdmitted(
            ctx,
            (await ctx.journal.readQueue(scope))?.enqueue.frozenSelection,
          ).catch(() => undefined)
        : undefined;
    // The journal lists effects by ID; the transcript shows them in the order the agent ran them.
    const ran = (submission?.effects ?? []).toSorted((left, right) => {
      const difference = BigInt(left.intentSequence) - BigInt(right.intentSequence);
      return difference < 0n ? -1 : difference > 0n ? 1 : 0;
    });
    // Receipts come from the submission read above: asking the journal again for each call made a
    // long turn's refresh grow with the square of its calls.
    const originals = createOriginalStore({
      directory: join(ctx.stateDirectory, "originals"),
      scope,
      journal: { readSubmission: () => Promise.resolve(submission) },
    });
    for (const effect of ran) {
      if (classifyUsageRequest(effect.effectId)) continue;
      const placeholder = `Tool result · ${effect.outcome ?? "outcome unknown"}`;
      // A tool may answer with the same words: what was replaced is told by identity, not by text.
      let kept: string | undefined;
      let call: RetainedCall | undefined;
      // A failed or unknown call keeps an original only when a plugin tool recorded why, or when it is a command.
      if (
        effect.outcome === "completed" ||
        effect.outcome === "failed" ||
        effect.outcome === null
      ) {
        const value = await originals.read(effect);
        if (folder && isRecord(value)) {
          const shared = {
            value,
            effect,
            scope,
            profileId: scope.profileId,
            root: realPath(folder.workspace.directory),
            policy: ctx.filePolicy,
          };
          const edit =
            effect.outcome === "completed" ? retainedFileEditOriginal(shared) : undefined;
          const result = isRecord(value["result"]) ? value["result"] : undefined;
          if (
            edit &&
            !isExpiredOriginal(value) &&
            result &&
            typeof edit.operation["path"] === "string" &&
            typeof result["added"] === "number" &&
            typeof result["removed"] === "number"
          )
            kept = `${edit.operation["path"]} · +${result["added"]} / -${result["removed"]} · collapsed diff`;
          call = retainedCall(folder.commands, shared);
          // A command that exited non-zero is a failed effect, but its exit code and output are its result.
          if (
            effect.outcome !== "completed" &&
            call?.reason === undefined &&
            call?.tool !== "command"
          )
            call = undefined;
          if (call?.output !== undefined) kept = call.output;
        }
      }
      const durationMs = ctx.toolTimings?.read(scope, effect.effectId);
      const flying = call === undefined ? inFlightCall(scope.submissionId, effect) : { named: {} };
      results.push({
        id: `tool-${scope.submissionId}-${effect.effectId}`,
        kind: "tool",
        status:
          effect.outcome === "completed" && call?.failed !== true
            ? "completed"
            : effect.outcome === "cancelled"
              ? "cancelled"
              : effect.outcome === null
                ? "unknown"
                : "failed",
        title: effect.effectId,
        content: kept ?? flying.content ?? placeholder,
        ...(kept === undefined && flying.content === undefined ? { noResult: true as const } : {}),
        original: { submissionId: scope.submissionId, effectId: effect.effectId },
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(call === undefined
          ? flying.named
          : {
              tool: call.tool,
              input: JSON.stringify(call.input),
              ...(call.exitCode === undefined ? {} : { exitCode: call.exitCode }),
            }),
      });
    }
    // A call that did not run (a hook's refusal, a denial) says who stopped it; a denial that was
    // journaled as a cancelled effect shows this card in place of that bare row.
    const refusals = new Map(
      runToolsFor(ctx.journal)
        ?.refusedCalls(scope.submissionId)
        .map((call) => [call.callId, call]),
    );
    // After a restart only the saved words are left.
    const completed = new Set(
      ran.flatMap(({ effectId, outcome }) => (outcome === "completed" ? [effectId] : [])),
    );
    for (const saved of ctx.toolTimings?.readRefusals(scope) ?? [])
      if (!completed.has(saved.callId) && !refusals.has(saved.callId))
        refusals.set(saved.callId, saved);
    for (const refused of refusals.values()) {
      // An edit that did not fit the file is a failed call the model can correct: nobody refused it.
      const title =
        refused.headline === "Refused"
          ? refused.what
          : refused.packageId === undefined
            ? `${refused.headline ?? "Denied"} · ${refused.what}`
            : `${refused.packageId} · Refused: ${refused.what}`;
      const row: PrivateRuntimeSnapshot["transcript"][number] = {
        // The id the waiting call's row has, so a client replaces that card instead of adding one.
        id: `tool-${scope.submissionId}-${refused.callId}`,
        kind: "tool",
        status: "failed",
        tool: refused.tool,
        ...(refused.headline === "Refused" ? {} : { refused: true as const }),
        title,
        // A client that saw the call waiting holds a stub for its arguments; the card reads this instead.
        input: title,
        content: refused.message,
      };
      const journaled = results.findIndex((entry) => entry.title === refused.callId);
      if (journaled < 0) results.push(row);
      else results[journaled] = row;
    }
    return results;
  }
  const turnParts = (scope: ConversationScope) =>
    Promise.all([
      toolEntries(scope),
      ctx.journal.conversation.readSegments({
        identity: scope.identity,
        clientId: scope.clientId,
        submissionId: scope.submissionId,
        profileId: scope.profileId,
      }),
    ]);
  async function turnRows(scope: ConversationScope): Promise<TurnRows> {
    const [tools, segments] = await turnParts(scope);
    const imported = segments.flatMap((segment) =>
      segment.kind === "tool-result" && segment.card !== undefined
        ? [cardRow(scope, segment.effectId, segment.card)]
        : [],
    );
    return { tools: [...tools, ...imported], segments };
  }
  /** A submission's rows between its prompt and closing reply: round text and tool calls in the order they happened. */
  async function roundEntries(
    scope: ConversationScope,
    dropClosing: boolean,
  ): Promise<PrivateRuntimeSnapshot["transcript"]> {
    const [tools, segments] = await turnParts(scope);
    return interleaveRounds(
      scope.submissionId,
      tools,
      segments,
      MAX_HISTORY_TEXT,
      dropClosing,
      (effectId, card) => cardRow(scope, effectId, card),
    );
  }
  /** The cards a submission's tool calls show, by effect id: what a pack carries in their place. */
  async function toolCards(scope: ConversationScope): Promise<ReadonlyMap<string, ToolCard>> {
    const [tools, segments] = await turnParts(scope);
    const cards = new Map<string, ToolCard>();
    for (const segment of segments)
      if (segment.kind === "tool-result" && segment.card !== undefined)
        cards.set(segment.effectId, segment.card);
    for (const tool of tools)
      if (tool.kind === "tool" && tool.original !== undefined)
        cards.set(tool.original.effectId, {
          status: tool.status === "running" ? "unknown" : tool.status,
          content: tool.content,
          ...(tool.noResult === undefined ? {} : { noResult: tool.noResult }),
          ...(tool.tool === undefined ? {} : { tool: tool.tool }),
          ...(tool.input === undefined ? {} : { input: tool.input }),
          ...(tool.exitCode === undefined ? {} : { exitCode: tool.exitCode }),
          ...(tool.durationMs === undefined ? {} : { durationMs: tool.durationMs }),
        });
    return cards;
  }
  /** The turns a stored session recorded, read without showing it: each prompt and its finished tool calls. */
  async function recordedTurns(identity: EventHistoryIdentity): Promise<readonly RecordedTurn[]> {
    const turns: RecordedTurn[] = [];
    for (const { scope } of (await ctx.journal.discoverSubmissions(identity, null)).submissions) {
      const view = ctx.views.readSessionView(identity, scope.clientId, scope.submissionId);
      if (view === undefined) continue;
      const conversation = { ...scope, profileId: view.profileId };
      const text = firstUserText(await ctx.journal.pageConversationText(conversation));
      const entries = await toolEntries(conversation);
      const replied = await ctx.journal.conversation.readLatestAssistantText(conversation);
      const tools = entries.flatMap((entry) =>
        entry.status === "completed" && entry.tool !== undefined
          ? [{ tool: entry.tool, input: entry.input ?? "" }]
          : [],
      );
      turns.push({
        submissionId: scope.submissionId,
        prompt: shownText(text).slice(0, MAX_HISTORY_TEXT),
        answered: entries.length > 0 || (replied?.length ?? 0) > 0,
        tools,
      });
    }
    return turns;
  }
  async function refreshUserText(
    scope: ConversationScope,
    generation: number,
    ending = false,
  ): Promise<void> {
    try {
      const page = await withinDisplayDeadline(
        ctx.journal.pageConversationText({
          identity: scope.identity,
          clientId: scope.clientId,
          submissionId: scope.submissionId,
          profileId: scope.profileId,
        }),
      );
      if (!isCurrent(scope, generation)) return;
      const shown = shownText(firstUserText(page));
      if (shown.length === 0) userText.delete(assistantDisplayKey(scope));
      else userText.set(assistantDisplayKey(scope), shown.slice(0, MAX_HISTORY_TEXT));
      // A saved turn shows its closing reply as its own row; a running one has none yet.
      const saved =
        ending ||
        ctx.views.readSessionView(scope.identity, scope.clientId, scope.submissionId) !== undefined;
      const results = await roundEntries(scope, saved);
      if (isCurrent(scope, generation)) toolResults.set(assistantDisplayKey(scope), results);
    } catch {
      // Display readback must never block the turn; the user turn is simply omitted.
      if (isCurrent(scope, generation)) userText.delete(assistantDisplayKey(scope));
    }
  }
  async function refreshAssistantText(scope: ConversationScope, generation: number): Promise<void> {
    try {
      const text = await withinDisplayDeadline(
        ctx.journal.conversation.readLatestAssistantText({
          identity: scope.identity,
          clientId: scope.clientId,
          submissionId: scope.submissionId,
          profileId: scope.profileId,
        }),
      );
      if (!isCurrent(scope, generation)) return;
      const key = assistantDisplayKey(scope);
      if (text === undefined || text.length === 0) assistantText.delete(key);
      else assistantText.set(key, text.slice(0, MAX_HISTORY_TEXT));
    } catch {
      // Display readback must never prevent the actual turn from becoming terminal.
      if (isCurrent(scope, generation)) assistantText.delete(assistantDisplayKey(scope));
    }
  }
  /**
   * One child's own transcript, read from its session while it runs and after: each attempt's tool
   * calls (one still open reads as running) and the assistant text recorded so far.
   */
  async function childEntries(
    childRunId: string,
  ): Promise<PrivateRuntimeSnapshot["transcript"] | undefined> {
    const snapshot = ctx.childSnapshots.get(childRunId);
    if (!snapshot) return undefined;
    const open = snapshot.lifecycle !== "terminal";
    const entries: PrivateRuntimeSnapshot["transcript"][number][] = [];
    const found = await ctx.journal.discoverSubmissions(snapshot.child.identity, null);
    for (const { scope } of found.submissions) {
      const conversation = { ...scope, profileId: snapshot.child.execution.profileId };
      for (const entry of await roundEntries(conversation, true))
        entries.push(open && entry.status === "unknown" ? { ...entry, status: "running" } : entry);
      const text = await ctx.journal.conversation.readLatestAssistantText(conversation);
      if (text !== undefined && text.length > 0)
        entries.push({
          id: `assistant-${scope.submissionId}`,
          kind: "assistant",
          status: "completed",
          title: "assistant",
          content: text.slice(0, MAX_HISTORY_TEXT),
        });
    }
    return entries
      .slice(-MAX_HISTORY_ENTRIES)
      .map((entry) => ({ ...entry, content: ctx.redactor.text("transcript", entry.content) }));
  }
  const startupRecovery = new Map<string, JournalDiscoveryBatch>();
  /** A reply the runtime died in the middle of keeps the text that had arrived. */
  async function closeDrafts(found: JournalDiscoveryBatch): Promise<void> {
    for (const { scope } of found.submissions) {
      const draft = ctx.views.readDraft(scope);
      if (draft === undefined) continue;
      if (
        ctx.views.readSessionView(scope.identity, scope.clientId, scope.submissionId) !== undefined
      ) {
        ctx.views.dropDraft(scope);
        continue;
      }
      const journal = await ctx.journal.readSubmission(scope);
      if (journal === undefined) continue;
      // A runtime that died after the reply was recorded, before its view was saved: every effect
      // ended and the reply is the last thing written. (Opening the journal closes dead turns too,
      // so its completed mark alone does not say the reply finished.)
      const conversation = { ...scope, profileId: draft.profileId };
      const finished =
        journal.recovery === "completed" &&
        (await ctx.journal.conversation.readSegments(conversation)).at(-1)?.kind ===
          "assistant-message";
      const recorded = finished
        ? await ctx.journal.conversation.readLatestAssistantText(conversation)
        : undefined;
      ctx.views.saveSessionView({
        identity: scope.identity,
        clientId: scope.clientId,
        submissionId: scope.submissionId,
        profileId: draft.profileId,
        sequence: journal.admissionSequence,
        ...(recorded === undefined
          ? { status: "reconciliation-required", failure: "interrupted", text: draft.text }
          : { status: "completed", text: ctx.redactor.text("transcript", recorded) }),
        journal,
      });
    }
  }
  try {
    for (const profile of ctx.profileCatalog.listProfiles()) {
      const identity = sessionIdentity(ctx.stateDirectory, profile.id);
      const discovery = await ctx.journal.discoverSubmissions(identity, null);
      await closeDrafts(discovery);
      startupRecovery.set(profile.id, {
        submissions: discovery.submissions,
        truncated: discovery.truncated,
      });
    }
  } catch (error) {
    await ctx.journal.close().catch(() => undefined);
    throw new Error("could not discover private runtime journal submissions", { cause: error });
  }
  ctx.loadSessionRecovery = async (identity) => {
    if (startupRecovery.has(identity.sessionId)) return;
    const discovery = await ctx.journal.discoverSubmissions(identity, null);
    await closeDrafts(discovery);
    startupRecovery.set(identity.sessionId, {
      submissions: discovery.submissions,
      truncated: discovery.truncated,
    });
  };
  async function refreshAssistantWindow(current: SessionContext): Promise<void> {
    if (!ctx.isShown(current)) return;
    const sessionId = current.identity.sessionId;
    const generation = (windowGenerations.get(sessionId) ?? 0) + 1;
    windowGenerations.set(sessionId, generation);
    const shown = ctx.shownSessions();
    for (const id of windowGenerations.keys())
      if (![...shown].some((entry) => entry.identity.sessionId === id))
        windowGenerations.delete(id);
    // Texts stay cached for every session a window shows, not only the one refreshed now.
    const keys = new Set<string>();
    const userKeys = new Set<string>();
    let visible: ReturnType<typeof visibleTranscriptEntries> = [];
    for (const entry of shown) {
      const entries = visibleTranscriptEntries(
        entry.profile.id,
        ctx.views.loadSessionView(entry.identity),
        new Set(entry.projection.submissions.map((submission) => submission.submissionId)),
        startupRecovery.get(entry.identity.sessionId),
      );
      if (entry === current) visible = entries;
      for (const { view, scope } of entries) {
        userKeys.add(assistantDisplayKey(scope));
        if (view !== undefined && view.text === undefined) keys.add(assistantDisplayKey(view));
      }
    }
    for (const key of assistantText.keys()) if (!keys.has(key)) assistantText.delete(key);
    for (const key of userText.keys()) if (!userKeys.has(key)) userText.delete(key);
    for (const key of toolResults.keys()) if (!userKeys.has(key)) toolResults.delete(key);
    const needed = visible.flatMap(({ view }) =>
      view !== undefined && view.text === undefined ? [view] : [],
    );
    for (const view of needed) {
      if (windowGenerations.get(sessionId) !== generation) return;
      if (!assistantText.has(assistantDisplayKey(view)))
        await refreshAssistantText(view, generation);
    }
    for (const { scope } of visible) {
      if (windowGenerations.get(sessionId) !== generation) return;
      await refreshUserText(scope, generation);
    }
  }
  /** The submissions a session is running now: their saved views do not exist until the turn ends. */
  function runningScopes(current: SessionContext): ConversationScope[] {
    const saved = new Set(
      ctx.views.loadSessionView(current.identity).map((view) => view.submissionId),
    );
    return current.projection.submissions
      .filter(
        (submission) =>
          submission.disposition === "started" &&
          submission.terminal === null &&
          !submission.submissionId.startsWith("ready-") &&
          !saved.has(submission.submissionId),
      )
      .map((submission) => ({
        identity: current.identity,
        clientId: submission.clientId,
        submissionId: submission.submissionId,
        profileId: current.profile.id,
      }));
  }
  /** Reads what a run in flight has shown so far, so a client that attaches mid-run sees it. */
  async function refreshRunningWindow(current: SessionContext, ending = false): Promise<void> {
    if (!ctx.isShown(current)) return;
    const generation = windowGenerations.get(current.identity.sessionId) ?? 0;
    windowGenerations.set(current.identity.sessionId, generation);
    for (const scope of runningScopes(current)) {
      await refreshUserText(scope, generation, ending);
    }
  }
  /** The transcript rows of the runs in flight: the prompt and the tool calls so far (the reply streams as progress). */
  function runningEntries(current: SessionContext): PrivateRuntimeSnapshot["transcript"] {
    return runningScopes(current).flatMap((scope) => {
      const key = assistantDisplayKey(scope);
      const user = userText.get(key);
      const rows = toolResults.get(key) ?? [];
      // A round that has ended is a saved row already; its streamed text must not show twice.
      const said = rows.findLast((entry) => entry.kind === "assistant")?.content;
      let partial = partialReplies.get(key);
      if (said && partial?.endsWith(said)) partial = undefined;
      return [
        ...(user === undefined
          ? []
          : [
              {
                id: `user-${scope.submissionId}`,
                canonicalMessage: true as const,
                kind: "user" as const,
                status: "completed" as const,
                title: "you",
                content: user,
              },
            ]),
        // A call with no outcome yet is the one in flight, not an unknown result.
        ...rows.map((entry) =>
          entry.status === "unknown" ? { ...entry, status: "running" as const } : entry,
        ),
        ...(partial === undefined
          ? []
          : [
              {
                id: `assistant-${scope.submissionId}`,
                canonicalMessage: true as const,
                kind: "assistant" as const,
                status: "running" as const,
                title: "assistant",
                content: ctx.redactor.text("transcript", partial).slice(0, MAX_HISTORY_TEXT),
              },
            ]),
      ];
    });
  }
  function snapshotFor(
    session: SessionContext,
    catalog: ReturnType<typeof openPrivateProfileCatalog>,
    viewStore: SessionViewStore,
    configuredProviders: readonly PrivateRuntimeProvider[],
    profileDraftClientId: string,
    pendingApproval?: PrivateRuntimeApproval,
    activeStop?: PrivateRuntimeSnapshot["activeStop"],
  ): PrivateRuntimeSnapshot {
    const snapshot = makeSnapshotFor(
      session,
      catalog,
      viewStore,
      configuredProviders,
      profileDraftClientId,
      folderShowing(ctx, session).directory,
      { epoch: ctx.savedEpoch, sequence: ctx.savedSequence },
      pendingApproval,
      activeStop,
      startupRecovery.get(session.identity.sessionId),
      assistantText,
      userText,
    );
    const todos = runToolsFor(ctx.journal)?.todos.read(todoSessionKey(session.identity));
    const asks = runToolsFor(ctx.journal)?.asks.pendingFor(session.identity) ?? [];
    const jobs = runToolsFor(ctx.journal)?.jobs.list(todoSessionKey(session.identity)) ?? [];
    const live = ctx.portable?.liveViews(session.identity, session.profile.id) ?? new Set<string>();
    return {
      ...snapshot,
      ...(todos === undefined || todos.length === 0 ? {} : { todos }),
      ...(asks.length === 0 ? {} : { asks: asks as unknown as readonly ControlValue[] }),
      ...(jobs.length === 0
        ? {}
        : {
            jobs: jobs.map((job) => ({
              ...job,
              tail: job.tail.slice(-MAX_ACTIVITY_TEXT),
            })),
          }),
      // Saved publications have their own bound and cannot evict the conversation window.
      transcript: [
        ...viewStore
          .loadContributions(session.identity)
          .filter(
            (item) =>
              item.profileId === session.profile.id &&
              !(
                item.viewId !== undefined &&
                live.has(liveKey(item.profileId, { pluginId: item.pluginId, viewId: item.viewId }))
              ),
          )
          .map((item) => ({
            id: `plugin-${item.deliveryId}`,
            kind: "tool" as const,
            status: "completed" as const,
            tool: "plugin",
            // The card header names the package and what it said first; the body is the content.
            title: ctx.redactor.text(
              "transcript",
              `${item.pluginId} · ${(item.content.split("\n", 1)[0] ?? "").slice(0, 200)}`,
            ),
            content: item.content,
          })),
        ...(() => {
          const scopes = new Map(
            visibleTranscriptEntries(
              session.profile.id,
              viewStore.loadSessionView(session.identity),
              new Set(session.projection.submissions.map((item) => item.submissionId)),
              startupRecovery.get(session.identity.sessionId),
            ).map(({ scope, entry }) => [entry.id, scope]),
          );
          // A turn a crash cut off shows its tool calls too: those with no result read as unknown.
          const conversation = [...snapshot.transcript, ...runningEntries(session)].flatMap(
            (entry) => {
              if (entry.kind !== "assistant") return [entry];
              const scope = scopes.get(entry.id);
              return [...(scope ? (toolResults.get(assistantDisplayKey(scope)) ?? []) : []), entry];
            },
          );
          const marked = withCompactionMarkers(
            conversation,
            viewStore
              .loadMarkers(session.identity)
              .filter((marker) => marker.profileId === session.profile.id),
          );
          const rows = userShell.entries(session.identity.sessionId, marked.at(-1)?.id);
          return placeUserCommands(marked, rows).slice(-MAX_HISTORY_ENTRIES);
        })(),
      ].map((entry) =>
        entry.kind === "user"
          ? entry
          : { ...entry, content: ctx.redactor.text("transcript", entry.content) },
      ),
      ...(ctx.onboarding ? { onboarding: ctx.onboarding } : {}),
      ...(snapshot.savedSidebar.state.status !== "unavailable" &&
      catalog.loadProfile(session.profile.id)?.status === "available"
        ? {
            selectionRevision: issueClientSelectionToken(
              ctx.trustedSelection(session, profileDraftClientId),
            ),
          }
        : {}),
      queue: ctx.queueSnapshot(profileDraftClientId),
    };
  }
}
