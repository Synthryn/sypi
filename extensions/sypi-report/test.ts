/**
 * sypi-report tests — mock-loop against the fake pi/ctx harness.
 *
 * Covers the capture fast path (`/report <text>` with git/model context),
 * the non-TUI dump, the board loop (view / delete / new / toggle / copy),
 * the archive-only-after-successful-copy rule, and the store's
 * malformed-line tolerance. Clipboard + git are injected fakes.
 */
import { writeFileSync } from "node:fs";
import {
  isStructuredReportRecord,
  type ReportDraft,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { SelectItem, SelectListTheme } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import {
  age,
  ARCHIVED_HINT,
  buildReportBoardRows,
  createReportBoard,
  OPEN_HINT,
  type ReportBoardAction,
} from "./board.ts";
import { formatReports, type GitInfo, registerReport, type ReportDeps } from "./index.ts";
import {
  appendReport,
  appendStructuredReport,
  archivedReports,
  openReports,
  readReports,
  type ReportRecord,
  reportsPath,
  readStoredReports,
} from "./store.ts";

interface FakeDeps {
  deps: ReportDeps;
  copied: string[];
}

function fakeDeps(options?: { copyOk?: boolean; git?: GitInfo }): FakeDeps {
  const copied: string[] = [];
  return {
    copied,
    deps: {
      copy: (text: string): Promise<boolean> => {
        copied.push(text);
        return Promise.resolve(options?.copyOk ?? true);
      },
      git: (): Promise<GitInfo> =>
        Promise.resolve(options?.git ?? { repo: "fixture", branch: "main" }),
    },
  };
}

function seed(h: Harness, text: string, extra?: Partial<ReportRecord>): ReportRecord {
  const record: ReportRecord = {
    id: `id-${text}`,
    createdAt: Date.now(),
    text,
    cwd: h.cwd,
    ...extra,
  };
  appendReport(record);
  return record;
}

function queueStructuredDraft(h: Harness): void {
  const draft: ReportDraft = {
    kind: "bug",
    title: "editor loses focus",
    observed: "Enter inserts a newline after a board closes.",
    expected: "Enter sends the message after a board closes.",
    steps: "1. Open a board\n2. Close it\n3. Press Enter",
    impact: "degraded",
    context: { platform: process.platform },
  };
  h.queueCustom(draft);
}

describe("sypi-report capture", () => {
  it("/report <text> files a report with git + model context and notifies", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    await h.runCommand("report", "subagents board froze after finish");
    const records = readReports();
    expect(records).toHaveLength(1);
    const [record] = records;
    expect(record?.text).toBe("subagents board froze after finish");
    expect(record?.repo).toBe("fixture");
    expect(record?.branch).toBe("main");
    expect(record?.model).toBe("claude-test");
    expect(record?.cwd).toBe(h.cwd);
    expect(record?.archivedAt).toBeUndefined();
    expect(h.notifications.at(-1)?.message).toBe("report filed (1 open)");
  });

  it("captures outside a git repo with no repo/branch fields", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps({ git: {} }).deps);
    await h.runCommand("report", "no repo here");
    const [record] = readReports();
    expect(record?.repo).toBeUndefined();
    expect(record?.branch).toBeUndefined();
  });
});

describe("sypi-report bare command", () => {
  it("non-TUI dumps the open reports as text", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerReport(h.pi, fakeDeps().deps);
    seed(h, "first bug");
    seed(h, "second bug");
    await h.runCommand("report");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("first bug");
    expect(message).toContain("second bug");
  });

  it("TUI with no reports starts the structured report workspace", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    queueStructuredDraft(h);
    await h.runCommand("report");
    const [record] = readStoredReports();
    expect(isStructuredReportRecord(record)).toBe(true);
    expect(h.notifications.at(-1)?.message).toContain("report saved");
  });
});

describe("sypi-report board actions", () => {
  it("copy puts all open reports on the clipboard and archives them", async () => {
    const h = createHarness();
    const { deps, copied } = fakeDeps();
    registerReport(h.pi, deps);
    seed(h, "bug one");
    seed(h, "bug two");
    h.queueCustom({ kind: "copy" } satisfies ReportBoardAction);
    await h.runCommand("report");
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("# sypi reports (2)");
    expect(copied[0]).toContain("bug one");
    expect(copied[0]).toContain("bug two");
    const records = readReports();
    expect(openReports(records)).toHaveLength(0);
    expect(archivedReports(records)).toHaveLength(2);
    expect(h.notifications.at(-1)?.message).toBe("copied 2 reports · archived");
  });

  it("a failed copy keeps every report open", async () => {
    const h = createHarness();
    const { deps } = fakeDeps({ copyOk: false });
    registerReport(h.pi, deps);
    seed(h, "kept bug");
    h.queueCustom({ kind: "copy" } satisfies ReportBoardAction);
    h.queueCustom(undefined); // board reopens after the failure; esc out
    await h.runCommand("report");
    expect(openReports(readReports())).toHaveLength(1);
    const levels = h.notifications.map((n) => n.level);
    expect(levels).toContain("error");
  });

  it("delete removes the chosen report and reopens the board", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    const doomed = seed(h, "doomed bug");
    seed(h, "surviving bug");
    h.queueCustom({ kind: "delete", id: doomed.id } satisfies ReportBoardAction);
    h.queueCustom(undefined);
    await h.runCommand("report");
    const records = readReports();
    expect(records).toHaveLength(1);
    expect(records[0]?.text).toBe("surviving bug");
  });

  it("new opens the structured report workspace", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    seed(h, "existing bug");
    h.queueCustom({ kind: "new" } satisfies ReportBoardAction);
    queueStructuredDraft(h);
    h.queueCustom(undefined);
    await h.runCommand("report");
    const drafts = readStoredReports().filter(isStructuredReportRecord);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.title).toBe("editor loses focus");
  });

  it("escape in the structured workspace saves nothing", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    seed(h, "existing bug");
    h.queueCustom({ kind: "new" } satisfies ReportBoardAction);
    h.queueCustom(undefined);
    h.queueCustom(undefined);
    await h.runCommand("report");
    expect(readReports()).toHaveLength(1);
  });

  it("view notifies the full text with its context line", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    const record = seed(h, "long detailed bug text", { repo: "sypi", branch: "master" });
    h.queueCustom({ kind: "view", id: record.id } satisfies ReportBoardAction);
    h.queueCustom(undefined);
    await h.runCommand("report");
    const viewed = h.notifications.find((n) => n.message.includes("long detailed bug text"));
    expect(viewed?.message).toContain("sypi@master");
  });

  it("views and archives a structured draft after a successful copy", async () => {
    const h = createHarness();
    const { deps, copied } = fakeDeps();
    registerReport(h.pi, deps);
    seed(h, "legacy note");
    appendStructuredReport({
      version: 2,
      id: "structured-1",
      createdAt: Date.now(),
      kind: "bug",
      title: "editor loses focus",
      observed: "Enter inserts a newline after a board closes.",
      expected: "Enter sends the message after a board closes.",
      steps: "1. Open a board\n2. Close it\n3. Press Enter",
      impact: "degraded",
    });
    h.queueCustom({ kind: "view", id: "structured-1" } satisfies ReportBoardAction);
    h.queueCustom({ kind: "copy" } satisfies ReportBoardAction);
    await h.runCommand("report");
    expect(copied[0]).toContain("# Bug report: editor loses focus");
    expect(h.notifications.some((item) => item.message.includes("## Observed result"))).toBe(true);
    const entries = readStoredReports();
    expect(entries.every((entry) => entry.archivedAt !== undefined)).toBe(true);
  });

  it("toggle flips to the archived view (empty archive notifies)", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    seed(h, "open bug");
    h.queueCustom({ kind: "toggle" } satisfies ReportBoardAction);
    await h.runCommand("report");
    expect(h.notifications.at(-1)?.message).toBe("no archived reports");
  });
});

describe("sypi-report store", () => {
  it("skips malformed lines instead of failing", () => {
    createHarness();
    writeFileSync(
      reportsPath(),
      `not json at all\n${JSON.stringify({ id: "ok", createdAt: 1, text: "good", cwd: "/x" })}\n{"id":"partial"}\n`,
      "utf8",
    );
    const records = readReports();
    expect(records).toHaveLength(1);
    expect(records[0]?.id).toBe("ok");
  });
});

describe("sypi-report formatting", () => {
  it("formatReports renders a paste-ready markdown batch", () => {
    const text = formatReports([
      {
        id: "a",
        createdAt: 0,
        text: "first",
        cwd: "/p",
        repo: "sypi",
        branch: "master",
        model: "claude-test",
      },
      { id: "b", createdAt: 1000, text: "second", cwd: "/somewhere/else" },
    ]);
    expect(text).toContain("# sypi bug reports (2)");
    expect(text).toContain("## 1970-01-01T00:00:00.000Z · sypi@master · claude-test");
    expect(text).toContain("first");
    expect(text).toContain("## 1970-01-01T00:00:01.000Z · /somewhere/else");
    expect(text).toContain("second");
  });

  it("age buckets seconds/minutes/hours/days", () => {
    expect(age(10_000, 0)).toBe("now");
    expect(age(120_000, 0)).toBe("2m");
    expect(age(7_200_000, 0)).toBe("2h");
    expect(age(172_800_000, 0)).toBe("2d");
  });
});

/** Identity SelectListTheme so the board renders without an initialized theme. */
const FAKE_BOARD_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

describe("sypi-report board component", () => {
  const items: SelectItem[] = [
    { value: "id-1", label: "first", description: "d" },
    { value: "id-2", label: "second", description: "d" },
  ];

  it("open view: y/c copy, n new, d delete hovered, a toggle, enter view, esc cancel", () => {
    const results: Array<ReportBoardAction | undefined> = [];
    const board = createReportBoard(items, FAKE_BOARD_THEME, false, (r) => results.push(r));
    expect(board.render(160).at(-1)).toBe(OPEN_HINT);
    board.handleInput?.("y");
    board.handleInput?.("c");
    board.handleInput?.("n");
    board.handleInput?.("d");
    board.handleInput?.("a");
    board.handleInput?.("\r");
    board.handleInput?.("");
    expect(results).toEqual([
      { kind: "copy" },
      { kind: "copy" },
      { kind: "new" },
      { kind: "delete", id: "id-1" },
      { kind: "toggle" },
      { kind: "view", id: "id-1" },
      undefined,
    ]);
  });

  it("archived view: y/c/n ignored, d delete, a toggles back", () => {
    const results: Array<ReportBoardAction | undefined> = [];
    const board = createReportBoard(items, FAKE_BOARD_THEME, true, (r) => results.push(r));
    expect(board.render(160).at(-1)).toBe(ARCHIVED_HINT);
    board.handleInput?.("y");
    board.handleInput?.("c");
    board.handleInput?.("n");
    board.handleInput?.("d");
    board.handleInput?.("a");
    expect(results).toEqual([{ kind: "delete", id: "id-1" }, { kind: "toggle" }]);
  });

  it("rows show age + where; long text truncates to one line", () => {
    const now = Date.now();
    const rows = buildReportBoardRows(
      [
        {
          id: "a",
          createdAt: now - 120_000,
          text: "short bug",
          cwd: "/p",
          repo: "sypi",
          branch: "master",
        },
        { id: "b", createdAt: now, text: "y".repeat(100), cwd: "/deep/path/proj" },
      ],
      now,
    );
    expect(rows[0]?.description).toBe("2m · sypi@master");
    expect(rows[1]?.description).toBe("now · proj");
    expect(rows[1]?.label.length).toBeLessThanOrEqual(60);
    expect(rows[1]?.label.endsWith("…")).toBe(true);
  });
});
