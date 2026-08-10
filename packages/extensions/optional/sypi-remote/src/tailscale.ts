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

/** Conservatively preserve an existing Serve handler at the dedicated path. */
export function classifyServePath(config: string, port: number): ServePathState {
  if (!config.includes('"/sypi"')) return "available";
  return config.includes(`127.0.0.1:${port}`) || config.includes(`localhost:${port}`)
    ? "owned"
    : "collision";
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
    String(port),
  ]);
  return result.ok
    ? { ...status, ...(status.url === undefined ? {} : { url: `${status.url}/sypi/` }) }
    : { ...status, connected: false, ...(result.error ? { error: result.error } : {}) };
}
