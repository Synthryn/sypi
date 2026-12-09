import { installed, presetLanguages } from "./presets.ts";

interface Known {
  ended: boolean;
  pid: number | undefined;
  lastError: string | undefined;
}

/** What `status` and `reload` answer: one row per language the plugin has met or could start. */
export function serverTable(input: {
  servers: ReadonlyMap<string, Known>;
  starting: ReadonlyMap<string, unknown>;
  failures: ReadonlyMap<string, string>;
  directories: readonly string[];
  root: string;
  wanted: string | undefined;
  restarted: boolean;
}) {
  const keys = new Set([
    ...input.servers.keys(),
    ...input.starting.keys(),
    ...input.failures.keys(),
  ]);
  for (const language of presetLanguages()) keys.add(language);
  const rows: string[][] = [];
  for (const key of [...keys].toSorted()) {
    if (input.wanted && key !== input.wanted) continue;
    const server = input.servers.get(key);
    let state = "not installed";
    let detail = "";
    if (server && !server.ended) state = "running";
    else if (input.starting.has(key)) state = "starting";
    else if (input.failures.has(key) || server) {
      state = "failed";
      detail = input.failures.get(key) ?? server?.lastError ?? "exited";
    } else if (installed(key, input.directories)) state = "idle";
    rows.push([
      key,
      state,
      server?.pid === undefined ? "" : String(server.pid),
      input.root,
      detail.replace(/\s+/gu, " ").slice(0, 300),
    ]);
  }
  const running = rows.filter((row) => row[1] === "running").length;
  return {
    type: "servers",
    summary: `${input.restarted ? "Restarted; " : ""}${String(running)} of ${String(rows.length)} language servers running`,
    count: rows.length,
    truncated: false,
    columns: ["language", "state", "pid", "root", "last error"],
    rows,
  };
}
