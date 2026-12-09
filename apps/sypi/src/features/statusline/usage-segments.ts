import { modelLabel } from "../effort/status.ts";
import { compact } from "./machine-segments.ts";
import { providerIconId } from "./provider-icon.ts";
import type { SegmentData, SegmentRender } from "./segments.ts";

/** `12s`, `4m05s`, `1h20m`. */
export function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/** Input, output and total tokens of the open session, as the runtime's receipts total them. */
export const tokensSegment: SegmentRender = ({ readings: { cost } }) =>
  cost === undefined || cost.tokens === 0
    ? null
    : {
        text: `in ${compact(cost.input)} out ${compact(cost.output)} total ${compact(cost.tokens)}`,
        tone: "neutral",
      };

/** Share of the input served from the provider's cache, and the tokens read from it. */
export const cacheSegment: SegmentRender = ({ readings: { cost } }) => {
  if (cost === undefined || cost.cacheRead === null) return null;
  const hit = cost.input > 0 ? `${Math.round((cost.cacheRead / cost.input) * 100)}% ` : "";
  return { text: `cache ${hit}(${compact(cost.cacheRead)} read)`, tone: "neutral" };
};

/**
 * Output tokens per second of the newest turn. The runtime reports no streaming timestamps, so
 * this is the turn's output over its whole wall time (tool and wait time included).
 */
export const rateSegment: SegmentRender = ({ readings: { cost, timing } }) => {
  if (cost === undefined || timing === undefined || timing.end === null) return null;
  if (timing.baseline === null) return null;
  const tokens = cost.output - timing.baseline;
  const seconds = (timing.end - timing.start) / 1000;
  return tokens > 0 && seconds > 0
    ? { text: `${Math.round(tokens / seconds)} tok/s`, tone: "neutral" }
    : null;
};

/** Time of the newest turn (running or finished) and the session's total working time. */
export const elapsedSegment: SegmentRender = ({ readings: { timing } }) => {
  if (timing === undefined) return null;
  const running = timing.end === null;
  const turn = (timing.end ?? Date.now()) - timing.start;
  return {
    text: `turn ${span(turn)} session ${span(timing.spent + (running ? turn : 0))}`,
    tone: "neutral",
    ...(running ? { refresh: "minute" as const } : {}),
  };
};

const VERSION_SUFFIX = /[-@](\d{8}|latest)$/u;

/** The model in the format `statusline.modelFormat` names; `name` is the model with its effort as `effort.format` words it. */
export const modelSegment: SegmentRender = (data) => {
  const text = modelText(data);
  if (text === null || !data.config.statusline.providerIcon) return text;
  const model = data.app.runtime?.model ?? "";
  const provider = model.includes("/") ? model.slice(0, model.indexOf("/")) : undefined;
  return `${data.theme.icons[providerIconId(provider)]} ${text}`;
};

/** The reasoning effort alone, as the model is set to it; hidden while none is. */
export const effortSegment: SegmentRender = ({ app }) => app.runtime?.effort ?? null;

const modelText = ({ app, config }: SegmentData): string | null => {
  const runtime = app.runtime;
  const model = runtime?.model;
  if (model === undefined) return null;
  const { modelFormat: format } = config.statusline;
  const effortFormat = config.modelRoles.effortFormat;
  if (format === "name") return modelLabel(runtime, effortFormat) ?? null;
  const slash = model.indexOf("/");
  const provider = slash > 0 ? model.slice(0, slash) : undefined;
  const base = format.startsWith("id") ? model : model.slice(slash + 1).replace(VERSION_SUFFIX, "");
  const named = format.endsWith("+effort")
    ? (modelLabel(
        { model: base, ...(runtime?.effort === undefined ? {} : { effort: runtime.effort }) },
        effortFormat,
      ) ?? base)
    : base;
  return format.endsWith("+provider") && provider !== undefined ? `${named} (${provider})` : named;
};
