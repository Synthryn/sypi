import { describe, expect, it } from "vitest";

import { QuestionQueueController } from "@sytui/controllers";
import { QuestionQueue } from "../src/index.ts";
import { childAt, projectUi } from "./helpers.ts";

const request = {
  id: "plan",
  questions: [
    {
      question: "Which plan should we use?",
      header: "Plan",
      options: [
        { label: "fast", description: "finish quickly" },
        { label: "safe", description: "take the cautious path", recommended: true },
      ],
      custom: true,
    },
  ],
} as const;

describe("QuestionQueue", () => {
  it("renders pending prompts with semantic rows and stable keyboard/pointer actions", () => {
    const controller = new QuestionQueueController({
      pending: [request],
      instanceTokenFactory: () => "token-1",
    });
    const view = QuestionQueue({ id: "questions", controller, columns: 40 });
    const serialized = JSON.stringify(view);
    expect(view.props).toMatchObject({
      semantics: { role: "list", name: "questions", value: "1 pending questions" },
    });
    expect(serialized).toContain("question.select");
    expect(serialized).toContain("question.reply");
    expect(serialized).toContain("question.cancel");
    expect(serialized).toContain('"pointerRoutes":[{"gesture":"activate","button":"primary"}]');
    expect(serialized).toContain('"keys":["Escape"]');
    expect(projectUi(view).nodes.some((node) => node.semantics?.role === "textbox")).toBe(true);
  });

  it("renders loading, error, empty, and bounded history states", () => {
    expect(JSON.stringify(QuestionQueue({ loading: true, columns: 20 }))).toContain(
      "loading questions...",
    );
    expect(JSON.stringify(QuestionQueue({ error: "provider unavailable", columns: 20 }))).toContain(
      "provider unavailable",
    );
    expect(JSON.stringify(QuestionQueue({ columns: 20 }))).toContain("no pending questions");
    const controller = new QuestionQueueController({
      pending: [request],
      instanceTokenFactory: () => "token-1",
      maxHistory: 2,
    });
    const token = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.cancel("plan", token)).toMatchObject({ ok: true });
    const history = QuestionQueue({ controller, columns: 20 });
    expect(JSON.stringify(history)).toContain("recent question history");
    expect(JSON.stringify(history)).toContain("cancelled");
  });

  it("keeps request identity in option and lifecycle action IDs", () => {
    const view = QuestionQueue({ id: "queue", pending: [request], columns: 80 });
    const row = childAt(view, 0);
    expect(row.props.id).toBe("queue:question-request:key-plan");
    const option = childAt(childAt(row, 1), 2);
    expect(option.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "question.select",
          actionId: "question:plan:select:question-view-plan:0:1",
        }),
      ]),
    );
  });

  it("uses primary pointer activation for visible cancellation controls", () => {
    const view = QuestionQueue({ id: "queue", pending: [request], columns: 80 });
    const row = childAt(view, 0);
    const cancel = childAt(row, 3);
    const expire = childAt(row, 4);
    expect(cancel.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
    expect(expire.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
  });
});
