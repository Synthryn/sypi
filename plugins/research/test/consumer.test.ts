import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FOLLOW_UP, PLAN, RESEARCH, SUMMARY } from "../src/prompts.ts";
import { app, cleanup, until, WEB, type App, type Child } from "./helpers.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const finding = (answer: string, ...urls: string[]) =>
  JSON.stringify({
    answer,
    sources: urls.map((url) => ({ url, title: `Title ${url}`, quote: "" })),
  });
const plan = (...questions: string[]) => JSON.stringify({ questions });

/** A small fake model: plans two sub-questions, answers each with sources, writes a summary. */
const reply = ({ task }: Child): string => {
  if (task.startsWith(PLAN)) return plan("What is it?", "Who uses it?");
  if (task.startsWith(FOLLOW_UP)) return plan("What about cost?");
  if (task.startsWith(SUMMARY)) return "It is useful [1][2].";
  if (task.includes("Who uses it?"))
    return finding("Teams [1].", "https://b.test/users", "https://a.test/what");
  return finding("A tool [1].", "https://a.test/what");
};
const researchers = (run: App) =>
  run.children.filter((child) => child.task.startsWith(RESEARCH)).length;
const prose = (run: App) =>
  run
    .texts()
    .filter((text) => text.startsWith("Long paragraph"))
    .join("").length;
const handoffs = (run: App) => run.effects.filter((effect) => effect.kind === "child.delegate");
const never = () => new Promise<string>(() => {});

describe("research.report", () => {
  it("returns the cited report, saves it, and shows progress then the report in the panel", async () => {
    const run = app(reply);
    const result = await run.call({ question: "What is it good for?" });
    expect(result.complete).toBe(true);
    expect(result.sources).toBe(2);
    expect(result.text).toContain("## Summary\n\nIt is useful [1][2].");
    expect(result.text).toContain("### 2. Who uses it?\n\nTeams [2].");
    expect(result.text).toContain("1. [Title https://a.test/what](https://a.test/what)");
    expect(result.text).toContain(`(Full report saved at ${result.saved})`);
    expect(readFileSync(result.saved, "utf8")).toContain("# Research: What is it good for?");
    expect(result.saved.startsWith(run.data)).toBe(true);
    // Progress was drawn while it ran, one bar per sub-question, then the report and its sources.
    const progress = run.panels.flatMap((panel) =>
      panel.children.flatMap((node) => (node.kind === "group" ? node.children : [])),
    );
    expect(progress.filter((node) => node.kind === "progress").length).toBeGreaterThanOrEqual(2);
    expect(run.kinds()).toEqual(expect.arrayContaining(["badges", "table", "progress"]));
    expect(run.texts().join("\n")).toContain("Question: What is it good for?");
    expect(run.buttons()).toContain(`client:copy:${result.saved}`);
    expect(run.buttons()).not.toContain("stop");
  });

  it("lists the research in the host's Jobs tray with its progress, and reports how it ended", async () => {
    const run = app(reply);
    await run.call({ question: "Q?" });
    expect(run.effects.find((effect) => effect.kind === "job.register")).toMatchObject({
      jobId: "research-1",
      title: "Research: Q?",
      stoppable: true,
    });
    expect(run.jobs.some((job) => job.append?.includes("researching"))).toBe(true);
    expect(run.jobs.at(-1)).toEqual({ jobId: "research-1", status: "exited", exitCode: 0 });
  });

  it("the tray's stop and the panel's Stop both end it, and the finished part is still reported", async () => {
    const stopped = async (stop: (run: App) => Promise<unknown> | void) => {
      const run = app(({ task }) =>
        task.startsWith(PLAN)
          ? plan("Fast?", "Slow?")
          : task.includes("Fast?")
            ? finding("Quick [1].", "https://x.test/f")
            : never(),
      );
      const call = run.call({ question: "Q?" });
      await until(() => run.children.length >= 3 && run.buttons().includes("stop"));
      await stop(run);
      return { run, result: await call };
    };
    const tray = await stopped((run) => run.consumer.stopFromHost("research-1"));
    expect(tray.result.text).toContain("(the research was stopped)");
    expect(tray.run.jobs.at(-1)).toMatchObject({ status: "cancelled" });
    const panel = await stopped((run) => run.press("stop"));
    expect(panel.result.text).toContain("Partial");
    expect(panel.run.jobs.at(-1)).toMatchObject({ status: "cancelled" });
  });

  it("refuses a second research in the same session while one runs", async () => {
    const run = app(({ task }) => (task.startsWith(PLAN) ? never() : reply({ role: "", task })));
    const first = run.call({ question: "One?" });
    await until(() => run.children.length >= 1);
    const second = await run.call({ question: "Two?" }, 60000, undefined, "run-2");
    expect(second.text).toContain("already running");
    run.consumer.stopFromHost("research-1");
    await first;
  });

  it("tool arguments may lower depth, breadth and sources but never raise them", async () => {
    const run = app(reply, { config: { depth: 2, breadth: 2 } });
    await run.call({ question: "Q?", depth: 1 });
    expect(researchers(run)).toBe(2);
    const other = app(reply, { config: { depth: 1, breadth: 1 } });
    await other.call({ question: "Q?", depth: 3, breadth: 8 });
    expect(researchers(other)).toBe(1);
  });
});

describe("settings", () => {
  const settle = async (config: unknown, input: Record<string, unknown> = {}) => {
    const run = app(reply, { config });
    const result = await run.call({ question: "Q?", ...input });
    return { run, result };
  };

  it("depth: one more round asks the planner for follow-ups and researches them", async () => {
    expect(researchers((await settle({ depth: 1 })).run)).toBe(2);
    const deeper = (await settle({ depth: 2 })).run;
    expect(researchers(deeper)).toBe(3);
    expect(deeper.children.some((child) => child.task.includes("What about cost?"))).toBe(true);
  });
  it("breadth: caps the sub-questions of a round", async () => {
    expect(researchers((await settle({ depth: 1, breadth: 1 })).run)).toBe(1);
    expect(researchers((await settle({ depth: 1, breadth: 8 })).run)).toBe(2);
  });
  it("maxSources: keeps fewer sources and drops the citations to the rest", async () => {
    const wide = (await settle({ maxSources: 3 })).result;
    expect(wide.sources).toBe(2);
    const narrow = (await settle({ maxSources: 3 }, { maxSources: 3 })).result;
    expect(narrow.sources).toBe(2);
    const run = app(({ task }) =>
      task.startsWith(PLAN)
        ? plan("A?")
        : finding(
            "One [1] two [2] three [3] four [4].",
            "https://x.test/1",
            "https://x.test/2",
            "https://x.test/3",
            "https://x.test/4",
          ),
    );
    const capped = await run.call({ question: "Q?", maxSources: 3 });
    expect(capped.sources).toBe(3);
    expect(capped.text).toContain("three [3] four.");
  });
  it("writeSummary: false leaves out the summary child", async () => {
    const off = (await settle({ writeSummary: false })).run;
    expect(off.children.some((child) => child.task.startsWith(SUMMARY))).toBe(false);
    expect((await settle({ writeSummary: false })).result.text).not.toContain("## Summary");
    expect((await settle({})).run.children.some((child) => child.task.startsWith(SUMMARY))).toBe(
      true,
    );
  });
  it("researcherRole and plannerRole: choose the roles; a missing planner falls back to the researcher", async () => {
    const roles = { scout: WEB, boss: WEB };
    const named = app(reply, { config: { researcherRole: "scout", plannerRole: "boss" }, roles });
    await named.call({ question: "Q?" });
    expect(new Set(named.children.map((child) => child.role))).toEqual(new Set(["scout", "boss"]));
    const alone = app(reply, {
      config: { researcherRole: "scout", plannerRole: "nobody" },
      roles: { scout: WEB },
    });
    await alone.call({ question: "Q?" });
    expect(new Set(alone.children.map((child) => child.role))).toEqual(new Set(["scout"]));
    const missing = await app(reply, { config: { researcherRole: "ghost" } }).call({
      question: "Q?",
    });
    expect(missing.text).toContain('The researcher role "ghost" is not offered');
    expect(missing.text).toContain("researcher, planner");
  });
  it("requireWebTools: says what to install when the web tools are missing, and what to bind when they are not on the role", async () => {
    const core = { researcher: [{ kind: "core" }], planner: [{ kind: "core" }] };
    const absent = app(reply, { roles: core, installed: ["other.tool"] });
    const missing = await absent.call({ question: "Q?" });
    expect(missing.complete).toBe(false);
    expect(missing.text).toContain("web.search and web.fetch are not installed");
    expect(missing.text).toContain("search-fetch");
    expect(absent.children).toEqual([]);
    expect(absent.texts().join("\n")).toContain("not installed");
    const half = app(reply, { roles: core, installed: ["web.search"] });
    expect((await half.call({ question: "Q?" })).text).toContain("web.fetch is not installed");
    const unbound = app(reply, { roles: core });
    const bind = await unbound.call({ question: "Q?" });
    expect(bind.text).toContain("are installed, but the researcher role");
    expect(bind.text).toContain("0 extension tools bound");
    expect(unbound.children).toEqual([]);
    const some = { researcher: [{ kind: "extension" }], planner: [{ kind: "core" }] };
    expect((await app(reply, { roles: some }).call({ question: "Q?" })).text).toContain(
      "1 extension tool bound",
    );
  });
  it("requireWebTools: an MCP tool on the role stands in, and false skips the check", async () => {
    const mcp = { researcher: [{ kind: "mcp" }], planner: [{ kind: "core" }] };
    expect(
      (await app(reply, { roles: mcp, installed: [] }).call({ question: "Q?" })).complete,
    ).toBe(true);
    const core = { researcher: [{ kind: "core" }], planner: [{ kind: "core" }] };
    const off = app(reply, { roles: core, installed: [], config: { requireWebTools: false } });
    expect((await off.call({ question: "Q?" })).complete).toBe(true);
  });
  it("searchTool and fetchTool: name the installed tools to look for", async () => {
    const roles = { researcher: WEB, planner: WEB };
    const config = { searchTool: "mcp.find", fetchTool: "mcp.open" };
    const absent = await app(reply, { roles, config }).call({ question: "Q?" });
    expect(absent.text).toContain("mcp.find and mcp.open are not installed");
    const present = app(reply, { roles, config, installed: ["mcp.find", "mcp.open"] });
    expect((await present.call({ question: "Q?" })).complete).toBe(true);
  });
  it("explains the setup when no role is offered at all", async () => {
    const none = await app(reply, { roles: {} }).call({ question: "Q?" });
    expect(none.text).toContain("Enable the research package");
  });
  it("a researcher that says it has no web tools stops the run with the reason", async () => {
    const run = app(({ task }) => (task.startsWith(PLAN) ? plan("A?", "B?") : "NO_WEB_TOOLS"));
    const result = await run.call({ question: "Q?" });
    expect(result.complete).toBe(false);
    expect(result.text).toContain("no web search or fetch tool");
  });
  it("saveReports: false writes no file", async () => {
    const off = await settle({ saveReports: false });
    expect(off.result.saved).toBe("");
    expect(off.result.text).not.toContain("saved at");
    expect(off.run.buttons().some((id) => id.startsWith("client:copy:"))).toBe(false);
    const on = await settle({});
    expect(existsSync(on.result.saved)).toBe(true);
  });
  it("hostJobs: false keeps it out of the Jobs tray", async () => {
    const off = await settle({ hostJobs: false });
    expect(off.run.effects.some((effect) => effect.kind === "job.register")).toBe(false);
    expect(off.run.jobs).toEqual([]);
    const refused = app(reply, { refuseJobs: true });
    expect((await refused.call({ question: "Q?" })).complete).toBe(true);
    expect(refused.jobs).toEqual([]);
  });
  it("resultChars and panelChars: cut what the model and the panel get, never the saved file or the sources", async () => {
    const long = (task: string) =>
      task.startsWith(PLAN)
        ? plan("A?")
        : finding(`${"Long paragraph. ".repeat(300)}[1]`, "https://x.test/1");
    const small = app(({ task }) => long(task), {
      config: { writeSummary: false, resultChars: 1000, panelChars: 500 },
    });
    const cut = await small.call({ question: "Q?" });
    expect(cut.text.length).toBeLessThan(1300);
    expect(cut.text).toContain("1. [Title https://x.test/1]");
    expect(readFileSync(cut.saved, "utf8").length).toBeGreaterThan(4000);
    expect(prose(small)).toBeLessThanOrEqual(500);
    const big = app(({ task }) => long(task), {
      config: { writeSummary: false, panelChars: 8000 },
    });
    await big.call({ question: "Q?" });
    expect(prose(big)).toBeGreaterThan(4000);
  });
  it("sourcesShown and reportsShown: size the panel's table and its saved list", async () => {
    const urls = Array.from({ length: 6 }, (_, at) => `https://x.test/${at}`);
    const many = ({ task }: Child) =>
      task.startsWith(PLAN) ? plan("A?") : finding("Text [1].", ...urls);
    const run = app(many, { config: { writeSummary: false, sourcesShown: 2, reportsShown: 1 } });
    await run.call({ question: "First?" });
    const table = run.all().find((node) => node.kind === "table");
    expect(table?.kind === "table" && table.rows).toHaveLength(2);
    await run.call({ question: "Second?" }, 60000, undefined, "run-2");
    await run.call({ question: "Third?" }, 60000, undefined, "run-3");
    await run.command();
    const listed = () => run.texts().filter((text) => text.endsWith(".md")).length;
    expect(listed()).toBe(1);
    run.nextConfig({ writeSummary: false, sourcesShown: 2, reportsShown: 5 });
    await run.command();
    expect(listed()).toBe(2);
    run.nextConfig({ writeSummary: false, reportsShown: 0 });
    await run.command();
    expect(listed()).toBe(0);
  });
  it("budgetSeconds: stops the run at the budget and says so", async () => {
    vi.useFakeTimers();
    const run = app(({ task }) => (task.startsWith(PLAN) ? plan("A?") : never()), {
      config: { budgetSeconds: 30 },
    });
    const call = run.call({ question: "Q?" });
    await vi.advanceTimersByTimeAsync(31_000);
    const result = await call;
    expect(result.text).toContain("(the time budget ran out)");
    expect(run.jobs.at(-1)).toMatchObject({ status: "timed_out" });
  });
  it("enabled: false turns the tool and the command off", async () => {
    const run = app(reply, { config: { enabled: false } });
    expect((await run.call({ question: "Q?" })).text).toContain("turned off");
    expect(await run.command("Why?")).toEqual({ status: "shown" });
    expect(run.effects.some((effect) => effect.kind === "child.delegate")).toBe(false);
    expect(run.texts().join("\n")).toContain("turned off");
  });
});

describe("/research", () => {
  it("hands the question to research.report as a run of its own, with no hook and no armed state", async () => {
    const run = app(reply);
    expect(await run.command("Why is the sky blue?")).toEqual({ status: "started" });
    expect(handoffs(run)).toEqual([
      {
        kind: "child.delegate",
        parentRunId: "panel-run",
        tool: "research.report",
        input: { question: "Why is the sky blue?" },
      },
    ]);
    expect(run.texts().join("\n")).toContain("Research started");
    expect(run.buttons()).not.toContain("disarm");
  });
  it("does not start a second research while one runs, and cancel stops the running one", async () => {
    const run = app(({ task }) => (task.startsWith(PLAN) ? never() : reply({ role: "", task })));
    const first = run.call({ question: "One?" });
    await until(() => run.children.length >= 1);
    expect(await run.command("Two?")).toEqual({ status: "shown" });
    expect(handoffs(run)).toEqual([]);
    expect(run.texts().join("\n")).toContain("already running");
    await run.command("cancel");
    expect((await first).text).toContain("stopped");
    await run.command("cancel");
    expect(run.texts().join("\n")).toContain("No research is running");
  });
  it("shows the saved reports when called with no question, and refuses an overlong one", async () => {
    const run = app(reply);
    await run.call({ question: "Remember me?" });
    await run.command();
    expect(run.texts().some((text) => text.endsWith(".md"))).toBe(false);
    const other = app(reply);
    await other.call({ question: "First?" });
    await other.call({ question: "Second?" }, 60000, undefined, "run-2");
    await other.command();
    expect(other.texts().filter((text) => text.endsWith(".md")).length).toBe(1);
    await expect(run.command("x".repeat(3000))).rejects.toThrow("Use /research");
  });
});

describe("the report panel", () => {
  it("draws the summary, one card per finding and a sources table, not the raw markdown", async () => {
    const run = app(reply);
    await run.call({ question: "What is it good for?" });
    const labels = run.all().flatMap((node) => (node.kind === "group" ? [node.label] : []));
    expect(labels).toEqual(
      expect.arrayContaining([
        "Summary",
        "Findings",
        "1. What is it?",
        "2. Who uses it?",
        "Sources (2)",
      ]),
    );
    expect(run.texts().join("\n")).not.toContain("## Findings");
    expect(run.texts()).toContain("It is useful [1][2].");
  });
  it("names the sub-questions left unanswered", async () => {
    const run = app(({ task }) =>
      task.startsWith(PLAN)
        ? plan("Fast?", "Slow?")
        : task.includes("Slow?")
          ? ""
          : finding("Quick [1].", "https://x.test/f"),
    );
    await run.call({ question: "Q?" });
    expect(run.texts().some((text) => text.startsWith("Slow?"))).toBe(true);
  });
  it("counts the findings that no longer fit panelChars", async () => {
    const run = app(
      ({ task }) =>
        task.startsWith(PLAN)
          ? plan("A?", "B?", "C?")
          : finding(`${"Words. ".repeat(100)}[1]`, "https://x.test/1"),
      { config: { writeSummary: false, panelChars: 500, depth: 1 } },
    );
    await run.call({ question: "Q?" });
    expect(run.texts().join("\n")).toMatch(/\d more findings? in the saved report/u);
  });
});
