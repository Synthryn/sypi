import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Report } from "./links.ts";
import { clip } from "./nodes.ts";

export interface CheckInput {
  readonly path: string;
  readonly external: boolean;
  readonly limit: number;
}

/** The `docs.check` arguments, validated; `external` defaults to the setting and cannot go past it. */
export function checkInput(input: PluginHostJson, config: Configuration): CheckInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  const given = input as { [key: string]: PluginHostJson };
  for (const key of Object.keys(given))
    if (!["path", "external", "limit"].includes(key)) throw new Error("Invalid input");
  const { path, external, limit } = given;
  if (
    path !== undefined &&
    (typeof path !== "string" ||
      path.length > 300 ||
      path.startsWith("/") ||
      path.split("/").includes(".."))
  )
    throw new Error("path must be a workspace-relative file or folder");
  if (external !== undefined && typeof external !== "boolean")
    throw new Error("external must be true or false");
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1 to 200");
  if (external === true && !config.checkExternal)
    throw new Error(
      "External links are not fetched: turn on checkExternal in the package settings and connect an HTTP API destination first.",
    );
  return {
    path: path ?? "",
    external: external ?? config.checkExternal,
    limit: Math.min(limit ?? config.toolRows, config.toolRows),
  };
}

/** `docs.check`: the totals and one row for each broken link. */
export function check(report: Report, limit: number) {
  const shown = report.broken.slice(0, limit);
  const summary =
    report.files === 0
      ? "No Markdown documents were found."
      : `${report.files} documents, ${report.links} links: ${report.broken.length === 0 ? "none broken" : `${report.broken.length} broken`}${report.unchecked > 0 ? `; ${report.unchecked} external not fetched` : ""}.`;
  return {
    type: "docs",
    summary,
    status: "ok",
    files: report.files,
    links: report.links,
    broken: report.broken.length,
    external: report.external,
    fetched: report.fetched,
    unchecked: report.unchecked,
    columns: ["file", "line", "link", "problem"],
    rows: shown.map((item) => [
      clip(item.file, 200),
      String(item.line),
      clip(item.target, 200),
      clip(item.why, 200),
    ]),
    notes: report.notes.map((note) => clip(note, 200)),
    truncated: report.broken.length > shown.length,
  };
}
