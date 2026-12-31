import type {
  ControlResult,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { AskEntity } from "../../../../../apps/sypi/src/state/entities.ts";
import { mountFeature } from "../testing.tsx";
import { askFeature } from "../../../../../apps/sypi/src/features/ask/index.tsx";
import type { SettingChanges } from "../../../../../apps/sypi/src/features/ask/setting-change.ts";

const SESSION = "s1";

class FakeControl implements RuntimeControl {
  readonly answers: [string, { selected: readonly string[]; text: string } | null][] = [];
  readonly held: string[] = [];
  holdAsk(askId: string): Promise<ControlResult> {
    this.held.push(askId);
    return Promise.resolve(this.result);
  }
  result: ControlResult = { ok: true };
  send(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  shell(): Promise<ControlResult> {
    return Promise.resolve({ ok: false, reason: "not under test" });
  }
  stop(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  approve(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  answerAsk(
    askId: string,
    answer: { selected: readonly string[]; text: string } | null,
  ): Promise<ControlResult> {
    this.answers.push([askId, answer]);
    return Promise.resolve(this.result);
  }
}

export const PACKAGE_MANAGER = {
  mode: "single",
  question: "Which package manager should I use?",
  options: [
    { label: "pnpm", description: "Fast installs." },
    { label: "npm", description: "Ships with Node." },
    { label: "yarn", description: null },
  ],
  recommended: ["pnpm"],
} as const;

export const CHECKS = {
  mode: "multiple",
  question: "Which checks run before a commit?",
  options: [
    { label: "Lint", description: null },
    { label: "Types", description: null },
    { label: "Tests", description: null },
  ],
  recommended: ["Lint"],
} as const;

export const NAME = {
  mode: "text",
  question: "What is the project called?",
  options: [],
  recommended: [],
} as const;

type Question = Pick<AskEntity, "mode" | "question" | "options" | "recommended"> & {
  readonly origin?: NonNullable<AskEntity["origin"]>;
  readonly callId?: string;
  readonly timeoutAnswersNothing?: true;
  readonly change?: NonNullable<AskEntity["change"]>;
};

export async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  size: { readonly columns: number; readonly rows: number } = { columns: 90, rows: 40 },
  changes?: SettingChanges,
) {
  const control = new FakeControl();
  const m = await mountFeature(askFeature({ control, changes }), ["ask"], {
    // No press guard unless a test sets one.
    settings: { ...settings, ask: { permissionGuardMillis: 0, ...settings["ask"] } },
    ...size,
  });
  let seq = 0;
  m.emit({ type: "session.opened", sessionId: SESSION, seq: ++seq, title: "Work" });
  m.client.switchSession(SESSION);
  const ask = async (askId: string, question: Question, deadline: number | null = null) => {
    m.emit({
      type: "ask.requested",
      sessionId: SESSION,
      seq: ++seq,
      askId,
      callId: `call-${askId}`,
      deadline,
      ...question,
    });
    await m.settle();
  };
  const resolve = async (askId: string) => {
    m.emit({ type: "ask.resolved", sessionId: SESSION, seq: ++seq, askId });
    await m.settle();
  };
  const keys = async (text: string) => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  return { ...m, control, ask, resolve, keys };
}
