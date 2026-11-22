import { isDisplayableProviderModelIdentifier } from "../../../../protocol/src/provider-destination.ts";
import { reflectsSelectedCredential } from "./safe-progress.ts";

export type ReportedModelCatalogue =
  | {
      readonly status: "reported";
      readonly modelIds: readonly string[];
      readonly capabilities: "unknown";
    }
  | { readonly status: "unavailable" };

type CatalogueFamily = "responses" | "messages" | "generate-content";
const ENDPOINTS = {
  responses: "https://api.openai.com/v1/models",
  messages: "https://api.anthropic.com/v1/models",
  "generate-content": "https://generativelanguage.googleapis.com/v1beta/models",
};
const MAX_BYTES = 1_048_576;
const MAX_MODELS = 2_048;
const TIMEOUT_MS = 10_000;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Reads identifiers only; listing does not establish inference access or capabilities. */
export async function readReportedModels(
  apiKey: string,
  credentials: readonly string[],
  fetcher: typeof fetch,
  signal: AbortSignal,
  family: CatalogueFamily = "responses",
): Promise<ReportedModelCatalogue> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let rejectAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(new Error("model catalogue unavailable"));
    controller.signal.addEventListener("abort", rejectAbort, { once: true });
  });
  try {
    const modelIds: string[] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let bytes = 0;
    const reflectsCredential = (value: string) =>
      credentials.some((key) => key.length > 0 && reflectsSelectedCredential(value, key));
    for (let page = 0; page < 4; page++) {
      if (controller.signal.aborted) return { status: "unavailable" };
      const url = new URL(ENDPOINTS[family]);
      if (family === "messages") {
        url.searchParams.set("limit", "1000");
        if (cursor !== undefined) url.searchParams.set("after_id", cursor);
      } else if (family === "generate-content") {
        url.searchParams.set("pageSize", "1000");
        if (cursor !== undefined) url.searchParams.set("pageToken", cursor);
      }
      const endpoint = url.toString();
      const headers: Record<string, string> = { accept: "application/json" };
      if (family === "messages") {
        headers["x-api-key"] = apiKey;
        headers["anthropic-version"] = "2023-06-01";
      } else if (family === "generate-content") headers["x-goog-api-key"] = apiKey;
      else headers["authorization"] = `Bearer ${apiKey}`;
      const request = fetcher(endpoint, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
      void request
        .then((response) => (controller.signal.aborted ? response.body?.cancel() : undefined))
        .catch(() => undefined);
      const response = await Promise.race([request, aborted]);
      if (
        !response.ok ||
        response.status !== 200 ||
        response.type === "opaqueredirect" ||
        response.redirected ||
        (response.url !== "" && response.url !== endpoint) ||
        !response.body
      ) {
        void response.body?.cancel().catch(() => undefined);
        return { status: "unavailable" };
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let text = "";
      while (true) {
        const chunk = await Promise.race([reader.read(), aborted]);
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > MAX_BYTES) return { status: "unavailable" };
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
      reader.releaseLock();
      reader = undefined;
      const value: unknown = JSON.parse(text);
      if (!object(value) || Object.hasOwn(value, "error")) return { status: "unavailable" };
      // Protobuf JSON may omit an empty repeated field, but arbitrary objects are not empty lists.
      const items =
        family === "generate-content"
          ? value["models"] === undefined &&
            Object.keys(value).every((key) => key === "nextPageToken")
            ? []
            : value["models"]
          : value["data"];
      if (
        !Array.isArray(items) ||
        modelIds.length + items.length > MAX_MODELS ||
        (family === "responses" && value["object"] !== "list") ||
        (family === "messages" && typeof value["has_more"] !== "boolean")
      )
        return { status: "unavailable" };
      for (const item of items) {
        if (!object(item)) return { status: "unavailable" };
        const id = item[family === "generate-content" ? "name" : "id"];
        if (
          typeof id !== "string" ||
          (family === "responses" && item["object"] !== "model") ||
          (family === "messages" && item["type"] !== "model") ||
          (family === "generate-content" && !/^models\/[A-Za-z0-9][A-Za-z0-9._:+-]*$/u.test(id)) ||
          !isDisplayableProviderModelIdentifier(id) ||
          seen.has(id) ||
          reflectsCredential(id)
        )
          return { status: "unavailable" };
        seen.add(id);
        modelIds.push(id);
      }
      const next = family === "messages" ? value["last_id"] : value["nextPageToken"];
      const more =
        family === "messages"
          ? value["has_more"] === true
          : family === "generate-content" && next !== undefined && next !== "";
      if (family === "generate-content" && next !== undefined && typeof next !== "string")
        return { status: "unavailable" };
      if (!more)
        return controller.signal.aborted
          ? { status: "unavailable" }
          : { status: "reported", modelIds, capabilities: "unknown" };
      if (
        page === 3 ||
        items.length === 0 ||
        typeof next !== "string" ||
        next.length === 0 ||
        next.length > 2048 ||
        !/^[\x21-\x7e]+$/u.test(next) ||
        reflectsCredential(next) ||
        cursors.has(next) ||
        (family === "messages" && next !== modelIds.at(-1))
      )
        return { status: "unavailable" };
      cursors.add(next);
      cursor = next;
    }
    return { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    if (rejectAbort) controller.signal.removeEventListener("abort", rejectAbort);
    if (reader) {
      void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        /* A noncompliant transport may retain a pending read. */
      }
    }
    controller.abort();
  }
}
