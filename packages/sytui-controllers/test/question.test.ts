import { describe, expect, it } from "vitest";

import {
  MAX_QUESTION_COUNT,
  MAX_QUESTION_OPTIONS,
  QuestionQueueController,
  questionActionForId,
  questionActionId,
  questionOptionActionId,
  type QuestionHistoryEntry,
  type QuestionQueueOptions,
  type QuestionRequest,
} from "../src/index.ts";

const request: QuestionRequest = {
  id: "plan",
  title: "Choose a plan",
  questions: [
    {
      question: "Which plan should we use?",
      header: "Plan",
      options: [
        { label: "fast", description: "finish quickly", recommended: true },
        { label: "safe", description: "take the cautious path" },
      ],
      custom: false,
    },
    {
      question: "Which extras should be enabled?",
      header: "Extras",
      options: [
        { label: "logs", description: "retain logs" },
        { label: "metrics", description: "retain metrics" },
      ],
      multiple: true,
    },
  ],
};

function controllerWithRequest(): QuestionQueueController {
  return new QuestionQueueController({
    pending: [request],
    instanceTokenFactory: (() => {
      let index = 0;
      return () => `token-${String(index++)}`;
    })(),
  });
}

function pendingRequest(controller: QuestionQueueController) {
  const pending = controller.snapshot.pending[0];
  if (pending === undefined) throw new Error("missing pending question");
  return pending;
}

function draftAnswersFor(controller: QuestionQueueController, id: string, token: string) {
  const draft = controller.draftAnswers(id, token);
  if (draft === undefined) throw new Error("missing question draft");
  return draft;
}

function historyEntry(
  overrides: Pick<QuestionHistoryEntry, "instanceToken" | "resolution" | "revision"> &
    Partial<Pick<QuestionHistoryEntry, "id" | "answers">>,
): QuestionHistoryEntry {
  return {
    ...request,
    ...overrides,
    questions: request.questions.map((prompt) => ({
      ...prompt,
      header: prompt.header ?? "",
      multiple: prompt.multiple ?? false,
      custom: prompt.custom ?? true,
    })),
    answers: overrides.answers ?? [[], []],
  };
}

describe("QuestionQueueController", () => {
  it("normalizes bounded prompt defaults and gives every request a token", () => {
    const controller = controllerWithRequest();
    const pending = controller.snapshot.pending[0];
    expect(pending).toMatchObject({
      id: "plan",
      questions: [
        { header: "Plan", multiple: false, custom: false },
        { header: "Extras", multiple: true, custom: true },
      ],
    });
    expect(pending?.instanceToken).toContain("token-0-question-");
    expect(Object.isFrozen(pending)).toBe(true);
    expect(Object.isFrozen(pending?.questions)).toBe(true);
  });

  it("replies with option and free-form answers and records immutable history", () => {
    const controller = controllerWithRequest();
    const token = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.reply("plan", token, [["fast"], ["logs", "custom notes"]])).toMatchObject({
      ok: true,
      value: {
        pending: [],
        history: [
          { id: "plan", resolution: "replied", answers: [["fast"], ["logs", "custom notes"]] },
        ],
      },
    });
    expect(Object.isFrozen(controller.snapshot.history[0]?.answers)).toBe(true);
  });

  it("rejects control characters in custom answers", () => {
    const controller = controllerWithRequest();
    const token = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.reply("plan", token, [["fast"], ["logs", "\u001b[31msecret"]])).toMatchObject(
      {
        ok: false,
        error: { operation: "question.reply", code: "controller-invalid-input" },
      },
    );
    expect(controller.snapshot.pending).toHaveLength(1);
    expect(controller.snapshot.history).toHaveLength(0);
  });

  it("requires the current instance token before resolving a reused request ID", () => {
    const controller = controllerWithRequest();
    const oldToken = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.cancel("plan", oldToken)).toMatchObject({ ok: true });
    expect(controller.enqueue({ ...request, instanceToken: "token-new" })).toMatchObject({
      ok: true,
    });
    const replacementToken = pendingRequest(controller).instanceToken;
    expect(replacementToken).not.toBe("token-new");
    expect(controller.expire("plan", oldToken)).toMatchObject({
      ok: false,
      error: { operation: "question.expire", code: "controller-invalid-input" },
    });
    expect(controller.expire("plan", replacementToken)).toMatchObject({
      ok: true,
      value: { pending: [], history: [{ resolution: "cancelled" }, { resolution: "expired" }] },
    });
  });

  it("keeps generated question tokens unique after history eviction", () => {
    const controller = new QuestionQueueController({
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(controller.enqueue(request)).toMatchObject({ ok: true });
    const firstToken = pendingRequest(controller).instanceToken;
    expect(controller.cancel(request.id, firstToken)).toMatchObject({ ok: true });
    expect(controller.enqueue(request)).toMatchObject({ ok: true });
    const secondToken = pendingRequest(controller).instanceToken;
    expect(secondToken).not.toBe(firstToken);
    expect(controller.expire(request.id, secondToken)).toMatchObject({ ok: true });
    expect(controller.snapshot.history).toHaveLength(1);
    expect(controller.enqueue(request)).toMatchObject({ ok: true });
    const replacementToken = pendingRequest(controller).instanceToken;
    expect(replacementToken).not.toBe(firstToken);
    expect(controller.cancel(request.id, firstToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.cancel(request.id, replacementToken)).toMatchObject({ ok: true });
  });

  it("rejects malformed persisted question tokens", () => {
    const malformed = historyEntry({
      instanceToken: "\u0000replayed",
      resolution: "cancelled",
      revision: 1n,
    });
    expect(() => new QuestionQueueController({ history: [malformed] })).toThrow(/invalid record/);
  });

  it("mints a new token when a stale request is reconstructed after eviction", () => {
    const first = new QuestionQueueController({
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(first.enqueue(request)).toMatchObject({ ok: true });
    const firstToken = pendingRequest(first).instanceToken;
    expect(first.cancel(request.id, firstToken)).toMatchObject({ ok: true });
    expect(first.enqueue(request)).toMatchObject({ ok: true });
    const secondToken = pendingRequest(first).instanceToken;
    expect(first.expire(request.id, secondToken)).toMatchObject({ ok: true });

    const restarted = new QuestionQueueController({
      history: first.snapshot.history,
      pending: [{ ...request, instanceToken: firstToken }],
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    const restoredToken = pendingRequest(restarted).instanceToken;
    expect(restoredToken).not.toBe(firstToken);
    expect(restarted.cancel(request.id, firstToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(restarted.cancel(request.id, restoredToken)).toMatchObject({ ok: true });
  });

  it("does not accept an evicted token as the next request identity", () => {
    const controller = new QuestionQueueController({
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(controller.enqueue(request)).toMatchObject({ ok: true });
    const firstToken = pendingRequest(controller).instanceToken;
    expect(controller.cancel(request.id, firstToken)).toMatchObject({ ok: true });
    expect(controller.enqueue(request)).toMatchObject({ ok: true });
    const secondToken = pendingRequest(controller).instanceToken;
    expect(controller.expire(request.id, secondToken)).toMatchObject({ ok: true });
    expect(controller.enqueue({ ...request, instanceToken: firstToken })).toMatchObject({
      ok: true,
    });
    const replacementToken = pendingRequest(controller).instanceToken;
    expect(replacementToken).not.toBe(firstToken);
    expect(controller.cancel(request.id, firstToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.cancel(request.id, replacementToken)).toMatchObject({ ok: true });
  });

  it("checks duplicate tokens before trimming persisted history", () => {
    const history = [
      historyEntry({
        instanceToken: "duplicate",
        resolution: "cancelled",
        revision: 1n,
      }),
      historyEntry({
        id: "other",
        instanceToken: "duplicate",
        resolution: "expired",
        revision: 2n,
      }),
    ];
    expect(() => new QuestionQueueController({ maxHistory: 1, history })).toThrow(
      /instance tokens must be unique/,
    );
  });

  it("rejects an evicted token when rehydration enqueues it after restart", () => {
    const live = new QuestionQueueController({
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(live.enqueue(request)).toMatchObject({ ok: true });
    const evictedToken = pendingRequest(live).instanceToken;
    expect(live.cancel(request.id, evictedToken)).toMatchObject({ ok: true });
    expect(live.enqueue(request)).toMatchObject({ ok: true });
    const retainedToken = pendingRequest(live).instanceToken;
    expect(live.expire(request.id, retainedToken)).toMatchObject({ ok: true });

    const restarted = new QuestionQueueController({
      history: live.snapshot.history,
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(restarted.enqueue({ ...request, instanceToken: evictedToken })).toMatchObject({
      ok: true,
    });
    const replacementToken = pendingRequest(restarted).instanceToken;
    expect(replacementToken).not.toBe(evictedToken);
    expect(restarted.cancel(request.id, evictedToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(restarted.cancel(request.id, replacementToken)).toMatchObject({ ok: true });
  });

  it("rejects non-array persisted question containers", () => {
    const options: QuestionQueueOptions = {};
    Reflect.set(options, "history", { malformed: true });
    expect(() => new QuestionQueueController(options)).toThrow("question history must be an array");
  });

  it("supports command dispatch with answer payloads and rejects stale commands", () => {
    const controller = controllerWithRequest();
    const token = controller.snapshot.pending[0]?.instanceToken;
    expect(
      controller.dispatch({
        kind: "command",
        commandId: "question.reply",
        text: "plan",
        instanceToken: token,
        answers: [["safe"], []],
      }),
    ).toMatchObject({ ok: true, value: { commandId: "question.reply", activated: true } });
    expect(
      controller.dispatch({
        kind: "command",
        commandId: "question.cancel",
        text: "plan",
        instanceToken: token,
      }),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
  });

  it("composes bounded drafts before replying", () => {
    const controller = controllerWithRequest();
    const token = pendingRequest(controller).instanceToken;
    expect(
      controller.dispatch({
        kind: "command",
        commandId: "question.select",
        text: "plan",
        instanceToken: token,
        questionIndex: 1,
        optionIndex: 0,
      }),
    ).toMatchObject({ ok: true, value: { commandId: "question.select", changed: true } });
    expect(controller.snapshot.pending).toHaveLength(1);
    expect(controller.snapshot.drafts).toEqual([
      { id: "plan", instanceToken: token, answers: [[], ["logs"]] },
    ]);
    expect(
      controller.reply("plan", token, draftAnswersFor(controller, "plan", token)),
    ).toMatchObject({
      ok: true,
      value: { pending: [], history: [{ answers: [[], ["logs"]] }] },
    });
  });

  it("creates and resolves stable action identities", () => {
    const controller = controllerWithRequest();
    const pending = pendingRequest(controller);
    const optionId = questionOptionActionId(pending, 0, 1);
    expect(questionActionForId(controller.snapshot, optionId)).toMatchObject({
      id: "plan",
      instanceToken: pending.instanceToken,
      kind: "select",
      questionIndex: 0,
      optionIndex: 1,
    });
    const replyId = questionActionId(pending, "reply");
    expect(questionActionForId(controller.snapshot, replyId)).toMatchObject({
      id: "plan",
      instanceToken: pending.instanceToken,
      kind: "reply",
    });
    expect(questionActionForId(controller.snapshot, "question:missing")).toBeUndefined();
  });

  it("rejects malformed bounds and invalid answers transactionally", () => {
    expect(
      () =>
        new QuestionQueueController({
          pending: [
            {
              id: "bad",
              questions: Array.from({ length: MAX_QUESTION_COUNT + 1 }, () => ({
                question: "too many",
                options: [{ label: "one" }, { label: "two" }],
              })),
            },
          ],
        }),
    ).toThrow("unbounded or malformed request");
    expect(
      () =>
        new QuestionQueueController({
          pending: [
            {
              id: "bad-options",
              questions: [
                {
                  question: "too many options",
                  options: Array.from({ length: MAX_QUESTION_OPTIONS + 1 }, (_, index) => ({
                    label: String(index),
                  })),
                },
              ],
            },
          ],
        }),
    ).toThrow("unbounded or malformed request");

    const controller = controllerWithRequest();
    const token = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.reply("plan", token, [["not-an-option"], []])).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.snapshot.pending).toHaveLength(1);
    expect(controller.snapshot.history).toHaveLength(0);
  });
});
