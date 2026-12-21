import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  type SettingUi,
} from "../registry.ts";
import { textTable, textValues } from "../text-table.ts";

const VIEW: Pick<SettingUi, "tab" | "group"> = { tab: "Interface", group: "Stats" };
const FORMAT: Pick<SettingUi, "tab" | "group"> = { tab: "Interface", group: "Stats numbers" };

const STATS_TEXT = textTable("stats", VIEW, {
  title: ["Stats", "Title", "Heading of the stats page."],
  rangeLabel: ["Last {days} days", "Range label", "Name of a time range; {days}."],
  rangeLabelShort: [
    "{days}d",
    "Short range label",
    "Name of a time range on a narrow window; {days}.",
  ],
  tokensHeading: ["Tokens per day", "Tokens heading", "Heading over the tokens chart."],
  costHeading: ["Cost per day", "Cost heading", "Heading over the cost chart."],
  sessionsHeading: ["Sessions per day", "Sessions heading", "Heading over the sessions chart."],
  messagesHeading: ["Messages per day", "Messages heading", "Heading over the messages chart."],
  modelsHeading: ["By model and provider", "Models heading", "Heading over the models table."],
  toolsHeading: ["Top tools", "Tools heading", "Heading over the tools table."],
  requests: ["Requests", "Requests figure", "Label of the request count."],
  input: ["Input", "Input figure", "Label of the input token total."],
  output: ["Output", "Output figure", "Label of the output token total."],
  cost: ["Cost", "Cost figure", "Label of the cost total."],
  cacheHit: ["Cache hits", "Cache figure", "Label of the share of input served from a cache."],
  sessions: ["Sessions", "Sessions figure", "Label of the number of active sessions."],
  messages: ["Messages", "Messages figure", "Label of the message count."],
  columnModel: ["Model", "Model column", "Heading of the model column."],
  columnProvider: ["Provider", "Provider column", "Heading of the provider column."],
  columnRequests: ["Req", "Requests column", "Heading of the request count column."],
  columnTokens: ["Tokens", "Tokens column", "Heading of the token column."],
  columnCost: ["Cost", "Cost column", "Heading of the cost column."],
  columnTool: ["Tool", "Tool column", "Heading of the tool column."],
  columnCalls: ["Calls", "Calls column", "Heading of the call count column."],
  columnFailures: ["Failed", "Failures column", "Heading of the failed call column."],
  unknownModel: ["unknown", "Unknown model", "Written for requests whose model was not recorded."],
  missing: ["n/a", "Missing value", "Written in place of a number nobody reported."],
  partialCost: [
    "{value}+",
    "Partial cost",
    "How a cost is written when some requests reported none; {value}.",
  ],
  undated: [
    "{count} earlier requests have no date and are left out of the chart",
    "Undated note",
    "Shown when stored requests carry no date; {count}.",
  ],
  noData: [
    "Nothing to show for this range yet",
    "Empty range",
    "Shown when the range holds no request, tool call or message.",
  ],
  noModels: ["No requests in this range", "No models", "Shown over an empty models table."],
  noTools: ["No tool calls in this range", "No tools", "Shown over an empty tools table."],
  reading: [
    "Reading history: {done} requests read",
    "Reading",
    "Shown while saved requests are read; {done}.",
  ],
  more: [
    "Older history is waiting: press {key} to read more",
    "More history",
    "Shown when a read stopped at its budget; {key}.",
  ],
  unsupported: [
    "This runtime cannot list saved requests; only live activity is counted",
    "Unsupported",
    "Shown when the runtime offers no saved request catalogue.",
  ],
  failed: [
    "History could not be read: {reason}",
    "Read failed",
    "Shown when a read failed; {reason}.",
  ],
  keyShort: ["1", "First range key", "Selects the first time range."],
  keyMedium: ["2", "Second range key", "Selects the second time range."],
  keyLong: ["3", "Third range key", "Selects the third time range."],
  keyMetric: ["m", "Metric key", "Switches the chart between tokens, cost, sessions and messages."],
  keySync: ["r", "Read key", "Reads more saved history."],
  keyTab: ["t", "Tab key", "Switches between Overview, Speed, Cache, Errors and Traces."],
  tabOverview: ["Overview", "Overview tab", "Name of the first tab."],
  tabSpeed: ["Speed", "Speed tab", "Name of the speed tab."],
  tabCache: ["Cache", "Cache tab", "Name of the cache tab."],
  tabErrors: ["Errors", "Errors tab", "Name of the errors tab."],
  tabTraces: ["Traces", "Traces tab", "Name of the traces tab."],
  speedHeading: [
    "Time to first token",
    "Speed heading",
    "Heading over the time to first token table.",
  ],
  tpsHeading: [
    "Output tokens per second",
    "Tokens per second heading",
    "Heading over the tokens per second table.",
  ],
  cacheHeading: ["Cache savings by model", "Cache heading", "Heading over the cache table."],
  errorsHeading: ["Errors by kind", "Errors heading", "Heading over the error counts."],
  latestHeading: [
    "Latest failed requests",
    "Latest errors heading",
    "Heading over the latest failed requests.",
  ],
  tracesHeading: ["Recent requests", "Traces heading", "Heading over the recent requests."],
  detailHeading: ["Request details", "Details heading", "Heading over the opened request."],
  columnP50: ["p50", "Median column", "Heading of the median column."],
  columnP90: ["p90", "90th percentile column", "Heading of the 90th percentile column."],
  columnSamples: ["n", "Samples column", "Heading of the sample count column."],
  columnInput: ["In", "Input column", "Heading of the input token column."],
  columnCached: ["Cached", "Cached column", "Heading of the cached token column."],
  columnShare: ["Hit", "Hit share column", "Heading of the cache share column."],
  columnSaved: ["Saved", "Saved column", "Heading of the cache savings column."],
  columnKind: ["Kind", "Kind column", "Heading of the error kind column."],
  columnCount: ["Count", "Count column", "Heading of the count column."],
  columnOutcome: ["Outcome", "Outcome column", "Heading of the outcome column."],
  columnTime: ["Time", "Time column", "Heading of the duration column."],
  columnTtft: ["TTFT", "TTFT column", "Heading of the time to first token column."],
  columnOut: ["Out", "Output column", "Heading of the output token column."],
  columnWhen: ["When", "When column", "Heading of the time of day column."],
  allModels: ["All models", "All models", "Row for every model together."],
  noSpeed: ["No timed requests in this range", "No speed", "Shown when no request has a timing."],
  noCache: ["No requests in this range", "No cache", "Shown over an empty cache table."],
  noErrors: ["No failed requests in this range", "No errors", "Shown when nothing failed."],
  noTraces: ["No requests recorded yet", "No traces", "Shown over an empty trace list."],
  meanSpeed: [
    "Mean speed: {value} tokens/s",
    "Mean speed",
    "Mean output tokens per second; {value}.",
  ],
  savedNote: [
    "Reads priced at {share}% of input; n/a: no price",
    "Savings note",
    "Estimate note; {share}.",
  ],
  detailLine: [
    "{model} via {provider}: {outcome}, {duration}, first {ttft}, {tokens} out",
    "Detail line",
    "One request.",
  ],
  noRollups: ["Could not be stored: {reason}", "Storage failure", "Store error; {reason}."],
  close: ["Close", "Close button", "Label of the button that closes the stats page."],
  hints: [
    "1/2/3 range  t tab  m metric  r read history  Esc close",
    "Hints",
    "Key hints at the bottom of the stats page.",
  ],
});

const metric = choiceSetting({
  id: "stats.defaultMetric",
  default: "tokens",
  options: ["tokens", "cost", "sessions", "messages"] as const,
  description: "What the chart shows when the page opens.",
  ui: { ...VIEW, label: "Default chart" },
});

const rangeShort = intSetting({
  id: "stats.rangeShort",
  default: 7,
  min: 1,
  max: 365,
  description: "Days of the first time range.",
  ui: { ...VIEW, label: "First range (days)" },
});
const rangeMedium = intSetting({
  id: "stats.rangeMedium",
  default: 30,
  min: 1,
  max: 365,
  description: "Days of the second time range.",
  ui: { ...VIEW, label: "Second range (days)" },
});
const rangeLong = intSetting({
  id: "stats.rangeLong",
  default: 90,
  min: 1,
  max: 365,
  description: "Days of the third time range.",
  ui: { ...VIEW, label: "Third range (days)" },
});
const defaultRange = choiceSetting({
  id: "stats.defaultRange",
  default: "medium",
  options: ["short", "medium", "long"] as const,
  description: "Which time range the page opens on.",
  ui: { ...VIEW, label: "Default range" },
});
const chartHeight = intSetting({
  id: "stats.chartHeight",
  default: 5,
  min: 2,
  max: 24,
  description: "Rows of the chart plot.",
  ui: { ...VIEW, label: "Chart height" },
});
const chartMode = choiceSetting({
  id: "stats.chartMode",
  default: "blocks",
  options: ["blocks", "braille", "text", "table", "rows"] as const,
  description: "How the chart is drawn.",
  ui: { ...VIEW, label: "Chart style" },
});
const topModels = intSetting({
  id: "stats.topModels",
  default: 5,
  min: 1,
  max: 50,
  description: "Rows of the models table.",
  ui: { ...VIEW, label: "Models listed" },
});
const topTools = intSetting({
  id: "stats.topTools",
  default: 5,
  min: 1,
  max: 50,
  description: "Rows of the tools table.",
  ui: { ...VIEW, label: "Tools listed" },
});
const sideBySide = intSetting({
  id: "stats.sideBySide",
  default: 160,
  min: 20,
  max: 400,
  description: "Terminal width from which the two tables sit side by side.",
  ui: { ...VIEW, label: "Tables side by side from (cells)" },
});
const autoRead = boolSetting({
  id: "stats.autoRead",
  default: true,
  description: "Read saved history when the page opens.",
  ui: { ...VIEW, label: "Read history on open" },
});
const readBudget = intSetting({
  id: "stats.readBudget",
  default: 200,
  min: 10,
  max: 5000,
  description: "Saved requests read per pass; older history is read on the next pass.",
  ui: { ...VIEW, label: "Requests per read" },
});
const trackLive = boolSetting({
  id: "stats.trackLive",
  default: true,
  description: "Count tool calls, messages and the dates of new requests as they happen.",
  ui: { ...VIEW, label: "Track live activity" },
});
const retainDays = intSetting({
  id: "stats.retainDays",
  default: 400,
  min: 7,
  max: 3650,
  description: "Days of daily totals and per-model rollups kept on disk.",
  ui: { ...VIEW, label: "Days kept" },
});
const traceLimit = intSetting({
  id: "stats.traceLimit",
  default: 200,
  min: 10,
  max: 5000,
  description: "Recent requests kept for the Speed, Errors and Traces tabs; older ones drop out.",
  ui: { ...VIEW, label: "Requests kept" },
});
const cacheReadPercent = intSetting({
  id: "stats.cacheReadPercent",
  default: 10,
  min: 0,
  max: 100,
  description:
    "What a cache read costs as a share of the model's input price, for models without a published cache-read price; the rest of the price is counted as saved. Models with a published cache-read price use it instead.",
  ui: { ...VIEW, label: "Cache read price (% of input)" },
});
const dayBoundary = choiceSetting({
  id: "stats.dayBoundary",
  default: "local",
  options: ["local", "utc"] as const,
  description: "Whether a day starts at local midnight or at UTC midnight.",
  ui: { ...FORMAT, label: "Day boundary" },
});
const currencySymbol = textSetting({
  id: "stats.currencySymbol",
  default: "$",
  empty: true,
  description: "Written next to a cost.",
  ui: { ...FORMAT, label: "Currency symbol" },
});
const symbolPosition = choiceSetting({
  id: "stats.symbolPosition",
  default: "before",
  options: ["before", "after"] as const,
  description: "Whether the currency symbol comes before or after the amount.",
  ui: { ...FORMAT, label: "Symbol position" },
});
const currencyRate = textSetting({
  id: "stats.currencyRate",
  default: "1",
  pattern: /^\d+(\.\d+)?$/u,
  expect: "a positive number such as 0.92",
  description: "Units of your currency per US dollar; providers report dollars.",
  ui: { ...FORMAT, label: "Units per US dollar" },
});
const costDecimals = intSetting({
  id: "stats.costDecimals",
  default: 2,
  min: 0,
  max: 8,
  description: "Decimals of a cost.",
  ui: { ...FORMAT, label: "Cost decimals" },
});
const tokenFormat = choiceSetting({
  id: "stats.tokenFormat",
  default: "grouped",
  options: ["grouped", "compact", "plain"] as const,
  description: "12,345 (grouped), 12.3k (compact) or 12345 (plain).",
  ui: { ...FORMAT, label: "Token format" },
});

export const STATS_SETTINGS: readonly SettingDefinition[] = [
  ...Object.values(STATS_TEXT),
  metric,
  rangeShort,
  rangeMedium,
  rangeLong,
  defaultRange,
  chartHeight,
  chartMode,
  topModels,
  topTools,
  sideBySide,
  autoRead,
  readBudget,
  trackLive,
  retainDays,
  traceLimit,
  cacheReadPercent,
  dayBoundary,
  currencySymbol,
  symbolPosition,
  currencyRate,
  costDecimals,
  tokenFormat,
];

export type StatsMetric = "tokens" | "cost" | "sessions" | "messages";
export type StatsRange = "short" | "medium" | "long";

export interface StatsConfig extends Readonly<Record<keyof typeof STATS_TEXT, string>> {
  readonly defaultMetric: StatsMetric;
  readonly rangeDays: Readonly<Record<StatsRange, number>>;
  readonly defaultRange: StatsRange;
  readonly chartHeight: number;
  readonly chartMode: "blocks" | "braille" | "text" | "table" | "rows";
  readonly topModels: number;
  readonly topTools: number;
  readonly sideBySide: number;
  readonly autoRead: boolean;
  readonly readBudget: number;
  readonly trackLive: boolean;
  readonly retainDays: number;
  readonly traceLimit: number;
  readonly cacheReadPercent: number;
  readonly utc: boolean;
  readonly currencySymbol: string;
  readonly symbolPosition: "before" | "after";
  readonly currencyRate: number;
  readonly costDecimals: number;
  readonly tokenFormat: "grouped" | "compact" | "plain";
}

export function statsConfig(get: <T>(definition: SettingDefinition<T>) => T): StatsConfig {
  return {
    ...textValues(STATS_TEXT, get),
    defaultMetric: get(metric),
    rangeDays: { short: get(rangeShort), medium: get(rangeMedium), long: get(rangeLong) },
    defaultRange: get(defaultRange),
    chartHeight: get(chartHeight),
    chartMode: get(chartMode),
    topModels: get(topModels),
    topTools: get(topTools),
    sideBySide: get(sideBySide),
    autoRead: get(autoRead),
    readBudget: get(readBudget),
    trackLive: get(trackLive),
    retainDays: get(retainDays),
    traceLimit: get(traceLimit),
    cacheReadPercent: get(cacheReadPercent),
    utc: get(dayBoundary) === "utc",
    currencySymbol: get(currencySymbol),
    symbolPosition: get(symbolPosition),
    currencyRate: Number(get(currencyRate)),
    costDecimals: get(costDecimals),
    tokenFormat: get(tokenFormat),
  };
}
