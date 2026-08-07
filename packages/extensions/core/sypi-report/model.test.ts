import { describe, expect, it } from "vitest";
import {
  buildReportMarkdown,
  isStructuredReportRecord,
  screenDraftSecrets,
  screenTextSecrets,
  selectSafeContext,
  validateDraft,
  type ReportDraft,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  appendStructuredReport,
  readStoredReports,
} from "@synthryn/sypi-coding-agent/extension-report";
import { createHarness } from "../../../../test/harness.ts";

const draft: ReportDraft = {
  kind: "bug",
  title: "board stops accepting input",
  observed: "Enter no longer submits a message.",
  expected: "Enter submits a message.",
  steps: "1. Open board\n2. Send a message\n3. Press Enter",
  impact: "blocked",
};

describe("structured report model", () => {
  it("requires authored detail instead of placeholders", () => {
    expect(validateDraft({ ...draft, title: "  n/a  ", expected: "" })).toEqual([
      { field: "title", message: "write specific detail" },
      { field: "expected", message: "write specific detail" },
    ]);
  });

  it("includes only user-selected safe context", () => {
    const context = selectSafeContext(["app", "repository"], {
      app: "sypi 0.2.0",
      repository: "jardopi@dev",
      platform: "ignored",
    });
    expect(context).toEqual({ app: "sypi 0.2.0", repository: "jardopi@dev" });
    const withContext: ReportDraft = context === undefined ? draft : { ...draft, context };
    const markdown = buildReportMarkdown(withContext);
    expect(markdown).toContain("- App/build: sypi 0.2.0");
    expect(markdown).toContain("- Repository/branch: jardopi@dev");
    expect(markdown).not.toContain("ignored");
    expect(markdown).not.toContain("cwd");
  });

  it("flags secrets without returning their value", () => {
    const findings = screenDraftSecrets({
      ...draft,
      observed: "authorization: Bearer never-export-this-secret-value",
    });
    expect(findings).toEqual([{ field: "observed", kind: "authorization" }]);
    expect(JSON.stringify(findings)).not.toContain("never-export");
    expect(() =>
      buildReportMarkdown({
        ...draft,
        observed: "authorization: Bearer never-export-this-secret-value",
      }),
    ).toThrow("report draft contains likely credential");
  });

  it("screens one free-text value without returning the secret", () => {
    expect(screenTextSecrets("board froze after finish")).toBeUndefined();
    expect(screenTextSecrets("x-api-key: never-export-this-secret-value")).toBe("api-key");
    expect(screenTextSecrets("sk_never-export-this-secret-value-123")).toBe("api-key");
  });

  it("reads v2 alongside legacy records without inventing migration fields", () => {
    createHarness();
    const record = { ...draft, version: 2 as const, id: "v2", createdAt: 1 };
    appendStructuredReport(record);
    const entries = readStoredReports();
    expect(entries).toEqual([record]);
    expect(isStructuredReportRecord(entries[0])).toBe(true);
  });

  it("refuses malformed context records and credential writes", () => {
    createHarness();
    expect(
      isStructuredReportRecord({
        ...draft,
        version: 2,
        id: "bad",
        createdAt: 1,
        context: { cwd: "/x" },
      }),
    ).toBe(false);
    expect(() =>
      appendStructuredReport({
        ...draft,
        version: 2,
        id: "secret",
        createdAt: 1,
        observed: "x-api-key: not-a-real-secret-but-long-enough",
      }),
    ).toThrow("report draft contains likely credential");
  });
});
