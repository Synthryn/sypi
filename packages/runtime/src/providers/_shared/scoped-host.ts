import {
  NO_REDIRECT,
  refuseDestination,
  type HostContext,
  type HostRequest,
  type HostTransport,
} from "./host-transport.ts";
import type { RouteSettings } from "./native-provider.ts";

/**
 * A chat host whose address depends on the account (a Cloudflare account id, a Snowflake host, a
 * region). The dialect keeps posting to the `.invalid` placeholder of its service; the transport
 * builds the real HTTPS address from the settings, which are re-checked against their patterns, so
 * a request never leaves for an address the account did not name and a plain-HTTP or redirected
 * route cannot exist. Settings live under the account's `route` options.
 */
export function scopedChatHost(input: {
  readonly label: string;
  /** The dialect's own address for this host; the only URL the transport rewrites. */
  readonly placeholder: string;
  readonly settings: Readonly<Record<string, RegExp>>;
  readonly chatUrl: (settings: RouteSettings) => string;
  /** The live model listing, for hosts that have one. */
  readonly modelsUrl?: (settings: RouteSettings) => string;
}): HostTransport {
  const { modelsUrl } = input;
  const checked = (settings: RouteSettings): RouteSettings => {
    for (const [name, pattern] of Object.entries(input.settings))
      if (!pattern.test(settings[name] ?? ""))
        throw new Error(`${input.label} needs a valid ${name} setting`);
    return settings;
  };
  return {
    label: input.label,
    accepts: (url) => url === input.placeholder,
    routeSettings: input.settings,
    ...(modelsUrl === undefined
      ? {}
      : { modelsUrl: (settings: RouteSettings) => modelsUrl(checked(settings)) }),
    async send(request: HostRequest, context: HostContext): Promise<Response> {
      if (request.url !== input.placeholder) return refuseDestination(input.label);
      return context.fetcher(input.chatUrl(checked(context.settings)), {
        ...NO_REDIRECT,
        method: request.method,
        headers: request.headers,
        body: request.body ?? null,
        signal: request.signal ?? null,
      });
    },
  };
}
