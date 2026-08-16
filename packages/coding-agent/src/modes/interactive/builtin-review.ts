/**
 * Builtin `/review` — a read-only three-dot branch diff (merge-base "PR view"
 * of what `compare` adds over `base`). This is the same flow the optional
 * sypi-checkpoint package registers; the builtin only runs when that package
 * (or any other extension) does not own the `review` command. Review is a
 * core command and remains available without optional packages.
 *
 * Reuses the core review machinery (checkpoint-review.ts + core/tui
 * review-workspace.ts) and never touches the checkpoint shadow repo.
 */
import { type OverlayHost, mountFramedOverlay } from "../../core/tui/overlay.ts";

import {
  AGAINST,
  extractTicket,
  parseReviewArgs,
  prepareReview,
  resolveReviewRefs,
  validateTicket,
  type CommandRunner,
  type ReviewRefusal,
} from "../../core/checkpoint-review.ts";
import {
  orderReviewBranches,
  type ReviewBranch,
  type ReviewDiffOverview,
} from "../../core/review-workspace.ts";
import { ReviewWorkspaceComponent } from "../../core/tui/review-workspace.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import { execCommand } from "../../core/exec.ts";
import type { Theme } from "./theme/theme.ts";

/** Custom-message tag for the model-facing review request (never shown to the user). */
const REVIEW_MESSAGE_TYPE = "sypi.review";

export interface BuiltinReviewHost {
  readonly cwd: string;
  readonly session: AgentSession;
  readonly hasUI: boolean;
  readonly mode: string;
  readonly overlay: OverlayHost;
  readonly atlassianActive: boolean;
  readonly notify: (message: string, level: "info" | "warning" | "error") => void;
  /** Injected git runner for hermetic tests; defaults to a real exec. */
  readonly run?: CommandRunner;
}

async function isGitRepo(run: CommandRunner, cwd: string): Promise<boolean> {
  const result = await run("git", ["-C", cwd, "rev-parse", "--is-inside-work-tree"]);
  return result.code === 0 && result.stdout.trim() === "true";
}

async function listBranches(
  run: CommandRunner,
  cwd: string,
  defaultRef: string | undefined,
): Promise<{ readonly branches: readonly ReviewBranch[]; readonly current: string | undefined }> {
  const head = await run("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"]);
  const current = head.code === 0 && head.stdout.trim() !== "" ? head.stdout.trim() : undefined;
  const listed = await run("git", [
    "-C",
    cwd,
    "branch",
    "--sort=-committerdate",
    "--format=%(refname:short)",
  ]);
  if (listed.code !== 0) return { branches: [], current };
  const names = listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("("));
  return {
    current,
    branches: names.map((ref) => ({ ref, current: ref === current, default: ref === defaultRef })),
  };
}

function parseNumstat(output: string): ReviewDiffOverview["files"] {
  const files: Array<ReviewDiffOverview["files"][number]> = [];
  for (const line of output.split("\n")) {
    const [additions, deletions, path] = line.split("\t");
    if (path === undefined || additions === undefined || deletions === undefined) continue;
    files.push({
      path,
      additions: /^\d+$/.test(additions) ? Number(additions) : 0,
      deletions: /^\d+$/.test(deletions) ? Number(deletions) : 0,
    });
  }
  return files;
}

async function reviewOverview(
  run: CommandRunner,
  cwd: string,
  destination: string,
  source: string,
): Promise<ReviewDiffOverview> {
  const result = await run("git", ["-C", cwd, "diff", "--numstat", `${destination}...${source}`]);
  return { files: result.code === 0 ? parseNumstat(result.stdout) : [], capped: result.code !== 0 };
}

function refusalMessage(invocation: string, refusal: ReviewRefusal): string {
  const passOne = `pass one: /${invocation} <base> ${AGAINST} <compare>`;
  switch (refusal.code) {
    case "no-current-branch":
      return `could not determine the current branch — ${passOne}`;
    case "no-default-branch":
      return `no default branch found (looked for origin/HEAD, main, master) — ${passOne}`;
    case "missing-base":
      return `base branch not found: ${refusal.ref}`;
    case "missing-compare":
      return `compare branch not found: ${refusal.ref}`;
  }
}

async function mountReviewWorkspace(
  host: BuiltinReviewHost,
  run: CommandRunner,
  branches: readonly ReviewBranch[],
  overview: ReviewDiffOverview,
): Promise<
  { readonly destination: string; readonly source: string; readonly ticket?: string } | undefined
> {
  const ordered = orderReviewBranches(branches);
  const controller = mountFramedOverlay<
    { readonly destination: string; readonly source: string; readonly ticket?: string } | undefined
  >(
    host.overlay,
    (tui, theme, _keybindings, done) =>
      new ReviewWorkspaceComponent({
        branches: ordered,
        overview,
        loadOverview: (destination, source) => reviewOverview(run, host.cwd, destination, source),
        requestRender: (): void => tui.requestRender(),
        ticketCapability: {
          trustedProject: false,
          integrationAvailable: host.atlassianActive,
        },
        theme: reviewTheme(theme),
        onDone: done,
      }),
    {
      title: "review branches",
      size: "large",
      legend: () => [
        "tab/click focus · type filter · ↑↓/wheel move · enter/click select/review · esc close",
      ],
      cancelValue: () => undefined,
    },
  );
  return controller.result;
}

function reviewTheme(theme: Theme): {
  readonly accent: (text: string) => string;
  readonly muted: (text: string) => string;
  readonly selected: (text: string) => string;
  readonly added: (text: string) => string;
  readonly removed: (text: string) => string;
  readonly warning: (text: string) => string;
  readonly surface: (text: string, width: number) => string;
} {
  return {
    accent: (text) => theme.fg("accent", text),
    muted: (text) => theme.fg("muted", text),
    selected: (text) => theme.fg("accent", text),
    added: (text) => theme.fg("success", text),
    removed: (text) => theme.fg("error", text),
    warning: (text) => theme.fg("warning", text),
    surface: (text, width) => theme.surface("panelBg", text, width),
  };
}

/** Run the core review command. */
export async function runBuiltinReview(host: BuiltinReviewHost, raw: string): Promise<boolean> {
  const run: CommandRunner =
    host.run ??
    (async (command, args) => {
      const result = await execCommand(command, args, host.cwd);
      return { stdout: result.stdout, stderr: result.stderr, code: result.code };
    });

  if (!(await isGitRepo(run, host.cwd))) {
    host.notify(`review: not a git repository (${host.cwd})`, "error");
    return true;
  }

  const { ticket: rawTicket, rest } = extractTicket(raw);
  let ticket: string | undefined;
  if (rawTicket !== undefined) {
    const invalid = validateTicket(rawTicket);
    if (invalid !== undefined) {
      host.notify(`review: ${invalid}`, "error");
      return true;
    }
    if (!host.atlassianActive) {
      host.notify(
        "review: ticket lookup needs Jira connected - run /atlassian to log in first",
        "error",
      );
      return true;
    }
    ticket = rawTicket.trim().toUpperCase();
  }

  let reviewRefs = parseReviewArgs(rest);
  const rawTokens = rest
    .trim()
    .split(/\s+/)
    .filter((token) => token !== "");
  if (reviewRefs.compare === undefined && rawTokens.length >= 2) {
    host.notify(
      `review: multiple refs need the "${AGAINST}" keyword — did you mean: ` +
        `/review ${rawTokens[0]} ${AGAINST} ${rawTokens.slice(1).join(" ")}?`,
      "error",
    );
    return true;
  }

  // No explicit target → choose both ends in the branch picker modal. Esc cancels.
  if (reviewRefs.compare === undefined && rest.trim() === "" && host.mode === "tui" && host.hasUI) {
    const defaults = await resolveReviewRefs(run, host.cwd, reviewRefs);
    const defaultRef = defaults.kind === "resolved" ? defaults.base : undefined;
    const { branches } = await listBranches(run, host.cwd, defaultRef);
    if (branches.length > 0) {
      const destination = defaults.kind === "resolved" ? defaults.base : undefined;
      const source = defaults.kind === "resolved" ? defaults.compare : undefined;
      const overview =
        destination === undefined || source === undefined
          ? { files: [], capped: false }
          : await reviewOverview(run, host.cwd, destination, source);
      const picked = await mountReviewWorkspace(host, run, branches, overview);
      if (picked === undefined) return true;
      reviewRefs = { base: picked.destination, compare: picked.source };
      ticket = picked.ticket;
    }
  }

  const resolved = await resolveReviewRefs(run, host.cwd, reviewRefs);
  if (resolved.kind === "unresolved") {
    host.notify(`review: ${refusalMessage("review", resolved.refusal)}`, "error");
    return true;
  }
  const prepared = await prepareReview({
    run,
    cwd: host.cwd,
    base: resolved.base,
    compare: resolved.compare,
    ...(ticket === undefined ? {} : { ticket }),
  });
  if (prepared.kind === "refused") {
    host.notify(`review: ${prepared.reason}`, "error");
    return true;
  }
  if (prepared.kind === "empty") {
    host.notify(
      `review: ${prepared.base}...${prepared.compare} — no differences, ` +
        `${prepared.compare} adds nothing over ${prepared.base}`,
      "info",
    );
    return true;
  }

  // Feed the diff to the model invisibly (display:false) and let it write the
  // review. The raw diff never enters the transcript — only the review does.
  await host.session.sendCustomMessage(
    { customType: REVIEW_MESSAGE_TYPE, content: prepared.request, display: false },
    { triggerTurn: true },
  );
  host.notify(
    `review: reviewing ${prepared.base}...${prepared.compare} ` +
      `(what ${prepared.compare} adds over ${prepared.base})`,
    "info",
  );
  return true;
}
