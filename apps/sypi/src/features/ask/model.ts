import {
  SETTING_CHANGE_CHOICES,
  type SettingChange,
} from "../../../../../packages/protocol/src/event-contract.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { cardRows } from "../../shell/shell-classes.ts";
import type { ControlResult, RuntimeControl } from "../../runtime/control.ts";
import type { AskEntity } from "../../state/entities.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { SettingChanges, SettingInspection } from "./setting-change.ts";

/** What the card draws: the oldest question still waiting in the active session, and how many follow it. */
export interface AskQueue {
  readonly current: AskEntity | undefined;
  readonly queued: number;
}

const NONE: AskQueue = { current: undefined, queued: 0 };

export function selectAskQueue(state: ClientState): AskQueue {
  const sessionId = state.activeSessionId;
  if (sessionId === undefined) return NONE;
  let current: AskEntity | undefined;
  let queued = 0;
  // Entities keep insertion order, which is the order the model asked in.
  for (const ask of Object.values(state.entities.asks)) {
    if (ask.sessionId !== sessionId || ask.status !== "pending") continue;
    if (current === undefined) current = ask;
    else queued += 1;
  }
  return current === undefined ? NONE : { current, queued };
}

/** A plugin or MCP dialog (select, confirm, input): the runtime marks its call id, and it renders as a question with its origin named. */
export const isDialog = (ask: AskEntity): boolean => ask.callId.startsWith("dialog-");

/** Whether a question may grant something: it has an asker of its own, which is not the agent. */
export const grants = (ask: AskEntity): boolean => ask.origin !== undefined;

/** Whether the options say what they mean: always where one may grant something. */
export const describes = (ask: AskEntity, settings: SypiConfig["ask"]): boolean =>
  settings.showDescriptions || grants(ask);

export const askOptionId = (askId: string, index: number): string => `ask-${askId}-${index}`;

/** What a screen reader calls an option: its words, without the marks drawn beside them. */
export const optionName = (
  option: AskEntity["options"][number],
  recommended: string,
  described: boolean,
): string =>
  [option.label, recommended, described ? (option.description ?? "") : ""]
    .filter(Boolean)
    .join(", ");

export const sameQueue = (a: AskQueue, b: AskQueue): boolean =>
  a.current === b.current && a.queued === b.queued;

export interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** The person's work on the question on screen: what is ticked, what is typed, what is in flight. */
interface AskUi {
  /** The question this state belongs to; a different one resets it. */
  readonly askId: string | undefined;
  readonly cursor: number;
  /** Indexes of the ticked options, ascending. */
  readonly chosen: readonly number[];
  readonly text: string;
  readonly sending: boolean;
  readonly failure: string | undefined;
  /** The person started on a timed question, so the runtime stopped its countdown. */
  readonly held: boolean;
}

const BLANK: AskUi = {
  askId: undefined,
  cursor: 0,
  chosen: [],
  text: "",
  sending: false,
  failure: undefined,
  held: false,
};

/** The options the model recommends start ticked, and the first of them is highlighted. */
function initialUi(ask: AskEntity): AskUi {
  const chosen = ask.options.flatMap((option, index) =>
    ask.recommended.includes(option.label) ? [index] : [],
  );
  return { ...BLANK, askId: ask.id, cursor: chosen[0] ?? 0, chosen };
}

export interface Asks {
  readonly ui: Store<AskUi>;
  /** Stops following the transcript. */
  dispose(): void;
  /** Moves the highlight; a single choice chooses what it lands on, like a radio group. */
  move(delta: number): void;
  /** Ticks (a multiple choice) or chooses (a single choice) option `index`; out of range does nothing. */
  pick(index: number): void;
  pickCursor(): void;
  setText(text: string): void;
  /** Sends the answer; refused, with the reason, when nothing is chosen or typed. */
  submit(): Promise<ControlResult>;
  /** Answers the waiting question with exactly the option `label`, nothing else (a permission request). */
  choose(label: string): Promise<ControlResult>;
  /** What the card shows of a proposed setting change, or why it is refused. */
  inspect(change: SettingChange): SettingInspection;
  /** Tells the agent the person chose not to answer. */
  skip(): Promise<ControlResult>;
}

export function createAsks(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
  readonly config: Store<SypiConfig>;
  /** Takes the agent's proposed settings changes; absent, this window cannot apply them and leaves the card to another window. */
  readonly changes?: SettingChanges | undefined;
}): Asks {
  const { client, control, config, changes } = deps;
  const ui = createStore<AskUi>(BLANK);
  const current = (): AskEntity | undefined => selectAskQueue(client.get()).current;

  // A new question starts from its recommendation; none waiting clears the work.
  const sync = (): void => {
    const ask = current();
    if (ask?.id === ui.get().askId) return;
    ui.set(ask === undefined ? BLANK : { ...initialUi(ask), held: stopped.has(ask.id) });
    // A change this client's registry refuses is declined for the person, with the reason, so the agent is not left waiting.
    // A client with no way to apply changes stays silent: another window may show the card and answer it.
    if (ask?.change !== undefined && changes !== undefined) {
      const seen = changes.inspect(ask.change);
      if (!seen.ok)
        void answer(ask, { selected: [SETTING_CHANGE_CHOICES.decline], text: seen.reason });
    }
  };
  const stop = client.subscribe(sync);
  sync();

  // Questions this window stopped; kept because the card starts over when another session is shown.
  const stopped = new Set<string>();
  const stopCountdown = async (askId: string, sent: Promise<ControlResult>): Promise<void> => {
    if (!(await sent).ok) return void stopped.delete(askId);
    ui.set((state) => (state.askId === askId ? { ...state, held: true } : state));
  };

  // The first touch of a timed question stops its countdown, so it never answers over the person.
  const hold = (): void => {
    const ask = current();
    if (ask === undefined || ask.deadline === null || ask.timeoutAnswersNothing === true) return;
    if (stopped.has(ask.id) || control.holdAsk === undefined) return;
    stopped.add(ask.id);
    void stopCountdown(ask.id, control.holdAsk(ask.id));
  };

  const pick = (index: number): void => {
    const ask = current();
    if (ask === undefined || ask.mode === "text" || index < 0 || index >= ask.options.length)
      return;
    hold();
    ui.set((state) => {
      const ticked = state.chosen.includes(index);
      const chosen =
        ask.mode === "single"
          ? [index]
          : (ticked
              ? state.chosen.filter((at) => at !== index)
              : [...state.chosen, index]
            ).toSorted((a, b) => a - b);
      return { ...state, cursor: index, chosen, failure: undefined };
    });
  };

  async function answer(
    ask: AskEntity,
    payload: { readonly selected: readonly string[]; readonly text: string } | null,
  ): Promise<ControlResult> {
    if (control.answerAsk === undefined)
      return { ok: false, reason: "the runtime cannot take answers" };
    if (ui.get().sending) return { ok: false, reason: "an answer is being sent" };
    ui.set((state) => ({ ...state, sending: true, failure: undefined }));
    const result = await control.answerAsk(ask.id, payload);
    // The question leaving the transcript is what closes the card; a refusal keeps it with its reason.
    ui.set((state) =>
      state.askId === ask.id
        ? { ...state, sending: false, failure: result.ok ? undefined : result.reason }
        : state,
    );
    return result;
  }

  return {
    ui,
    dispose: stop,
    pick,
    pickCursor: () => pick(ui.get().cursor),
    move(delta) {
      const ask = current();
      if (ask === undefined || ask.options.length === 0) return;
      hold();
      const count = ask.options.length;
      const next = (((ui.get().cursor + delta) % count) + count) % count;
      if (ask.mode === "single") pick(next);
      else ui.set((state) => ({ ...state, cursor: next }));
    },
    setText(text) {
      hold();
      ui.set((state) => ({ ...state, text, failure: undefined }));
    },
    submit() {
      const ask = current();
      if (ask === undefined)
        return Promise.resolve({ ok: false, reason: "no question is waiting" });
      const { chosen, text } = ui.get();
      const words = text.trim();
      const selected = ask.mode === "text" ? [] : chosen.map((at) => ask.options[at]?.label ?? "");
      if (selected.length === 0 && words === "") {
        const reason = config.get().ask.needAnswer;
        ui.set((state) => ({ ...state, failure: reason }));
        return Promise.resolve({ ok: false, reason });
      }
      return answer(ask, { selected, text: words });
    },
    async choose(label) {
      const ask = current();
      if (ask === undefined) return { ok: false, reason: "no question is waiting" };
      if (ask.change !== undefined && label !== SETTING_CHANGE_CHOICES.decline) {
        // An ask whose time ran out is already answered for the agent: applying now would change what it was told did not change.
        if (!ui.get().held && ask.deadline !== null && Date.now() >= ask.deadline) {
          const reason = config.get().ask.settingExpired;
          ui.set((state) => ({ ...state, failure: reason }));
          return { ok: false, reason };
        }
        // The answer reaches the agent only once the change took hold here; a refusal keeps the card.
        const applied = changes?.apply(
          ask.change,
          label === SETTING_CHANGE_CHOICES.save ? "saved" : "session",
        ) ?? { ok: false as const, reason: config.get().ask.settingNoClient };
        if (!applied.ok) {
          ui.set((state) => ({ ...state, failure: applied.reason }));
          return applied;
        }
        const sent = await answer(ask, { selected: [label], text: "" });
        // The runtime no longer waits (expired, stopped): the change must not stay applied.
        if (!sent.ok) applied.undo();
        return sent;
      }
      return answer(ask, { selected: [label], text: "" });
    },
    inspect: (change) =>
      changes?.inspect(change) ?? { ok: false, reason: config.get().ask.settingNoClient },
    skip() {
      const ask = current();
      if (ask === undefined)
        return Promise.resolve({ ok: false, reason: "no question is waiting" });
      return answer(ask, null);
    },
  };
}

/** Minutes and seconds left until `deadline`, e.g. `1:05`; `0:00` once it has passed. */
export function timeLeft(deadline: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Whether a card of `limit` rows has none for its title: a phone stacks its answers with a row between them. */
export const isBare = (limit: number, fingers: boolean): boolean => fingers && limit < 10;

/** The tallest a card may grow, in rows: its share of the window between the configured floor and ceiling. */
export const cardLimit = (settings: SypiConfig["ask"], screenRows: number): number =>
  Math.min(
    settings.maxRows,
    cardRows(screenRows),
    Math.max(settings.minRows, Math.floor((screenRows * settings.maxHeightPercent) / 100)),
  );
