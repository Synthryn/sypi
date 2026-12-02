import { expect, it } from "vitest";
import type { StoredHistory } from "../../../../../packages/runtime/src/migration/history/store.ts";
import { importedTurns } from "../../../../../packages/runtime/src/migration/history/turns.ts";

const node = (
  id: string,
  parentId: string | null,
  role: "user" | "assistant" | "tool-result",
  text: string,
) => ({
  id,
  parentId,
  role,
  timestamp: null,
  parts: [{ kind: "text" as const, text }],
});

it("follows the last branch and keeps only user and assistant text", () => {
  const history: StoredHistory = {
    schemaVersion: 1,
    attachments: [],
    nodes: [
      node("1", null, "user", "first"),
      node("2", "1", "assistant", "abandoned branch"),
      node("3", "1", "assistant", "kept answer"),
      node("4", "3", "tool-result", "tool output"),
      node("5", "4", "user", "follow-up"),
    ],
  };
  expect(importedTurns(history)).toEqual([
    { role: "user", text: "first" },
    { role: "assistant", text: "kept answer" },
    { role: "user", text: "follow-up" },
  ]);
});
