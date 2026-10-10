import { isDisplayableProviderModelIdentifier } from "../../../protocol/src/provider-destination.ts";
import { reflectsSelectedCredential } from "./safe-progress.ts";

export type ReportedModelCatalogue =
  | {
      readonly status: "reported";
      readonly modelIds: readonly string[];
      readonly capabilities: "unknown";
    }
  | { readonly status: "unavailable" };

const ENDPOINT = "https://api.openai.com/v1/models";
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
    if (controller.signal.aborted) return { status: "unavailable" };
    const request = fetcher(ENDPOINT, {
      method: "GET",
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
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
      (response.url !== "" && response.url !== ENDPOINT) ||
      !response.body
    ) {
      void response.body?.cancel().catch(() => undefined);
      return { status: "unavailable" };
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    while (true) {
      const chunk = await Promise.race([reader.read(), aborted]);
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BYTES) return { status: "unavailable" };
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    const value: unknown = JSON.parse(text);
    if (
      !object(value) ||
      value["object"] !== "list" ||
      !Array.isArray(value["data"]) ||
      value["data"].length > MAX_MODELS
    )
      return { status: "unavailable" };
    const modelIds: string[] = [];
    const seen = new Set<string>();
    for (const item of value["data"]) {
      if (!object(item)) return { status: "unavailable" };
      const id = item["id"];
      if (
        typeof id !== "string" ||
        item["object"] !== "model" ||
        !isDisplayableProviderModelIdentifier(id) ||
        seen.has(id) ||
        credentials.some((key) => key.length > 0 && reflectsSelectedCredential(id, key))
      )
        return { status: "unavailable" };
      seen.add(id);
      modelIds.push(id);
    }
    return { status: "reported", modelIds, capabilities: "unknown" };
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
