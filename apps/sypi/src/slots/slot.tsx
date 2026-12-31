import { createContext, useContext, useSyncExternalStore, type ReactElement } from "react";
import { Contained } from "../ui/contained.tsx";
import type { SlotRegistry, UiMode } from "./registry.ts";

const SlotsContext = createContext<SlotRegistry | null>(null);
export const SlotsProvider = SlotsContext.Provider;

const ModeContext = createContext<UiMode>("full");
/** The mounted presentation: every `<Slot>` below draws what was declared for it. */
export const UiModeProvider = ModeContext.Provider;
export const useUiMode = (): UiMode => useContext(ModeContext);

export function useSlots(): SlotRegistry {
  const registry = useContext(SlotsContext);
  if (registry === null) throw new Error("<Slot> needs a SlotsProvider");
  return registry;
}

/** Whether slots can be drawn here: a component shown on its own has no registry. */
export const useHasSlots = (): boolean => useContext(SlotsContext) !== null;

/** Whether nothing is drawn in a slot now, as while a contributor removed it. */
export function useSlotEmpty(id: string): boolean {
  const registry = useSlots();
  const mode = useUiMode();
  return useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.resolve(id, mode).length === 0,
  );
}

export interface SlotProps {
  readonly id: string;
  /** Passed to every contributor of the slot, default included. */
  readonly props?: unknown;
}

/** Slots whose contributors float over the window: a failed one must be closable. */
const OVERLAYS: ReadonlySet<string> = new Set(["palette", "launch", "approval.sheet"]);

const valuesOf = (props: unknown): readonly unknown[] =>
  typeof props === "object" && props !== null ? Object.values(props) : [props];

/** One surface: draws its default, or whatever user packs and extensions put there instead. */
export function Slot({ id, props }: SlotProps): ReactElement {
  const registry = useSlots();
  const mode = useUiMode();
  useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.generation(id),
  );
  return (
    <>
      {registry.resolve(id, mode).map((item) => {
        const render = item.render as (props: unknown) => ReactElement | null;
        return (
          <Contained
            key={`${item.owner}:${item.kind}`}
            what={item.owner === "default" ? id : `${id} (${item.owner})`}
            shape={OVERLAYS.has(id) ? "overlay" : "line"}
            resetKeys={valuesOf(props)}
          >
            <Contribution render={render} props={props} />
          </Contained>
        );
      })}
    </>
  );
}

/** A component per contributor, so its renderer may use hooks. */
function Contribution({
  render,
  props,
}: {
  render: (props: unknown) => ReactElement | null;
  props: unknown;
}): ReactElement | null {
  return render(props);
}
