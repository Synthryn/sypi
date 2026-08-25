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
function mountedStatus(status) {
  return { ...status, ...(status.url === undefined ? {} : { url: `${status.url}/sypi/` }) };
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
  return (await prepareTailscale(port, mode, runner)).status;
}
export async function prepareTailscale(port, mode, runner = run) {
  if (mode === "local") return { status: { available: true, connected: true }, ownsPath: false };
  const status = await tailscaleStatus(runner);
  if (!status.connected) return { status, ownsPath: false };
  const serveConfig = await runner("tailscale", ["serve", "status", "--json"]);
  if (!serveConfig.ok) {
    return {
      status: failedStatus(
        status,
        serveConfig.error === undefined
          ? "tailscale Serve status unavailable"
          : `tailscale Serve status unavailable: ${serveConfig.error}`,
      ),
      ownsPath: false,
    };
  }
  const pathState = classifyServePath(serveConfig.stdout, port);
  if (pathState === "collision") {
    return {
      status: failedStatus(
        status,
        "tailscale Serve path /sypi is already owned by another service",
      ),
      ownsPath: false,
    };
  }
  if (pathState === "owned") return { status: mountedStatus(status), ownsPath: false };
  const result = await runner("tailscale", [
    "serve",
    "--bg",
    "--yes",
    "--set-path",
    "/sypi",
    `http://127.0.0.1:${port}`,
  ]);
  if (result.ok) return { status: mountedStatus(status), ownsPath: true };
  await removeOwnedPath(port, runner);
  return {
    status: failedStatus(status, result.error ?? "tailscale Serve could not publish /sypi"),
    ownsPath: false,
  };
}
async function removeOwnedPath(port, runner) {
  const serveConfig = await runner("tailscale", ["serve", "status", "--json"]);
  if (!serveConfig.ok || classifyServePath(serveConfig.stdout, port) !== "owned") return false;
  const result = await runner("tailscale", ["serve", "--https=443", "--set-path", "/sypi", "off"]);
  return result.ok;
}
export async function unexposeWithTailscale(port, mode, ownsPath, runner = run) {
  if (mode === "local" || !ownsPath) return { available: true, connected: false };
  const status = await tailscaleStatus(runner);
  if (!status.connected) return status;
  const removed = await removeOwnedPath(port, runner);
  return removed
    ? { ...status, connected: false }
    : failedStatus(status, "tailscale Serve path /sypi could not be removed safely");
}
