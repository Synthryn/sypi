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
import { type Component, type RenderContext, type TuiInputLayer } from "@synthryn/sypi-tui";
import {
  buildReportBoardRows,
  buildReportMarkdown,
  ConfirmDialog,
  Form,
  getSelectListTheme,
  isStructuredReportRecord,
  legend,
  mountBoard,
  Picker,
  resolveModalGeometry,
  screenTextSecrets,
  ScrollFrame,
  VERSION,
  type BoardHost,
  type ExtensionAPI,
  type ExtensionContext,
  type FormTheme,
  type ReportBoardAction,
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

function formTheme(host: BoardHost): FormTheme {
  const listTheme = getSelectListTheme();
  return {
    ...listTheme,
    selectedPrefix: (text): string => host.fg("accent", text),
    selectedText: (text): string => host.fg("accent", text),
    description: (text): string => host.fg("muted", text),
    scrollInfo: (text): string => host.fg("muted", text),
    noMatch: (text): string => host.fg("muted", text),
    label: (text, focused): string =>
      focused ? host.fg("accent", host.bold(text)) : host.bold(text),
    value: (text, focused): string => host.fg(focused ? "accent" : "muted", text),
    fieldDescription: (text): string => host.fg("muted", text),
    error: (text): string => host.fg("error", text),
    action: (text, enabled): string =>
      enabled ? host.fg("accent", host.bold(text)) : host.fg("dim", text),
    legend: (text): string => host.fg("dim", text),
  };
}

const EMPTY_MODAL_LEGEND = (): string[] => [""];
const REPORT_FORM_FIELDS = [
  {
    kind: "text",
    key: "details",
    label: "report / what happened",
    initialValue: "",
    placeholder: "describe what happened",
    validate: (value: string): string | undefined => {
      if (value.trim() === "") return "write what happened";
      return screenTextSecrets(value) === undefined ? undefined : "remove likely credential";
    },
  },
] as const;

const REPORT_LIST_LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
  regionIdPrefix: "select-item",
} as const;
const MOVE_BINDING = {
  kind: "move",
  capability: "cursor",
  keys: [
    ["\x1b[A", -1],
    ["\x1b[B", 1],
  ],
  keyHint: "↑↓",
  pointers: ["wheel", "hover"],
  pointerHint: "wheel",
  action: "move",
} as const;
const VIEW_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["\r", 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "open",
} as const;
const COPY_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [
    ["y", 0],
    ["c", 0],
  ],
  keyHint: "y/c",
  pointers: [],
  pointerHint: "",
  action: "copy + archive",
} as const;
const NEW_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["n", 0]],
  keyHint: "n",
  pointers: [],
  pointerHint: "",
  action: "new",
} as const;
const DELETE_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["d", 0]],
  keyHint: "d",
  pointers: [],
  pointerHint: "",
  action: "delete",
} as const;
const ARCHIVED_VIEW_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["a", 0]],
  keyHint: "a",
  pointers: [],
  pointerHint: "",
  action: "archived",
} as const;
const OPEN_VIEW_BINDING = {
  ...ARCHIVED_VIEW_BINDING,
  action: "open",
} as const;
const DISMISS_BINDING = {
  kind: "cancel",
  capability: "dismiss",
  keys: [
    ["q", 0],
    ["\x1b", 0],
  ],
  keyHint: "q/esc",
  pointers: ["outside"],
  pointerHint: "click outside",
  action: "close",
} as const;
const OPEN_REPORT_BINDINGS = [
  MOVE_BINDING,
  VIEW_BINDING,
  COPY_BINDING,
  NEW_BINDING,
  DELETE_BINDING,
  ARCHIVED_VIEW_BINDING,
  DISMISS_BINDING,
] as const satisfies Parameters<typeof legend>[0]["bindings"];
const ARCHIVED_REPORT_BINDINGS = [
  MOVE_BINDING,
  VIEW_BINDING,
  DELETE_BINDING,
  OPEN_VIEW_BINDING,
  DISMISS_BINDING,
] as const satisfies Parameters<typeof legend>[0]["bindings"];

function reportLegend(archivedView: boolean): ReturnType<typeof legend> {
  return legend({ bindings: archivedView ? ARCHIVED_REPORT_BINDINGS : OPEN_REPORT_BINDINGS });
}

function createReportPicker(
  records: readonly StoredReportRecord[],
  archivedView: boolean,
  done: (action: ReportBoardAction | undefined) => void,
): Component {
  const picker = new Picker<string>({
    items: buildReportBoardRows(records, Date.now()),
    selectedIndex: 0,
    theme: getSelectListTheme(),
    layout: REPORT_LIST_LAYOUT,
    maxVisibleRows: 12,
    legend: false,
    emptyState: archivedView ? "no archived reports" : "no open reports",
    onSelect: ({ value }): void => done({ kind: "view", id: value }),
    onCancel: (): void => done(undefined),
  });
  return {
    get pointerPolicy() {
      return picker.pointerPolicy;
    },
    render: (width, context): string[] => picker.render(width, context),
    renderViewport: (width, rows, context): string[] => picker.renderViewport(width, rows, context),
    handleInput: (data): void => {
      if (!archivedView && (data === "y" || data === "c")) {
        done({ kind: "copy" });
        return;
      }
      if (!archivedView && data === "n") {
        done({ kind: "new" });
        return;
      }
      if (data === "d") {
        const selection = picker.getSelection();
        if (selection !== undefined) done({ kind: "delete", id: selection.value });
        return;
      }
      if (data === "a") {
        done({ kind: "toggle" });
        return;
      }
      picker.handleInput(data);
    },
    invalidate: (): void => picker.invalidate(),
  };
}

function attachedLine(source: SafeContextSource): string {
  const values = [source.app, source.platform, source.model, source.repository, source.diagnostic];
  const attached = values.filter((value): value is string => value !== undefined);
  return `attached: ${attached.length === 0 ? "none" : attached.join(" · ")}`;
}

async function captureText(ctx: ExtensionContext, deps: ReportDeps): Promise<void> {
  const git = await deps.git(ctx.cwd);
  const source = safeContextSource(ctx, git);
  const text = await mountBoard<string | undefined>(
    ctx,
    (done, host) => {
      const fields = [
        {
          ...REPORT_FORM_FIELDS[0],
          description: `${attachedLine(source)} · nothing else leaves this machine — no code, files, prompts, or credentials`,
        },
      ] as const;
      return new Form({
        fields,
        theme: formTheme(host),
        requestRender: host.requestRender,
        onSubmit: ({ details }): void => done(details),
        onCancel: (): void => done(undefined),
      });
    },
    {
      height: "centered",
      title: "new report",
      legend: EMPTY_MODAL_LEGEND,
      cancelValue: () => undefined,
      dialog: (): Promise<string | undefined> =>
        ctx.ui.input("new report", "describe what happened"),
      headless: (): undefined => undefined,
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

const VIEW_REPORT_LEGEND = legend({
  bindings: [MOVE_BINDING, DISMISS_BINDING],
});

/** Read-only report viewer; closes back to the reports board (never the chat). */
async function viewReport(ctx: ExtensionContext, text: string): Promise<void> {
  if (ctx.mode !== "tui" || !ctx.hasUI || typeof ctx.ui.runBoard !== "function") {
    ctx.ui.notify(text, "info");
    return;
  }
  await ctx.ui.runBoard({
    factory: (_tui, _theme, _keybindings, done) => {
      const scroll = new ScrollFrame({
        lines: text.split("\n").slice(0, 200),
        columns: 1,
        rows: 1,
        id: "report-viewer",
        overflowHint: ({ canScrollUp, canScrollDown }): string => {
          if (canScrollUp && canScrollDown) return "more above and below";
          if (canScrollUp) return "more above";
          return canScrollDown ? "more below" : "";
        },
      });
      const handleInput = (data: string): void => {
        if (data === "\u001b" || data === "\r" || data === "\n" || data === "q") {
          done(undefined);
          return;
        }
        scroll.handleInput(data);
      };
      const inputLayer: TuiInputLayer = {
        pointerPolicy: "click-only",
        directPointer: true,
        handleInput: (event): void => {
          if (event.type === "key") handleInput(event.data);
          else scroll.inputLayer.handleInput(event);
        },
      };
      return {
        inputLayer,
        get pointerPolicy() {
          return scroll.pointerPolicy;
        },
        render: (width: number, context?: RenderContext): string[] => scroll.render(width, context),
        renderViewport: (width: number, rows: number, context?: RenderContext): string[] =>
          scroll.renderViewport(width, rows, context),
        invalidate: (): void => scroll.invalidate(),
        dispose: (): void => scroll.dispose(),
        handleInput,
      };
    },
    frame: {
      title: "report",
      size: "large",
      legend: VIEW_REPORT_LEGEND,
      cancelValue: () => undefined,
    },
    dialog: async (): Promise<undefined> => undefined,
    headless: (): undefined => undefined,
  });
}

async function confirmReportDelete(ctx: ExtensionContext, label: string): Promise<boolean> {
  return ctx.ui.custom<boolean>(
    (_tui, theme, _keybindings, done) =>
      new ConfirmDialog({
        title: "delete report",
        message: `delete "${label}"?`,
        severity: "destructive",
        theme,
        confirmLabel: "delete",
        cancelLabel: "keep",
        confirmValue: true,
        onResult: (result): void => done(result.action === "confirm"),
      }),
    {
      overlay: true,
      overlayOptions: (): ReturnType<typeof resolveModalGeometry> =>
        resolveModalGeometry("normal", {
          columns: process.stdout.columns,
          rows: process.stdout.rows,
        }),
    },
  );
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
        const action = await mountBoard<ReportBoardAction | undefined>(
          ctx,
          (done) => createReportPicker(rows, archivedView, done),
          {
            height: "centered",
            title: archivedView ? "reports (archived)" : "reports",
            legend: reportLegend(archivedView),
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
          const row = rows.find((record) => record.id === action.id);
          if (row === undefined) continue;
          const label = buildReportBoardRows([row], Date.now())[0]?.label ?? "report";
          if (await confirmReportDelete(ctx, label)) {
            writeReports(readStoredReports().filter((record) => record.id !== action.id));
          }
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
