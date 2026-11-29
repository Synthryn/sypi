import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { argumentsOf, text, whole } from "./args.ts";
import { CATEGORIES, type Category } from "./config.ts";
import { COMMAND, TOOL } from "./declarations.ts";
import { MarketError, type Host } from "./host.ts";
import { launchText } from "./panel.ts";
import { search, type Found } from "./registry.ts";
import type { Panel } from "./session.ts";
import { transportOf } from "./server.ts";

type Json = PluginHostJson;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

function failed(message: string): Json {
  return {
    type: "mcp-market",
    ok: false,
    summary: clip(message, 500),
    error: clip(message, 300),
    total: 0,
    notices: [],
    servers: [],
  };
}

function result(found: Found): Json {
  return {
    type: "mcp-market",
    ok: true,
    summary: clip(`${found.servers.length} of ${found.total} servers.`, 500),
    error: "",
    total: found.total,
    notices: found.notices.slice(0, 8).map((notice) => clip(notice, 300)),
    servers: found.servers.map((server) => ({
      name: clip(server.name, 200),
      title: clip(server.title, 80),
      description: clip(server.description, 500),
      publisher: clip(server.publisher, 100),
      category: server.category,
      transport: transportOf(server),
      verified: server.verified,
      source: server.source,
      repository: clip(server.repository, 300),
      ...(server.installs === undefined ? {} : { installs: server.installs }),
      needs: server.needs.slice(0, 16).map((need) => ({
        kind: need.kind,
        name: need.name,
        secret: need.secret,
        required: need.required,
      })),
      adds: server.launch ? clip(launchText(server.launch), 400) : "",
      blocked: clip(server.blocked, 200),
    })),
  };
}

/** The tool and the /mcp-market command; the panel and its buttons are `Panel`'s. */
export class Consumer {
  constructor(
    private readonly host: Host,
    readonly panel: Panel,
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
      if (typeof said !== "string" || said.length > 400)
        throw new Error("Use /mcp-market <search>");
      return { status: clip(await this.panel.open(occurrenceId, scope, said), 256) };
    }
    if (handlerId === TOOL) return this.tool(occurrenceId, scope, input);
    throw new Error("Unknown handler");
  }

  /** Read-only: nothing is installed or written. */
  private async tool(occurrenceId: string, scope: PluginHostScope, input: Json): Promise<Json> {
    const config = await this.host.settings(occurrenceId, scope);
    try {
      const args = argumentsOf(input, ["query", "category", "transport", "limit"]);
      const category = text(args, "category") ?? "";
      if (category !== "" && !CATEGORIES.includes(category as Category))
        throw new MarketError(`category must be one of: ${CATEGORIES.join(", ")}.`);
      const transport = text(args, "transport");
      if (transport !== undefined && transport !== "stdio" && transport !== "http")
        throw new MarketError("transport must be stdio or http.");
      const limit = whole(args, "limit", 1, 50) ?? config.resultsShown;
      return result(
        await search(
          this.host,
          occurrenceId,
          config,
          {
            text: text(args, "query") ?? "",
            category: category as Category | "",
            ...(transport === undefined ? {} : { transport }),
          },
          Math.min(limit, 50),
        ),
      );
    } catch (error) {
      if (error instanceof MarketError) return failed(error.message);
      throw error;
    }
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
