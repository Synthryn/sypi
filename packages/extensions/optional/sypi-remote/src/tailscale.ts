import { execFile } from "node:child_process";

interface ExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly error?: string;
}

function run(command: string, args: readonly string[]): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(command, [...args], { encoding: "utf8", timeout: 15_000 }, (error, stdout, stderr) => {
      resolve(
        error === null
          ? { ok: true, stdout }
          : { ok: false, stdout, error: stderr.trim() || error.message },
      );
    });
  });
}

function dnsName(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const self = (value as Record<string, unknown>)["Self"];
  if (typeof self !== "object" || self === null) return undefined;
  const name = (self as Record<string, unknown>)["DNSName"];
  return typeof name === "string" ? name.replace(/\.$/, "") : undefined;
}

export interface TailscaleStatus {
  readonly available: boolean;
  readonly connected: boolean;
  readonly url?: string;
  readonly error?: string;
}

export type ServePathState = "available" | "owned" | "collision";

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap((item) => strings(item));
  const row = object(value);
  return row === undefined ? [] : Object.values(row).flatMap((item) => strings(item));
}

function pathTargets(value: unknown): string[] {
  const row = object(value);
  if (row === undefined)
    return Array.isArray(value) ? value.flatMap((item) => pathTargets(item)) : [];
  return Object.entries(row).flatMap(([key, child]) =>
    key === "/sypi" ? strings(child) : pathTargets(child),
  );
}

/** Conservatively preserve an existing Serve handler at the dedicated path. */
export function classifyServePath(config: string, port: number): ServePathState {
  if (!config.includes('"/sypi"')) return "available";
  try {
    const targets = pathTargets(JSON.parse(config) as unknown);
    const loopback = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
    return targets.length > 0 && targets.every((target) => loopback.has(target))
      ? "owned"
      : "collision";
  } catch {
    return "collision";
  }
}

export async function tailscaleStatus(): Promise<TailscaleStatus> {
  const result = await run("tailscale", ["status", "--json"]);
  if (!result.ok)
    return { available: false, connected: false, ...(result.error ? { error: result.error } : {}) };
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    const name = dnsName(parsed);
    return {
      available: true,
      connected: name !== undefined,
      ...(name === undefined ? {} : { url: `https://${name}` }),
    };
  } catch (error) {
    return {
      available: true,
      connected: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function exposeWithTailscale(
  port: number,
  mode: "local" | "tailnet",
): Promise<TailscaleStatus> {
  if (mode === "local") return { available: true, connected: true };
  const status = await tailscaleStatus();
  if (!status.connected) return status;
  const serveConfig = await run("tailscale", ["serve", "status", "--json"]);
  const pathState = serveConfig.ok ? classifyServePath(serveConfig.stdout, port) : "available";
  if (pathState === "collision") {
    return {
      ...status,
      connected: false,
      error: "tailscale Serve path /sypi is already owned by another service",
    };
  }
  if (pathState === "owned") {
    return { ...status, ...(status.url === undefined ? {} : { url: `${status.url}/sypi/` }) };
  }
  const result = await run("tailscale", [
    "serve",
    "--bg",
    "--yes",
    "--set-path",
    "/sypi",
    `http://127.0.0.1:${port}`,
  ]);
  return result.ok
    ? { ...status, ...(status.url === undefined ? {} : { url: `${status.url}/sypi/` }) }
    : { ...status, connected: false, ...(result.error ? { error: result.error } : {}) };
}
