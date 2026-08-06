/**
 * sypi-report — on-the-fly bug reports.
 *
 * `/report <text>` files a complaint instantly with product context attached
 * (app version, platform, model, repo, branch, cwd, time). Bare `/report`
 * opens a board over the open reports: Enter views one, `y`/`c` copies ALL
 * open reports to the clipboard as paste-ready markdown and archives them,
 * `n` files a new one, `d` deletes once confirmed, `a` flips to the archived
 * view. `n` and the empty-board path open a one-field composer: the user
 * writes what happened and presses Enter; the composer names exactly what
 * gets attached and confirms nothing private ships. State lives at
 * `sypi/reports/reports.jsonl`, never in a repo. No tool: the model is
 * not in this loop; reports flush by pasting them wherever they get triaged.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { truncateToWidth } from "@synthryn/sypi-tui";
import {
  ARCHIVED_REPORTS_HINT,
  buildReportBoardRows,
  buildReportMarkdown,
  createReportBoard,
  getSelectListTheme,
  isStructuredReportRecord,
  mountBoard,
  OPEN_REPORTS_HINT,
  ReportWorkspaceComponent,
  screenTextSecrets,
  VERSION,
  type ExtensionAPI,
  type ExtensionContext,
  type ReportBoard,
  type ReportBoardAction,
  type ReportWorkspaceTheme,
  type SafeContextKey,
  type SafeContextSource,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  appendReport,
  archivedReports,
  openReports,
  readReports,
  readStoredReports,
  type ReportRecord,
  type StoredReportRecord,
  writeReports,
} from "@synthryn/sypi-coding-agent/extension-report";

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
    if (record.version !== undefined) parts.push(`sypi ${record.version}`);
    if (record.platform !== undefined) parts.push(record.platform);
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
  const source: Partial<Record<SafeContextKey, string>> = {
    app: `sypi ${VERSION}`,
    platform: process.platform,
  };
  if (ctx.model?.id !== undefined) source.model = ctx.model.id;
  if (git.repo !== undefined)
    source.repository = git.branch === undefined ? git.repo : `${git.repo}@${git.branch}`;
  return source;
}

function workspaceTheme(
  fg: (role: "accent" | "muted" | "warning", text: string) => string,
): ReportWorkspaceTheme {
  return {
    accent: (text) => fg("accent", text),
    muted: (text) => fg("muted", text),
    selected: (text) => fg("accent", text),
    warning: (text) => fg("warning", text),
  };
}

async function captureText(ctx: ExtensionContext, deps: ReportDeps): Promise<void> {
  const git = await deps.git(ctx.cwd);
  const source = safeContextSource(ctx, git);
  // Centered + cancelValue so the host routes this through its framed modal
  // lifecycle (and the centered card when it has no runBoard), never inline.
  const text = await mountBoard<string | undefined>(
    ctx,
    (done, host) =>
      new ReportWorkspaceComponent({
        context: source,
        theme: workspaceTheme(host.fg),
        onDone: done,
      }),
    {
      height: "centered",
      title: "new report",
      // Only esc closes this modal; the workspace's own handleInput has no
      // "q" binding, so the legend names only the keys it binds.
      legend: () => ["enter submit · esc close"],
      cancelValue: () => undefined,
    },
  );
  if (text === undefined) return;
  if (screenTextSecrets(text) !== undefined) {
    ctx.ui.notify("report contains likely credential — not saved", "error");
    return;
  }
  await appendLegacy(ctx, git, text);
  ctx.ui.notify(`report filed (${openReports(readReports()).length} open)`, "info");
}

/** Read-only report viewer; closes back to the reports board (never the chat). */
async function viewReport(ctx: ExtensionContext, text: string): Promise<void> {
  if (ctx.mode !== "tui" || !ctx.hasUI || typeof ctx.ui.runBoard !== "function") {
    ctx.ui.notify(text, "info");
    return;
  }
  await ctx.ui.runBoard({
    factory: (_tui, _theme, _keybindings, done) => ({
      render: (width: number): string[] => {
        const contentWidth = Math.max(1, Math.floor(width) - 4);
        return text
          .split("\n")
          .slice(0, 200)
          .map((line) => (line.length === 0 ? "" : truncateToWidth(line, contentWidth, "")));
      },
      invalidate: (): void => {},
      handleInput: (data: string): void => {
        if (data === "\u001b" || data === "\r" || data === "\n" || data === "q") done(undefined);
      },
    }),
    frame: {
      title: "report",
      size: "large",
      legend: () => ["q/esc close"],
      cancelValue: () => undefined,
    },
    dialog: async (): Promise<undefined> => undefined,
    headless: (): undefined => undefined,
  });
}

/** Auto-context legacy report; never carries prompts, files, or credentials. */
async function appendLegacy(ctx: ExtensionContext, git: GitInfo, text: string): Promise<void> {
  const record: ReportRecord = {
    id: randomUUID(),
    createdAt: Date.now(),
    text,
    cwd: ctx.cwd,
    version: VERSION,
    platform: process.platform,
    ...(git.repo === undefined ? {} : { repo: git.repo }),
    ...(git.branch === undefined ? {} : { branch: git.branch }),
    ...(ctx.model?.id === undefined ? {} : { model: ctx.model.id }),
  };
  appendReport(record);
}

export function registerReport(api: ExtensionAPI, deps: ReportDeps): void {
  async function capture(text: string, ctx: ExtensionContext): Promise<void> {
    const git = await deps.git(ctx.cwd);
    await appendLegacy(ctx, git, text);
    const count = openReports(readReports()).length;
    ctx.ui.notify(`report filed (${count} open)`, "info");
  }

  api.registerCommand("report", {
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
          await captureText(ctx, deps);
          return;
        }
        if (rows.length === 0) {
          ctx.ui.notify(
            archivedView ? "no archived reports" : "no open reports · /report <text> files one",
            "info",
          );
          return;
        }
        let board: ReportBoard | undefined;
        const action = await mountBoard<ReportBoardAction | undefined>(
          ctx,
          (done) => {
            board = createReportBoard(
              buildReportBoardRows(rows, Date.now()),
              getSelectListTheme(),
              archivedView,
              done,
              true,
            );
            return board;
          },
          {
            height: "centered",
            title: archivedView ? "reports (archived)" : "reports",
            // The board owns its legend because the delete step replaces the
            // list keys while it is armed.
            legend: () => [
              board?.legend() ?? (archivedView ? ARCHIVED_REPORTS_HINT : OPEN_REPORTS_HINT),
            ],
          },
        );
        if (action === undefined) return;
        if (action.kind === "view") {
          const row = rows.find((record) => record.id === action.id);
          if (row !== undefined) {
            const preview = isStructuredReportRecord(row)
              ? buildReportMarkdown(row)
              : `${new Date(row.createdAt).toISOString()} · ${whereOf(row)}${
                  row.model === undefined ? "" : ` · ${row.model}`
                }${row.version === undefined ? "" : ` · sypi ${row.version}`}${
                  row.platform === undefined ? "" : ` · ${row.platform}`
                }\n${row.text}`;
            await viewReport(ctx, preview);
          }
          continue;
        }
        if (action.kind === "delete") {
          writeReports(readStoredReports().filter((record) => record.id !== action.id));
          continue;
        }
        if (action.kind === "new") {
          await captureText(ctx, deps);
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

export default function (api: ExtensionAPI): void {
  registerReport(api, { copy: defaultCopy, git: defaultGit });
}
