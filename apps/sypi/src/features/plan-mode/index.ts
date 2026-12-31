import { createElement } from "react";
import { createStore } from "../../state/create-store.ts";
import { QuestionSheet, closeOnSessionChange, type Question } from "../question-sheet.tsx";
import type { RuntimeControl, SideOutcome } from "../../runtime/control.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { ActionResult } from "../../actions/registry.ts";
import { pluginProviders, providerOf } from "../../runtime/roles.ts";
import { postNotice } from "../../state/notice.ts";
import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import { excerpt } from "../fork/model.ts";
import { handoffRequest } from "../handoff/model.ts";
import { commandActionId } from "../plugin-views/commands.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { chipText, findExecuteModel, followUp, readPlanPanel, type PlanPanel } from "./model.ts";

const PLAN_TOGGLE = "plan.toggle";
const PLAN_FRESH = "plan.fresh";

const segment: SegmentRender = ({ app, config }) => chipText(app.planMode, config.planMode);

/**
 * The plan package's plan mode on screen: a status-line chip (`plan`) while it is on, and the
 * messages the agent gets when the person approves a plan, sends it back, or starts plan mode
 * with a task. The plan itself, with Approve / Revise / Cancel, is the package's own panel, drawn
 * by the plugin views; this feature reads that panel back and never decides anything for the person.
 * The package numbers every transition: the client acts once on each new number, and never on
 * those a session already held when it was opened.
 *
 * The action `plan.fresh` continues an approved plan in a new session whose first message holds
 * the plan and, when the summary model could write one, a recap of the planning (never the
 * transcript); `plan.freshSession` offers it with a question or does it on approval. An Execution
 * model (`plan.executeModel`) is offered as a third answer, or, with `prewalk.auto`, used on
 * approval; the switch is announced and a model of another account asks first.
 */
export function planModeFeature(deps: {
  readonly views: PluginViews;
  readonly control: RuntimeControl;
  readonly models: Pick<ModelsSource, "models" | "select">;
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
      let asks = 0;
      let startApplied = false;
      const sync = (): void => {
        // `--plan` or planMode.startOn: plan mode goes on once, when the plan package and a session are there.
        const toggle = actions.get(commandActionId("plan", "plan"));
        if (
          !startApplied &&
          config.get().planMode.startOn &&
          toggle !== undefined &&
          client.get().activeSessionId !== undefined
        ) {
          startApplied = true;
          if (app.get().planMode === undefined) void actions.run(toggle.id);
        }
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
        const model = words.executeModel;
        const auto = words.prewalkAuto && model !== "";
        // Nothing is sent before the answer: a run started here would make the fresh session refuse to start.
        const offerFresh =
          approved && words.freshSession === "ask" && words.freshOffer.trim() !== "";
        const offerModel = approved && model !== "" && !auto && words.executeOffer.trim() !== "";
        if (offerFresh || offerModel) {
          const runModel = fill(words.executeYes, { model });
          const body = [
            offerFresh ? words.freshOffer : "",
            offerModel ? fill(words.executeOffer, { model }) : "",
          ]
            .filter((part) => part.trim() !== "")
            .join("\n\n");
          question.set({
            title: offerFresh ? words.freshTitle : words.executeTitle,
            body,
            yes: offerFresh ? words.freshYes : runModel,
            no: words.freshNo,
            session: client.get().activeSessionId,
            accept: offerFresh
              ? () => void actions.run(PLAN_FRESH)
              : () => void here(message, true),
            decline: () => void here(message, false),
            ...(offerFresh && offerModel
              ? { alternative: { label: runModel, accept: () => void here(message, true) } }
              : {}),
          });
          return;
        }
        void here(message, auto);
      };
      /** Continues in this session: the Execution model first when asked, then the follow-up message. */
      const here = async (message: string | undefined, withModel: boolean): Promise<void> => {
        if (withModel) await switchToExecuteModel();
        if (message?.trim()) void actions.run("session.send", message);
      };
      /**
       * Switches the session to `plan.executeModel` for the plan's run and says so. A refusal or an
       * unknown model is reported and the plan carries on with the current model; a model of
       * another account asks first (`models.confirmDestination`), and no answer changes nothing.
       */
      const switchToExecuteModel = async (): Promise<void> => {
        const model = config.get().planMode.executeModel;
        const session = client.get().activeSessionId;
        if (model === "") return;
        const failed = (reason: string): void =>
          postNotice(client, fill(config.get().planMode.executeFailed, { model, reason }));
        const listing = await deps.models.models();
        if (client.get().activeSessionId !== session) return;
        if (!listing.ok) return failed(listing.reason);
        const current = listing.models.find((entry) => entry.key === listing.current);
        const target = findExecuteModel(listing.models, current, model);
        if (target === undefined) return failed("no signed-in account offers that model");
        if (target.key === listing.current) return;
        const switchTo = async (): Promise<void> => {
          const selected = await deps.models.select(target, undefined, false);
          if (!selected.ok) return failed(selected.reason);
          app.set((state) =>
            state.runtime === undefined
              ? state
              : { ...state, runtime: { ...state.runtime, model: target.model } },
          );
          postNotice(
            client,
            fill(config.get().planMode.executeNotice, {
              model: target.name,
              provider: target.providerLabel,
              billing: target.billing,
            }),
          );
        };
        if (
          !config.get().models.confirmDestination ||
          current === undefined ||
          current.credentialId === target.credentialId
        )
          return switchTo();
        const words = config.get().planMode;
        const named = {
          model: target.name,
          provider: target.providerLabel,
          billing: target.billing,
        };
        const body = fill(words.executeDestination, named);
        return new Promise<void>((resolve) =>
          question.set({
            title: words.executeDestinationTitle,
            body,
            // Yes sends the conversation to another account.
            grants: body,
            yes: words.executeDestinationYes,
            no: words.executeDestinationNo,
            session,
            accept: () => void switchTo().then(resolve),
            decline: resolve,
          }),
        );
      };
      /** The recap of the planning conversation, or `undefined` (with a notice when it failed) to seed with the plan alone. */
      const recap = async (
        handoff: NonNullable<RuntimeControl["handoff"]>,
      ): Promise<string | undefined> => {
        const session = client.get().activeSessionId ?? "";
        const settings = config.get();
        if (!settings.planMode.freshSummary) return undefined;
        const request = handoffRequest(client.get(), session, settings.handoff, "");
        if (request === undefined) return undefined;
        const askId = `plan-${(asks += 1)}`;
        const seconds = settings.handoff.timeoutSeconds;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<SideOutcome>((resolve) => {
          if (seconds === 0) return;
          timer = setTimeout(() => {
            void deps.control.side?.cancel(askId);
            resolve({ status: "failed", reason: `no answer after ${seconds} s` });
          }, seconds * 1000);
        });
        const outcome = await Promise.race([
          handoff.summarize(askId, { ...request, role: settings.handoff.modelRole }),
          limit,
        ]).finally(() => clearTimeout(timer));
        if (outcome.status === "answered" && outcome.text.trim() !== "") return outcome.text.trim();
        if (outcome.status === "failed")
          postNotice(
            client,
            fill(settings.planMode.freshSummaryFailed, { reason: outcome.reason }),
          );
        return undefined;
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
        const summary = await recap(handoff);
        if (client.get().activeSessionId !== panel.session)
          return fail("The session changed while the recap was written.");
        const started = await handoff.start({
          excerpt: excerpt(title, config.get().fork.excerptChars),
        });
        if (!started.ok) return fail(started.reason);
        client.switchSession(started.sessionId);
        if (words.prewalkAuto) await switchToExecuteModel();
        const seed =
          summary === undefined
            ? fill(words.freshSeed, { plan: panel.plan })
            : fill(words.freshSeedSummary, { plan: panel.plan, summary });
        const sent = await deps.control.send(seed);
        return sent.ok ? { ok: true } : fail(sent.reason);
      };
      let shown = client.get().activeSessionId;
      mirror(handled?.session === client.get().activeSessionId ? handled : undefined);
      slots.declare("statusline.segment.plan", segment);
      // The key does what the package's own command does: `/plan` starts plan mode, `/plan off` leaves it.
      const undoToggle = actions.provide({
        id: PLAN_TOGGLE,
        run() {
          const command = actions.get(commandActionId("plan", "plan"));
          if (command === undefined)
            return { ok: false, reason: "The plan package is not installed." };
          return actions.run(command.id, app.get().planMode === undefined ? undefined : "off");
        },
      });
      const undoFresh = actions.provide({
        id: PLAN_FRESH,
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
