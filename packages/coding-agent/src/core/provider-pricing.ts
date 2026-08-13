import type { Api, Model } from "@synthryn/sypi-ai";

export interface PricingWindow {
  readonly start: string;
  readonly end: string;
}

export interface ProviderPricingSchedule {
  readonly provider: string;
  readonly modelIds?: readonly string[];
  /** IANA time zone used by the provider's pricing documentation. */
  readonly timeZone: string;
  /** Peak windows use an inclusive start and exclusive end. */
  readonly peakWindows: readonly PricingWindow[];
}

export interface ProviderPricingStatus {
  readonly schedule: ProviderPricingSchedule;
  readonly window: PricingWindow;
  readonly windowIndex: number;
  readonly dateInTimeZone: string;
}

export interface ProviderPricingNotice extends ProviderPricingStatus {
  readonly key: string;
  readonly message: string;
}

type PricingModel = Pick<Model<Api>, "provider" | "id">;

export const PROVIDER_PRICING_SCHEDULES = [
  {
    provider: "deepseek",
    modelIds: ["deepseek-v4-flash", "deepseek-v4-pro"],
    timeZone: "UTC",
    peakWindows: [
      { start: "01:00", end: "04:00" },
      { start: "06:00", end: "10:00" },
    ],
  },
] as const satisfies readonly ProviderPricingSchedule[];

function scheduleFor(model: PricingModel): ProviderPricingSchedule | undefined {
  const schedules = PROVIDER_PRICING_SCHEDULES.filter(
    (schedule) => schedule.provider === model.provider,
  );
  return (
    schedules.find(
      (schedule) =>
        schedule.modelIds !== undefined &&
        schedule.modelIds.some((modelId) => modelId === model.id),
    ) ?? schedules.find((schedule) => schedule.modelIds === undefined)
  );
}

function timeParts(value: string): { hour: number; minute: number } | undefined {
  const match = /^(?:([01]\d|2[0-3]):([0-5]\d))$/u.exec(value);
  if (match === null) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return { hour, minute };
}

function timeZoneParts(
  now: Date,
  timeZone: string,
): { minuteOfDay: number; dateInTimeZone: string } | undefined {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  const hour = Number(values.get("hour"));
  const minute = Number(values.get("minute"));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    year === undefined ||
    month === undefined ||
    day === undefined
  ) {
    return undefined;
  }
  return { minuteOfDay: hour * 60 + minute, dateInTimeZone: `${year}-${month}-${day}` };
}

function isInWindow(minuteOfDay: number, window: PricingWindow): boolean {
  const start = timeParts(window.start);
  const end = timeParts(window.end);
  if (start === undefined || end === undefined) return false;
  const startMinute = start.hour * 60 + start.minute;
  const endMinute = end.hour * 60 + end.minute;
  if (startMinute === endMinute) return false;
  return startMinute < endMinute
    ? minuteOfDay >= startMinute && minuteOfDay < endMinute
    : minuteOfDay >= startMinute || minuteOfDay < endMinute;
}

export function getProviderPricingStatus(
  model: PricingModel,
  now: Date = new Date(),
): ProviderPricingStatus | undefined {
  const schedule = scheduleFor(model);
  if (schedule === undefined) return undefined;
  const current = timeZoneParts(now, schedule.timeZone);
  if (current === undefined) return undefined;
  const windowIndex = schedule.peakWindows.findIndex((window) =>
    isInWindow(current.minuteOfDay, window),
  );
  const window = schedule.peakWindows[windowIndex];
  return window === undefined
    ? undefined
    : { schedule, window, windowIndex, dateInTimeZone: current.dateInTimeZone };
}

export function getProviderPricingNotice(
  model: PricingModel,
  now: Date = new Date(),
): ProviderPricingNotice | undefined {
  const status = getProviderPricingStatus(model, now);
  if (status === undefined) return undefined;
  const windows = status.schedule.peakWindows
    .map((window) => `${window.start}\u2013${window.end}`)
    .join(", ");
  return {
    ...status,
    key: `${model.provider}/${model.id}:${status.dateInTimeZone}:${status.windowIndex}`,
    message: `pricing: ${model.provider}/${model.id} is in peak hours (${windows} ${status.schedule.timeZone}); requests may cost more`,
  };
}
