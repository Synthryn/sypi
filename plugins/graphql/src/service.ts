import type { Configuration } from "./config.ts";
import { Refusal, type Host } from "./host.ts";
import type { History } from "./history.ts";
import type { Library, Loaded, Source } from "./library.ts";
import { execute, type Outcome, type Prepared } from "./run.ts";

/** A schema that could be read, or why it could not. */
export type Schema =
  | { readonly ok: true; readonly loaded: Loaded }
  | { readonly ok: false; readonly reason: string };

/** What the tools and the panel share: reading a schema, checking a query offline, sending it, keeping the history. */
export class Service {
  constructor(
    readonly host: Host,
    readonly library: Library,
    readonly history: History,
  ) {}

  /** The source named `name`, else the first on offer. */
  pick(config: Configuration, extra: readonly string[], name: string | undefined): Source {
    const sources = this.library.list(config, extra);
    const found = sources.find((source) => source.name === name) ?? sources[0];
    if (!found)
      throw new Refusal(
        "No schema: there is no schema file in the workspace and no endpoint to introspect. Set schemaFile in the package settings, or run “Connect an HTTP API” with the endpoint's address.",
      );
    return found;
  }

  async load(
    occurrenceId: string,
    config: Configuration,
    source: Source,
    fresh = false,
  ): Promise<Loaded> {
    return this.library.load(
      source,
      config,
      (body) => this.host.post(occurrenceId, config, body),
      fresh,
    );
  }

  /** `load` that reports a failure as a value (an unreadable schema does not stop a query from being sent). */
  async tryLoad(
    occurrenceId: string,
    config: Configuration,
    extra: readonly string[],
    name: string | undefined,
    fresh = false,
  ): Promise<Schema> {
    try {
      return {
        ok: true,
        loaded: await this.load(occurrenceId, config, this.pick(config, extra, name), fresh),
      };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ok: false, reason: error.message };
    }
  }

  /** Sends a checked query and keeps it in the history. The caller has decided that it may run. */
  async send(occurrenceId: string, config: Configuration, prepared: Prepared): Promise<Outcome> {
    if (prepared.kind === undefined || prepared.kind === "subscription")
      throw new Refusal("Only queries and mutations run over HTTP.");
    const outcome = await execute(this.host, occurrenceId, config, prepared);
    this.history.record(
      {
        at: Date.now(),
        query: prepared.query,
        variables: prepared.variables,
        operation: prepared.name,
        kind: prepared.kind,
        status: outcome.status,
        ms: outcome.ms,
        errors: outcome.errors.length,
      },
      config.historyKept,
    );
    return outcome;
  }
}
