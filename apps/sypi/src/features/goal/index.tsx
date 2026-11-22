import type { ControlResult, GoalView, RuntimeControl } from "../../runtime/control.ts";
import { Slot } from "../../slots/slot.tsx";
import type { Registration } from "../../slots/registry.ts";
import { createStore } from "../../state/store.ts";
import type { Feature } from "../feature.ts";
import { GoalCard, progressText, type GoalCommands } from "./view.tsx";

const refusal = (result: ControlResult): { ok: false; reason: string } | undefined =>
  result.ok ? undefined : { ok: false, reason: result.reason };

/**
 * The goal card and `/goal`. Both exist only while the runtime reports the goal package
 * (`control.goal`); without it the feature installs nothing.
 */
export function goalFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "goal",
    install({ slots, actions, config }) {
      const goal = deps.control.goal;
      if (goal === undefined) return () => undefined;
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
      const refresh = async (): Promise<void> => {
        const next = await goal.state().catch(() => undefined);
        if (alive) store.set(next);
      };
      const act = async (run: () => Promise<ControlResult>) => {
        const result = await run();
        await refresh();
        return refusal(result);
      };
      const commands: GoalCommands = {
        resume: () => void act(() => goal.resume()),
        pause: () => void act(() => goal.stop()),
      };
      slots.declare("pane.goal", () => <GoalCard store={store} commands={commands} />);
      const undo = actions.register({
        id: "goal.run",
        title: "Goal",
        slash: ["goal"],
        async run(argument) {
          const text = (argument ?? "").trim();
          switch (text) {
            case "resume":
              return act(() => goal.resume());
            case "stop":
            case "pause":
              return act(() => goal.stop());
            case "":
            case "status": {
              await refresh();
              const current = store.get();
              return current === undefined
                ? { ok: false, reason: "No goal in this session." }
                : {
                    ok: true,
                    message: `${current.status}: ${current.objective} (${progressText(current, config.get().goal)})`,
                  };
            }
            default:
              return act(() => goal.start(text));
          }
        },
      });
      const stops = [
        store.subscribe(sync),
        config.subscribe(sync),
        goal.onChanged(() => void refresh()),
      ];
      void refresh();
      return () => {
        alive = false;
        for (const stop of stops) stop();
        offered?.dispose();
        undo();
      };
    },
  };
}
