import type { Meter, Period } from "./budget.ts";
import type { Configuration } from "./config.ts";

/** Dollars in the display currency. */
export function money(config: Configuration, usd: number): string {
  const number = (usd * config.currencyRate).toFixed(config.currencyDecimals);
  return config.symbolAfter
    ? `${number} ${config.currencySymbol}`.trimEnd()
    : `${config.currencySymbol}${number}`;
}

export function tokens(count: number): string {
  if (count >= 1e9) return `${(count / 1e9).toFixed(1)}B`;
  if (count >= 1e6) return `${(count / 1e6).toFixed(1)}M`;
  if (count >= 1e4) return `${Math.round(count / 1e3)}k`;
  if (count >= 1e3) return `${(count / 1e3).toFixed(1)}k`;
  return String(count);
}

export function bar(config: Configuration, fraction: number): string {
  const full = Math.round(Math.min(1, Math.max(0, fraction)) * config.barWidth);
  return config.barFull.repeat(full) + config.barEmpty.repeat(config.barWidth - full);
}

export const PERIOD: Readonly<Record<Period, string>> = {
  session: "session",
  day: "today",
  month: "this month",
};

export const amount = (config: Configuration, meter: Meter, value: number): string =>
  meter.kind === "money" ? money(config, value) : `${tokens(Math.round(value))} tok`;

export const glyph = (config: Configuration, level: Meter["level"] | "idle"): string =>
  level === "stop" ? config.glyphStop : level === "warn" ? config.glyphWarn : config.glyphOk;

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template
    .replaceAll(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole)
    .replaceAll(/\s+/gu, " ")
    .trim();

/** The status line text for the tightest meter, or today's spend when no limit is set. */
export function segment(config: Configuration, meter: Meter | undefined, todayUsd: number): string {
  if (meter)
    return fill(config.segmentFormat, {
      glyph: glyph(config, meter.level),
      scope: PERIOD[meter.period],
      used: amount(config, meter, meter.used),
      limit: amount(config, meter, meter.limit),
      percent: String(Math.round(meter.percent)),
    });
  if (todayUsd <= 0) return "";
  return fill(config.segmentFormatNoLimit, {
    glyph: glyph(config, "ok"),
    scope: PERIOD.day,
    used: money(config, todayUsd),
  });
}

/** One warning or stop sentence for a meter. */
export function sentence(config: Configuration, meter: Meter): string {
  const what = meter.kind === "money" ? "spend" : "token";
  const shown = `${amount(config, meter, meter.used)} of ${amount(config, meter, meter.limit)}`;
  return meter.level === "stop"
    ? `The ${PERIOD[meter.period]} ${what} limit is reached (${shown}).`
    : `${Math.round(meter.percent)}% of the ${PERIOD[meter.period]} ${what} limit is used (${shown}).`;
}
