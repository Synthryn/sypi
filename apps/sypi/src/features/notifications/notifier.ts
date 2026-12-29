import type { NotificationChannel, NotificationEvent } from "../../config/domains/notifications.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { Store } from "../../state/create-store.ts";

/** What a notification says. Built from settings text only, never from transcript or tool content. */
export interface Notice {
  readonly event: NotificationEvent;
  readonly title: string;
  readonly body: string;
  /** The session the notice is about, when it is about one. */
  readonly sessionId?: string;
  /** A job notice: it ended badly. */
  readonly failed?: boolean;
  /** Raise it even while the terminal has the focus. */
  readonly evenFocused?: boolean;
}

/** The events that need the person: they ring the bell, and `whileFocused` announces them. */
const ASSERTIVE: ReadonlySet<NotificationEvent> = new Set([
  "approval",
  "question",
  "runFinished",
  "error",
]);

/** True when the notice reached the person's screen, so a fallback need not repeat it. */
export type Channel = (notice: Notice) => unknown;
export type Channels = Readonly<Record<NotificationChannel, Channel | undefined>>;

const minutes = (clock: string): number => {
  const [hours = "0", mins = "0"] = clock.split(":");
  return Number(hours) * 60 + Number(mins);
};

/** Whether `at` falls in the quiet window; a start after the end means overnight, equal times mean never. */
export function inQuietHours(at: Date, from: string, to: string): boolean {
  const start = minutes(from);
  const end = minutes(to);
  const now = at.getHours() * 60 + at.getMinutes();
  if (start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

export interface NotifierDeps {
  readonly config: Store<SypiConfig>;
  readonly channels: Channels;
  /** The multiplexer's own message line; it decides for itself whether it applies (its setting), so it is not a listed channel. */
  readonly multiplexer?: Channel;
  /** Whether a desktop notification would land on another machine's screen. */
  readonly remote: () => boolean;
  readonly now?: () => Date;
}

/** Resolves to true when the channel dealt with the notice; a failing channel must not break the others or the run. */
const deliver = (channel: Channel, notice: Notice): Promise<boolean> =>
  Promise.resolve()
    .then(() => channel(notice))
    .then(
      (handled) => handled === true,
      () => false,
    );

/** Routes a notice to the channels the settings turn on; returns the channels it used. */
export function createNotifier(deps: NotifierDeps): (notice: Notice) => NotificationChannel[] {
  const now = deps.now ?? (() => new Date());
  return (notice) => {
    const { notifications } = deps.config.get();
    if (!notifications.enabled || !notifications.events[notice.event]) return [];
    const { quiet } = notifications;
    if (quiet.enabled && inQuietHours(now(), quiet.from, quiet.to)) return [];
    const used: NotificationChannel[] = [];
    const wanted = (name: NotificationChannel): Channel | undefined => {
      if (!notifications.channels[name] || (name === "native" && deps.remote())) return undefined;
      const channel = deps.channels[name];
      if (channel !== undefined) used.push(name);
      return channel;
    };
    const terminal = wanted("terminal");
    const native = wanted("native");
    // One event, one popup: the system and multiplexer messages stand in for a terminal that raised none.
    const raised =
      terminal === undefined
        ? Promise.resolve(false)
        : deliver(terminal, {
            ...notice,
            evenFocused: notifications.whileFocused && ASSERTIVE.has(notice.event),
          });
    const fallback = (handled: boolean): void => {
      if (handled && !notifications.nativeAlways) return;
      if (native !== undefined) void deliver(native, notice);
      if (deps.multiplexer !== undefined) void deliver(deps.multiplexer, notice);
    };
    void raised.then(fallback);
    const ntfy = wanted("ntfy");
    if (ntfy !== undefined) void deliver(ntfy, notice);
    if (ASSERTIVE.has(notice.event)) {
      const bell = wanted("bell");
      if (bell !== undefined) void deliver(bell, notice);
    }
    return used;
  };
}
