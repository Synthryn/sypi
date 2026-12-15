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
