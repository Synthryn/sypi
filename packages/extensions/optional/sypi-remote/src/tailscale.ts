import { execFile } from "node:child_process";

export interface TailscaleCommandResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly error?: string;
}

export type TailscaleCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<TailscaleCommandResult>;

const run: TailscaleCommandRunner = (command, args) => {
  return new Promise((resolve) => {
    execFile(command, [...args], { encoding: "utf8", timeout: 15_000 }, (error, stdout, stderr) => {
      resolve(
        error === null
          ? { ok: true, stdout }
          : { ok: false, stdout, error: stderr.trim() || error.message },
      );
    });
  });
};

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

function failedStatus(status: TailscaleStatus, error: string): TailscaleStatus {
  return { available: status.available, connected: false, error };
}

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

interface PathTargetInfo {
  readonly found: boolean;
  readonly targets: readonly string[];
}

function isDedicatedServePath(key: string): boolean {
  return key === "/sypi" || key === "/sypi/";
}

function pathTargetInfo(value: unknown): PathTargetInfo {
  if (Array.isArray(value)) {
    return value.reduce<PathTargetInfo>(
      (result, item) => {
        const next = pathTargetInfo(item);
        return {
          found: result.found || next.found,
          targets: [...result.targets, ...next.targets],
        };
      },
      { found: false, targets: [] },
    );
  }
  const row = object(value);
  if (row === undefined) return { found: false, targets: [] };
  return Object.entries(row).reduce<PathTargetInfo>(
    (result, [key, child]) => {
      if (isDedicatedServePath(key)) {
        return { found: true, targets: [...result.targets, ...strings(child)] };
      }
      const next = pathTargetInfo(child);
      return {
        found: result.found || next.found,
        targets: [...result.targets, ...next.targets],
      };
    },
    { found: false, targets: [] },
  );
}

/** Conservatively preserve an existing Serve handler at the dedicated path. */
export function classifyServePath(config: string, port: number): ServePathState {
  try {
    const path = pathTargetInfo(JSON.parse(config) as unknown);
    if (!path.found) return "available";
    const targets = path.targets;
    const loopback = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
    return targets.length > 0 && targets.every((target) => loopback.has(target))
      ? "owned"
      : "collision";
  } catch {
    return "collision";
  }
}

export async function tailscaleStatus(
  runner: TailscaleCommandRunner = run,
): Promise<TailscaleStatus> {
  const result = await runner("tailscale", ["status", "--json"]);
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
  runner: TailscaleCommandRunner = run,
): Promise<TailscaleStatus> {
  if (mode === "local") return { available: true, connected: true };
  const status = await tailscaleStatus(runner);
  if (!status.connected) return status;
  const serveConfig = await runner("tailscale", ["serve", "status", "--json"]);
  if (!serveConfig.ok) {
    return failedStatus(
      status,
      serveConfig.error === undefined
        ? "tailscale Serve status unavailable"
        : `tailscale Serve status unavailable: ${serveConfig.error}`,
    );
  }
  const pathState = classifyServePath(serveConfig.stdout, port);
  if (pathState === "collision") {
    return failedStatus(status, "tailscale Serve path /sypi is already owned by another service");
  }
  if (pathState === "owned") {
    return { ...status, ...(status.url === undefined ? {} : { url: `${status.url}/sypi/` }) };
  }
  const result = await runner("tailscale", [
    "serve",
    "--bg",
    "--yes",
    "--set-path",
    "/sypi",
    `http://127.0.0.1:${port}`,
  ]);
  return result.ok
    ? { ...status, ...(status.url === undefined ? {} : { url: `${status.url}/sypi/` }) }
    : failedStatus(status, result.error ?? "tailscale Serve could not publish /sypi");
}
