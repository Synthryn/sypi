import { type PluginHostJson, clip, isRecord } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { size, span, statusLine } from "./format.ts";
import { HttpError, type Host, type Reply, type Sent } from "./host.ts";
import type { Last } from "./panel.ts";
import { prepare, type Draft } from "./request.ts";
import { card, compare, shown, storable } from "./result.ts";
import { referencedNames } from "./vars.ts";
import type { Store } from "./store.ts";

export interface Call {
  readonly collection: string;
  readonly draft: Draft;
  /** History key and the name shown for the call. */
  readonly key: string;
  readonly label: string;
  /** A named environment for this call only; absent uses the collection's active one. */
  readonly env?: string | undefined;
  readonly vars?: Readonly<Record<string, string>> | undefined;
}
export interface Done {
  readonly result: Record<string, PluginHostJson>;
  readonly sent: Sent;
  readonly reply: Reply;
  readonly last: Last;
}

/** Sends one request: variables from the environment, the host's network effect, the run recorded in history. */
export class Runner {
  constructor(
    private readonly host: Host,
    private readonly store: Store,
  ) {}

  /**
   * The values of `{{secret.NAME}}` references: the secret the person entered in Settings for this
   * environment (named `<environment>.NAME`), handed over by the host for this call only.
   */
  private async secrets(occurrenceId: string, draft: Draft, env: string) {
    const found: Record<string, string> = {};
    const names = referencedNames(
      JSON.stringify([draft.url, draft.headers, draft.body, draft.json]),
    );
    for (const name of names.filter((item) => item.startsWith("secret."))) {
      const done = await this.host.effect(
        occurrenceId,
        {
          kind: "secret.read",
          secretId: "variable",
          name: `${env}.${name.slice("secret.".length)}`,
        },
        5000,
      );
      const secret = isRecord(done.value) ? done.value["secret"] : undefined;
      if (done.status !== "completed" || typeof secret !== "string")
        throw new HttpError(
          `No secret ${name} is stored for ${env === "" ? "no environment" : `environment ${env}`}. Enter it under Settings > Plugins tab > Package secrets > HTTP client as “${env}.${name.slice("secret.".length)}”.`,
        );
      found[name] = secret;
    }
    return found;
  }

  async perform(occurrenceId: string, config: Configuration, call: Call): Promise<Done> {
    const { env, values } = this.store.variables(call.collection, call.env);
    if (
      call.env !== undefined &&
      call.env !== "" &&
      this.store.collection(call.collection).environments[call.env] === undefined
    )
      throw new Error(`No environment “${call.env}” in ${call.collection}.`);
    const where = `collection ${call.collection}${env === "" ? " (no environment active)" : `, environment ${env}`}`;
    const secrets = await this.secrets(occurrenceId, call.draft, env);
    const sent = prepare(call.draft, { ...values, ...call.vars, ...secrets }, where, config);
    const reply = await this.host.send(occurrenceId, config, sent);
    const previous = this.store.runs(call.key).at(-1);
    const run = this.store.record(call.key, storable(reply, sent, env, config), config.historyKept);
    const changed =
      previous === undefined ? "" : `run #${previous.n}: ${compare(previous, run).summary}`;
    const request = call.key.startsWith("saved:") ? call.label : "";
    const result = card(reply, { sent, env, request, changed }, config);
    const body = shown(reply, config);
    return {
      result,
      sent,
      reply,
      last: {
        title: `${sent.method} ${clip(call.label, 60)}`,
        status: statusLine(reply.status),
        summary: `${span(reply.ms)} · ${size(Buffer.byteLength(reply.body))}${body.contentType === "" ? "" : ` · ${clip(body.contentType, 50)}`}`,
        headers: Object.entries(reply.headers)
          .slice(0, config.headersShown)
          .map(([name, value]) => `${name}: ${clip(value, 160)}`),
        body: body.text,
      },
    };
  }
}
