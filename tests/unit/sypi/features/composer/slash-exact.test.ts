import { expect, it } from "vitest";
import { completions } from "../../../../../apps/sypi/src/features/composer/model.ts";

const action = (id: string, ...slash: string[]) => ({ id, title: id, slash });

it("an exact slash name outranks earlier-registered commands that merely start with it", () => {
  const actions = [
    action("profile.open", "profile", "profiles"),
    action("docs.gen", "docs-gen"),
    action("github.pr", "pr"),
    action("docs.lookup", "docs"),
  ];
  expect(completions(actions, "pr", "fuzzy")[0]?.actionId).toBe("github.pr");
  expect(completions(actions, "docs", "prefix")[0]?.actionId).toBe("docs.lookup");
});

it("the menu line follows the action id, and a user-set title replaces it", () => {
  const shipped = { id: "session.new", title: "New chat", slash: ["fresh"] };
  expect(completions([shipped], "fresh", "prefix")[0]?.title).toBe("New session");
  expect(completions([{ ...shipped, retitled: true }], "fresh", "prefix")[0]?.title).toBe(
    "New chat",
  );
});
