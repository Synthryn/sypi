/**
 * jardopi-report — on-the-fly bug reports.
 *
 * `/report <text>` files a complaint instantly with session context attached
 * (repo, branch, cwd, model, time). Bare `/report` opens a Convention-A board
 * (L10) over the open reports: Enter views one, `y`/`c` copies ALL open
 * reports to the clipboard as paste-ready markdown and archives them, `n`
 * files a new one, `d` deletes, `a` flips to the archived view. State lives
 * at `jardopi/reports/reports.jsonl` (L3) — never in a repo. No tool: the
 * model is not in this loop; reports flush by pasting them wherever they get
 * triaged.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { mountBoard } from "../../core/index.ts";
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
  archivedReports,
  openReports,
  readReports,
  type ReportRecord,
  writeReports,
} from "./store.ts";

/** Git facts captured with a report; both best-effort. */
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
  return `# jardopi bug reports (${records.length})\n\n${blocks.join("\n\n")}\n`;
}

function byNewest(a: ReportRecord, b: ReportRecord): number {
  return b.createdAt - a.createdAt;
}

/** One compact line per report for the non-TUI dump. */
function formatReportLine(record: ReportRecord): string {
  return `${new Date(record.createdAt).toISOString()}  ${record.text}`;
}

/** Wire the `/report` command onto Pi, using injected effects. */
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
        const all = readReports();
        const rows = (archivedView ? archivedReports(all) : openReports(all)).toSorted(byNewest);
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
            ctx.ui.notify(
              `${new Date(row.createdAt).toISOString()} · ${whereOf(row)}\n${row.text}`,
              "info",
            );
          }
          continue;
        }
        if (action.kind === "delete") {
          writeReports(readReports().filter((record) => record.id !== action.id));
          continue;
        }
        if (action.kind === "new") {
          const textStep: FormStep = {
            kind: "input",
            key: "text",
            title: "New report",
            placeholder: "what broke?",
          };
          const result = await runForm(ctx, [textStep], getSelectListTheme(), "centered");
          const entered = (result.aborted ? "" : (result.values["text"] ?? "")).trim();
          if (entered !== "") await capture(entered, ctx);
          continue;
        }
        if (action.kind === "toggle") {
          archivedView = !archivedView;
          continue;
        }
        // copy: flush every open report, oldest first, then archive the batch —
        // but only after the clipboard actually took it.
        const open = openReports(readReports()).toSorted((a, b) => a.createdAt - b.createdAt);
        const ok = await deps.copy(formatReports(open));
        if (!ok) {
          ctx.ui.notify("clipboard copy failed — reports kept open", "error");
          continue;
        }
        const stamp = Date.now();
        writeReports(
          readReports().map((record) =>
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
