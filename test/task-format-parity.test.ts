/**
 * Task-format parity guard (T-267).
 *
 * jardopi-plan and jardopi-tasks both write task files in ordna's frontmatter
 * format, but L1 forbids one extension importing the other, so jardopi-plan
 * carries its own copy of the serializer + body template. They are byte-identical
 * today; this test fails the moment they drift, so a format change in one that
 * isn't mirrored in the other is caught at the gate instead of silently producing
 * files the other half can't parse. (The lighter alternative to lifting the whole
 * task-store write path into core.)
 */
import { describe, expect, it } from "vitest";
import { serializeTask as planSerialize } from "../extensions/jardopi-plan/taskstore.ts";
import { serializeTask as tasksSerialize } from "../extensions/jardopi-tasks/frontmatter.ts";
import { TEMPLATE_BODY } from "../extensions/jardopi-tasks/store.ts";

/** The jardopi-tasks equivalent of a freshly-created task (plan's default meta). */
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

describe("plan <-> tasks task-format parity (T-267)", () => {
  const today = "2026-07-20";
  const cases: Array<{ label: string; id: string; title: string; status: string }> = [
    { label: "plain title", id: "T-001", title: "Add the reconciler", status: "todo" },
    // A title that forces YAML quoting (leading special / colon) — the quoting
    // rules must match between the two serializers.
    { label: "colon title", id: "T-002", title: "fix: the parser bug", status: "doing" },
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
      expect(planSerialize(c.id, c.title, c.status, today)).toBe(
        tasksEquivalent(c.id, c.title, c.status, today),
      );
    });
  }
});
