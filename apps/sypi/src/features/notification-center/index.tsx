import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { observeNotices } from "../notifications/observers.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { gateToasts, showToast } from "../toasts/hub.ts";
import {
  append,
  entryFromNotice,
  entryFromToast,
  markAllRead,
  quiet,
  unreadCount,
  type Entry,
} from "./model.ts";
import { CenterPanel, type PanelProps } from "./view.tsx";
import { fill } from "../../text/template.ts";

export const CENTER_OPEN = "center.open";
export const CENTER_DND = "center.dnd";
const OWNER = "notification-center";

function Panel({
  open,
  ...props
}: PanelProps & { readonly open: Store<boolean> }): ReactElement | null {
  return useStore(open, (value) => value) ? <CenterPanel {...props} /> : null;
}

/**
 * The notification center: every toast and every run, approval or error notice is kept in a
 * bounded history, counted unread in the status line (segment `notifications`) and listed by day
 * in a panel (`/inbox`, its key) with filters, search and the actions the toast carried.
 * Do-not-disturb (`/dnd`, or the daily schedule) holds toasts back but never the history.
 */
export const notificationCenter: Feature = {
  id: OWNER,
  install({ slots, client, app, config, actions }) {
    const history = createStore<readonly Entry[]>([]);
    const dnd = createStore(config.get().center.dndOnStart);
    const open = createStore(false);
    let next = 1;
    const keep = (entry: Entry | undefined): void => {
      const words = config.get().center;
      if (words.enabled && entry !== undefined) {
        history.set((now) => append(now, entry, words.limit));
      }
    };
    const stopGate = gateToasts(app, (request) => {
      keep(entryFromToast(request, next++, Date.now(), config.get().center));
      return quiet(dnd.get(), config.get().center, new Date()) ? "hold" : "show";
    });
    const stopNotices = observeNotices(app, (notice) =>
      keep(
        entryFromNotice(
          notice,
          next++,
          Date.now(),
          config.get().center,
          notice.sessionId === client.get().activeSessionId,
        ),
      ),
    );
    const trim = (): void => {
      const { limit } = config.get().center;
      history.set((now) => (now.length > limit ? now.slice(0, limit) : now));
    };
    const stopConfig = config.subscribe(trim);

    const segment: SegmentRender = ({ config: current, now }) => {
      const words = current.center;
      if (!words.enabled) return null;
      const held = quiet(dnd.get(), words, new Date(now));
      const unread = words.showBadge ? unreadCount(history.get()) : 0;
      const text = [unread > 0 ? fill(words.badge, { n: unread }) : "", held ? words.dndBadge : ""]
        .filter((part) => part !== "")
        .join(" ");
      return text === "" ? null : { text, tone: held ? "warning" : "info" };
    };
    slots.declare("statusline.segment.notifications", segment);
    // The status line redraws on app changes, so a changed count or mode nudges it.
    const nudge = (): void => app.set((state) => ({ ...state }));
    const stopNudge = [history.subscribe(nudge), dnd.subscribe(nudge)];

    const close = (): void => {
      if (!open.get()) return;
      open.set(false);
      if (config.get().center.readOnClose) history.set(markAllRead);
    };
    const panel = slots.register({
      slot: "palette",
      owner: OWNER,
      op: { kind: "add" },
      render: () => (
        <Panel
          open={open}
          history={history}
          dnd={dnd}
          actions={actions}
          close={close}
          toggleDnd={() => void actions.run(CENTER_DND)}
          markRead={() => history.set(markAllRead)}
          clear={(ids) => history.set((now) => now.filter((entry) => !ids.includes(entry.id)))}
        />
      ),
    });
    const undo = [
      actions.provide({
        id: CENTER_OPEN,
        slash: ["inbox"],
        owner: "core",
        run: () => {
          const words = config.get().center;
          if (!words.enabled) return { ok: false, reason: words.disabled };
          open.set(true);
          return undefined;
        },
      }),
      actions.provide({
        id: CENTER_DND,
        title: "Do not disturb",
        slash: ["dnd"],
        owner: "core",
        run: () => {
          const words = config.get().center;
          const on = !dnd.get();
          // Turning it on says so first: the toast is the last one it lets through.
          if (!on) dnd.set(false);
          const text = on ? words.dndOn : words.dndOff;
          if (text !== "") showToast(app, { tone: "info", text });
          if (on) dnd.set(true);
          return undefined;
        },
      }),
    ];
    return () => {
      for (const step of undo.toReversed()) step();
      for (const stop of stopNudge) stop();
      stopConfig();
      stopNotices();
      stopGate();
      if (panel.ok) panel.registration.dispose();
      open.set(false);
    };
  },
};
