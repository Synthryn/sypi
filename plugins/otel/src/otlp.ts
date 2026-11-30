import { randomBytes } from "node:crypto";

/** A double attribute (a whole-number cost is still a double). */
export interface Double {
  readonly double: number;
}
export const dbl = (value: number): Double => ({ double: value });
export type Attrs = Readonly<Record<string, string | number | boolean | Double | undefined>>;

const value = (v: string | number | boolean | Double): Record<string, string | number | boolean> =>
  typeof v === "string"
    ? { stringValue: v }
    : typeof v === "boolean"
      ? { boolValue: v }
      : typeof v === "number"
        ? { intValue: String(Math.round(v)) }
        : { doubleValue: v.double };

export interface Attribute {
  readonly key: string;
  readonly value: Record<string, string | boolean | number>;
}

export const attributes = (attrs: Attrs): Attribute[] =>
  Object.entries(attrs)
    .filter(
      (entry): entry is [string, string | number | boolean | Double] => entry[1] !== undefined,
    )
    .map(([key, v]) => ({ key, value: value(v) }));

/** OTLP/JSON timestamps are decimal nanoseconds as text. */
export const nanos = (ms: number): string => String(BigInt(Math.round(ms)) * 1_000_000n);

export const traceId = () => randomBytes(16).toString("hex");
export const spanId = () => randomBytes(8).toString("hex");

/** The span kinds OTLP numbers: internal 1, client 3. */
export interface Span {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: 1 | 3;
  readonly startMs: number;
  readonly endMs: number;
  readonly attributes: Attrs;
  readonly links?: readonly { readonly traceId: string; readonly spanId: string }[];
  /** Whether the work failed: the span's status is ERROR (no message is ever attached). */
  readonly error?: boolean;
  /** Whether the work succeeded (status OK). */
  readonly ok?: boolean;
}

/** One span as JSON text; the queue keeps text so its size is known. */
export const encodeSpan = (s: Span): string =>
  JSON.stringify({
    traceId: s.traceId,
    spanId: s.spanId,
    ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
    name: s.name,
    kind: s.kind,
    startTimeUnixNano: nanos(s.startMs),
    endTimeUnixNano: nanos(Math.max(s.startMs, s.endMs)),
    attributes: attributes(s.attributes),
    ...(s.links?.length ? { links: s.links } : {}),
    ...(s.error ? { status: { code: 2 } } : s.ok ? { status: { code: 1 } } : {}),
  });

export interface Resource {
  readonly attributes: Attribute[];
}
export const resourceOf = (attrs: Attrs): Resource => ({ attributes: attributes(attrs) });

/** A traces export of already-encoded spans. */
export const tracesBody = (resource: Resource, spans: readonly string[]): string =>
  `{"resourceSpans":[{"resource":${JSON.stringify(resource)},"scopeSpans":[{"scope":{"name":"sypi"},"spans":[${spans.join(",")}]}]}]}`;

export interface Series {
  readonly name: string;
  readonly unit: string;
  readonly description: string;
  readonly double: boolean;
  readonly attributes: Attrs;
  readonly value: number;
}

/** A metrics export of monotonic cumulative sums, one metric per name. */
export function metricsBody(
  resource: Resource,
  startMs: number,
  nowMs: number,
  series: readonly Series[],
): string {
  const byName = new Map<string, Series[]>();
  for (const s of series) byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
  const metrics = [...byName].map(([name, list]) => ({
    name,
    unit: list[0]?.unit,
    description: list[0]?.description,
    sum: {
      aggregationTemporality: 2,
      isMonotonic: true,
      dataPoints: list.map((s) => ({
        attributes: attributes(s.attributes),
        startTimeUnixNano: nanos(startMs),
        timeUnixNano: nanos(nowMs),
        ...(s.double ? { asDouble: s.value } : { asInt: String(Math.round(s.value)) }),
      })),
    },
  }));
  return JSON.stringify({
    resourceMetrics: [{ resource, scopeMetrics: [{ scope: { name: "sypi" }, metrics }] }],
  });
}
