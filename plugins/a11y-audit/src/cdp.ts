import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Refusal, SEARCH_PATH, type Engine } from "./engine.ts";

export interface PageRun {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly settleMs: number;
  readonly timeoutMs: number;
  /** An expression whose value is text. */
  readonly script: string;
  readonly signal: AbortSignal;
}

const STARTUP_MS = 10_000;
const GRACE_MS = 2000;
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

/** A DevTools protocol connection over the browser's WebSocket. */
class Cdp {
  private next = 0;
  private readonly pending = new Map<
    number,
    { resolve(value: Record<string, unknown>): void; reject(error: Error): void }
  >();
  private readonly waiting: { event: string; session: string; done(): void }[] = [];
  onEvent: (message: Message) => void = () => undefined;

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.id !== undefined) {
        const call = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) call?.reject(new Error(message.error.message ?? "protocol error"));
        else call?.resolve(message.result ?? {});
        return;
      }
      this.onEvent(message);
      for (const wait of this.waiting.splice(0))
        if (wait.event === message.method && wait.session === (message.sessionId ?? ""))
          wait.done();
        else this.waiting.push(wait);
    });
    socket.addEventListener("close", () =>
      this.fail(new Error("the browser closed the connection")),
    );
  }

  static open(url: string): Promise<Cdp> {
    const { promise, resolve, reject } = Promise.withResolvers<Cdp>();
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => resolve(new Cdp(socket)), { once: true });
    socket.addEventListener("error", () => reject(new Error("could not reach the browser")), {
      once: true,
    });
    return promise;
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<Record<string, unknown>> {
    const id = ++this.next;
    const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
    this.pending.set(id, { resolve, reject });
    this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    return promise;
  }

  /** Resolves true when the event arrives, false after `ms`. */
  event(event: string, session: string, ms: number): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => resolve(false), ms);
    this.waiting.push({
      event,
      session,
      done: () => {
        clearTimeout(timer);
        resolve(true);
      },
    });
    return promise;
  }

  close() {
    this.socket.close();
  }

  private fail(error: Error) {
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
  }
}

/** The DevTools address the browser wrote into its profile folder, once it listens. */
async function address(profile: string, ended: () => boolean): Promise<string> {
  for (const deadline = Date.now() + STARTUP_MS; Date.now() < deadline && !ended(); await sleep(50))
    try {
      const [port, path] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n");
      if (port && path) return `ws://127.0.0.1:${port}${path}`;
    } catch {
      // Not written yet.
    }
  throw new Error(ended() ? "ended before it was ready" : "did not start in time");
}

/** Opens a page in a headless browser with a throwaway profile, waits for it, and returns what the script evaluates to. */
export async function evaluateInPage(engine: Engine, run: PageRun): Promise<string> {
  const profile = mkdtempSync(join(tmpdir(), "sypi-a11y-audit-"));
  const child = spawn(
    engine.executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--mute-audio",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--window-size=${run.width},${run.height}`,
      "about:blank",
    ],
    {
      stdio: ["ignore", "ignore", "pipe"],
      // A made-up HOME hangs Chrome on macOS; the throwaway --user-data-dir keeps the real profile out of it.
      env: { HOME: homedir(), PATH: process.env["PATH"] ?? SEARCH_PATH },
      detached: true,
    },
  );
  let output = "";
  child.stderr.on("data", (bytes: Buffer) => {
    output = (output + bytes.toString("utf8")).slice(-1024);
  });
  let ended = false;
  const exited = new Promise<void>((done) =>
    child.once("close", () => {
      ended = true;
      done();
    }),
  );
  child.once("error", (error) => {
    output = error.message;
    ended = true;
  });
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  let reason = "";
  const stop = (why: string) => {
    reason = why;
    kill("SIGTERM");
    setTimeout(() => kill("SIGKILL"), GRACE_MS).unref();
  };
  const timer = setTimeout(() => stop("took too long"), run.timeoutMs + STARTUP_MS);
  const onAbort = () => stop("was cancelled");
  run.signal.addEventListener("abort", onAbort, { once: true });
  let cdp: Cdp | undefined;
  try {
    cdp = await Cdp.open(await address(profile, () => ended));
    const target = await cdp.send("Target.createTarget", { url: "about:blank" });
    const attached = await cdp.send("Target.attachToTarget", {
      targetId: target["targetId"],
      flatten: true,
    });
    const session = String(attached["sessionId"]);
    const page = cdp;
    // A dialog would hold the page still; dismiss it.
    page.onEvent = (message) => {
      if (message.method === "Page.javascriptDialogOpening")
        void page
          .send("Page.handleJavaScriptDialog", { accept: false }, session)
          .catch(() => undefined);
    };
    await page.send("Page.enable", {}, session);
    await page.send(
      "Emulation.setDeviceMetricsOverride",
      { width: run.width, height: run.height, deviceScaleFactor: 1, mobile: false },
      session,
    );
    const loaded = page.event("Page.loadEventFired", session, Math.max(1000, run.timeoutMs / 2));
    const navigation = await page.send("Page.navigate", { url: run.url }, session);
    if (typeof navigation["errorText"] === "string")
      throw new Refusal(`The page could not be loaded: ${navigation["errorText"]}.`);
    await loaded;
    await sleep(run.settleMs);
    const evaluated = await page.send(
      "Runtime.evaluate",
      { expression: run.script, returnByValue: true },
      session,
    );
    if (evaluated["exceptionDetails"] !== undefined)
      throw new Refusal(
        "The page could not be examined: the rules engine was stopped by the page.",
      );
    const value = (evaluated["result"] as { value?: unknown } | undefined)?.value;
    if (typeof value !== "string") throw new Refusal("The page gave no result.");
    return value;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const why = reason || String(error instanceof Error ? error.message : error);
    const last = output.trim().split("\n").at(-1)?.slice(0, 200);
    throw new Refusal(`${engine.name} ${why}.${last ? ` ${last}` : ""}`);
  } finally {
    clearTimeout(timer);
    run.signal.removeEventListener("abort", onAbort);
    cdp?.close();
    if (!ended) stop(reason || "finished");
    await Promise.race([exited, sleep(GRACE_MS * 2)]);
    // Helper processes outlive the main one and keep writing the profile; stop the whole group first.
    kill("SIGKILL");
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // A straggler under load keeps writing; the result in hand is still good, and /tmp is swept by the OS.
    }
  }
}
