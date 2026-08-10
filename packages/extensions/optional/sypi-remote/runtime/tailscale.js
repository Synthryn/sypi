import { execFile } from "node:child_process";
const run = (command, args) => {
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
function dnsName(value) {
  if (typeof value !== "object" || value === null) return undefined;
  const self = value["Self"];
  if (typeof self !== "object" || self === null) return undefined;
  const name = self["DNSName"];
  return typeof name === "string" ? name.replace(/\.$/, "") : undefined;
}
function failedStatus(status, error) {
  return { available: status.available, connected: false, error };
}
function object(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
function strings(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap((item) => strings(item));
  const row = object(value);
  return row === undefined ? [] : Object.values(row).flatMap((item) => strings(item));
}
function isDedicatedServePath(key) {
  return key === "/sypi" || key === "/sypi/";
}
function pathTargetInfo(value) {
  if (Array.isArray(value)) {
    return value.reduce(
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
  return Object.entries(row).reduce(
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
export function classifyServePath(config, port) {
  try {
    const path = pathTargetInfo(JSON.parse(config));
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
export async function tailscaleStatus(runner = run) {
  const result = await runner("tailscale", ["status", "--json"]);
  if (!result.ok)
    return { available: false, connected: false, ...(result.error ? { error: result.error } : {}) };
  try {
    const parsed = JSON.parse(result.stdout);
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
export async function exposeWithTailscale(port, mode, runner = run) {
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
