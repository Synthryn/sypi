import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { globMatcher, type Settings } from "./config.ts";
import { choose, DEFAULT_PATH, outsideProject, type Plan } from "./detect.ts";
import { unifiedDiff } from "./diff.ts";

type Status = "formatted" | "unchanged" | "failed" | "skipped";

export interface FileResult {
  /** Workspace-relative, `/` separators. */
  readonly path: string;
  readonly status: Status;
  readonly tool: string;
  /** Why it failed or was skipped; empty otherwise. */
  readonly detail: string;
  readonly diff: string;
  readonly added: number;
  readonly removed: number;
}

export interface Report {
  readonly results: readonly FileResult[];
  readonly at: number;
}

const CONCURRENCY = 4;

/** `path` as a real path inside `root`, or undefined when it points elsewhere or does not exist. */
export function inside(root: string, path: string): string | undefined {
  try {
    const real = realpathSync(isAbsolute(path) ? path : resolve(root, path));
    const base = realpathSync(root);
    return real === base || real.startsWith(base + sep) ? real : undefined;
  } catch {
    return undefined;
  }
}

export const digest = (path: string): string | null => {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return null;
  }
};

const searchPath = (root: string): string[] =>
  `${process.env["PATH"] ?? ""}${delimiter}${DEFAULT_PATH}`
    .split(delimiter)
    .filter((dir) => outsideProject(dir, root));

/** The fixed environment a formatter gets: not the runtime's, so credentials are not inherited. */
export function formatterEnv(root: string): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [dirname(process.execPath), ...searchPath(root)].join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    CI: "1",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
}

interface Exit {
  readonly code: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
}

function execute(plan: Plan, cwd: string, signal: AbortSignal): Promise<Exit> {
  const { promise, resolve: done } = Promise.withResolvers<Exit>();
  const [program, ...args] = plan.argv;
  let stderr = "";
  const child = spawn(program ?? "", args, {
    cwd,
    env: formatterEnv(cwd),
    stdio: ["ignore", "ignore", "pipe"],
    shell: false,
  });
  const stop = () => child.kill("SIGKILL");
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < 4000) stderr += chunk.toString("utf8");
  });
  child.on("error", (error) => {
    signal.removeEventListener("abort", stop);
    done({ code: null, stderr: error.message, timedOut: false });
  });
  child.on("close", (code) => {
    signal.removeEventListener("abort", stop);
    done({ code, stderr: stderr.slice(0, 4000), timedOut: signal.aborted });
  });
  return promise;
}

const firstLine = (text: string): string =>
  (
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  ).slice(0, 200);

/** Formats one file in place and reports what changed. Never throws: a problem is a `failed` result. */
async function formatOne(
  root: string,
  file: string,
  config: Settings,
  signal: AbortSignal,
  search: string,
): Promise<FileResult> {
  const path = relative(root, file).split(sep).join("/");
  const result = (
    status: Status,
    tool: string,
    detail = "",
    change = { diff: "", added: 0, removed: 0 },
  ): FileResult => ({
    path,
    status,
    tool,
    detail,
    ...change,
  });
  let before: string;
  try {
    const size = statSync(file).size;
    if (size > config.maxFileBytes)
      return result("skipped", "", `larger than ${config.maxFileBytes} bytes`);
    before = readFileSync(file, "utf8");
  } catch (error) {
    return result("skipped", "", `unreadable: ${firstLine(String(error))}`);
  }
  if (before.includes("\0")) return result("skipped", "", "binary file");
  const choice = choose(file, root, config, search);
  if (choice.kind === "skip") return result("skipped", "", choice.why);
  const { plan } = choice;
  const exit = await execute(plan, root, signal);
  if (exit.timedOut) return result("failed", plan.tool, "timed out");
  if (exit.code !== 0)
    return result("failed", plan.tool, firstLine(exit.stderr) || `exited with code ${exit.code}`);
  let after: string;
  try {
    after = readFileSync(file, "utf8");
  } catch (error) {
    return result("failed", plan.tool, `unreadable afterwards: ${firstLine(String(error))}`);
  }
  if (after === before) return result("unchanged", plan.tool);
  return result("formatted", plan.tool, "", unifiedDiff(path, before, after));
}

/**
 * Formats `files` (absolute paths) with the formatter each one maps to, a few at a time, all within
 * `deadlineMs` (each run also within the `timeoutSeconds` setting). Files the settings ignore never
 * run; the first `maxFiles` are formatted and the rest reported as skipped.
 */
export async function formatFiles(
  root: string,
  files: readonly string[],
  config: Settings,
  deadlineMs: number,
  outer?: AbortSignal,
): Promise<Report> {
  const ignored = config.ignore.map(globMatcher);
  const wanted = files.filter((file) => {
    const path = relative(root, file).split(sep).join("/");
    return !ignored.some((match) => match(path));
  });
  const end = Date.now() + deadlineMs;
  // Each run has its own timeout, and none outlives the batch's deadline.
  const limit = () =>
    AbortSignal.any([
      AbortSignal.timeout(Math.max(1, Math.min(config.timeoutSeconds * 1000, end - Date.now()))),
      ...(outer ? [outer] : []),
    ]);
  const search = searchPath(root).join(delimiter);
  const results: FileResult[] = [];
  let next = 0;
  const worker = async () => {
    for (let at = next++; at < wanted.length; at = next++) {
      const file = wanted[at] as string;
      results[at] =
        at >= config.maxFiles
          ? {
              path: relative(root, file).split(sep).join("/"),
              status: "skipped",
              tool: "",
              detail: `over the limit of ${config.maxFiles} files per run`,
              diff: "",
              added: 0,
              removed: 0,
            }
          : await formatOne(root, file, config, limit(), search);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, wanted.length) }, worker));
  return { results, at: Date.now() };
}
