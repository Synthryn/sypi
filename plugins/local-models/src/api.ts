import type { Configuration } from "./config.ts";
import { Refusal, type Host } from "./host.ts";
import {
  errorOf,
  parseOpenai,
  parsePs,
  parseShow,
  parseTags,
  readBody,
  type Details,
  type Model,
  type Running,
} from "./parse.ts";

/** What a listing found on every server that answered. */
export interface Listing {
  readonly models: Model[];
  readonly running: Running[];
  /** Servers that did not answer, and models whose list was cut at the host's size cap. */
  readonly notes: string[];
  readonly truncated: boolean;
}

export type Pulled =
  | { readonly status: "ok"; readonly message: string }
  | { readonly status: "partial" | "failed"; readonly message: string };

/** Names a server accepts for a model: `llama3.2:3b`, `hf.co/org/repo:Q4_K_M`, `library/x@sha256:...`. */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/u;

const seconds = (value: number) => value * 1000;
/** Shortest request worth making when a pull has time left. */
const MIN_ATTEMPT_MS = 2000;

/** The model servers' HTTP APIs, through the host's consented network requests. */
export class Models {
  /** Context length by model and digest; 0 for a model the server would not say. */
  private readonly contexts = new Map<string, number>();
  constructor(
    readonly host: Host,
    /** The longest the host lets one request run. */
    private readonly capMs = 120_000,
  ) {}

  private async call(
    occurrenceId: string,
    config: Configuration,
    method: "GET" | "POST" | "DELETE",
    url: string,
    body: unknown,
    ms: number,
  ) {
    const reply = await this.host.send(
      occurrenceId,
      config,
      method,
      url,
      body === undefined ? "" : JSON.stringify(body),
      ms,
    );
    return reply;
  }

  private ollama(config: Configuration): string {
    if (config.ollamaUrl === "")
      throw new Refusal("Ollama is turned off: set ollamaUrl in the package settings.");
    return config.ollamaUrl;
  }

  /** The models loaded in memory now. */
  async ps(occurrenceId: string, config: Configuration, ms = seconds(config.timeoutSeconds)) {
    const reply = await this.call(
      occurrenceId,
      config,
      "GET",
      `${this.ollama(config)}api/ps`,
      undefined,
      ms,
    );
    if (reply.status !== 200) throw new Refusal(errorOf(reply.body, reply.status));
    return parsePs(readBody(reply.body).fields);
  }

  /** Details of one installed model (the server's answer is cut at the host's size cap: a long license comes first). */
  async show(occurrenceId: string, config: Configuration, name: string): Promise<Details> {
    const reply = await this.call(
      occurrenceId,
      config,
      "POST",
      `${this.ollama(config)}api/show`,
      { model: name },
      seconds(config.timeoutSeconds),
    );
    if (reply.status !== 200) throw new Refusal(errorOf(reply.body, reply.status));
    return parseShow(reply.body);
  }

  private async fromOllama(occurrenceId: string, config: Configuration) {
    const reply = await this.call(
      occurrenceId,
      config,
      "GET",
      `${this.ollama(config)}api/tags`,
      undefined,
      seconds(config.timeoutSeconds),
    );
    if (reply.status !== 200) throw new Refusal(errorOf(reply.body, reply.status));
    const body = readBody(reply.body);
    return { models: parseTags(body.fields), truncated: body.cut };
  }

  private async fromOpenai(occurrenceId: string, config: Configuration) {
    const reply = await this.call(
      occurrenceId,
      config,
      "GET",
      `${config.openaiUrl}models`,
      undefined,
      seconds(config.timeoutSeconds),
    );
    if (reply.status !== 200) throw new Refusal(errorOf(reply.body, reply.status));
    const body = readBody(reply.body);
    return { models: parseOpenai(body.fields), truncated: body.cut };
  }

  /** Asks about the context length of up to `probeLimit` models that do not say it; answers are kept. */
  private async withContext(occurrenceId: string, config: Configuration, models: Model[]) {
    let asked = 0;
    const out: Model[] = [];
    for (const model of models) {
      const key = `${model.name}|${model.digest}`;
      if (model.context === null && model.server === "ollama" && config.probeContext) {
        if (!this.contexts.has(key) && asked < config.probeLimit) {
          asked++;
          try {
            this.contexts.set(
              key,
              (await this.show(occurrenceId, config, model.name)).context ?? 0,
            );
          } catch (error) {
            if (!(error instanceof Refusal)) throw error;
          }
        }
        const known = this.contexts.get(key);
        out.push(known ? { ...model, context: known } : model);
      } else out.push(model);
    }
    return out;
  }

  /** The installed models of every server that is turned on, and what runs now. */
  async list(occurrenceId: string, config: Configuration): Promise<Listing> {
    if (config.ollamaUrl === "" && config.openaiUrl === "")
      throw new Refusal(
        "Both servers are turned off: set ollamaUrl or openaiUrl in the package settings.",
      );
    const notes: string[] = [];
    let models: Model[] = [];
    let running: Running[] = [];
    let truncated = false;
    const attempt = async (name: string, work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        notes.push(`${name}: ${error.message}`);
      }
    };
    if (config.ollamaUrl !== "")
      await attempt("Ollama", async () => {
        const found = await this.fromOllama(occurrenceId, config);
        truncated ||= found.truncated;
        models = [...models, ...found.models];
        try {
          running = await this.ps(occurrenceId, config);
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          notes.push(`Ollama: running models unknown (${error.message})`);
        }
        models = await this.withContext(occurrenceId, config, models);
      });
    if (config.openaiUrl !== "")
      await attempt("OpenAI-compatible server", async () => {
        const found = await this.fromOpenai(occurrenceId, config);
        truncated ||= found.truncated;
        models = [...models, ...found.models];
      });
    if (
      models.length === 0 &&
      notes.length > 0 &&
      !notes.every((note) => note.includes("running models unknown"))
    )
      throw new Refusal(notes.join(" "));
    return { models, running, notes, truncated };
  }

  /**
   * Downloads a model. A request returns when the download is done, but the host ends any request
   * after `capMs`, so a long download is a series of requests: the server keeps the layers it has and
   * each new request continues where the last one stopped. Ends when the model is there, when the server
   * refuses, or when the call's time is used up (then `partial`: running the pull again continues it).
   */
  async pull(
    occurrenceId: string,
    config: Configuration,
    name: string,
    budgetMs: number,
    tick: (seconds: number) => void,
  ): Promise<Pulled> {
    const total = Math.max(1000, Math.min(seconds(config.pullTimeoutSeconds), budgetMs));
    const started = Date.now();
    const timer = setInterval(
      () => tick(Math.round((Date.now() - started) / 1000)),
      seconds(config.progressSeconds),
    );
    try {
      for (;;) {
        const attempt = Math.min(total - (Date.now() - started), this.capMs);
        const began = Date.now();
        try {
          const reply = await this.call(
            occurrenceId,
            config,
            "POST",
            `${this.ollama(config)}api/pull`,
            { model: name, stream: false },
            attempt,
          );
          const said = readBody(reply.body).fields;
          if (reply.status === 200 && said["status"] === "success")
            return { status: "ok", message: `Pulled ${name}.` };
          return { status: "failed", message: errorOf(reply.body, reply.status) };
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          // A request the host ended at its deadline looks like any failed one; the clock tells them apart.
          if (Date.now() - began < attempt - Math.min(3000, attempt / 10))
            return { status: "failed", message: error.message };
          if (total - (Date.now() - started) < MIN_ATTEMPT_MS)
            return {
              status: "partial",
              message: `The download did not finish within ${Math.round(total / 1000)} seconds. The layers already downloaded are kept: run the pull again to continue.`,
            };
        }
      }
    } finally {
      clearInterval(timer);
    }
  }

  /** Deletes an installed model. */
  async remove(occurrenceId: string, config: Configuration, name: string): Promise<void> {
    const reply = await this.call(
      occurrenceId,
      config,
      "DELETE",
      `${this.ollama(config)}api/delete`,
      { model: name },
      seconds(config.timeoutSeconds),
    );
    if (reply.status === 404) throw new Refusal(`${name} is not installed.`);
    if (reply.status !== 200) throw new Refusal(errorOf(reply.body, reply.status));
    this.contexts.clear();
  }
}
