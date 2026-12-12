import { captureLocalEndpoint } from "../_dialects/chat-completions-options.ts";
import type { ChatCompletionsOptions } from "../_dialects/chat-completions-request.ts";
import { defineChatProvider } from "../_shared/chat-provider.ts";
import { NO_REDIRECT, refuseDestination, type HostTransport } from "../_shared/host-transport.ts";
import type { RouteSettings } from "../_shared/native-provider.ts";

const DEFAULT_ENDPOINT = "http://127.0.0.1:8080/v1/chat/completions";

/** The checked address and, for a remote host, the origin the person confirmed. */
function resolve(settings: unknown): { endpoint: string; route: Record<string, string> } {
  const fields = settings !== null && typeof settings === "object" ? settings : {};
  const { url, confirm: typed } = fields as Record<string, unknown>;
  const confirm = typeof typed === "string" ? typed.trim() : typed;
  const endpoint = captureLocalEndpoint(typeof url === "string" ? url.trim() : url);
  const { origin, protocol } = new URL(endpoint);
  if (protocol === "https:" && confirm !== origin)
    throw new Error(
      `${origin} is a remote host: prompts and code are sent to it. Confirm it in the sign-in sheet to allow it`,
    );
  return { endpoint, route: { url: endpoint, confirm: protocol === "https:" ? origin : "" } };
}

/** The listing sits beside the chat route on the same origin. */
function modelsUrl(endpoint: string): string {
  return endpoint.endsWith("/chat/completions")
    ? `${endpoint.slice(0, -"/chat/completions".length)}/models`
    : `${new URL(endpoint).origin}/v1/models`;
}

/**
 * The key is bound to the one confirmed address: a request for any other URL is refused, a redirect
 * is an error (the key is never replayed to another origin), and plain HTTP only reaches loopback
 * because the address check admits no other http host.
 */
export const customEndpointTransport: HostTransport = {
  label: "Custom endpoint",
  accepts: (url) => url.startsWith("https://") || url.startsWith("http://"),
  routeSettings: { url: /^https?:\/\/\S{1,2040}$/u, confirm: /^(?:https:\/\/\S{1,2040})?$/u },
  modelsUrl: (settings: RouteSettings) => modelsUrl(resolve(settings).endpoint),
  async send(request, context) {
    const { endpoint } = resolve(context.settings);
    if (request.url !== endpoint) return refuseDestination("Custom endpoint");
    return context.fetcher(endpoint, {
      ...NO_REDIRECT,
      method: request.method,
      headers: request.headers,
      body: request.body ?? null,
      signal: request.signal ?? null,
      credentials: "omit",
    });
  },
};

const options = (endpoint: string, keyed: boolean): ChatCompletionsOptions => ({
  service: "local",
  local: {
    endpoint,
    capabilities: "functions",
    responseMode: "sse",
    usage: true,
    ...(keyed ? { keyed: true as const } : {}),
  },
});

/**
 * Any OpenAI-compatible server the person names: a loopback address over HTTP, or any HTTPS host
 * after they confirm that host. It rides the `local` dialect service and the credential store; only
 * the person's own sign-in settings can set the address.
 */
export const customEndpointProvider = defineChatProvider({
  id: "custom-endpoint",
  label: "Custom endpoint",
  endpoint: DEFAULT_ENDPOINT,
  options: options(DEFAULT_ENDPOINT, true),
  requires: ["route.url", "route.confirm"],
  auth: { envKeys: ["CUSTOM_ENDPOINT_API_KEY"], key: "optional" },
  defaultModel: "default",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  accountOptions: (route, keyed) => {
    const { endpoint, route: normalised } = resolve(route);
    return { options: options(endpoint, keyed), route: normalised };
  },
  quirks: [
    "WARNING: an https address on another machine receives your prompts and the code in them; the sign-in asks you to allow that exact origin before it is used",
    "HINT: url is the full chat route, e.g. http://127.0.0.1:8080/v1/chat/completions; plain http works for loopback only",
    "the key is optional and goes only to that exact address; a redirect is never followed, so it never reaches another origin",
    "address, display name (account), model and key are set only in your own sign-in sheet or settings; no model or plugin can set them, and a settings file can never confirm a remote host",
    "the model list is read from /models beside the chat route",
  ],
});
