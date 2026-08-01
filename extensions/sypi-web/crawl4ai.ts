/**
 * The optional, key-free power backend. Lifecycle: the Python venv + headless
 * Chromium under `<state>/web/crawl4ai` provision after first-use human
 * approval (single-flight, disk only, nothing runs). The crawler
 * process then spawns lazily on that same call, reaped after an idle TTL and
 * on `session_shutdown`, never a daemon. The default fetch/search tier never
 * touches any of this.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { agentDir } from "../../core/paths.ts";
import type { PageResult } from "./content.ts";
import { capChars, htmlToMarkdown, squeezeText } from "./markdown.ts";
import { DDG_ENDPOINT, parseDdgHtml, type SearchItem } from "./search.ts";
import { assertResolvedAllowed, assertUrlAllowed, SsrfError, type WebIO } from "../../core/ssrf.ts";

// ---------------------------------------------------------------------------
// Paths + installed check (all under global state, never a repo)
// ---------------------------------------------------------------------------

export interface Crawl4aiPaths {
  /** `<state>/web/crawl4ai`: everything Crawl4AI lives here. */
  root: string;
  venv: string;
  /** The venv's Python binary. */
  python: string;
  /** The venv's `crawl4ai-setup` console script (installs Playwright Chromium). */
  setup: string;
  /** Written only after the package and browser setup both succeed. */
  ready: string;
  /** The line-delimited-JSON crawler server script, written at spawn time. */
  server: string;
}

export function crawl4aiPaths(): Crawl4aiPaths {
  // Path discovery is used before the consent prompt, so it must not create state.
  const root = join(agentDir(), "web", "crawl4ai");
  const venv = join(root, "venv");
  return {
    root,
    venv,
    python: join(venv, "bin", "python"),
    setup: join(venv, "bin", "crawl4ai-setup"),
    ready: join(root, "ready"),
    server: join(root, "server.py"),
  };
}

/** Platforms with the tested POSIX venv layout used by this optional backend. */
export function crawl4aiPlatformRefusal(
  platformName: NodeJS.Platform = platform(),
): string | undefined {
  if (platformName === "darwin" || platformName === "linux") return undefined;
  if (platformName === "win32") {
    return "crawl4ai is not supported on Windows yet — use the built-in plain web backend";
  }
  return `crawl4ai is not supported on ${platformName} — use the built-in plain web backend`;
}

/** Installed only after Python, setup command, and successful browser setup exist. */
export function crawl4aiInstalled(): boolean {
  if (crawl4aiPlatformRefusal() !== undefined) return false;
  const paths = crawl4aiPaths();
  return existsSync(paths.python) && existsSync(paths.setup) && existsSync(paths.ready);
}

// ---------------------------------------------------------------------------
// Human-approved provisioner (venv + browser, run inline on first use, NO keys)
// ---------------------------------------------------------------------------

/** Exec seam: `pi.exec` in production, a recording fake in tests. */
export type ExecLike = (
  command: string,
  args: string[],
  options?: { timeout?: number },
) => Promise<{ stdout: string; stderr: string; code: number }>;

/** Provision seam: build the venv + browser. Default `runCrawl4aiInstall`. */
export type Provisioner = (
  exec: ExecLike,
  paths: Crawl4aiPaths,
  notify: (message: string) => void,
) => Promise<void>;

/** Every requirement shown before this optional backend writes or downloads. */
export const CRAWL4AI_REQUIREMENTS = [
  "Python 3 must be available on PATH",
  "a local Python virtual environment is created",
  "pip downloads and installs the Crawl4AI package",
  "crawl4ai-setup downloads Playwright Chromium",
  "network access and disk space are required",
  "the install commands run with your user privileges",
] as const;

/** Complete, backend-scoped disclosure presented for one materialization attempt. */
export interface Crawl4aiDisclosure {
  readonly backend: "crawl4ai";
  readonly installDir: string;
  readonly requirements: readonly string[];
}

/** Explicit acceptance of the exact disclosure presented for this attempt. */
export interface Crawl4aiConsent {
  readonly disclosure: Crawl4aiDisclosure;
  readonly accepted: true;
}

/** Human approval before any Crawl4AI probe, write, download, or spawn. */
export type ProvisionApproval = (
  disclosure: Crawl4aiDisclosure,
) => Promise<Crawl4aiConsent | undefined>;

export function crawl4aiDisclosure(paths: Crawl4aiPaths): Crawl4aiDisclosure {
  return {
    backend: "crawl4ai",
    installDir: paths.root,
    requirements: CRAWL4AI_REQUIREMENTS,
  };
}

function matchesDisclosure(
  consent: Crawl4aiConsent | undefined,
  disclosure: Crawl4aiDisclosure,
): boolean {
  if (consent?.accepted !== true) return false;
  const accepted = consent.disclosure;
  return (
    accepted.backend === disclosure.backend &&
    accepted.installDir === disclosure.installDir &&
    accepted.requirements.length === disclosure.requirements.length &&
    accepted.requirements.every(
      (requirement, index) => requirement === disclosure.requirements[index],
    )
  );
}

function tail(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= 400 ? trimmed : `…${trimmed.slice(-400)}`;
}

/**
 * Build the Crawl4AI venv + headless browser: python3 -m venv → pip install
 * crawl4ai → crawl4ai-setup (Playwright Chromium). Everything lands under
 * `paths.root`; nothing is started. Throws with the failing step's stderr.
 */
export async function runCrawl4aiInstall(
  exec: ExecLike,
  paths: Crawl4aiPaths,
  notify: (message: string) => void,
): Promise<void> {
  const platformRefusal = crawl4aiPlatformRefusal();
  if (platformRefusal !== undefined) throw new Error(platformRefusal);
  // Invalidate prior success before repair; only final browser success restores it.
  rmSync(paths.ready, { force: true });
  let python: string | undefined;
  for (const candidate of ["python3", "python"]) {
    try {
      const probe = await exec(candidate, ["--version"]);
      if (probe.code === 0) {
        python = candidate;
        break;
      }
    } catch {
      // candidate missing entirely, try the next one
    }
  }
  if (python === undefined) {
    throw new Error("Crawl4AI needs Python 3 on PATH (neither python3 nor python found)");
  }
  mkdirSync(paths.root, { recursive: true });
  notify(`building Python venv at ${paths.venv} …`);
  const venv = await exec(python, ["-m", "venv", paths.venv], { timeout: 120_000 });
  if (venv.code !== 0) throw new Error(`venv creation failed: ${tail(venv.stderr)}`);
  notify("installing crawl4ai into the venv (pip, may take a few minutes) …");
  const pip = await exec(paths.python, ["-m", "pip", "install", "--quiet", "crawl4ai"], {
    timeout: 900_000,
  });
  if (pip.code !== 0) throw new Error(`pip install crawl4ai failed: ${tail(pip.stderr)}`);
  notify("installing the headless browser (crawl4ai-setup → Playwright Chromium) …");
  const setup = await exec(paths.setup, [], { timeout: 900_000 });
  if (setup.code !== 0) throw new Error(`crawl4ai-setup failed: ${tail(setup.stderr)}`);
  // A ready marker distinguishes a complete setup from an interrupted venv/pip install.
  writeFileSync(paths.ready, "");
  notify("Crawl4AI installed — disk only; nothing runs until a Crawl4AI-tier call");
}

// ---------------------------------------------------------------------------
// Lazy crawler process: line-delimited JSON over stdio, idle-TTL reaped
// ---------------------------------------------------------------------------

/**
 * The crawler server: one JSON request per stdin line (`{id, url}`), one JSON
 * response per stdout line. Each crawl opens and closes its own
 * AsyncWebCrawler, so Chromium only runs DURING a crawl; between calls the
 * warm process holds no browser.
 */
export const SERVER_PY = `import asyncio
import json
import sys


async def crawl(url):
    from crawl4ai import AsyncWebCrawler, CacheMode, CrawlerRunConfig
    async with AsyncWebCrawler() as crawler:
        return await crawler.arun(url=url, config=CrawlerRunConfig(cache_mode=CacheMode.BYPASS))


for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    request_id = 0
    try:
        request = json.loads(raw)
        request_id = request.get("id", 0)
        result = asyncio.run(crawl(request["url"]))
        response = {
            "id": request_id,
            "ok": bool(getattr(result, "success", False)),
            "markdown": str(getattr(result, "markdown", "") or ""),
            "html": str(getattr(result, "html", "") or ""),
            "status": int(getattr(result, "status_code", 0) or 0),
            "error": str(getattr(result, "error_message", "") or ""),
        }
    except Exception as exc:
        response = {"id": request_id, "ok": False, "markdown": "", "html": "", "status": 0, "error": str(exc)}
    sys.stdout.write(json.dumps(response) + "\\n")
    sys.stdout.flush()
`;

/**
 * A fatal spawn/stream failure the caller must surface rather than crash on:
 * a missing venv python (spawn ENOENT / broken venv), a broken pipe mid-crawl,
 * etc. Reported in place of an uncaught child-process 'error' event.
 */
export class Crawl4aiUnavailableError extends Error {}

/** Minimal process handle; the default is a real child, tests fake it. */
export interface Crawl4aiProc {
  send(line: string): void;
  onLine(handler: (line: string) => void): void;
  onExit(handler: () => void): void;
  /** Fatal spawn/stream failure: the caller must settle any pending crawl. */
  onError(handler: (error: Error) => void): void;
  kill(): void;
}

export type Crawl4aiSpawner = () => Crawl4aiProc;

/** Spawn the real crawler: write the server script, run it with the venv python. */
export function defaultSpawner(): Crawl4aiProc {
  const paths = crawl4aiPaths();
  mkdirSync(paths.root, { recursive: true });
  writeFileSync(paths.server, SERVER_PY);
  const child = spawn(paths.python, [paths.server], { stdio: ["pipe", "pipe", "pipe"] });
  const lineHandlers: Array<(line: string) => void> = [];
  let errorHandler: ((error: Error) => void) | undefined;
  let failure: Error | undefined;
  // Any spawn/stream failure makes the crawler unusable: record the first one
  // and fail closed: a reported error the caller can reject with, never an
  // uncaught process 'error' event that would crash the host.
  const fail = (error: Crawl4aiUnavailableError): void => {
    if (failure !== undefined) return;
    failure = error;
    errorHandler?.(error);
  };
  // spawn ENOENT (missing venv python / broken venv) emits 'error' with no
  // 'exit'; WITHOUT this listener Node rethrows it as an uncaught exception.
  child.on("error", (error) => {
    const missing = "code" in error && error.code === "ENOENT";
    const cause = missing
      ? `${paths.python} not found — the crawl4ai venv is missing or broken`
      : error.message;
    fail(new Crawl4aiUnavailableError(`crawl4ai unavailable: ${cause}`));
  });
  // A stream 'error' (broken pipe / EPIPE mid-crawl) must not bubble uncaught.
  const onStreamError = (error: Error): void => {
    fail(new Crawl4aiUnavailableError(`crawl4ai unavailable: ${error.message}`));
  };
  child.stdin?.on("error", onStreamError);
  child.stdout?.on("error", onStreamError);
  child.stderr?.on("error", onStreamError);
  let buffer = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      for (const handler of lineHandlers) handler(line);
      newline = buffer.indexOf("\n");
    }
  });
  return {
    send: (line) => {
      if (failure !== undefined) return;
      try {
        child.stdin?.write(`${line}\n`);
      } catch (error) {
        // Synchronous EPIPE on an already-dead pipe; route it through fail().
        fail(new Crawl4aiUnavailableError(`crawl4ai unavailable: ${String(error)}`));
      }
    },
    onLine: (handler) => {
      lineHandlers.push(handler);
    },
    onExit: (handler) => {
      child.on("exit", handler);
    },
    onError: (handler) => {
      errorHandler = handler;
      if (failure !== undefined) handler(failure);
    },
    kill: () => {
      child.kill();
    },
  };
}

export interface CrawlResult {
  ok: boolean;
  markdown: string;
  html: string;
  status: number;
  error: string;
}

export const DEFAULT_IDLE_TTL_MS = 300_000;

export interface Crawl4aiManagerOptions {
  spawner?: Crawl4aiSpawner;
  idleTtlMs?: number;
  isInstalled?: () => boolean;
  provision?: Provisioner;
  platformRefusal?: () => string | undefined;
}

interface Waiter {
  resolve: (result: CrawlResult) => void;
  reject: (error: Error) => void;
}

/**
 * Owns the crawler's lifecycle: lazy spawn on first use, request/response
 * correlation by id, idle-TTL reaping, and explicit shutdown (wired to
 * `session_shutdown`). Never spawns unless a Crawl4AI-tier call arrives.
 */
export class Crawl4aiManager {
  private proc: Crawl4aiProc | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Waiter>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private provisioning: Promise<void> | undefined;
  private readonly spawner: Crawl4aiSpawner;
  private readonly idleTtlMs: number;
  private readonly isInstalled: () => boolean;
  private readonly provision: Provisioner;
  private readonly platformRefusal: () => string | undefined;

  constructor(options?: Crawl4aiManagerOptions) {
    this.spawner = options?.spawner ?? defaultSpawner;
    this.idleTtlMs = options?.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.isInstalled = options?.isInstalled ?? crawl4aiInstalled;
    this.provision = options?.provision ?? runCrawl4aiInstall;
    this.platformRefusal = options?.platformRefusal ?? crawl4aiPlatformRefusal;
  }

  get running(): boolean {
    return this.proc !== undefined;
  }

  /**
   * True when the venv + browser are provisioned. Tiered escalation consults
   * this to decide whether the headless-browser tier is available WITHOUT
   * triggering a (heavy) inline provision on a plain default fetch.
   */
  get installed(): boolean {
    return this.isInstalled();
  }

  /**
   * Ensure the venv + headless browser exist after a human approves the
   * download. Concurrent callers share both the approval and provisioning
   * promise; a refusal or failure clears it so a later explicit attempt can retry.
   */
  async ensureProvisioned(
    exec: ExecLike,
    notify: (message: string) => void,
    approve: ProvisionApproval,
  ): Promise<void> {
    if (this.isInstalled()) return;
    if (this.provisioning === undefined) {
      const paths = crawl4aiPaths();
      const disclosure = crawl4aiDisclosure(paths);
      this.provisioning = (async (): Promise<void> => {
        const refusal = this.platformRefusal();
        if (refusal !== undefined) throw new Error(refusal);
        if (!matchesDisclosure(await approve(disclosure), disclosure)) {
          throw new Error(
            "crawl4ai installation requires explicit acceptance - the built-in plain web backend remains available",
          );
        }
        notify("provisioning crawl4ai (one-time, ~2-3 min)…");
        await this.provision(exec, paths, notify);
      })()
        .catch((error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(
            `crawl4ai provisioning failed: ${detail} (install dir: ${paths.root}; ` +
              "the next crawl4ai call retries)",
          );
        })
        .finally(() => {
          this.provisioning = undefined;
        });
    }
    await this.provisioning;
  }

  /** Crawl one URL, spawning the crawler lazily on this first-tier call. */
  async crawl(url: string, signal?: AbortSignal): Promise<CrawlResult> {
    if (!this.isInstalled()) {
      throw new Error(
        "crawl4ai backend selected but not provisioned — provisioning runs " +
          "automatically on the first crawl4ai call (a local Python venv + headless " +
          `Chromium under ${crawl4aiPaths().root}, disk-only until used, no API keys). ` +
          "Or drop web.fetchBackend/web.searchBackend from the profile to use the " +
          "built-in key-free default.",
      );
    }
    const proc = this.ensureProc();
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const id = this.nextId;
    this.nextId += 1;
    try {
      return await new Promise<CrawlResult>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        if (signal !== undefined) {
          signal.addEventListener(
            "abort",
            () => {
              if (this.pending.delete(id)) reject(new Error("crawl aborted"));
            },
            { once: true },
          );
        }
        proc.send(JSON.stringify({ id, url }));
      });
    } finally {
      this.pending.delete(id);
      this.scheduleReap();
    }
  }

  /** Kill the crawler (idle reap, session_shutdown) and fail anything pending. */
  shutdown(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const proc = this.proc;
    this.proc = undefined;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const waiter of waiting) waiter.reject(new Error("crawl4ai crawler shut down"));
    proc?.kill();
  }

  private ensureProc(): Crawl4aiProc {
    if (this.proc !== undefined) return this.proc;
    const proc = this.spawner();
    proc.onLine((line) => {
      this.handleLine(line);
    });
    proc.onExit(() => {
      if (this.proc === proc) this.proc = undefined;
      if (this.idleTimer !== undefined) {
        clearTimeout(this.idleTimer);
        this.idleTimer = undefined;
      }
      const waiting = [...this.pending.values()];
      this.pending.clear();
      for (const waiter of waiting) waiter.reject(new Error("crawl4ai crawler exited"));
    });
    // Spawn ENOENT / broken venv / stream failure: the crawler never produced
    // output, so 'exit' may never fire; reject anything pending on the error.
    proc.onError((error) => {
      if (this.proc === proc) this.proc = undefined;
      if (this.idleTimer !== undefined) {
        clearTimeout(this.idleTimer);
        this.idleTimer = undefined;
      }
      const waiting = [...this.pending.values()];
      this.pending.clear();
      for (const waiter of waiting) waiter.reject(error);
    });
    this.proc = proc;
    return proc;
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return; // stray non-JSON output (warnings etc.), ignore
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const record = parsed as Record<string, unknown>;
    const id = record["id"];
    if (typeof id !== "number") return;
    const waiter = this.pending.get(id);
    if (waiter === undefined) return;
    this.pending.delete(id);
    waiter.resolve({
      ok: record["ok"] === true,
      markdown: typeof record["markdown"] === "string" ? record["markdown"] : "",
      html: typeof record["html"] === "string" ? record["html"] : "",
      status: typeof record["status"] === "number" ? record["status"] : 0,
      error: typeof record["error"] === "string" ? record["error"] : "",
    });
  }

  private scheduleReap(): void {
    if (this.proc === undefined || this.pending.size > 0) return;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    const timer = setTimeout(() => {
      this.shutdown();
    }, this.idleTtlMs);
    timer.unref();
    this.idleTimer = timer;
  }
}

// ---------------------------------------------------------------------------
// Crawl4AI-tier backends (same SSRF policy up front; see caveat below)
// ---------------------------------------------------------------------------

/**
 * Fetch via the crawler. The SSRF policy runs BEFORE the URL reaches the
 * browser; redirects followed inside the headless browser cannot be
 * re-validated per hop, which is why Crawl4AI stays opt-in.
 */
export async function crawl4aiFetchPage(
  rawUrl: string,
  maxChars: number,
  io: WebIO,
  crawler: Crawl4aiManager,
  signal?: AbortSignal,
): Promise<PageResult> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError(`blocked: "${rawUrl}" is not a valid absolute URL`);
  }
  assertUrlAllowed(url);
  await assertResolvedAllowed(url, io.resolve);
  const result = await crawler.crawl(url.toString(), signal);
  if (!result.ok) {
    const detail = result.error === "" ? "" : `: ${result.error}`;
    throw new Error(`crawl4ai could not fetch ${url.toString()}${detail}`);
  }
  const body =
    result.markdown.trim() === "" ? htmlToMarkdown(result.html) : squeezeText(result.markdown);
  const capped = capChars(body, maxChars);
  return {
    url: url.toString(),
    status: result.status,
    contentType: "html",
    markdown: `${url.toString()}\n\n${capped.text}`,
    truncated: capped.truncated,
    totalChars: capped.totalChars,
  };
}

/** Crawl4AI-driven SERP: render the DDG HTML endpoint in the browser, parse it. */
export async function crawl4aiSearch(
  query: string,
  limit: number,
  io: WebIO,
  crawler: Crawl4aiManager,
  signal?: AbortSignal,
): Promise<SearchItem[]> {
  const target = new URL(`${DDG_ENDPOINT}?q=${encodeURIComponent(query)}`);
  assertUrlAllowed(target);
  await assertResolvedAllowed(target, io.resolve);
  const result = await crawler.crawl(target.toString(), signal);
  if (!result.ok) {
    const detail = result.error === "" ? "" : `: ${result.error}`;
    throw new Error(`crawl4ai search failed${detail}`);
  }
  return parseDdgHtml(result.html, limit);
}
