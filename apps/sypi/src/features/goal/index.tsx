import {
  failure,
  type ControlResult,
  type GoalControl,
  type GoalView,
  type RuntimeControl,
} from "../../runtime/control.ts";
import { Slot } from "../../slots/slot.tsx";
import type { Registration } from "../../slots/registry.ts";
import { createStore } from "../../state/create-store.ts";
import { postNotice } from "../../state/notice.ts";
import type { Feature, FeatureContext } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import { metaText, offered as offered_, segmentText, spendText } from "./model.ts";
import { GoalCard, type GoalCommands } from "./view.tsx";

const refusal = (result: ControlResult): { ok: false; reason: string } | undefined =>
  result.ok ? undefined : { ok: false, reason: result.reason };

/**
 * The goal card and `/goal`. Both exist only while the runtime reports the goal package
 * (`control.goal`); without it the feature installs nothing. The runtime may attach, or move to
 * another directory, after the screen was drawn, so the package is looked for again whenever the
 * context changes.
 */
export function goalFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "goal",
    install(context) {
      let wired: { readonly goal: GoalControl; readonly undo: () => void } | undefined;
      const look = (): void => {
        const goal = deps.control.goal;
        if (goal === wired?.goal) return;
        wired?.undo();
        wired =
          goal === undefined
            ? undefined
            : {
                goal,
                undo: wire(goal, (text) => deps.control.send(text), context),
              };
      };
      look();
      const stop = deps.control.onContextChanged?.(look);
      return () => {
        stop?.();
        wired?.undo();
      };
    },
  };
}

/** The card and the command over one goal package; the returned function removes both. */
function wire(
  goal: GoalControl,
  send: RuntimeControl["send"],
  { slots, actions, config, client, app }: FeatureContext,
): () => void {
  const store = createStore<GoalView | undefined>(undefined);
  let alive = true;
  let offered: Registration | undefined;
  const sync = (): void => {
    const want = config.get().goal.enabled && store.get() !== undefined;
    if (want && offered?.active !== true) {
      const result = slots.register({
        slot: "sidebar.right",
        owner: "goal",
        op: { kind: "add" },
        render: () => <Slot id="pane.goal" />,
      });
      offered = result.ok ? result.registration : undefined;
    } else if (!want) {
      offered?.dispose();
      offered = undefined;
    }
  };
  let unreadable = false;
  const refresh = async (): Promise<void> => {
    try {
      const next = await goal.state();
      unreadable = false;
      if (alive) store.set(next);
    } catch (error) {
      // The goal as last read stays on the card; one notice tells the failure, not one per change.
      if (!unreadable) postNotice(client, `Could not read the goal: ${failure(error).reason}`);
      unreadable = true;
    }
  };
  /**
   * Runs one goal command. A goal that should now be worked on gets the kick-off message, but only
   * once the person allowed it to keep working: a refusal pauses the goal instead of starting a
   * turn that would end at the limit at once.
   */
  const act = async (run: () => Promise<ControlResult>, kick = false) => {
    const result = await run();
    await refresh();
    if (result.ok && (result.continuation === "denied" || result.continuation === "refused")) {
      const paused = await goal.pause();
      await refresh();
      postNotice(
        client,
        "Goal paused: it was not allowed to keep working. /goal resume asks again.",
      );
      return refusal(paused);
    }
    const { autoStart, kickoff } = config.get().goal;
    if (kick && result.ok && autoStart && kickoff.trim() !== "") void send(kickoff);
    return refusal(result);
  };
  const commands: GoalCommands = {
    resume: () => void act(() => goal.resume(), true),
    pause: () => void act(() => goal.pause()),
    complete: () => void act(() => goal.complete()),
  };
  slots.declare("pane.goal", () => <GoalCard store={store} commands={commands} />);
  const segment: SegmentRender = ({ config: shown }) => {
    const current = store.get();
    return current === undefined || !shown.goal.statusSegment
      ? null
      : segmentText(current, shown.goal);
  };
  slots.declare("statusline.segment.goal", segment);
  const needGoal = (): { ok: false; reason: string } | GoalView => {
    const current = store.get();
    return current ?? { ok: false, reason: "No goal in this session." };
  };
  const undoRun = actions.register({
    id: "goal.run",
    title: "Goal",
    slash: ["goal"],
    async run(argument, context) {
      const text = (argument ?? "").trim();
      switch (text) {
        case "resume":
          return act(() => goal.resume(), context?.running !== true);
        case "stop":
        case "pause":
          return act(() => goal.pause());
        case "complete":
          return act(() => goal.complete());
        case "drop":
          return act(() => goal.drop());
        case "":
        case "status": {
          await refresh();
          const current = store.get();
          return current === undefined
            ? { ok: true, message: "No goal in this session. Start one with /goal <objective>." }
            : {
                ok: true,
                message: `${config.get().goal.labels[current.status]}: ${current.objective} (${spendText(current, config.get().goal)}, ${metaText(current, config.get().goal)})`,
              };
        }
        default:
          return act(() => goal.start(text), !/^budget\s/u.test(text));
      }
    },
  });
  const undoToggle = actions.register({
    id: "goal.toggle",
    title: "Pause or resume goal",
    keys: ["alt+shift+g"],
    run() {
      const current = needGoal();
      if (!("objective" in current)) return current;
      const { toggle } = offered_(current.status);
      if (toggle === undefined) return { ok: false, reason: `The goal is ${current.status}.` };
      return act(() => (toggle === "resume" ? goal.resume() : goal.pause()), toggle === "resume");
    },
  });
  const undoComplete = actions.register({
    id: "goal.complete",
    title: "Mark goal complete",
    keys: ["alt+shift+d"],
    run() {
      const current = needGoal();
      if (!("objective" in current)) return current;
      if (!offered_(current.status).complete)
        return { ok: false, reason: "The goal is already complete." };
      return act(() => goal.complete());
    },
  });
  const stops = [
    store.subscribe(sync),
    // The status line redraws on app changes, so a changed goal nudges it.
    store.subscribe(() => app.set((state) => ({ ...state }))),
    config.subscribe(sync),
    goal.onChanged(() => void refresh()),
  ];
  void refresh();
  return () => {
    alive = false;
    for (const stop of stops) stop();
    offered?.dispose();
    undoRun();
    undoToggle();
    undoComplete();
  };
}
