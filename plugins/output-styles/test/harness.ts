import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import { Host, type Request } from "../src/host.ts";
import { Publisher } from "../src/publish.ts";
import { Selection } from "../src/selection.ts";
import { Styles } from "../src/service.ts";

/** Package settings are cached per revision, so a changed setting is a new revision. */
let revision = 0;
const reg = (name: string) => ({ registrationId: name, revision: "rev-0" });

export const scopeOf = (sessionId = "session-1"): PluginHostScope =>
  ({
    runtimeId: "runtime",
    historyId: "history",
    sessionId,
    profileId: "profile",
    runId: "run",
    operationId: "operation",
    generation: "generation",
    configRevision: `config-${revision}`,
  }) as PluginHostScope;

/** The service over the real host/publisher code with the host's end faked: published views are recorded. */
export function rig(over: Partial<Configuration> = {}) {
  const directory = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-output-styles-")));
  let config: Configuration = { ...DEFAULTS, ...over };
  let published_revisions = 0;
  let last: { registrationId: string; delivery: Record<string, unknown> } | undefined;
  const published: NonNullable<typeof last>[] = [];
  const request = ((method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return Promise.resolve({ configRevision: `config-${revision}`, configuration: config });
    if (method === "host.effect.admit") {
      last = (params as unknown as { effect: NonNullable<typeof last> }).effect;
      return Promise.resolve({ actionId: "a", actionRevision: "r", remainingMs: 5000 });
    }
    if (last) published.push(last);
    return Promise.resolve({
      status: "completed",
      value: { revision: `rev-${++published_revisions}` },
    });
  }) as unknown as Request;
  const instance = {
    instanceId: "instance",
    profileId: "profile",
    generation: "generation",
    runtimeId: "runtime",
    package: { id: "output-styles", origin: "origin" },
  } as unknown as PluginHostInstance;
  const host = new Host(instance, request);
  const publisher = new Publisher(host, { panel: reg("panel"), status: reg("status") });
  const make = () => new Styles(host, new Selection(directory), publisher, directory);
  const service = make();
  const view = (id: string) => {
    const found = published.filter((item) => item.registrationId === id).at(-1);
    return JSON.stringify((found?.delivery as { view: { root: unknown } } | undefined)?.view.root);
  };
  return {
    service,
    /** A second service over the same data folder, as after a plugin restart. */
    restarted: make,
    directory,
    published,
    panel: () => view("panel"),
    status: () =>
      (
        published.filter((item) => item.registrationId === "status").at(-1)?.delivery as
          | { view: { root: { text: string } } }
          | undefined
      )?.view.root.text,
    writeStyle: (file: string, body: string) => {
      mkdirSync(join(directory, "styles"), { recursive: true });
      writeFileSync(join(directory, "styles", file), body);
    },
    configure: (next: Partial<Configuration>) => {
      config = { ...config, ...next };
      revision += 1;
    },
    remove: () => rmSync(directory, { recursive: true, force: true }),
    request: (
      session = "session-1",
      phase: "model.before_request" | "message.before_request" = "model.before_request",
      instructions: string[] = [],
    ): PluginTransformInput =>
      ({
        phase,
        scope: scopeOf(session),
        run: { kind: "root" },
        requestId: "request",
        ...(phase === "model.before_request" ? { instructions } : { messages: [] }),
      }) as PluginTransformInput,
  };
}
