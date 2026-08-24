import { describe, expect, it } from "vitest";

import { PromptCompletion, PromptHistory, PromptTools, Text } from "../src/index.ts";
import { childAt, projectUi } from "./helpers.ts";

describe("prompt tool surfaces", () => {
  it("renders completion candidates with semantic selection and pointer parity", () => {
    const completion = PromptCompletion({
      id: "completion",
      open: true,
      items: [
        { id: "one", label: "one", detail: "first" },
        { id: "two", label: "two", disabled: true },
      ],
    });

    expect(completion.props).toMatchObject({
      semantics: { role: "listbox", name: "prompt completions" },
    });
    expect(completion.children).toHaveLength(2);
    expect(childAt(completion, 0).props).toMatchObject({
      semantics: { role: "option", name: "one", state: { selected: true } },
    });
    expect(childAt(completion, 0).props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "prompt.completion.select",
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
        expect.objectContaining({ commandId: "prompt.completion.accept" }),
      ]),
    );
    expect(projectUi(completion).nodes.some((node) => node.semantics?.role === "option")).toBe(
      true,
    );
  });

  it("keeps history and combined prompt tools usable at narrow widths", () => {
    const history = PromptHistory({
      id: "history",
      open: true,
      columns: 20,
      entries: [
        { id: "one", value: "a very long prompt value that must be bounded" },
        { id: "two", value: "second" },
      ],
    });
    const tools = PromptTools({
      completion: { open: true, items: [{ id: "build", label: "build" }] },
      history: { open: true, entries: [{ id: "one", value: "one" }] },
      children: Text({ text: "extra" }),
    });

    expect(history.props).toMatchObject({ semantics: { role: "list", name: "prompt history" } });
    expect(childAt(history, 0).props).toMatchObject({
      semantics: { role: "listitem", state: { selected: true } },
    });
    expect(tools.children).toHaveLength(3);
    expect(projectUi(tools).nodes.some((node) => node.semantics?.name === "prompt history")).toBe(
      true,
    );
  });

  it("renders an actionable empty and closed state instead of dangling focus", () => {
    const empty = PromptCompletion({ open: true, emptyLabel: "nothing found" });
    const closed = PromptHistory({ open: false, entries: [{ id: "one", value: "one" }] });
    expect(childAt(empty, 0).props.text).toBe("nothing found");
    expect(closed.children).toHaveLength(0);
    expect(closed.props).toMatchObject({ style: { interaction: { focusable: false } } });
  });
});
