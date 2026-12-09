import { createHash } from "node:crypto";
import type { MemoryRecord } from "../src/protocol.ts";

/** What semantic recall needs from the package settings. */
export interface EmbedSettings {
  readonly semanticUrl: string;
  readonly semanticModel: string;
  readonly semanticAllowRemote: boolean;
}
export type Similarities =
  | { readonly similarity: ReadonlyMap<string, number> }
  | { readonly notice: string };

/** Characters of one memory or query sent to the embedding model. */
const MAX_CHARS = 2000;
/** How long background callers (auto-recall) skip a server that just failed. */
const BACKOFF_MS = 10_000;
const TOOL_TIMEOUT_MS = 8000;
const HOOK_TIMEOUT_MS = 2500;

const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/u;
export const isLoopback = (hostname: string) =>
  hostname === "localhost" || hostname === "[::1]" || IPV4_LOOPBACK.test(hostname);

/** The embeddings endpoint, refused unless it is on this machine or the user allowed other hosts. */
export function endpoint(value: string, allowRemote: boolean): URL {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("the embeddings URL must be http or https");
  if (!allowRemote && !isLoopback(url.hostname))
    throw new Error(
      `${url.origin} is not on this machine; memory text is only sent to a loopback address unless semanticAllowRemote is on`,
    );
  return url;
}

/** One OpenAI-style `/v1/embeddings` call (Ollama and LM Studio both serve it); unit-length vectors. */
async function embed(
  url: URL,
  model: string,
  input: readonly string[],
  timeoutMs: number,
): Promise<Float32Array[]> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, input }),
      // A redirect could leave the address that was checked.
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(
      (error as Error).name === "TimeoutError"
        ? `${url.origin} did not answer in time`
        : `could not reach ${url.origin}`,
      { cause: error },
    );
  }
  if (!response.ok) throw new Error(`${url.origin} answered ${response.status}`);
  const body = (await response.json().catch(() => undefined)) as
    | { data?: { embedding?: unknown }[] }
    | undefined;
  const data = body?.data;
  if (!Array.isArray(data) || data.length !== input.length)
    throw new Error(`${url.origin} returned no embeddings for the request`);
  return data.map(({ embedding }) => {
    if (
      !Array.isArray(embedding) ||
      !embedding.length ||
      !embedding.every((n) => typeof n === "number" && Number.isFinite(n))
    )
      throw new Error(`${url.origin} returned an invalid embedding`);
    const norm = Math.hypot(...(embedding as number[]));
    if (!norm) throw new Error(`${url.origin} returned an empty embedding`);
    return Float32Array.from(embedding as number[], (n) => n / norm);
  });
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Cosine similarity of the query to each memory, from a local embedding model. Vectors are cached
 * per memory (in this process, apart from the store, whose size cap they would break) and
 * re-embedded when its text changes. Any failure returns a notice, so the caller ranks by keywords.
 */
export class Embedder {
  private readonly vectors = new Map<string, { hash: string; vector: Float32Array }>();
  private readonly queries = new Map<string, Float32Array>();
  private identity = "";
  private down: { until: number; notice: string } | undefined;

  /** `background` callers (request hooks) wait less and skip a server that just failed. */
  async similarities(
    config: EmbedSettings,
    records: readonly MemoryRecord[],
    query: string,
    background = false,
  ): Promise<Similarities> {
    const identity = `${config.semanticUrl}\n${config.semanticModel}`;
    if (identity !== this.identity) {
      this.vectors.clear();
      this.queries.clear();
      this.down = undefined;
      this.identity = identity;
    }
    if (background && this.down && this.down.until > Date.now())
      return { notice: this.down.notice };
    const text = query.slice(0, MAX_CHARS).trim();
    if (!text) return { similarity: new Map() };
    let url: URL;
    try {
      url = endpoint(config.semanticUrl, config.semanticAllowRemote);
    } catch (error) {
      return { notice: unavailable((error as Error).message) };
    }
    try {
      // Drop vectors of memories that no longer exist so the cache stays within the record cap.
      const live = new Set(records.map(({ id }) => id));
      for (const id of this.vectors.keys()) if (!live.has(id)) this.vectors.delete(id);
      const stale = records.filter(
        (record) => this.vectors.get(record.id)?.hash !== digest(record.text),
      );
      const wantQuery = !this.queries.has(text);
      const input = [text, ...stale.map((record) => record.text.slice(0, MAX_CHARS))].slice(
        wantQuery ? 0 : 1,
      );
      if (input.length) {
        const out = await embed(
          url,
          config.semanticModel,
          input,
          background ? HOOK_TIMEOUT_MS : TOOL_TIMEOUT_MS,
        );
        if (wantQuery) {
          this.queries.set(text, out[0] as Float32Array);
          for (const old of [...this.queries.keys()].slice(0, -8)) this.queries.delete(old);
        }
        stale.forEach((record, index) =>
          this.vectors.set(record.id, {
            hash: digest(record.text),
            vector: out[index + (wantQuery ? 1 : 0)] as Float32Array,
          }),
        );
      }
      const q = this.queries.get(text) as Float32Array;
      const similarity = new Map<string, number>();
      for (const { id } of records) {
        const { vector } = this.vectors.get(id) as { vector: Float32Array };
        if (vector.length !== q.length) {
          this.vectors.clear();
          this.queries.clear();
          throw new Error("the model's vector size changed");
        }
        let dot = 0;
        for (let i = 0; i < q.length; i++) dot += (vector[i] as number) * (q[i] as number);
        similarity.set(id, Math.max(0, dot));
      }
      this.down = undefined;
      return { similarity };
    } catch (error) {
      const notice = unavailable((error as Error).message);
      this.down = { until: Date.now() + BACKOFF_MS, notice };
      return { notice };
    }
  }
}

const unavailable = (reason: string) =>
  `Semantic recall is unavailable (${reason}); ranked by keywords only.`;
