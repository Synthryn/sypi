import { execFile } from "node:child_process";
function run(command, args) {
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
function dnsName(value) {
  if (typeof value !== "object" || value === null) return undefined;
  const self = value["Self"];
  if (typeof self !== "object" || self === null) return undefined;
  const name = self["DNSName"];
  return typeof name === "string" ? name.replace(/\.$/, "") : undefined;
}
/** Conservatively preserve an existing Serve handler at the dedicated path. */
export function classifyServePath(config, port) {
  if (!config.includes('"/sypi"')) return "available";
  return config.includes(`127.0.0.1:${port}`) || config.includes(`localhost:${port}`)
    ? "owned"
    : "collision";
}
export async function tailscaleStatus() {
  const result = await run("tailscale", ["status", "--json"]);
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
export async function exposeWithTailscale(port, mode) {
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
