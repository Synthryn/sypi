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
import {
  ActionBar,
  BoardShell,
  buildReportBoardRows,
  buildReportMarkdown,
  ConfirmDialog,
  Form,
  createFormTheme,
  getSelectListTheme,
  isStructuredReportRecord,
  legend,
  mountBoard,
  Picker,
  resolveModalGeometry,
  screenTextSecrets,
  ScrollFrame,
  VERSION,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  appendReport,
  archivedReports,
  openReports,
  readReports,
  readStoredReports,
  writeReports,
} from "@synthryn/sypi-coding-agent/extension-report";
function gitLine(cwd, args) {
  return new Promise((resolve) => {
    execFile("git", [...args], { cwd, timeout: 2000 }, (error, stdout) => {
      resolve(error === null ? stdout.trim() : undefined);
    });
  });
}
async function defaultGit(cwd) {
  const info = {};
  const toplevel = await gitLine(cwd, ["rev-parse", "--show-toplevel"]);
  if (toplevel !== undefined && toplevel !== "") info.repo = basename(toplevel);
  const branch = await gitLine(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== undefined && branch !== "") info.branch = branch;
  return info;
}
function pipeTo(command, args, text) {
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
async function defaultCopy(text) {
  if (process.platform === "darwin") return pipeTo("pbcopy", [], text);
  if (process.platform === "win32") return pipeTo("clip", [], text);
  if (await pipeTo("wl-copy", [], text)) return true;
  return pipeTo("xclip", ["-selection", "clipboard"], text);
}
function whereOf(record) {
  if (record.repo === undefined) return record.cwd;
  return record.branch === undefined ? record.repo : `${record.repo}@${record.branch}`;
}
/** Paste-ready markdown for a batch of reports (oldest first reads as a log). */
export function formatReports(records) {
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
export function formatStoredReports(records) {
  const blocks = records.map((record) =>
    isStructuredReportRecord(record)
      ? buildReportMarkdown(record).trim()
      : formatReports([record])
          .replace(/^# sypi bug reports \(1\)\n\n/, "")
          .trim(),
  );
  return `# sypi reports (${records.length})\n\n${blocks.join("\n\n")}\n`;
}
function byNewest(a, b) {
  return b.createdAt - a.createdAt;
}
function formatReportLine(record) {
  return `${new Date(record.createdAt).toISOString()}  ${record.text}`;
}
function safeContextSource(ctx, git) {
  const source = {
    app: `sypi ${VERSION}`,
    platform: process.platform,
  };
  if (ctx.model?.id !== undefined) source.model = ctx.model.id;
  if (git.repo !== undefined)
    source.repository = git.branch === undefined ? git.repo : `${git.repo}@${git.branch}`;
  return source;
}
const EMPTY_MODAL_LEGEND = () => [""];
const REPORT_FORM_FIELDS = [
  {
    kind: "text",
    key: "details",
    label: "report / what happened",
    initialValue: "",
    placeholder: "describe what happened",
    validate: (value) => {
      if (value.trim() === "") return "write what happened";
      return screenTextSecrets(value) === undefined ? undefined : "remove likely credential";
    },
  },
];
const REPORT_LIST_LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
  regionIdPrefix: "select-item",
};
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
};
const VIEW_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["\r", 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "open",
};
const COPY_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [
    ["y", 0],
    ["c", 0],
  ],
  keyHint: "y/c",
  pointers: ["click"],
  pointerHint: "click",
  action: "copy + archive",
};
const NEW_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["n", 0]],
  keyHint: "n",
  pointers: ["click"],
  pointerHint: "click",
  action: "new",
};
const DELETE_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["d", 0]],
  keyHint: "d",
  pointers: ["click"],
  pointerHint: "click",
  action: "delete",
};
const ARCHIVED_VIEW_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["a", 0]],
  keyHint: "a",
  pointers: ["click"],
  pointerHint: "click",
  action: "archived",
};
const OPEN_VIEW_BINDING = {
  ...ARCHIVED_VIEW_BINDING,
  action: "open",
};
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
};
const OPEN_REPORT_BINDINGS = [
  MOVE_BINDING,
  VIEW_BINDING,
  COPY_BINDING,
  NEW_BINDING,
  DELETE_BINDING,
  ARCHIVED_VIEW_BINDING,
  DISMISS_BINDING,
];
const ARCHIVED_REPORT_BINDINGS = [
  MOVE_BINDING,
  VIEW_BINDING,
  DELETE_BINDING,
  OPEN_VIEW_BINDING,
  DISMISS_BINDING,
];
function reportLegend(archivedView) {
  return legend({ bindings: archivedView ? ARCHIVED_REPORT_BINDINGS : OPEN_REPORT_BINDINGS });
}
export function createReportPicker(records, archivedView, done, listTheme = getSelectListTheme()) {
  const picker = new Picker({
    items: buildReportBoardRows(records, Date.now()),
    selectedIndex: 0,
    theme: listTheme,
    layout: REPORT_LIST_LAYOUT,
    maxVisibleRows: 12,
    legend: false,
    emptyState: archivedView ? "no archived reports" : "no open reports",
    onSelect: ({ value }) => done({ kind: "view", id: value }),
    onCancel: () => done(undefined),
  });
  const selectedRecord = () => {
    const id = picker.getSelection()?.value;
    return id === undefined ? undefined : records.find((record) => record.id === id);
  };
  const controls = new ActionBar({
    actions: [
      ...(archivedView
        ? []
        : [
            {
              id: "copy",
              value: "copy",
              keys: ["y", "c"],
              keyHint: "y/c",
              label: "copy + archive",
            },
            {
              id: "new",
              value: "new",
              keys: ["n"],
              keyHint: "n",
              label: "new report",
            },
          ]),
      {
        id: "delete",
        value: "delete",
        keys: ["d"],
        keyHint: "d",
        label: "delete selected",
        enabled: (record) => record !== undefined,
      },
      {
        id: "toggle",
        value: "toggle",
        keys: ["a"],
        keyHint: "a",
        label: archivedView ? "open reports" : "archived reports",
      },
    ],
    getState: selectedRecord,
    onAction: ({ value, state }) => {
      if (value === "delete") {
        if (state !== undefined) done({ kind: "delete", id: state.id });
        return;
      }
      done({ kind: value });
    },
    onCancel: () => done(undefined),
    regionIdPrefix: "report-action",
    legend: false,
    theme: {
      action: (text) => text,
      focused: (text) => text,
      disabled: (text) => text,
    },
  });
  const shell = new BoardShell({
    body: picker,
    footer: (width, context) => controls.render(width, context),
    childOwnership: "borrowed",
  });
  const actionKeys = new Set(["a", "c", "d", "n", "y"]);
  const handleInput = (data) => {
    if (actionKeys.has(data)) {
      controls.handleInput(data);
      return;
    }
    shell.handleInput(data);
  };
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
      else shell.inputLayer?.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    get pointerPolicy() {
      return shell.inputLayer?.pointerPolicy ?? "full";
    },
    render: (width, context) => shell.render(width, context),
    renderViewport: (width, rows, context) => shell.renderViewport(width, rows, context),
    handleInput,
    invalidate: () => {
      shell.invalidate();
      controls.invalidate();
    },
    dispose: () => {
      shell.dispose();
      controls.dispose();
    },
  };
}
function attachedLine(source) {
  const values = [source.app, source.platform, source.model, source.repository, source.diagnostic];
  const attached = values.filter((value) => value !== undefined);
  return `attached: ${attached.length === 0 ? "none" : attached.join(" · ")}`;
}
async function captureText(ctx, deps) {
  const git = await deps.git(ctx.cwd);
  const source = safeContextSource(ctx, git);
  const text = await mountBoard(
    ctx,
    (done, host) => {
      const fields = [
        {
          ...REPORT_FORM_FIELDS[0],
          description: `${attachedLine(source)} · nothing else leaves this machine — no code, files, prompts, or credentials`,
        },
      ];
      return new Form({
        fields,
        theme: createFormTheme(host),
        requestRender: host.requestRender,
        onSubmit: ({ details }) => done(details),
        onCancel: () => done(undefined),
      });
    },
    {
      height: "centered",
      title: "new report",
      legend: EMPTY_MODAL_LEGEND,
      cancelValue: () => undefined,
      dialog: () => ctx.ui.input("new report", "describe what happened"),
      headless: () => undefined,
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
async function viewReport(ctx, text) {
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
        overflowHint: ({ canScrollUp, canScrollDown }) => {
          if (canScrollUp && canScrollDown) return "more above and below";
          if (canScrollUp) return "more above";
          return canScrollDown ? "more below" : "";
        },
      });
      const handleInput = (data) => {
        if (data === "\u001b" || data === "\r" || data === "\n" || data === "q") {
          done(undefined);
          return;
        }
        scroll.handleInput(data);
      };
      const inputLayer = {
        pointerPolicy: "click-only",
        directPointer: true,
        handleInput: (event) => {
          if (event.type === "key") handleInput(event.data);
          else scroll.inputLayer.handleInput(event);
        },
      };
      return {
        inputLayer,
        get pointerPolicy() {
          return scroll.pointerPolicy;
        },
        render: (width, context) => scroll.render(width, context),
        renderViewport: (width, rows, context) => scroll.renderViewport(width, rows, context),
        invalidate: () => scroll.invalidate(),
        dispose: () => scroll.dispose(),
        handleInput,
      };
    },
    frame: {
      title: "report",
      size: "large",
      legend: VIEW_REPORT_LEGEND,
      cancelValue: () => undefined,
    },
    dialog: async () => undefined,
    headless: () => undefined,
  });
}
async function confirmReportDelete(ctx, label) {
  return ctx.ui.custom(
    (_tui, theme, _keybindings, done) =>
      new ConfirmDialog({
        title: "delete report",
        message: `delete "${label}"?`,
        severity: "destructive",
        theme,
        confirmLabel: "delete",
        cancelLabel: "keep",
        confirmValue: true,
        onResult: (result) => done(result.action === "confirm"),
      }),
    {
      overlay: true,
      overlayOptions: () =>
        resolveModalGeometry("normal", {
          columns: process.stdout.columns,
          rows: process.stdout.rows,
        }),
    },
  );
}
/** Auto-context legacy report; never carries prompts, files, or credentials. */
async function appendLegacy(ctx, git, text) {
  const record = {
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
export function registerReport(api, deps) {
  async function capture(text, ctx) {
    const git = await deps.git(ctx.cwd);
    await appendLegacy(ctx, git, text);
    const count = openReports(readReports()).length;
    ctx.ui.notify(`report filed (${count} open)`, "info");
  }
  api.registerCommand("report", {
    description: "File a bug report on the fly, or open the reports board: /report [<text>]",
    handler: async (args, ctx) => {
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
        const action = await mountBoard(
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
              : `${new Date(row.createdAt).toISOString()} · ${whereOf(row)}${row.model === undefined ? "" : ` · ${row.model}`}${row.version === undefined ? "" : ` · sypi ${row.version}`}${row.platform === undefined ? "" : ` · ${row.platform}`}\n${row.text}`;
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
export default function (api) {
  registerReport(api, { copy: defaultCopy, git: defaultGit });
}
