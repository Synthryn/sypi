import type { SypiConfig } from "../../config/schema.ts";
import type { Store } from "../../state/create-store.ts";
import { SESSION_NEW, SESSION_RESUME } from "../library/index.tsx";
import { mountFeature } from "../testing.tsx";
import type { TabsStorage } from "./controller.ts";
import { createSessionTabsFeature } from "./index.tsx";
import { tabActionMeta } from "./actions.ts";

/** A tab file the test owns. */
export function memoryTabs(initial?: string): TabsStorage & { text: string | undefined } {
  const file = {
    text: initial,
    read: () => file.text,
    write: (text: string) => void (file.text = text),
  };
  return file;
}

let seq = 0;
const next = () => ++seq;

type Mounted = Awaited<ReturnType<typeof mountFeature>>;

export interface TabsHarness {
  readonly m: Mounted;
  /** Session ids the fake runtime was asked to continue, in order. */
  readonly resumed: string[];
  /** Refuse the next switch with these words. */
  refuse: string | undefined;
  /** Shows a session as the runtime does: it exists in the client and becomes the shown one. */
  open(id: string, title?: string, request?: string): void;
  ask(id: string, text: string): void;
  run(id: string, runId: string, status?: "done" | "failed" | "cancelled"): void;
  approval(id: string, approvalId: string): void;
  shown(): string | undefined;
  text(): string;
  /** Clicks the `nth` (0-based) place `needle` shows in the strip, with the given button. */
  click(needle: string, button?: "primary" | "middle", nth?: number): Promise<void>;
}

/** The tab strip over a fake session switch: `session.resume` shows the session, `session.new` opens `new-n`. */
export async function mountTabs(
  options: {
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly columns?: number;
    readonly rows?: number;
    readonly storage?: TabsStorage;
    readonly config?: Store<SypiConfig>;
  } = {},
): Promise<TabsHarness> {
  seq = 0;
  const resumed: string[] = [];
  let created = 0;
  const state: { refuse: string | undefined; client?: Mounted["client"] } = { refuse: undefined };
  const m = await mountFeature(
    createSessionTabsFeature(options.storage === undefined ? {} : { storage: options.storage }),
    ["tabs"],
    {
      settings: options.settings ?? {},
      columns: options.columns ?? 100,
      rows: options.rows ?? 8,
      ...(options.config === undefined ? {} : { config: options.config }),
      before: ({ actions }) => {
        for (const meta of tabActionMeta()) actions.register({ ...meta, run: () => undefined });
        actions.register({
          id: SESSION_RESUME,
          title: "Continue session",
          run: (id) => {
            if (state.refuse !== undefined) return { ok: false, reason: state.refuse };
            resumed.push(id ?? "");
            state.client?.switchSession(id);
            return { ok: true };
          },
        });
        actions.register({
          id: SESSION_NEW,
          title: "New session",
          run: () => {
            created += 1;
            state.client?.switchSession(`new-${created}`);
            return { ok: true };
          },
        });
      },
    },
  );
  state.client = m.client;
  const harness: TabsHarness = {
    m,
    resumed,
    get refuse() {
      return state.refuse;
    },
    set refuse(value) {
      state.refuse = value;
    },
    open(id, title = "Default", request) {
      m.emit({ sessionId: id, seq: next(), type: "session.opened", title });
      if (request !== undefined) {
        const messageId = `${id}-u`;
        m.emit(
          { sessionId: id, seq: next(), type: "message.started", messageId, role: "user" },
          {
            sessionId: id,
            seq: next(),
            type: "block.delta",
            messageId,
            blockId: `${messageId}-b`,
            text: request,
          },
        );
      }
      m.client.switchSession(id);
    },
    ask(id, text) {
      m.emit({
        sessionId: id,
        seq: next(),
        type: "ask.requested",
        askId: `${id}-ask`,
        callId: "c",
        mode: "text",
        question: text,
        options: [],
        recommended: [],
        deadline: null,
      });
    },
    run(id, runId, status) {
      m.emit({ sessionId: id, seq: next(), type: "run.started", runId });
      if (status !== undefined) {
        m.emit({ sessionId: id, seq: next(), type: "run.finished", runId, status });
      }
    },
    approval(id, approvalId) {
      m.emit({ sessionId: id, seq: next(), type: "approval.requested", approvalId, prompt: "ls" });
    },
    shown: () => m.client.get().activeSessionId,
    text: () => m.view.frame(),
    async click(needle, button = "primary", nth = 0) {
      const row = m.view
        .frame()
        .split("\n")
        .findIndex((line) => line.includes(needle));
      const line = m.view.frame().split("\n")[row] ?? "";
      let column = -1;
      for (let seen = 0; seen <= nth; seen++) column = line.indexOf(needle, column + 1);
      if (row < 0 || column < 0) throw new Error(`nothing shows ${needle}`);
      await m.view.user.pointer({ row, column, action: "click", button });
    },
  };
  return harness;
}
