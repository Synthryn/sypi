/**
 * sypi-report tests — mock-loop against the fake pi/ctx harness.
 *
 * Covers the capture fast path (`/report <text>` with product context), the
 * non-TUI dump, the one-field workspace (enter submits, esc cancels), the
 * board loop (view / delete / new / toggle / copy), the
 * archive-only-after-successful-copy rule, and the store's
 * malformed-line tolerance. Clipboard + git are injected fakes.
 */
import { writeFileSync } from "node:fs";
import {
  type PickerTheme,
  type ReportBoardAction,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  appendReport,
  appendStructuredReport,
  archivedReports,
  openReports,
  readReports,
  readStoredReports,
  reportsPath,
  type ReportRecord,
} from "@synthryn/sypi-coding-agent/extension-report";
import type { RenderContext, RenderedRegion } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import {
  createReportPicker,
  formatReports,
  type GitInfo,
  registerReport,
  type ReportDeps,
} from "./index.ts";

interface FakeDeps {
  deps: ReportDeps;
  copied: string[];
}

function fakeDeps(options?: { copyOk?: boolean; git?: GitInfo; onCopy?: () => void }): FakeDeps {
  const copied: string[] = [];
  return {
    copied,
    deps: {
      copy: (text: string): Promise<boolean> => {
        copied.push(text);
        options?.onCopy?.();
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

function queueReportText(h: Harness, text: string): void {
  h.queueCustom(text);
}

const FAKE_PICKER_THEME: PickerTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

function reportPointerContext(regions: RenderedRegion[]): RenderContext {
  return {
    publish: (region): void => {
      regions.push(region);
    },
    offset: (rows, columns = 0): RenderContext => ({
      publish: (region): void => {
        regions.push({
          ...region,
          row: region.row + rows,
          column: region.column + columns,
        });
      },
      offset: (nestedRows, nestedColumns = 0): RenderContext =>
        reportPointerContext(regions).offset(rows + nestedRows, columns + nestedColumns),
    }),
  };
}

describe("sypi-report capture", () => {
  it("/report <text> files a report with product context and notifies", async () => {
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
    expect(record?.version).toBe("0.5.0");
    expect(record?.platform).toBe(process.platform);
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

  it("reports malformed JSONL lines with their line numbers", async () => {
    const h = createHarness();
    h.hasUI = false;
    registerReport(h.pi, fakeDeps().deps);
    writeFileSync(
      reportsPath(),
      `not json\n${JSON.stringify({ id: "ok", createdAt: 1, text: "good", cwd: h.cwd })}\n`,
      "utf8",
    );

    await h.runCommand("report");

    expect(h.notifications).toContainEqual({
      message: expect.stringContaining("report: malformed line 1 — invalid JSON"),
      level: "warning",
    });
  });

  it("TUI with no reports opens the one-field composer and files on enter", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    queueReportText(h, "editor loses focus after a board closes");
    await h.runCommand("report");
    const [record] = readReports();
    expect(record?.text).toBe("editor loses focus after a board closes");
    expect(record?.version).toBe("0.5.0");
    expect(record?.platform).toBe(process.platform);
    expect(h.notifications.at(-1)?.message).toBe("report filed (1 open)");
  });

  it("the post-save notice reports what happened, not board keys that aren't live", async () => {
    // This fires after the workspace modal has closed and control returns to
    // whatever the caller was showing (here, nothing — the command just
    // returns), so it must not name keys a bare toast can't bind.
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    queueReportText(h, "composer closes after a board");
    await h.runCommand("report");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toBe("report filed (1 open)");
    expect(message).not.toMatch(/enter|y\/c/);
  });

  it("mounts the report form as a titled modal without duplicate legend chrome", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    queueReportText(h, "keyboard focus skips a beat");
    await h.runCommand("report");
    // A framed board request at all is the proof it is no longer inline.
    expect(h.boardFrames).toHaveLength(1);
    expect(h.boardFrames[0]?.title).toBe("new report");
    // The shared form owns its responsive field/submit legend, so the host
    // frame must not advertise a second list-style footer.
    expect(h.boardFrames[0]?.legend?.[0]).toBe("");
  });

  it("an empty composer saves nothing", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    h.queueCustom(undefined);
    await h.runCommand("report");
    expect(readReports()).toHaveLength(0);
  });
});

describe("sypi-report board actions", () => {
  it("publishes a clickable copy action alongside the report rows", () => {
    const h = createHarness();
    const record = seed(h, "pointer report");
    const results: Array<ReportBoardAction | undefined> = [];
    const picker = createReportPicker(
      [record],
      false,
      (action) => results.push(action),
      FAKE_PICKER_THEME,
    );
    const regions: RenderedRegion[] = [];

    picker.render(80, reportPointerContext(regions));
    const copyAction = regions.find((region) => region.id === "report-action-copy");
    expect(copyAction).toBeDefined();
    copyAction?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(results).toEqual([{ kind: "copy" }]);
  });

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

  it("keeps a report appended during clipboard work open and archives only copied reports", async () => {
    const h = createHarness();
    const concurrent: ReportRecord = {
      id: "concurrent",
      createdAt: Date.now() + 1,
      text: "arrived during copy",
      cwd: h.cwd,
    };
    const { deps } = fakeDeps({ onCopy: () => appendReport(concurrent) });
    registerReport(h.pi, deps);
    seed(h, "copied bug");
    h.queueCustom({ kind: "copy" } satisfies ReportBoardAction);

    await h.runCommand("report");

    expect(openReports(readReports()).map((record) => record.id)).toEqual([concurrent.id]);
    expect(archivedReports(readReports()).map((record) => record.text)).toEqual(["copied bug"]);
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
    h.queueCustom(true);
    h.queueCustom(undefined);
    await h.runCommand("report");
    const records = readReports();
    expect(records).toHaveLength(1);
    expect(records[0]?.text).toBe("surviving bug");
  });

  it("cancelled delete keeps the report and reopens the board", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    const kept = seed(h, "kept bug");
    h.queueCustom({ kind: "delete", id: kept.id } satisfies ReportBoardAction);
    h.queueCustom(false);
    h.queueCustom(undefined);
    await h.runCommand("report");
    expect(readReports().map((record) => record.id)).toEqual([kept.id]);
  });

  it("new opens the one-field composer and files a report", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    seed(h, "existing bug");
    h.queueCustom({ kind: "new" } satisfies ReportBoardAction);
    queueReportText(h, "editor loses focus after a board closes");
    h.queueCustom(undefined);
    await h.runCommand("report");
    const records = readReports();
    expect(records).toHaveLength(2);
    expect(
      records.some((record) => record.text === "editor loses focus after a board closes"),
    ).toBe(true);
  });

  it("escape in the composer saves nothing", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    seed(h, "existing bug");
    h.queueCustom({ kind: "new" } satisfies ReportBoardAction);
    h.queueCustom(undefined);
    h.queueCustom(undefined);
    await h.runCommand("report");
    expect(readReports()).toHaveLength(1);
  });

  it("view opens the read-only viewer with the report, then returns to the board", async () => {
    const h = createHarness();
    registerReport(h.pi, fakeDeps().deps);
    const record = seed(h, "long detailed bug text", { repo: "sypi", branch: "master" });
    h.queueCustom({ kind: "view", id: record.id } satisfies ReportBoardAction);
    h.queueCustom(undefined); // close the viewer
    h.queueCustom(undefined); // close the reopened board
    await h.runCommand("report");
    expect(h.boardFrames.some((frame) => frame.size === "large")).toBe(true);
    expect(openReports(readReports())).toHaveLength(1);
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
    h.queueCustom(undefined); // close the viewer
    h.queueCustom({ kind: "copy" } satisfies ReportBoardAction);
    await h.runCommand("report");
    expect(copied[0]).toContain("# Bug report: editor loses focus");
    expect(h.boardFrames.some((frame) => frame.size === "large")).toBe(true);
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
        version: "0.4.0",
        platform: "darwin",
      },
      { id: "b", createdAt: 1000, text: "second", cwd: "/somewhere/else" },
    ]);
    expect(text).toContain("# sypi bug reports (2)");
    expect(text).toContain(
      "## 1970-01-01T00:00:00.000Z · sypi@master · claude-test · sypi 0.4.0 · darwin",
    );
    expect(text).toContain("first");
    expect(text).toContain("## 1970-01-01T00:00:01.000Z · /somewhere/else");
    expect(text).toContain("second");
  });
});
