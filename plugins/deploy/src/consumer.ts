import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { flyCli, type Cli } from "./cli.ts";
import type { Configuration } from "./config.ts";
import { COMMAND } from "./declarations.ts";
import type { Host } from "./host.ts";
import type { Panel } from "./session.ts";
import { LOGS, STATUS, logs, status, type Call } from "./tools.ts";

type Json = PluginHostJson;

/** The tools and the /deploy command; the panel and its buttons are `Panel`'s. */
export class Consumer {
  constructor(
    private readonly host: Host,
    readonly panel: Panel,
    private readonly workspace: string,
    private readonly now: () => number = Date.now,
    private readonly cliFor: (config: Configuration) => Cli = (config) => flyCli(config),
  ) {}

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: Json,
  ): Promise<Json> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === COMMAND) {
      const said = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text ?? "";
      if (typeof said !== "string" || said.length > 200)
        throw new Error("Use /deploy [vercel|netlify|fly|cloudflare|<project>]");
      return { status: (await this.panel.open(occurrenceId, scope, said)).slice(0, 256) };
    }
    if (handlerId !== STATUS && handlerId !== LOGS) throw new Error("Unknown handler");
    const config = await this.host.settings(occurrenceId, scope);
    const call: Call = {
      context: { net: this.host.net(occurrenceId, config), cli: this.cliFor(config), config },
      workspace: this.workspace,
      now: this.now(),
    };
    return handlerId === STATUS ? status(call, input) : logs(call, input);
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
