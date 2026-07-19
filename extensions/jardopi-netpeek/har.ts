/**
 * jardopi-netpeek/har — parse a Chrome DevTools "Export HAR" file into the same
 * `NetworkEntry` shape live capture produces, so `list` / `get` / `curl` work
 * identically on imported traffic. This is the fallback for locked-down work
 * browsers where the `--remote-debugging-port` flag is blocked: the user
 * exports a HAR from the Network panel and points netpeek at it — no live
 * connection, no debug port.
 *
 * HAR is a well-specified JSON envelope (`log.entries[]`, each with `request`
 * and `response`), but real exports vary, so every field is read defensively:
 * a missing or malformed field is skipped, never thrown.
 */
import type { NetworkEntry } from "./capture.ts";
import { splitUrl } from "./capture.ts";

export interface HarResult {
  entries: NetworkEntry[];
  /** Set (with entries empty) when the input isn't a usable HAR. */
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** HAR headers are `[{name, value}]` arrays (vs CDP's object) — flatten them. */
function headerArrayToMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    if (isRecord(item) && typeof item["name"] === "string" && typeof item["value"] === "string") {
      out[item["name"]] = item["value"];
    }
  }
  return out;
}

/**
 * Parse HAR text into entries, minting a netpeek id per entry via `mintId` (so
 * imported ids share the live buffer's `n1, n2, …` sequence). Returns an error
 * string instead of throwing when the input is not a DevTools HAR export.
 */
export function parseHar(text: string, mintId: () => string): HarResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { entries: [], error: "file is not valid JSON" };
  }
  const log = isRecord(data) ? data["log"] : undefined;
  const rawEntries = isRecord(log) ? log["entries"] : undefined;
  if (!Array.isArray(rawEntries)) {
    return { entries: [], error: 'no "log.entries" array — is this a DevTools HAR export?' };
  }

  const entries: NetworkEntry[] = [];
  for (const raw of rawEntries) {
    if (!isRecord(raw)) continue;
    const request = isRecord(raw["request"]) ? raw["request"] : {};
    const response = isRecord(raw["response"]) ? raw["response"] : {};
    const url = typeof request["url"] === "string" ? request["url"] : "";
    const { host, path } = splitUrl(url);
    const entry: NetworkEntry = {
      id: mintId(),
      clientKey: "har",
      requestId: "",
      method: typeof request["method"] === "string" ? request["method"] : "GET",
      url,
      host,
      path,
      requestHeaders: headerArrayToMap(request["headers"]),
      responseHeaders: headerArrayToMap(response["headers"]),
    };
    const status = response["status"];
    if (typeof status === "number" && status > 0) entry.status = status;
    const content = isRecord(response["content"]) ? response["content"] : {};
    if (typeof content["mimeType"] === "string") entry.mimeType = content["mimeType"];
    const size = content["size"];
    const bodySize = response["bodySize"];
    if (typeof size === "number" && size >= 0) entry.size = size;
    else if (typeof bodySize === "number" && bodySize >= 0) entry.size = bodySize;
    const postData = isRecord(request["postData"]) ? request["postData"] : undefined;
    if (postData !== undefined && typeof postData["text"] === "string") {
      entry.requestBody = postData["text"];
    }
    if (typeof content["text"] === "string") entry.responseBody = content["text"];
    entries.push(entry);
  }
  return { entries };
}
