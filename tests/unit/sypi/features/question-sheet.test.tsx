import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import {
  QuestionSheet,
  type Question,
} from "../../../../apps/sypi/src/features/question-sheet.tsx";
import { GUARDED, pause, SMALL, unseenWhenGranted, words } from "../ui/reading.ts";
import { mountKit } from "../ui/testing.tsx";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

const all = words(260);

async function ask(body: string, grants: boolean, columns: number, rows: number) {
  const accept = vi.fn<() => void>();
  const alternative = vi.fn<() => void>();
  const question = createStore<Question | undefined>({
    title: "Switch the account?",
    body,
    ...(grants ? { grants: body } : {}),
    yes: "Switch",
    no: "Stay",
    alternative: { label: "Once", accept: alternative },
    accept,
    session: undefined,
  });
  const t = await mountKit(<QuestionSheet question={question} />, GUARDED, { columns, rows });
  return { ...t, accept, alternative, question };
}

describe("a question whose Yes grants something", () => {
  it.each(SMALL)("is answered only once all of it was shown, at %i x %i", async (columns, rows) => {
    const t = await ask(all.join(" "), true, columns, rows);
    try {
      await pause();
      await t.view.user.press(t.view.getByRole("button", { name: /Once/u }));
      expect(t.alternative).not.toHaveBeenCalled();
      const unseen = await unseenWhenGranted(t, all, () => t.accept.mock.calls.length > 0);
      expect(unseen).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it("is answered No unread", async () => {
    const t = await ask(all.join(" "), true, 40, 12);
    try {
      await t.view.user.press(t.view.getByRole("button", { name: /Stay/u }));
      expect(t.question.get()).toBeUndefined();
      expect(t.accept).not.toHaveBeenCalled();
    } finally {
      await t.view.unmount();
    }
  });

  it("takes one press where all of it fits", async () => {
    const t = await ask("another account", true, 100, 30);
    try {
      await pause();
      await t.view.user.keyboard("{Enter}");
      expect(t.accept).toHaveBeenCalledTimes(1);
    } finally {
      await t.view.unmount();
    }
  });
});

it("takes one press for a plain question, however long it is", async () => {
  const t = await ask(all.join(" "), false, 40, 12);
  try {
    await pause();
    await t.view.user.keyboard("{Enter}");
    expect(t.accept).toHaveBeenCalledTimes(1);
  } finally {
    await t.view.unmount();
  }
});
