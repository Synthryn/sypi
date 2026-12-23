import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  research,
  type Children,
  type ChildResult,
  type Options,
  type Role,
} from "../src/engine.ts";
import { FOLLOW_UP, PLAN, RESEARCH, SUMMARY } from "../src/prompts.ts";

type Answer = ChildResult | string;
interface Seen {
  role: Role;
  task: string;
}
/** Fake children: `reply` answers each task; one that waits honours the signal like a real child. */
function fake(
  reply: (role: Role, task: string, seen: Seen[]) => Answer | Promise<Answer>,
  limits: { active?: number; total?: number } = {},
) {
  const seen: Seen[] = [];
  let running = 0;
  let peak = 0;
  const children: Children = {
    active: limits.active ?? 2,
    total: limits.total ?? 16,
    async run(role, task, signal) {
      seen.push({ role, task });
      running++;
      peak = Math.max(peak, running);
      try {
        const stopped = new Promise<never>((_, reject) => {
          if (signal.aborted) reject(new Error("stopped"));
          signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
        });
        const answer = await Promise.race([reply(role, task, seen), stopped]);
        return typeof answer === "string" ? { ok: true, text: answer } : answer;
      } finally {
        running--;
      }
    },
  };
  return { children, seen, peak: () => peak };
}

const finding = (answer: string, ...urls: string[]) =>
  JSON.stringify({
    answer,
    sources: urls.map((url) => ({ url, title: url.replace(/^https?:\/\//u, ""), quote: "" })),
  });
const plan = (...questions: string[]) => JSON.stringify({ questions });
const options = (children: Children, extra: Partial<Options> = {}): Options => ({
  question: "Why is the sky blue?",
  depth: 1,
  breadth: 3,
  maxSources: 20,
  budgetMs: 5000,
  writeSummary: true,
  children,
  ...extra,
});
const never = () => new Promise<never>(() => {});
// The budget timer runs on a fake clock, so only a test that advances it can spend the budget.
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

describe("research", () => {
  it("plans, researches in parallel up to the active limit, merges sources and cites the summary", async () => {
    const gate = Promise.withResolvers<void>();
    const { children, seen, peak } = fake(async (_role, task) => {
      if (task.startsWith(PLAN)) return plan("Scattering?", "Eyes?", "Sunsets?");
      if (task.startsWith(SUMMARY)) return "Short answer [1][2]; unsure [9].";
      // The first sub-question is the slowest: numbering must still follow sub-question order.
      if (task.includes("Scattering?")) {
        await gate.promise;
        return finding("Rayleigh [1].", "https://a.test/rayleigh");
      }
      if (task.includes("Eyes?"))
        return finding(
          "Cones [1], rods [2].",
          "https://www.b.test/eyes/",
          "https://a.test/rayleigh/",
        );
      gate.resolve();
      return finding("Low sun [1].", "https://b.test/eyes#x");
    });
    const result = await research(options(children));
    expect(peak()).toBe(2);
    expect(seen.map((entry) => entry.role)).toEqual([
      "planner",
      "researcher",
      "researcher",
      "researcher",
      "planner",
    ]);
    expect(result.sources.map((source) => source.url)).toEqual([
      "https://a.test/rayleigh",
      "https://www.b.test/eyes/",
    ]);
    expect(result.markdown).toContain("### 1. Scattering?\n\nRayleigh [1].");
    expect(result.markdown).toContain("### 2. Eyes?\n\nCones [2], rods [1].");
    expect(result.markdown).toContain("### 3. Sunsets?\n\nLow sun [2].");
    expect(result.markdown).toContain("## Summary\n\nShort answer [1][2]; unsure.");
    expect(result.markdown.match(/^\d+\. \[/gmu)).toHaveLength(2);
    expect(result.complete).toBe(true);
  });

  it("runs follow-up rounds up to depth with only new questions, and stops when none are asked", async () => {
    let follow = 0;
    const { children, seen } = fake((_role, task) => {
      if (task.startsWith(PLAN)) return plan("A?", "B?");
      if (task.startsWith(FOLLOW_UP)) {
        follow++;
        return follow === 1 ? plan("a?", "C?") : plan();
      }
      if (task.startsWith(SUMMARY)) return "Done.";
      return finding("Found.", `https://x.test/${seen.length}`);
    });
    const result = await research(options(children, { depth: 3 }));
    const asked = seen.filter((entry) => entry.task.startsWith(RESEARCH));
    expect(asked.map((entry) => entry.task.split("\n")[0])).toEqual([
      `${RESEARCH} A?`,
      `${RESEARCH} B?`,
      `${RESEARCH} C?`,
    ]);
    expect(follow).toBe(2);
    expect(result.progress.subs.map((sub) => sub.round)).toEqual([1, 1, 2]);
  });

  it("does not summarise when the setting is off, and asks nothing of the planner after planning", async () => {
    const { children, seen } = fake((_role, task) =>
      task.startsWith(PLAN) ? plan("A?") : finding("Found [1].", "https://x.test/a"),
    );
    const result = await research(options(children, { writeSummary: false }));
    expect(seen.some((entry) => entry.task.startsWith(SUMMARY))).toBe(false);
    expect(result.markdown).not.toContain("## Summary");
  });

  it("falls back to the question itself when the plan cannot be read", async () => {
    const { children, seen } = fake((_role, task) =>
      task.startsWith(PLAN) ? "I would rather not." : finding("Found [1].", "https://x.test/a"),
    );
    const result = await research(options(children, { writeSummary: false }));
    expect(seen[1]?.task.split("\n")[0]).toBe(`${RESEARCH} Why is the sky blue?`);
    expect(result.complete).toBe(true);
  });

  it("caps sources and drops the citations that pointed past the cap", async () => {
    const { children } = fake((_role, task) =>
      task.startsWith(PLAN)
        ? plan("A?")
        : finding(
            "One [1], two [2], three [3].",
            "https://x.test/1",
            "https://x.test/2",
            "https://x.test/3",
          ),
    );
    const result = await research(options(children, { maxSources: 2, writeSummary: false }));
    expect(result.sources).toHaveLength(2);
    expect(result.markdown).toContain("One [1], two [2], three.");
  });

  it("reports what failed and still delivers what finished", async () => {
    const { children } = fake((_role, task) => {
      if (task.startsWith(PLAN)) return plan("Good?", "Bad?");
      if (task.includes("Bad?")) return { ok: false, text: "the child failed" };
      if (task.startsWith(SUMMARY)) return "Partly [1].";
      return finding("Good [1].", "https://x.test/good");
    });
    const result = await research(options(children));
    expect(result.complete).toBe(false);
    expect(result.markdown).toContain("> Partial: 1 of 2 sub-questions answered.");
    expect(result.markdown).toContain("- Bad? (the child failed)");
    expect(result.markdown).toContain("Good [1].");
  });
});

describe("time budget and stopping", () => {
  it("ends at the budget: running children are stopped, queued ones skipped, finished work reported", async () => {
    const { children, seen } = fake(async (_role, task) => {
      if (task.startsWith(PLAN)) return plan("Fast?", "Slow one?", "Slow two?", "Never?");
      if (task.includes("Fast?")) return finding("Quick [1].", "https://x.test/fast");
      return never();
    });
    const running = research(options(children, { budgetMs: 150, breadth: 4 }));
    await vi.advanceTimersByTimeAsync(200);
    const result = await running;
    expect(result.progress.stop).toBe("budget");
    expect(result.progress.subs.map((sub) => sub.state)).toEqual([
      "done",
      "skipped",
      "skipped",
      "skipped",
    ]);
    expect(seen.some((entry) => entry.task.includes("Never?"))).toBe(false);
    expect(result.markdown).toContain("(the time budget ran out)");
    expect(result.markdown).toContain("Quick [1].");
    expect(result.complete).toBe(false);
  });

  it("stops when the caller's signal aborts", async () => {
    const controller = new AbortController();
    const { children } = fake(async (_role, task) => {
      if (task.startsWith(PLAN)) return plan("A?");
      controller.abort();
      return never();
    });
    const result = await research(options(children, { signal: controller.signal }));
    expect(result.progress.stop).toBe("cancelled");
    expect(result.markdown).toContain("(the research was stopped)");
  });

  it("does not start anything when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { children, seen } = fake(() => plan("A?"));
    const result = await research(options(children, { signal: controller.signal }));
    expect(seen).toEqual([]);
    expect(result.progress.stop).toBe("cancelled");
  });

  it("starts no more children than the host allows, keeping room for the plan and the summary", async () => {
    const { children, seen } = fake(
      (_role, task) =>
        task.startsWith(PLAN)
          ? plan("A?", "B?", "C?", "D?", "E?")
          : task.startsWith(SUMMARY)
            ? "Sum [1]."
            : finding("Ok [1].", `https://x.test/${seen.length}`),
      { total: 4 },
    );
    const result = await research(options(children, { breadth: 5 }));
    expect(seen).toHaveLength(4);
    expect(result.progress.subs).toHaveLength(2);
    expect(seen.at(-1)?.task.startsWith(SUMMARY)).toBe(true);
  });

  it("stops everything and says why when the researcher has no web tools", async () => {
    const { children, seen } = fake((_role, task) =>
      task.startsWith(PLAN) ? plan("A?", "B?", "C?") : "NO_WEB_TOOLS",
    );
    const result = await research(options(children, { breadth: 3 }));
    expect(result.progress.stop).toBe("no-web");
    expect(result.complete).toBe(false);
    expect(result.markdown).toContain("no web search or fetch tool");
    expect(seen.filter((entry) => entry.task.startsWith(RESEARCH)).length).toBeLessThanOrEqual(2);
  });
});
