/**
 * sypi-report — on-the-fly bug reports.
 *
 * `/report <text>` files a complaint instantly with session context attached
 * (repo, branch, cwd, model, time). Bare `/report` opens a board over the
 * open reports: Enter views one, `y`/`c` copies ALL open reports to the
 * clipboard as paste-ready markdown and archives them, `n` files a new one,
 * `d` deletes, `a` flips to the archived view. State lives at
 * `sypi/reports/reports.jsonl`, never in a repo. No tool: the model is
 * not in this loop; reports flush by pasting them wherever they get triaged.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import { mountBoard } from "../../core/tui/board.ts";
import { type FormStep, runForm } from "../../core/tui/form.ts";
import {
  ARCHIVED_HINT,
  buildReportBoardRows,
  createReportBoard,
  OPEN_HINT,
  type ReportBoardAction,
} from "./board.ts";
import {
  appendReport,
  appendStructuredReport,
  archivedReports,
  openReports,
  readReports,
  readStoredReports,
  type ReportRecord,
  type StoredReportRecord,
  writeReports,
} from "./store.ts";
import {
  buildReportMarkdown,
  isStructuredReportRecord,
  screenDraftSecrets,
  selectSafeContext,
  type ReportDraft,
  type SafeContextKey,
  type SafeContextSource,
} from "./model.ts";

export interface GitInfo {
  repo?: string;
  branch?: string;
}

/** Injected effects so the whole surface tests without a real clipboard/repo. */
export interface ReportDeps {
  /** Put text on the system clipboard; false = failed (reports stay open). */
  copy: (text: string) => Promise<boolean>;
  /** Repo name + branch for a cwd; {} outside a repo. */
  git: (cwd: string) => Promise<GitInfo>;
}

function gitLine(cwd: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", [...args], { cwd, timeout: 2000 }, (error, stdout) => {
      resolve(error === null ? stdout.trim() : undefined);
    });
  });
}

async function defaultGit(cwd: string): Promise<GitInfo> {
  const info: GitInfo = {};
  const toplevel = await gitLine(cwd, ["rev-parse", "--show-toplevel"]);
  if (toplevel !== undefined && toplevel !== "") info.repo = basename(toplevel);
  const branch = await gitLine(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== undefined && branch !== "") info.branch = branch;
  return info;
}

function pipeTo(command: string, args: readonly string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => {
      resolve(false);
    });
    child.on("close", (code) => {
      resolve(code === 0);
    });
    // A missing binary emits on both child and stdin; the child error already
    // resolved false, so the stdin error only needs swallowing.
    child.stdin.on("error", () => {});
    child.stdin.write(text);
    child.stdin.end();
  });
}

async function defaultCopy(text: string): Promise<boolean> {
  if (process.platform === "darwin") return pipeTo("pbcopy", [], text);
  if (process.platform === "win32") return pipeTo("clip", [], text);
  if (await pipeTo("wl-copy", [], text)) return true;
  return pipeTo("xclip", ["-selection", "clipboard"], text);
}

function whereOf(record: ReportRecord): string {
  if (record.repo === undefined) return record.cwd;
  return record.branch === undefined ? record.repo : `${record.repo}@${record.branch}`;
}

/** Paste-ready markdown for a batch of reports (oldest first reads as a log). */
export function formatReports(records: readonly ReportRecord[]): string {
  const blocks = records.map((record) => {
    const parts = [new Date(record.createdAt).toISOString(), whereOf(record)];
    if (record.model !== undefined) parts.push(record.model);
    return `## ${parts.join(" · ")}\n${record.text}`;
  });
  return `# sypi bug reports (${records.length})\n\n${blocks.join("\n\n")}\n`;
}

/** Paste-ready markdown for both legacy notes and structured report drafts. */
export function formatStoredReports(records: readonly StoredReportRecord[]): string {
  const blocks = records.map((record) =>
    isStructuredReportRecord(record)
      ? buildReportMarkdown(record).trim()
      : formatReports([record])
          .replace(/^# sypi bug reports \(1\)\n\n/, "")
          .trim(),
  );
  return `# sypi reports (${records.length})\n\n${blocks.join("\n\n")}\n`;
}

function byNewest(
  a: Pick<StoredReportRecord, "createdAt">,
  b: Pick<StoredReportRecord, "createdAt">,
): number {
  return b.createdAt - a.createdAt;
}

function formatReportLine(record: ReportRecord): string {
  return `${new Date(record.createdAt).toISOString()}  ${record.text}`;
}

function safeContextSource(ctx: ExtensionContext, git: GitInfo): SafeContextSource {
  const source: Partial<Record<SafeContextKey, string>> = { platform: process.platform };
  if (ctx.model?.id !== undefined) source.model = ctx.model.id;
  if (git.repo !== undefined)
    source.repository = git.branch === undefined ? git.repo : `${git.repo}@${git.branch}`;
  return source;
}

async function captureStructured(ctx: ExtensionContext, deps: ReportDeps): Promise<void> {
  const basics: readonly FormStep[] = [
    {
      kind: "pick",
      key: "kind",
      title: "Report kind",
      items: [
        { value: "bug", label: "Bug" },
        { value: "behavior", label: "Behavior" },
        { value: "idea", label: "Idea" },
      ],
    },
    { kind: "input", key: "title", title: "Title", placeholder: "what happened?" },
    { kind: "input", key: "observed", title: "Observed result", placeholder: "what did it do?" },
    { kind: "input", key: "expected", title: "Expected result", placeholder: "what should it do?" },
    {
      kind: "input",
      key: "steps",
      title: "Steps to reproduce",
      placeholder: "how can we reproduce it?",
    },
    {
      kind: "pick",
      key: "impact",
      title: "Impact",
      items: [
        { value: "blocked", label: "Blocked" },
        { value: "degraded", label: "Degraded" },
        { value: "cosmetic", label: "Cosmetic" },
      ],
    },
  ];
  const entered = await runForm(ctx, basics, getSelectListTheme(), "centered");
  if (entered.aborted) return;
  const git = await deps.git(ctx.cwd);
  const source = safeContextSource(ctx, git);
  const contextSteps: FormStep[] = Object.keys(source)
    .toSorted()
    .map((key) => ({
      kind: "confirm",
      key: `context:${key}`,
      title: `Include safe ${key} context?`,
      yes: "include",
      no: "skip",
    }));
  const contextResult = await runForm(ctx, contextSteps, getSelectListTheme(), "centered");
  if (contextResult.aborted) return;
  const selected = Object.entries(contextResult.values)
    .filter(([, value]) => value === "include")
    .map(([key]) => key.slice("context:".length) as SafeContextKey);
  const draftBase: Omit<ReportDraft, "context"> = {
    kind: entered.values["kind"] as ReportDraft["kind"],
    title: entered.values["title"] ?? "",
    observed: entered.values["observed"] ?? "",
    expected: entered.values["expected"] ?? "",
    steps: entered.values["steps"] ?? "",
    impact: entered.values["impact"] as ReportDraft["impact"],
  };
  const context = selectSafeContext(selected, source);
  const draft: ReportDraft = context === undefined ? draftBase : { ...draftBase, context };
  const secrets = screenDraftSecrets(draft);
  if (secrets.length > 0) {
    ctx.ui.notify(`report contains likely credential in ${secrets[0]?.field ?? "draft"}`, "error");
    return;
  }
  const record = { ...draft, version: 2 as const, id: randomUUID(), createdAt: Date.now() };
  appendStructuredReport(record);
  ctx.ui.notify("report saved · enter previews · y/c copies and archives", "info");
}

export function registerReport(pi: ExtensionAPI, deps: ReportDeps): void {
  async function capture(text: string, ctx: ExtensionContext): Promise<void> {
    const git = await deps.git(ctx.cwd);
    const record: ReportRecord = {
      id: randomUUID(),
      createdAt: Date.now(),
      text,
      cwd: ctx.cwd,
    };
    if (git.repo !== undefined) record.repo = git.repo;
    if (git.branch !== undefined) record.branch = git.branch;
    const model = ctx.model?.id;
    if (model !== undefined) record.model = model;
    appendReport(record);
    const count = openReports(readReports()).length;
    ctx.ui.notify(`report filed (${count} open)`, "info");
  }

  pi.registerCommand("report", {
    description: "File a bug report on the fly, or open the reports board: /report [<text>]",
    handler: async (args, ctx): Promise<void> => {
      const text = args.trim();
      if (text !== "") {
        await capture(text, ctx);
        return;
      }
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        const rows = openReports(readReports()).toSorted(byNewest);
        ctx.ui.notify(
          rows.length === 0 ? "no open reports" : rows.map(formatReportLine).join("\n"),
          "info",
        );
        return;
      }
      let archivedView = false;
      for (;;) {
        const all = readStoredReports();
        const rows = (archivedView ? archivedReports(all) : openReports(all)).toSorted(byNewest);
        if (rows.length === 0 && !archivedView) {
          await captureStructured(ctx, deps);
          return;
        }
        if (rows.length === 0) {
          ctx.ui.notify(
            archivedView ? "no archived reports" : "no open reports · /report <text> files one",
            "info",
          );
          return;
        }
        const action = await mountBoard<ReportBoardAction | undefined>(
          ctx,
          (done) =>
            createReportBoard(
              buildReportBoardRows(rows, Date.now()),
              getSelectListTheme(),
              archivedView,
              done,
              true,
            ),
          {
            height: "centered",
            title: archivedView ? "reports (archived)" : "reports",
            legend: () => [archivedView ? ARCHIVED_HINT : OPEN_HINT],
          },
        );
        if (action === undefined) return;
        if (action.kind === "view") {
          const row = rows.find((record) => record.id === action.id);
          if (row !== undefined) {
            const preview = isStructuredReportRecord(row)
              ? buildReportMarkdown(row)
              : `${new Date(row.createdAt).toISOString()} · ${whereOf(row)}\n${row.text}`;
            ctx.ui.notify(preview, "info");
          }
          continue;
        }
        if (action.kind === "delete") {
          writeReports(readStoredReports().filter((record) => record.id !== action.id));
          continue;
        }
        if (action.kind === "new") {
          await captureStructured(ctx, deps);
          continue;
        }
        if (action.kind === "toggle") {
          archivedView = !archivedView;
          continue;
        }
        // copy: flush every open report, oldest first, then archive the batch —
        // but only after the clipboard actually took it.
        const open = openReports(readStoredReports()).toSorted((a, b) => a.createdAt - b.createdAt);
        const ok = await deps.copy(formatStoredReports(open));
        if (!ok) {
          ctx.ui.notify("clipboard copy failed — reports kept open", "error");
          continue;
        }
        const stamp = Date.now();
        writeReports(
          readStoredReports().map((record) =>
            record.archivedAt === undefined ? { ...record, archivedAt: stamp } : record,
          ),
        );
        ctx.ui.notify(
          `copied ${open.length} report${open.length === 1 ? "" : "s"} · archived`,
          "info",
        );
        return;
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerReport(pi, { copy: defaultCopy, git: defaultGit });
}
