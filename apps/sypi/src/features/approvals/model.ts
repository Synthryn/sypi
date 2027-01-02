import { createHash } from "node:crypto";
import type { SypiConfig } from "../../config/schema.ts";
import type { DirectHandle } from "@synthryn/sytui";
import type { ActionHandler } from "../../actions/defaults.ts";
import type { ApprovalChoice, RuntimeControl } from "../../runtime/control.ts";
import type { ApprovalDetail, ApprovalEntity } from "../../state/entities.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { createReview, type Review } from "./review.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export const APPROVAL_ACTIONS = {
  once: "approval.allowOnce",
  session: "approval.allowSession",
  always: "approval.allowAlways",
  deny: "approval.deny",
} as const satisfies Record<ApprovalChoice, string>;

/** What the dock draws: the oldest approval still waiting in the active session, and how many follow it. */
export interface ApprovalQueue {
  readonly current: ApprovalEntity | undefined;
  readonly queued: number;
}

const NONE: ApprovalQueue = { current: undefined, queued: 0 };

export function selectApprovalQueue(state: ClientState): ApprovalQueue {
  const sessionId = state.activeSessionId;
  if (sessionId === undefined) return NONE;
  let current: ApprovalEntity | undefined;
  let queued = 0;
  // Entities keep insertion order, which is the order the runtime asked in.
  for (const approval of Object.values(state.entities.approvals)) {
    if (approval.sessionId !== sessionId || approval.status !== "pending") continue;
    if (current === undefined) current = approval;
    else queued += 1;
  }
  return current === undefined ? NONE : { current, queued };
}

/** The dock's answers in button order, each with the theme colours of its button. */
export const CHOICES = [
  ["once", "bg-primary text-on-accent"],
  ["session", "bg-raised text-ink"],
  ["always", "bg-raised text-ink"],
  ["deny", "bg-danger-soft text-ink"],
] as const satisfies readonly (readonly [ApprovalChoice, string])[];

export const sameQueue = (a: ApprovalQueue, b: ApprovalQueue): boolean =>
  a.current === b.current && a.queued === b.queued;

/** The answers a request can take. A session grant names an exact request; a file edit has no such scope. */
export const offeredChoices = (
  detail: ApprovalDetail | undefined,
): readonly (typeof CHOICES)[number][] =>
  CHOICES.filter(
    ([choice]) =>
      (choice !== "session" || detail?.session === true) &&
      (choice !== "always" || detail?.everyCall !== true),
  );

const digests = new WeakMap<ApprovalDetail, string>();

/**
 * Names a request by what it says now. Details that arrive after it, or change under the same id,
 * give it another key, so whatever was seen, opened or waited for before counts for nothing.
 */
export function requestKey({ id, detail }: Pick<ApprovalEntity, "id" | "detail">): string {
  if (detail === undefined) return id;
  let digest = digests.get(detail);
  if (digest === undefined) {
    digest = createHash("sha256").update(JSON.stringify(detail)).digest("hex");
    digests.set(detail, digest);
  }
  return `${id} ${digest}`;
}

/** The user's in-flight and failed answers, keyed by the approval they were about. */
interface ApprovalUi {
  /** The approval being denied with a note, and the words typed so far. */
  readonly note: { readonly approvalId: string; readonly text: string } | undefined;
  readonly sending: string | undefined;
  readonly failure: { readonly approvalId: string; readonly reason: string } | undefined;
  /** The {@link requestKey} whose hidden or cut part the person asked to see; only then can it be allowed. */
  readonly revealed: string | undefined;
}

export interface Approvals {
  readonly ui: Store<ApprovalUi>;
  /** The approval whose change-by-change review was left for the whole diff; shared by the inline and floating docks. */
  readonly whole: Store<string | undefined>;
  /** The change-by-change review of the waiting edit; an allow-once then carries only the changes kept. */
  readonly review: Review;
  /** Answer `approvalId`; refused when it is no longer pending, so a stale click cannot hit another approval. */
  decide(
    approvalId: string,
    choice: ApprovalChoice,
    pattern?: string,
    /** With `deny` of a command: what to do instead, returned to the model as the reason. */
    note?: string,
  ): ReturnType<ActionHandler>;
  /** Opens the field for denying `approvalId` with a note; empty text is sent as a plain deny. */
  startNote(approvalId: string): void;
  setNote(text: string): void;
  cancelNote(): void;
  /** Opens everything the card holds back about the request `key` names. */
  reveal(key: string): void;
  /** Cuts the opened card short again; it has to be opened again before it can be allowed. */
  fold(): void;
  /** The {@link requestKey} whose card the view currently cuts short, set by the view while it is drawn. */
  readonly held: { current: string | undefined };
  /**
   * Set by the view: the {@link requestKey} whose card is on screen and past the press guard's time;
   * "" while there is none.
   */
  readonly armed: { current: string };
  /**
   * Set by the view while its card is drawn: the {@link requestKey} of which every row
   * has been in sight; "" until a card says so.
   */
  readonly read: { current: string };
  /** Set by the view: scrolls its card to the first row that was not in sight; false where it cannot. */
  readonly showUnread: { current: () => boolean };
  /** The waiting approval, and whether it came while the command palette was open; shared by both docks. */
  readonly arrival: {
    current: { readonly id: string | undefined; readonly underPalette: boolean } | undefined;
  };
  /** Denies the approval whose note is open, with the typed words as the reason the model reads. */
  sendNote(): ReturnType<ActionHandler>;
  /** One action per answer: each answers the approval the dock shows now. */
  readonly handlers: Readonly<Record<ApprovalChoice, ActionHandler>>;
  /**
   * Whether the dock's … menu is open. Escape closes the menu and must not also stop the turn,
   * so it stays set for the rest of the key press that closed it.
   */
  readonly menuOpen: { current: boolean };
  /** The dock's scrolling part, set by the view while it is drawn. */
  readonly scrollBox: { current: DirectHandle | null };
  /** Moves the dock's scrolling part by a row or a page (one row short of its height); `smooth` glides. */
  scrollBy(direction: 1 | -1, unit: "line" | "page", smooth: boolean): ReturnType<ActionHandler>;
}

export function createApprovals(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
  readonly config: Pick<Store<SypiConfig>, "get">;
}): Approvals {
  const { client, control, config } = deps;
  const ui = createStore<ApprovalUi>({
    note: undefined,
    sending: undefined,
    failure: undefined,
    revealed: undefined,
  });
  const held: { current: string | undefined } = { current: undefined };
  const armed = { current: "" };
  const read = { current: "" };
  const showUnread = { current: () => false };
  const reveal = (key: string): void => {
    // The key that opened it is not an answer to what it shows, however long it is held.
    armed.current = "";
    ui.set({ ...ui.get(), revealed: key, failure: undefined });
  };
  const whole = createStore<string | undefined>(undefined);
  const review = createReview();

  async function decide(
    approvalId: string,
    choice: ApprovalChoice,
    pattern?: string,
    note?: string,
  ) {
    const approval = client.get().entities.approvals[approvalId];
    if (approval === undefined || approval.status !== "pending") {
      return { ok: false, reason: "that approval is no longer waiting" } as const;
    }
    if (ui.get().sending !== undefined)
      return { ok: false, reason: "an answer is being sent" } as const;
    // The dock's rule for every caller, keys and palette included: no grant wider than it offers.
    if (
      (choice === "session" && approval.detail?.session !== true) ||
      (choice === "always" && approval.detail?.everyCall === true)
    )
      return { ok: false, reason: "this request can only be allowed once" } as const;
    // Nothing on the card says yet what would be allowed.
    if (choice !== "deny" && approval.detail === undefined)
      return { ok: false, reason: "the request's details are still loading" } as const;
    const key = requestKey(approval);
    // Allowing takes a card that showed the request, unless the person turned the cards off.
    const drawn = config.get().approvals.enabled;
    // A press meant for what was there before (a double click, a held key) allows nothing.
    if (choice !== "deny" && drawn && armed.current !== key)
      return {
        ok: false,
        reason: "this request has just appeared or is not on screen; look at it, then answer again",
      } as const;
    // Nothing is allowed unseen: the first try at a masked or cut request only opens it.
    if (
      choice !== "deny" &&
      ui.get().revealed !== key &&
      (approval.detail?.hidden === true || (drawn && held.current === key))
    ) {
      reveal(key);
      const reason = "part of this request was hidden; look at it, then answer again";
      ui.set({ ...ui.get(), failure: { approvalId, reason } });
      return { ok: false, reason } as const;
    }
    // Opening the card does not show what its height cuts off: only scrolling through it does.
    if (choice !== "deny" && drawn && read.current !== key) {
      if (showUnread.current()) {
        // The press that scrolled is no answer to what it shows, however long it is held.
        armed.current = "";
        ui.set({ ...ui.get(), failure: undefined });
        const reason = "this shows the next part of the request; read it, then answer again";
        return { ok: false, reason } as const;
      }
      const reason =
        "part of this request is still out of sight; scroll up or down to it, then answer again";
      ui.set({ ...ui.get(), failure: { approvalId, reason } });
      return { ok: false, reason } as const;
    }
    const selection = choice === "deny" ? undefined : review.selection(key);
    const refusal =
      selection === undefined
        ? undefined
        : choice !== "once"
          ? "finish the change-by-change review, or review as a whole, to allow this for longer"
          : selection.accepted.length === 0
            ? "keep at least one change, or deny"
            : undefined;
    if (refusal !== undefined) {
      ui.set({ ...ui.get(), sending: undefined, failure: { approvalId, reason: refusal } });
      return { ok: false, reason: refusal } as const;
    }
    ui.set({ ...ui.get(), sending: approvalId, failure: undefined });
    const result = await control.approve(approvalId, choice, pattern, selection, note);
    ui.set({
      note: result.ok ? undefined : ui.get().note,
      sending: undefined,
      failure: result.ok ? undefined : { approvalId, reason: result.reason },
      revealed: ui.get().revealed,
    });
    return result;
  }

  const answer =
    (choice: ApprovalChoice): ActionHandler =>
    () => {
      const { current } = selectApprovalQueue(client.get());
      if (current === undefined) return { ok: false, reason: "no approval is waiting" };
      return decide(current.id, choice);
    };

  const menuOpen = { current: false };
  const scrollBox: { current: DirectHandle | null } = { current: null };
  const scrollBy: Approvals["scrollBy"] = (direction, unit, smooth) => {
    const at = scrollBox.current?.getScroll();
    const rect = scrollBox.current?.getRect();
    if (scrollBox.current === null || !at || !rect) {
      return { ok: false, reason: "no approval is waiting" };
    }
    const rows = unit === "page" ? Math.max(1, rect.height - 1) : 1;
    scrollBox.current.scrollTo(Math.max(0, at.offset.row + direction * rows), { smooth });
    return { ok: true };
  };

  const sendNote: Approvals["sendNote"] = async () => {
    const open = ui.get().note;
    if (open === undefined) return { ok: false, reason: "no denial note is open" };
    return decide(open.approvalId, "deny", undefined, open.text);
  };

  return {
    ui,
    reveal,
    fold: () => ui.set({ ...ui.get(), revealed: undefined }),
    held,
    armed,
    read,
    showUnread,
    arrival: { current: undefined },
    startNote: (approvalId) => ui.set({ ...ui.get(), note: { approvalId, text: "" } }),
    setNote: (text) => {
      const open = ui.get().note;
      if (open !== undefined) ui.set({ ...ui.get(), note: { ...open, text } });
    },
    cancelNote: () => ui.set({ ...ui.get(), note: undefined }),
    sendNote,
    whole,
    review,
    decide,
    menuOpen,
    scrollBox,
    scrollBy,
    handlers: {
      once: answer("once"),
      session: answer("session"),
      always: answer("always"),
      deny: answer("deny"),
    },
  };
}

/** The rows `lines` take once a box `width` cells wide has wrapped them, estimated. */
export const wrappedRows = (lines: readonly string[], width: number): number =>
  lines.reduce((total, line) => total + Math.max(1, Math.ceil(line.length / width)), 0);

export const withCount = (template: string, count: number): string =>
  template.replace("{count}", String(count));
