/** A consented endpoint: the folder prefix (or exact URL) the collector's POSTs may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly url: string;
}

/** Package settings: the consented destination (written by the guided setup) and every export choice. */
export interface Configuration {
  /** The first consented POST address; null while the collector is not connected. */
  readonly destination: Destination | null;
  readonly enabled: boolean;
  readonly serviceName: string;
  /** `key=value` resource attributes of every export. */
  readonly resource: Readonly<Record<string, string>>;
  readonly tracesPath: string;
  readonly metricsPath: string;
  /** Share of runs (0 to 100) whose trace is exported; metrics always count every run. */
  readonly samplingPercent: number;
  readonly exportMetrics: boolean;
  /** Whether a tool span and its counter name the kind of tool (`command`, `edit`, ...). */
  readonly includeToolNames: boolean;
  /** Whether model spans and counters name the model. */
  readonly includeModelNames: boolean;
  /** Spans waiting for a collector; the oldest are dropped past it. */
  readonly queueSpans: number;
  readonly timeoutSeconds: number;
}

export const SETUP =
  "OpenTelemetry export is not connected. Run the palette action “Connect an HTTP API” with your collector's address " +
  "(for example http://127.0.0.1:4318 or https://otlp.example.com) and, if it needs one, its API key as the token; " +
  "the plugin adds the traces and metrics paths itself.";

export const DEFAULTS = {
  enabled: true,
  serviceName: "sypi",
  tracesPath: "/v1/traces",
  metricsPath: "/v1/metrics",
  samplingPercent: 100,
  exportMetrics: true,
  includeToolNames: false,
  includeModelNames: true,
  queueSpans: 512,
  timeoutSeconds: 10,
} as const;

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : fallback;
const text = (value: unknown, fallback: string, max: number) =>
  typeof value === "string" && value.trim() !== "" && value.trim().length <= max
    ? value.trim()
    : fallback;
const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

/** A path below the collector's address: absolute, no dot segment, query, fragment, escape or control character. */
const path = (value: unknown, fallback: string): string => {
  const given = text(value, fallback, 128);
  return /^\/[A-Za-z0-9._~/-]*$/u.test(given) && !/(^|\/)\.\.?(\/|$)/u.test(given)
    ? given
    : fallback;
};

const KEY = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/u;
/** `team=platform,env=dev`: up to 16 pairs; a malformed pair is skipped. */
export function parseResource(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value !== "string") return out;
  for (const pair of value.split(",").slice(0, 16)) {
    const at = pair.indexOf("=");
    const key = pair.slice(0, at).trim();
    const val = pair.slice(at + 1).trim();
    if (at > 0 && KEY.test(key) && val.length > 0 && val.length <= 128 && !/\p{Cc}/u.test(val))
      out[key] = val;
  }
  return out;
}

function post(config: Record<string, unknown>): Destination | null {
  if (!Array.isArray(config["destinations"])) return null;
  for (const entry of config["destinations"] as Record<string, unknown>[]) {
    const { destinationId, destinationRevision, method, url } = entry ?? {};
    if (
      method === "POST" &&
      typeof destinationId === "string" &&
      typeof destinationRevision === "string" &&
      typeof url === "string" &&
      /^https?:\/\//iu.test(url) &&
      URL.canParse(url)
    )
      return { destinationId, destinationRevision, url: url.replace(/\/+$/u, "") };
  }
  return null;
}

/** The profile's package settings with the manifest's defaults for what is missing or out of range. */
export function configuration(value: unknown): Configuration {
  const c = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    destination: post(c),
    enabled: flag(c["enabled"], DEFAULTS.enabled),
    serviceName: text(c["serviceName"], DEFAULTS.serviceName, 64),
    resource: parseResource(c["resourceAttributes"]),
    tracesPath: path(c["tracesPath"], DEFAULTS.tracesPath),
    metricsPath: path(c["metricsPath"], DEFAULTS.metricsPath),
    samplingPercent: clamp(c["samplingPercent"], 0, 100, DEFAULTS.samplingPercent),
    exportMetrics: flag(c["exportMetrics"], DEFAULTS.exportMetrics),
    includeToolNames: flag(c["includeToolNames"], DEFAULTS.includeToolNames),
    includeModelNames: flag(c["includeModelNames"], DEFAULTS.includeModelNames),
    queueSpans: clamp(c["queueSpans"], 16, 4096, DEFAULTS.queueSpans),
    timeoutSeconds: clamp(c["timeoutSeconds"], 1, 20, DEFAULTS.timeoutSeconds),
  };
}
