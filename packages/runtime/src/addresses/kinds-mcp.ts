import { META_KINDS, type MetaAddress } from "../../../protocol/src/meta-address.ts";
import type { AddressKindSpec } from "./spec.ts";
import { AddressError, clipText, lineRange, listing, type AddressRun } from "./types.ts";

const MAX_RESOURCE_BYTES = 64 * 1024;

/** One piece of a resource as the server returned it. */
export interface McpResourceContent {
  readonly uri: string;
  readonly mimeType?: string;
  readonly text?: string;
  /** Base64; never shown, only summarised. */
  readonly blob?: string;
}

export type McpReadResult =
  | { readonly status: "completed"; readonly contents: readonly McpResourceContent[] }
  /** The person did not give (or could not be asked for) the server's consent. */
  | { readonly status: "denied"; readonly reason: string }
  | { readonly status: "unavailable"; readonly reason: string };

/** MCP resources of the run's profile; the service implements it over its connections and consent. */
export interface McpPort {
  /** Servers of this run's profile that are connected now. */
  servers(run: AddressRun): readonly string[];
  /** The resources one connected server advertises; `truncated` when it has more than could be listed. */
  resources(
    run: AddressRun,
    serverId: string,
  ): Promise<{
    readonly resources: readonly { readonly uri: string; readonly detail: string }[];
    readonly truncated: boolean;
  }>;
  /** Reads one advertised resource, asking for consent exactly as an MCP tool call would. */
  read(run: AddressRun, serverId: string, uri: string): Promise<McpReadResult>;
}

/** Text as the model reads it; a binary blob is a one-line summary. */
export function renderResource(contents: readonly McpResourceContent[]): string {
  return contents
    .map((part) => {
      if (part.text !== undefined) return part.text;
      const bytes = Math.floor(((part.blob ?? "").length * 3) / 4);
      return `[binary content${part.mimeType === undefined ? "" : `: ${part.mimeType}`}, about ${bytes} bytes; not shown]`;
    })
    .join("\n\n");
}

async function readResource(
  run: AddressRun,
  address: MetaAddress,
  server: McpPort,
  serverId: string,
  uri: string,
): Promise<string> {
  const result = await server.read(run, serverId, uri);
  if (result.status !== "completed")
    throw new AddressError(
      result.status === "denied"
        ? `reading ${uri} from ${serverId} was refused: ${result.reason}`
        : `${uri} could not be read from ${serverId}: ${result.reason}`,
    );
  return lineRange(clipText(renderResource(result.contents), MAX_RESOURCE_BYTES), address.range);
}

/**
 * `@mcp/<server>/<resource uri>`: the URI is one percent-encoded segment (the listing shows it
 * that way), so its own `/`, `:` and `?` never read as address syntax. Every read is a consent
 * decision of the server's, never of the address.
 */
export function mcpKind(port: McpPort | undefined): AddressKindSpec {
  const connected = (run: AddressRun, serverId: string): McpPort => {
    if (port === undefined || !port.servers(run).includes(serverId))
      throw new AddressError(`@mcp/${serverId}: not a connected MCP server of this profile`);
    return port;
  };
  return {
    kind: "mcp",
    summary: META_KINDS.mcp,
    backing: "remote",
    selector: "opaque",
    available: () => port !== undefined,
    async list(run) {
      return (port?.servers(run) ?? []).map((id) => ({ path: id, detail: "MCP server" }));
    },
    async read(run, address) {
      const [serverId, ...rest] = address.path;
      if (serverId === undefined) return listing("mcp", await this.list(run));
      if (Object.keys(address.query).length > 0)
        throw new AddressError("@mcp takes no ?query selectors; only a :from-to line range");
      if (rest.length === 0 && port !== undefined && !port.servers(run).includes(serverId)) {
        // One segment that is no server is a resource uri: any one connected server that advertises it serves it.
        const holders: string[] = [];
        for (const candidate of port.servers(run)) {
          const { resources } = await port
            .resources(run, candidate)
            .catch(() => ({ resources: [] }));
          if (resources.some((resource) => resource.uri === serverId)) holders.push(candidate);
        }
        const [only, ...others] = holders;
        if (only === undefined)
          throw new AddressError(
            `@mcp/${serverId}: not a connected MCP server of this profile, and no connected server advertises that resource uri`,
          );
        if (others.length > 0)
          throw new AddressError(
            `${serverId} is advertised by ${holders.length} servers; name one:\n${holders.map((id) => `@mcp/${id}/${encodeURIComponent(serverId)}`).join("\n")}`,
          );
        return readResource(run, address, port, only, serverId);
      }
      const server = connected(run, serverId);
      if (rest.length === 0) {
        const { resources, truncated } = await server.resources(run, serverId);
        const shown = listing(
          `mcp/${serverId}`,
          resources.map((resource) => ({
            path: encodeURIComponent(resource.uri),
            detail: resource.detail,
          })),
        );
        return truncated
          ? `${shown}\n(listing truncated: the server has more resources than this shows)`
          : shown;
      }
      if (rest.length > 1)
        throw new AddressError(
          "percent-encode the resource uri as one path segment: @mcp/<server>/<encodeURIComponent(uri)>",
        );
      return readResource(run, address, server, serverId, rest[0] as string);
    },
  };
}
