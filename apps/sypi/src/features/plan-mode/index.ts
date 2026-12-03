import { createElement } from "react";
import { createStore } from "../../state/create-store.ts";
import { QuestionSheet, closeOnSessionChange, type Question } from "../question-sheet.tsx";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { ActionResult } from "../../actions/registry.ts";
import { pluginProviders, providerOf } from "../../runtime/roles.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import { excerpt } from "../fork/model.ts";
import { commandActionId } from "../plugin-views/commands.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { chipText, followUp, readPlanPanel, type PlanPanel } from "./model.ts";

export const PLAN_TOGGLE = "plan.toggle";
export const PLAN_FRESH = "plan.fresh";

const segment: SegmentRender = ({ app, config }) => chipText(app.planMode, config.planMode);

/**
 * The plan package's plan mode on screen: a status-line chip (`plan`) while it is on, and the
 * messages the agent gets when the person approves a plan, sends it back, or starts plan mode
 * with a task. The plan itself, with Approve / Revise / Cancel, is the package's own panel, drawn
 * by the plugin views; this feature reads that panel back and never decides anything for the person.
 * The package numbers every transition: the client acts once on each new number, and never on
 * those a session already held when it was opened.
 *
 * `/plan-fresh` (action `plan.fresh`) continues an approved plan in a new session whose first
 * message holds only that plan; `plan.freshSession` offers it with a notice or does it on approval.
 */
export function planModeFeature(deps: {
  readonly views: PluginViews;
  readonly control: RuntimeControl;
}): Feature {
  return {
    id: "plan-mode",
    install({ slots, app, actions, client, config }) {
      /** The package's newest panel, whichever session it is for: what the opened session already held. */
      const newest = (): PlanPanel | undefined =>
        readPlanPanel(deps.views.deliveries(), providerOf("plan-view")?.package);
      const mirror = (panel: PlanPanel | undefined): void =>
        app.set((state) => {
          const phase = panel === undefined || panel.phase === "off" ? undefined : panel.phase;
          return state.planMode === phase ? state : { ...state, planMode: phase };
        });
      let epoch = deps.views.epoch();
      const question = createStore<Question | undefined>(undefined);
      // What the client has already handled: the panel when its session opened, then each one acted on.
      let handled = newest();
      const sync = (): void => {
        const latest = newest();
        // Another session's panel is not this session's: until the client shows that session, no panel.
        const panel = latest?.session === client.get().activeSessionId ? latest : undefined;
        mirror(panel);
        if (deps.views.epoch() !== epoch) {
          // A session was opened: what it holds now happened before and is only shown.
          epoch = deps.views.epoch();
          handled = latest;
          return;
        }
        const before = handled?.session === panel?.session ? handled : undefined;
        if (panel === undefined || panel.transition <= (before?.transition ?? 0)) return;
        handled = panel;
        const words = config.get().planMode;
        const approved = words.enabled && before?.phase === "review" && panel.phase === "approved";
        if (approved && words.freshSession === "always") {
          void actions.run(PLAN_FRESH);
          return;
        }
        const message = followUp(before, panel, words);
        if (approved && words.freshSession === "ask" && words.freshOffer.trim() !== "") {
          // Nothing is sent yet: a run started here would make the fresh session refuse to start.
          const stay = (): void => {
            if (message?.trim()) void actions.run("session.send", message);
          };
          question.set({
            title: words.freshTitle,
            body: words.freshOffer,
            yes: words.freshYes,
            no: words.freshNo,
            session: client.get().activeSessionId,
            accept: () => void actions.run(PLAN_FRESH),
            decline: stay,
          });
          return;
        }
        if (message?.trim()) void actions.run("session.send", message);
      };
      /** A new session whose first message is the approved plan and nothing of the old conversation. */
      const startFresh = async (): Promise<ActionResult> => {
        const words = config.get().planMode;
        const panel = newest();
        const handoff = deps.control.handoff;
        const fail = (reason: string): ActionResult => {
          postNotice(client, reason);
          return { ok: false, reason };
        };
        if (
          panel === undefined ||
          panel.session !== client.get().activeSessionId ||
          panel.phase !== "approved"
        )
          return fail("There is no approved plan in this session to continue.");
        if (panel.plan === undefined || handoff === undefined)
          return fail("This runtime cannot start a session from a plan.");
        const title = panel.plan.split("\n")[0] ?? "";
        const started = await handoff.start({
          excerpt: excerpt(title, config.get().fork.excerptChars),
        });
        if (!started.ok) return fail(started.reason);
        client.switchSession(started.sessionId);
        const sent = await deps.control.send(fill(words.freshSeed, { plan: panel.plan }));
        return sent.ok ? { ok: true } : fail(sent.reason);
      };
      let shown = client.get().activeSessionId;
      mirror(handled?.session === client.get().activeSessionId ? handled : undefined);
      slots.declare("statusline.segment.plan", segment);
      // The key does what the package's own command does: `/plan` starts plan mode, `/plan off` leaves it.
      const undoToggle = actions.provide({
        id: PLAN_TOGGLE,
        title: "Toggle plan mode",
        run() {
          const command = actions.get(commandActionId("plan", "plan"));
          if (command === undefined)
            return { ok: false, reason: "The plan package is not installed." };
          return actions.run(command.id, app.get().planMode === undefined ? undefined : "off");
        },
      });
      const undoFresh = actions.provide({
        id: PLAN_FRESH,
        title: "Continue the approved plan in a fresh session",
        run: startFresh,
      });
      const stops = [
        deps.views.subscribe(sync),
        pluginProviders.subscribe(sync),
        client.subscribe(() => {
          if (client.get().activeSessionId === shown) return;
          shown = client.get().activeSessionId;
          sync();
        }),
        config.subscribe(sync),
        closeOnSessionChange(question, client),
      ];
      const registration = slots.register({
        slot: "palette",
        owner: "plan-mode",
        op: { kind: "add" },
        render: () => createElement(QuestionSheet, { question }),
      });
      return () => {
        undoToggle();
        undoFresh();
        for (const stop of stops) stop();
        if (registration.ok) registration.registration.dispose();
        question.set(undefined);
      };
    },
  };
}
