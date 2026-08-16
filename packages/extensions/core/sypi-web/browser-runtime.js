import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserRuntimeDefinition } from "./browser-catalog.js";
import { BrowserRuntimeManager } from "./browser-install.js";
import { MAX_FETCH_BYTES, renderHtmlPage, USER_AGENT } from "./content.js";
import { resolvePublicTarget } from "./guard.js";
import { startBrowserProxy } from "./browser-proxy.js";
const PROCESS_TIMEOUT_MS = 45_000;
const PROCESS_KILL_GRACE_MS = 2_000;
const STDERR_LIMIT = 64 * 1024;
const BROWSER_ENVIRONMENT_KEYS = new Set([
  "DISPLAY",
  "HOME",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "PATH",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
  "WAYLAND_DISPLAY",
  "WINDIR",
  "XDG_RUNTIME_DIR",
]);
function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : new Error("browser fetch cancelled");
}
function browserEnvironment(environment) {
  const restricted = {};
  for (const [key, value] of Object.entries(environment)) {
    if (value !== undefined && BROWSER_ENVIRONMENT_KEYS.has(key.toUpperCase())) {
      restricted[key] = value;
    }
  }
  return restricted;
}
function chromiumArguments(url, proxy, profile) {
  return [
    "--headless",
    "--disable-gpu",
    "--dump-dom",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-sync",
    "--metrics-recording-only",
    "--disable-quic",
    "--disable-features=MediaRouter,OptimizationHints,AutofillServerCommunication",
    "--blink-settings=imagesEnabled=false",
    `--proxy-server=${proxy}`,
    "--proxy-bypass-list=<-loopback>",
    `--user-agent=${USER_AGENT}`,
    url,
  ];
}
function lightpandaArguments(url, proxy) {
  return [
    "fetch",
    "--dump",
    "html",
    "--wait-ms",
    "3000",
    "--terminate-ms",
    "40000",
    "--disable-subframes",
    "--disable-workers",
    "--block-private-networks",
    "--http-proxy",
    proxy,
    "--http-max-response-size",
    String(MAX_FETCH_BYTES),
    "--http-connect-timeout",
    "10000",
    "--http-timeout",
    "30000",
    "--log-level",
    "error",
    "--user-agent",
    USER_AGENT,
    url,
  ];
}
export function browserSpawnSpec(id, url, proxy, profile, environment = process.env) {
  const runtime = browserRuntimeDefinition(id);
  const restrictedEnvironment = browserEnvironment(environment);
  if (runtime.engine === "chromium") {
    return { args: chromiumArguments(url, proxy, profile), environment: restrictedEnvironment };
  }
  if (runtime.engine === "lightpanda") {
    return {
      args: lightpandaArguments(url, proxy),
      environment: { ...restrictedEnvironment, LIGHTPANDA_DISABLE_TELEMETRY: "true" },
    };
  }
  throw new Error(`browser runtime ${id} does not expose a secure one-shot fetch mode`);
}
function stderrSuffix(stderr) {
  const compact = stderr.trim().replace(/\s+/gu, " ");
  return compact === "" ? "" : `: ${compact}`;
}
function collectProcess(child, signal, active) {
  return new Promise((resolve, reject) => {
    if (child.stdout === null || child.stderr === null) {
      reject(new Error("browser process did not expose output streams"));
      return;
    }
    let stdout = "";
    let stdoutBytes = 0;
    let stderr = "";
    let settled = false;
    let requestedFailure;
    let killTimer;
    active.add(child);
    const timer = setTimeout(() => {
      stop(new Error(`browser fetch timed out after ${PROCESS_TIMEOUT_MS}ms`));
    }, PROCESS_TIMEOUT_MS);
    timer.unref?.();
    const onAbort = () => {
      stop(abortError(signal));
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      signal?.removeEventListener("abort", onAbort);
      active.delete(child);
      if (error === undefined) resolve(stdout);
      else reject(error);
    };
    const stop = (error) => {
      if (requestedFailure !== undefined || settled) return;
      requestedFailure = error;
      clearTimeout(timer);
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), PROCESS_KILL_GRACE_MS);
      killTimer.unref?.();
    };
    if (signal?.aborted === true) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => {
      if (settled) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_FETCH_BYTES) {
        stop(new Error(`browser output exceeded ${MAX_FETCH_BYTES} bytes`));
        return;
      }
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length >= STDERR_LIMIT) return;
      stderr += chunk.toString("utf8", 0, STDERR_LIMIT - stderr.length);
    });
    child.once("error", (error) => finish(new Error(`browser could not start: ${error.message}`)));
    child.once("close", (code, processSignal) => {
      if (settled) return;
      if (requestedFailure !== undefined) {
        finish(requestedFailure);
        return;
      }
      if (code === 0) {
        if (stdout.trim() === "") {
          finish(new Error(`browser returned no HTML${stderrSuffix(stderr)}`));
        } else {
          finish();
        }
        return;
      }
      const result = code === null ? `signal ${processSignal ?? "unknown"}` : `status ${code}`;
      finish(new Error(`browser exited with ${result}${stderrSuffix(stderr)}`));
    });
  });
}
export class BrowserFetcher {
  runtimes;
  spawnProcess;
  active = new Set();
  constructor(options = {}) {
    this.runtimes = options.runtimes ?? new BrowserRuntimeManager();
    this.spawnProcess = options.spawnProcess ?? spawn;
  }
  async fetch(id, rawUrl, maxChars, io, signal) {
    const runtime = browserRuntimeDefinition(id);
    if (runtime.engine !== "chromium" && runtime.engine !== "lightpanda") {
      throw new Error(`browser runtime ${id} is not available through the managed fetch path`);
    }
    const executable = this.runtimes.executable(id);
    if (executable === undefined) {
      throw new Error(
        `browser runtime ${runtime.label} is not ready; open Settings > tools > browser runtimes`,
      );
    }
    const target = new URL(rawUrl);
    await resolvePublicTarget(target, io.resolve);
    const proxy = await startBrowserProxy(io.resolve);
    let profile;
    try {
      profile = await mkdtemp(join(tmpdir(), "sypi-web-browser-"));
      const spec = browserSpawnSpec(id, target.href, proxy.url, profile);
      const child = this.spawnProcess(executable, [...spec.args], {
        stdio: ["ignore", "pipe", "pipe"],
        env: spec.environment,
      });
      const html = await collectProcess(child, signal, this.active);
      return await renderHtmlPage(html, target.href, maxChars);
    } finally {
      try {
        await proxy.close();
      } finally {
        if (profile !== undefined) await rm(profile, { recursive: true, force: true });
      }
    }
  }
  shutdown() {
    for (const child of this.active) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), PROCESS_KILL_GRACE_MS);
      timer.unref?.();
    }
    this.active.clear();
  }
}
