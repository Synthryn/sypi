/**
 * Task-format parity guard: core's task store and sypi-tasks each write task
 * files in ordna's frontmatter format but carry independent serializer and
 * body-template copies. This test fails the moment they drift, catching a
 * format change in one that isn't mirrored in the other at the gate instead
 * of silently producing files the other half can't parse.
 */
import { describe, expect, it } from "vitest";
import { serializeTask as coreSerialize } from "../core/taskstore.ts";
import { serializeTask as tasksSerialize } from "../extensions/sypi-tasks/frontmatter.ts";
import { TEMPLATE_BODY } from "../extensions/sypi-tasks/store.ts";

/** The sypi-tasks equivalent of a freshly-created task (core's default meta). */
function tasksEquivalent(id: string, title: string, status: string, today: string): string {
  return tasksSerialize({
    meta: {
      id,
      title,
      status,
      assignee: null,
      priority: null,
      tags: [],
      depends_on: [],
      created_at: today,
      updated_at: today,
    },
    body: TEMPLATE_BODY,
  });
}

describe("core taskstore <-> sypi-tasks format parity", () => {
  const today = "2026-07-20";
  const cases: Array<{ label: string; id: string; title: string; status: string }> = [
    { label: "plain title", id: "OPS-1", title: "Add the reconciler", status: "todo" },
    // A title that forces YAML quoting (leading special / colon) — the quoting
    // rules must match between the two serializers.
    { label: "colon title", id: "OPS-2", title: "fix: the parser bug", status: "doing" },
    { label: "hash title", id: "MEM-3", title: "#tag lookup path", status: "todo" },
    // Long title that trips the 80-column fold, if either serializer folds.
    {
      label: "long title",
      id: "J-42",
      title:
        "A deliberately very long task title that runs well past eighty columns to exercise any line folding in the serializer",
      status: "done",
    },
  ];

  for (const c of cases) {
    it(`byte-identical for ${c.label}`, () => {
      expect(coreSerialize(c.id, c.title, c.status, today)).toBe(
        tasksEquivalent(c.id, c.title, c.status, today),
      );
    });
  }
});
