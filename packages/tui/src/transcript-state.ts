/** Replay-safe transcript state with a separately replaceable footer projection. */

export type TuiTranscriptRole = "user" | "assistant" | "tool" | "system";
export type TuiTranscriptTerminalStatus = "complete" | "interrupted" | "failed";
export type TuiTranscriptStatus = "streaming" | TuiTranscriptTerminalStatus;
export type TuiFooterMode = "idle" | "input" | "streaming" | "blocked" | "settled";

export interface TuiTranscriptFragmentEvent {
  readonly kind: "fragment";
  readonly eventId: string;
  readonly cursor: number;
  readonly messageId: string;
  readonly partId: string;
  readonly partOrder: number;
  readonly sequence: number;
  readonly text: string;
}

export interface TuiFragmentRecord {
  readonly messageId: string;
  readonly partId: string;
  readonly partOrder: number;
  readonly sequence: number;
  readonly text: string;
}

export interface TuiFragmentState {
  readonly fragments: readonly TuiFragmentRecord[];
  readonly seenEventIds: readonly string[];
  readonly cursor: number;
}

export type TuiFragmentReductionKind = "appended" | "covered" | "conflict" | "ignored";

export interface TuiFragmentReductionResult {
  readonly state: TuiFragmentState;
  readonly kind: TuiFragmentReductionKind;
  readonly outOfOrder: boolean;
}

export interface TuiTranscriptPart {
  readonly partId: string;
  readonly partOrder: number;
  readonly fragments: readonly TuiFragmentRecord[];
  readonly text: string;
}

export interface TuiTranscriptEntry {
  readonly messageId: string;
  readonly role: TuiTranscriptRole;
  readonly order: number;
  readonly cursor: number;
  readonly status: TuiTranscriptTerminalStatus;
  readonly parts: readonly TuiTranscriptPart[];
  readonly text: string;
}

export interface TuiTranscriptDraft {
  readonly messageId: string;
  readonly role: TuiTranscriptRole;
  readonly order: number;
  readonly status: TuiTranscriptStatus;
  readonly endCursor: number | undefined;
}

export interface TuiFooterProjection {
  readonly mode: TuiFooterMode;
  readonly messageId: string | undefined;
  readonly text: string;
  readonly status: TuiTranscriptStatus | undefined;
  readonly cursor: number;
}

export interface TuiTranscriptState {
  readonly transcript: readonly TuiTranscriptEntry[];
  readonly drafts: readonly TuiTranscriptDraft[];
  readonly fragments: TuiFragmentState;
  readonly footer: TuiFooterProjection;
  readonly cursor: number;
  readonly replayBarrier: number | undefined;
  readonly seenEventIds: readonly string[];
  readonly orphanFragments: readonly TuiTranscriptFragmentEvent[];
  readonly orphanEnds: readonly TuiMessageEndEvent[];
}

export interface TuiMessageStartEvent {
  readonly kind: "message-start";
  readonly eventId: string;
  readonly cursor: number;
  readonly messageId: string;
  readonly role: TuiTranscriptRole;
}

export interface TuiMessageEndEvent {
  readonly kind: "message-end";
  readonly eventId: string;
  readonly cursor: number;
  readonly messageId: string;
  readonly status: TuiTranscriptTerminalStatus;
}

export interface TuiReplayBarrierEvent {
  readonly kind: "replay-barrier";
  readonly eventId: string;
  readonly cursor: number;
}

export interface TuiFooterEvent {
  readonly kind: "footer";
  readonly eventId: string;
  readonly cursor: number;
  readonly mode: TuiFooterMode;
  readonly messageId: string | undefined;
  readonly text: string;
  readonly status: TuiTranscriptStatus | undefined;
}

export type TuiTranscriptEvent =
  | TuiMessageStartEvent
  | TuiTranscriptFragmentEvent
  | TuiMessageEndEvent
  | TuiReplayBarrierEvent
  | TuiFooterEvent;

export type TuiTranscriptReductionKind =
  | "applied"
  | "appended"
  | "covered"
  | "conflict"
  | "buffered"
  | "ignored";

export interface TuiTranscriptReductionResult {
  readonly state: TuiTranscriptState;
  readonly kind: TuiTranscriptReductionKind;
  readonly outOfOrder: boolean;
}

function validText(value: string): boolean {
  return value.length > 0;
}

function validInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validEnvelope(event: { readonly eventId: string; readonly cursor: number }): boolean {
  return validText(event.eventId) && validInteger(event.cursor);
}

function lexicalCompare(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareFragments(left: TuiFragmentRecord, right: TuiFragmentRecord): number {
  const message = lexicalCompare(left.messageId, right.messageId);
  if (message !== 0) return message;
  const part = lexicalCompare(left.partId, right.partId);
  if (part !== 0) return part;
  return left.sequence - right.sequence;
}

function compareDrafts(left: TuiTranscriptDraft, right: TuiTranscriptDraft): number {
  const order = left.order - right.order;
  return order === 0 ? lexicalCompare(left.messageId, right.messageId) : order;
}

function compareEvents(
  left: { readonly cursor: number; readonly eventId: string },
  right: { readonly cursor: number; readonly eventId: string },
): number {
  const cursor = left.cursor - right.cursor;
  return cursor === 0 ? lexicalCompare(left.eventId, right.eventId) : cursor;
}

function rememberFragmentEvent(
  state: TuiFragmentState,
  event: TuiTranscriptFragmentEvent,
): TuiFragmentState {
  return {
    ...state,
    seenEventIds: [...state.seenEventIds, event.eventId],
    cursor: Math.max(state.cursor, event.cursor),
  };
}

export function createTuiFragmentState(): TuiFragmentState {
  return { fragments: [], seenEventIds: [], cursor: -1 };
}

/** Reduce a fragment by stable message/part/sequence identity. */
export function reduceTuiFragment(
  state: TuiFragmentState,
  event: TuiTranscriptFragmentEvent,
): TuiFragmentReductionResult {
  if (
    !validEnvelope(event) ||
    !validText(event.messageId) ||
    !validText(event.partId) ||
    !validInteger(event.partOrder) ||
    !validInteger(event.sequence)
  ) {
    return { state, kind: "ignored", outOfOrder: false };
  }
  if (state.seenEventIds.includes(event.eventId)) {
    return { state, kind: "covered", outOfOrder: false };
  }

  const existing = state.fragments.find(
    (fragment) =>
      fragment.messageId === event.messageId &&
      fragment.partId === event.partId &&
      fragment.sequence === event.sequence,
  );
  if (existing !== undefined) {
    const next = rememberFragmentEvent(state, event);
    return {
      state: next,
      kind:
        existing.partOrder === event.partOrder && existing.text === event.text
          ? "covered"
          : "conflict",
      outOfOrder: false,
    };
  }

  const highestSequence = state.fragments.reduce(
    (highest, fragment) =>
      fragment.messageId === event.messageId && fragment.partId === event.partId
        ? Math.max(highest, fragment.sequence)
        : highest,
    -1,
  );
  const nextRecord: TuiFragmentRecord = {
    messageId: event.messageId,
    partId: event.partId,
    partOrder: event.partOrder,
    sequence: event.sequence,
    text: event.text,
  };
  const nextState = rememberFragmentEvent(
    {
      ...state,
      fragments: [...state.fragments, nextRecord].toSorted(compareFragments),
    },
    event,
  );
  return {
    state: nextState,
    kind: "appended",
    outOfOrder: highestSequence >= 0 && event.sequence <= highestSequence,
  };
}

/** Materialize one message's parts after any arrival order. */
export function tuiTranscriptParts(
  state: TuiFragmentState,
  messageId: string,
): readonly TuiTranscriptPart[] {
  const grouped = new Map<string, TuiFragmentRecord[]>();
  for (const fragment of state.fragments) {
    if (fragment.messageId !== messageId) continue;
    const part = grouped.get(fragment.partId) ?? [];
    part.push(fragment);
    grouped.set(fragment.partId, part);
  }
  return [...grouped.entries()]
    .map(([partId, fragments]) => {
      const sorted = fragments.toSorted((left, right) => left.sequence - right.sequence);
      const first = sorted[0];
      return {
        partId,
        partOrder: first?.partOrder ?? 0,
        fragments: sorted,
        text: sorted.map((fragment) => fragment.text).join(""),
      } satisfies TuiTranscriptPart;
    })
    .toSorted((left, right) => {
      const order = left.partOrder - right.partOrder;
      return order === 0 ? lexicalCompare(left.partId, right.partId) : order;
    });
}

export function tuiTranscriptText(state: TuiFragmentState, messageId: string): string {
  return tuiTranscriptParts(state, messageId)
    .map((part) => part.text)
    .join("");
}

function idleFooter(): TuiFooterProjection {
  return { mode: "idle", messageId: undefined, text: "", status: undefined, cursor: -1 };
}

function footerForDrafts(
  drafts: readonly TuiTranscriptDraft[],
  fragments: TuiFragmentState,
): TuiFooterProjection {
  const draft = drafts.at(-1);
  if (draft === undefined) return idleFooter();
  return {
    mode: draft.status === "streaming" ? "streaming" : "settled",
    messageId: draft.messageId,
    text: tuiTranscriptText(fragments, draft.messageId),
    status: draft.status,
    cursor: draft.endCursor ?? draft.order,
  };
}

function rememberEvent(
  state: TuiTranscriptState,
  event: { readonly eventId: string; readonly cursor: number },
): TuiTranscriptState {
  return {
    ...state,
    seenEventIds: [...state.seenEventIds, event.eventId],
    cursor: Math.max(state.cursor, event.cursor),
  };
}

function eventSeen(state: TuiTranscriptState, eventId: string): boolean {
  return state.seenEventIds.includes(eventId) || state.fragments.seenEventIds.includes(eventId);
}

function insertEntry(
  transcript: readonly TuiTranscriptEntry[],
  entry: TuiTranscriptEntry,
): readonly TuiTranscriptEntry[] {
  if (transcript.some((item) => item.messageId === entry.messageId)) return transcript;
  const next = [...transcript, entry];
  return next.toSorted((left, right) => {
    const order = left.order - right.order;
    return order === 0 ? lexicalCompare(left.messageId, right.messageId) : order;
  });
}

function commitDraft(state: TuiTranscriptState, messageId: string): TuiTranscriptState {
  const draft = state.drafts.find((item) => item.messageId === messageId);
  if (draft === undefined || draft.status === "streaming" || draft.endCursor === undefined)
    return state;
  const parts = tuiTranscriptParts(state.fragments, draft.messageId);
  const entry: TuiTranscriptEntry = {
    messageId: draft.messageId,
    role: draft.role,
    order: draft.order,
    cursor: draft.endCursor,
    status: draft.status,
    parts,
    text: parts.map((part) => part.text).join(""),
  };
  const drafts = state.drafts.filter((item) => item.messageId !== messageId);
  return {
    ...state,
    transcript: insertEntry(state.transcript, entry),
    drafts,
    footer: footerForDrafts(drafts, state.fragments),
  };
}

function commitReady(state: TuiTranscriptState): TuiTranscriptState {
  if (state.replayBarrier === undefined) return state;
  const barrier = state.replayBarrier;
  const ready = state.drafts
    .filter(
      (draft) =>
        draft.status !== "streaming" && draft.endCursor !== undefined && draft.endCursor <= barrier,
    )
    .toSorted(compareDrafts);
  let next = state;
  for (const draft of ready) next = commitDraft(next, draft.messageId);
  return next;
}

function attachOrphans(state: TuiTranscriptState, messageId: string): TuiTranscriptState {
  const orphanFragments = state.orphanFragments.filter((event) => event.messageId === messageId);
  const remainingFragments = state.orphanFragments.filter((event) => event.messageId !== messageId);
  let fragments = state.fragments;
  for (const event of orphanFragments) fragments = reduceTuiFragment(fragments, event).state;

  const orphanEnds = state.orphanEnds
    .filter((event) => event.messageId === messageId)
    .toSorted(compareEvents);
  const remainingEnds = state.orphanEnds.filter((event) => event.messageId !== messageId);
  let drafts = state.drafts;
  const end = orphanEnds[0];
  if (end !== undefined) {
    drafts = drafts.map((draft) =>
      draft.messageId === messageId && draft.status === "streaming"
        ? { ...draft, status: end.status, endCursor: end.cursor }
        : draft,
    );
  }

  let next: TuiTranscriptState = {
    ...state,
    drafts,
    fragments,
    orphanFragments: remainingFragments,
    orphanEnds: remainingEnds,
    footer: footerForDrafts(drafts, fragments),
  };
  const barrier = next.replayBarrier;
  if (barrier !== undefined) {
    next = commitReady(next);
    if (end !== undefined && end.cursor > barrier) next = commitDraft(next, messageId);
  }
  return next;
}

function reduceFragmentEvent(
  state: TuiTranscriptState,
  event: TuiTranscriptFragmentEvent,
): TuiTranscriptReductionResult {
  if (eventSeen(state, event.eventId)) {
    return { state, kind: "covered", outOfOrder: false };
  }
  const draft = state.drafts.find((item) => item.messageId === event.messageId);
  if (draft === undefined) {
    const existing = state.fragments.fragments.find(
      (fragment) =>
        fragment.messageId === event.messageId &&
        fragment.partId === event.partId &&
        fragment.sequence === event.sequence,
    );
    if (existing !== undefined) {
      const nextFragments = rememberFragmentEvent(state.fragments, event);
      return {
        state: { ...state, fragments: nextFragments, cursor: Math.max(state.cursor, event.cursor) },
        kind:
          existing.partOrder === event.partOrder && existing.text === event.text
            ? "covered"
            : "conflict",
        outOfOrder: false,
      };
    }
    if (state.transcript.some((entry) => entry.messageId === event.messageId)) {
      return {
        state: rememberEvent(state, event),
        kind: "ignored",
        outOfOrder: false,
      };
    }
    const orphanFragments = [...state.orphanFragments, event].toSorted(compareEvents);
    const next = rememberEvent({ ...state, orphanFragments }, event);
    return {
      state: next,
      kind: "buffered",
      outOfOrder: false,
    };
  }

  const reduced = reduceTuiFragment(state.fragments, event);
  const next = {
    ...state,
    fragments: reduced.state,
    cursor: Math.max(state.cursor, event.cursor),
  };
  return {
    state:
      reduced.kind === "appended"
        ? { ...next, footer: footerForDrafts(next.drafts, next.fragments) }
        : next,
    kind: reduced.kind,
    outOfOrder: reduced.outOfOrder,
  };
}

export function createTuiTranscriptState(): TuiTranscriptState {
  return {
    transcript: [],
    drafts: [],
    fragments: createTuiFragmentState(),
    footer: idleFooter(),
    cursor: -1,
    replayBarrier: undefined,
    seenEventIds: [],
    orphanFragments: [],
    orphanEnds: [],
  };
}

/** Replace only the mutable footer projection; transcript identity is preserved. */
export function setTuiFooterProjection(
  state: TuiTranscriptState,
  footer: TuiFooterProjection,
): TuiTranscriptState {
  return { ...state, footer };
}

/** Explicitly commit a settled draft when the host has its own publication boundary. */
export function commitTuiTranscriptMessage(
  state: TuiTranscriptState,
  messageId: string,
): TuiTranscriptState {
  return commitDraft(state, messageId);
}

/** Reduce canonical events without mutating settled transcript entries. */
export function reduceTuiTranscriptEvent(
  state: TuiTranscriptState,
  event: TuiTranscriptEvent,
): TuiTranscriptReductionResult {
  if (!validEnvelope(event)) return { state, kind: "ignored", outOfOrder: false };
  if (eventSeen(state, event.eventId)) return { state, kind: "covered", outOfOrder: false };

  switch (event.kind) {
    case "fragment":
      return reduceFragmentEvent(state, event);
    case "message-start": {
      if (!validText(event.messageId)) return { state, kind: "ignored", outOfOrder: false };
      const existingDraft = state.drafts.find((item) => item.messageId === event.messageId);
      const existingEntry = state.transcript.find((item) => item.messageId === event.messageId);
      if (existingEntry !== undefined) {
        return { state: rememberEvent(state, event), kind: "covered", outOfOrder: false };
      }
      if (existingDraft !== undefined) {
        const kind = existingDraft.role === event.role ? "covered" : "conflict";
        return { state: rememberEvent(state, event), kind, outOfOrder: false };
      }
      const draft: TuiTranscriptDraft = {
        messageId: event.messageId,
        role: event.role,
        order: event.cursor,
        status: "streaming",
        endCursor: undefined,
      };
      const drafts = [...state.drafts, draft].toSorted(compareDrafts);
      const next = attachOrphans(rememberEvent({ ...state, drafts }, event), event.messageId);
      return {
        state: next,
        kind: "applied",
        outOfOrder: false,
      };
    }
    case "message-end": {
      const draft = state.drafts.find((item) => item.messageId === event.messageId);
      if (draft === undefined) {
        if (state.transcript.some((entry) => entry.messageId === event.messageId)) {
          return { state: rememberEvent(state, event), kind: "ignored", outOfOrder: false };
        }
        const orphanEnds = [...state.orphanEnds, event].toSorted(compareEvents);
        return {
          state: rememberEvent({ ...state, orphanEnds }, event),
          kind: "buffered",
          outOfOrder: false,
        };
      }
      if (draft.status !== "streaming") {
        const kind = draft.status === event.status ? "covered" : "conflict";
        return { state: rememberEvent(state, event), kind, outOfOrder: false };
      }
      const drafts = state.drafts.map((item) =>
        item.messageId === event.messageId
          ? { ...item, status: event.status, endCursor: event.cursor }
          : item,
      );
      let next = rememberEvent({ ...state, drafts }, event);
      next = { ...next, footer: footerForDrafts(drafts, next.fragments) };
      if (next.replayBarrier !== undefined && event.cursor <= next.replayBarrier)
        next = commitReady(next);
      else if (next.replayBarrier !== undefined && event.cursor > next.replayBarrier)
        next = commitDraft(next, event.messageId);
      return { state: next, kind: "applied", outOfOrder: false };
    }
    case "replay-barrier": {
      if (state.replayBarrier !== undefined && event.cursor <= state.replayBarrier) {
        return { state: rememberEvent(state, event), kind: "covered", outOfOrder: true };
      }
      let next = rememberEvent({ ...state, replayBarrier: event.cursor }, event);
      next = commitReady(next);
      return { state: next, kind: "applied", outOfOrder: false };
    }
    case "footer": {
      const next = rememberEvent(
        {
          ...state,
          footer: {
            mode: event.mode,
            messageId: event.messageId,
            text: event.text,
            status: event.status,
            cursor: event.cursor,
          },
        },
        event,
      );
      return { state: next, kind: "applied", outOfOrder: false };
    }
  }
}
