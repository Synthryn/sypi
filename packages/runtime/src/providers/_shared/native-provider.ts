import { parseOpenAiCompatibleModels } from "./openai-models.ts";
import type { KeyHeader, LoginMethod, ModelListing, RouteStatus } from "./chat-provider.ts";

/** Account kinds served by a hand-written native dialect (Responses, Messages, GenerateContent). */
export type NativeKind =
  | "responses"
  | "xai-responses"
  | "meta-responses"
  | "azure-responses"
  | "messages"
  | "generate-content";

/** The wire a native kind speaks; also the key under which its options are stored. */
export type NativeWire = "responses" | "messages" | "generate-content";

/** Where each dialect posts and which header it puts the key in. */
const DIALECT_KEY_HEADER: Record<NativeWire, KeyHeader> = {
  responses: "bearer",
  messages: "x-api-key",
  "generate-content": "x-goog-api-key",
};

/** Per-account values a route interpolates (a gateway's account and name, say). */
export type RouteSettings = Readonly<Record<string, string>>;

/**
 * A host that speaks one of the native wires at its own address. The dialect keeps posting to its
 * built-in endpoint; the account transport rewrites that exact request, so one request validation
 * and one stream parser serve every host of the wire.
 */
export interface NativeRoute {
  /** The only URL the dialect may post to for this route; any other destination is refused. */
  readonly from: string;
  readonly to: (settings: RouteSettings) => string;
  /** Header the host expects the key in. */
  readonly keyHeader: KeyHeader;
  /** Adjusts the JSON request body for host differences. */
  readonly body?: (json: string) => string;
}

export interface NativeProviderDescriptor extends ModelListing {
  readonly id: string;
  readonly label: string;
  readonly wire: NativeWire;
  /** Account kind (and so dialect adapter) an account of this provider is bound to. */
  readonly kind: NativeKind;
  /** The address requests finally reach; a `{name}` marks an account setting. */
  readonly endpoint: string;
  /** null: the dialect's own address is the right one. */
  readonly route: NativeRoute | null;
  /** Account settings the route interpolates, with the pattern each must match. */
  readonly routeSettings: Readonly<Record<string, RegExp>>;
  /** Options a new account starts with (under the kind's namespace); undefined: the kind takes none. */
  readonly options: Readonly<Record<string, unknown>> | undefined;
  /** Settings the account has to provide itself; an account without them is refused. */
  readonly requires: readonly string[];
  readonly status: RouteStatus;
  readonly quirks: readonly string[];
  /** Set when the host also offers a subscription sign-in, so a picker can offer it. */
  readonly login?: LoginMethod;
  /** Why the host is offered but not usable (its terms forbid this client); refused at sign-in and routing. */
  readonly restricted?: string;
}

type NativeInput = Pick<NativeProviderDescriptor, "id" | "label" | "wire" | "endpoint" | "models"> &
  Pick<NativeProviderDescriptor, "auth"> &
  Partial<
    Pick<
      NativeProviderDescriptor,
      | "kind"
      | "route"
      | "routeSettings"
      | "options"
      | "requires"
      | "modelsUrl"
      | "modelsHeaders"
      | "parseModels"
      | "quirks"
      | "login"
      | "restricted"
    >
  >;

/** Messages and GenerateContent need an output limit; Responses needs nothing by default. */
const DEFAULT_OPTIONS: Record<NativeWire, Record<string, unknown> | undefined> = {
  responses: undefined,
  messages: { maxOutputTokens: 4096 },
  "generate-content": { maxOutputTokens: 4096 },
};

export function defineNativeProvider(input: NativeInput): NativeProviderDescriptor {
  return {
    kind: input.wire,
    route: null,
    routeSettings: {},
    options: DEFAULT_OPTIONS[input.wire],
    requires: [],
    modelsUrl: null,
    parseModels: parseOpenAiCompatibleModels,
    quirks: [],
    ...input,
    status: "offline-tested",
  };
}

/** Rejects account route settings that are missing, extra, or off-pattern. */
export function captureRouteSettings(
  descriptor: Pick<NativeProviderDescriptor, "label" | "routeSettings">,
  value: unknown,
): RouteSettings {
  const names = Object.keys(descriptor.routeSettings);
  if (names.length === 0) {
    if (value !== undefined) throw new Error(`${descriptor.label} takes no route settings`);
    return {};
  }
  const fields = value as Record<string, unknown> | null | undefined;
  if (
    fields === null ||
    typeof fields !== "object" ||
    Array.isArray(fields) ||
    Object.keys(fields).length !== names.length ||
    names.some((name) => {
      const setting = fields[name];
      return typeof setting !== "string" || !descriptor.routeSettings[name]?.test(setting);
    })
  )
    throw new Error(`${descriptor.label} needs valid account settings: ${names.join(", ")}`);
  return Object.fromEntries(names.map((name) => [name, fields[name] as string]));
}

/**
 * The options an account of this provider is stored with: the caller's, plus the kind's defaults
 * when it did not give its own. A provider that needs settings refuses an account without any.
 */
export function nativeOptionsJson(
  descriptor: NativeProviderDescriptor,
  optionsJson: string | undefined,
): string | undefined {
  if (optionsJson === undefined) {
    if (descriptor.requires.length > 0)
      throw new Error(
        `${descriptor.label} needs account settings: ${descriptor.requires.join(", ")}`,
      );
    return descriptor.options === undefined
      ? undefined
      : JSON.stringify({ [descriptor.kind]: descriptor.options });
  }
  const given = JSON.parse(optionsJson) as Record<string, unknown>;
  if (given === null || typeof given !== "object" || Array.isArray(given))
    throw new Error("Provider options must be an object");
  if (descriptor.options !== undefined && !Object.hasOwn(given, descriptor.kind))
    given[descriptor.kind] = descriptor.options;
  return JSON.stringify(given);
}

/**
 * Splits the SyPi-only `route` namespace off an options document, as `vertex` is for cloud
 * routing; the launcher only ever sees the provider namespace.
 */
export function splitRouteOptions(optionsJson: string | undefined): {
  rest: string | undefined;
  route: unknown;
} {
  if (optionsJson === undefined) return { rest: undefined, route: undefined };
  const parsed = JSON.parse(optionsJson) as Record<string, unknown>;
  const { route, ...rest } = parsed;
  return {
    rest: Object.keys(rest).length === 0 ? undefined : JSON.stringify(rest),
    route,
  };
}

export interface RoutedRequest {
  url: string;
  headers: Headers;
  body: RequestInit["body"];
}

/** Applies a descriptor's route to the dialect's request, in place; the key is already in the headers. */
export function applyNativeRoute(
  descriptor: Pick<NativeProviderDescriptor, "wire" | "route" | "label">,
  settings: RouteSettings,
  request: RoutedRequest,
  apiKey: string,
): void {
  const route = descriptor.route;
  if (route === null) return;
  if (request.url !== route.from)
    throw new Error(`${descriptor.label} request does not match its provider route`);
  const native = DIALECT_KEY_HEADER[descriptor.wire];
  if (route.keyHeader !== native) {
    if (native === "bearer") request.headers.delete("authorization");
    else request.headers.delete(native);
    if (route.keyHeader === "bearer") request.headers.set("authorization", `Bearer ${apiKey}`);
    else request.headers.set(route.keyHeader, apiKey);
  }
  request.url = route.to(settings);
  if (route.body !== undefined && typeof request.body === "string")
    request.body = route.body(request.body);
}
