import * as Catalogue from "@sytui/react";
import {
  createContext,
  createElement,
  useContext,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";

/** A control a trusted action may come from: the command it carries and its authored node id. */
export type ActionOrigin = Readonly<{ commandId: string; nodeId: string }>;

/**
 * Learns, per render, which authored controls a view offers. A view renders its own subtree, so
 * the controls it offers are the only places its commands can legitimately come from; a
 * recorder replaces observing the host's resolved tree.
 */
export class OriginRecorder {
  #offered: ActionOrigin[] = [];

  /** A render of the view starts: what it offered before is stale. */
  begin(): void {
    this.#offered = [];
  }

  offer(commandId: string, nodeId: string): void {
    this.#offered.push(Object.freeze({ commandId, nodeId }));
  }

  /** The controls the latest render offered. */
  get origins(): readonly ActionOrigin[] {
    return this.#offered;
  }
}

const RecorderContext = createContext<OriginRecorder | undefined>(undefined);

/** Controls rendered below record themselves with `recorder`. */
export function RecordOrigins({
  recorder,
  children,
}: {
  readonly recorder: OriginRecorder;
  readonly children?: ReactNode;
}): ReactElement {
  return <RecorderContext.Provider value={recorder}>{children}</RecorderContext.Provider>;
}

function commandOf(binding: unknown): string | undefined {
  if (binding === null || typeof binding !== "object") return undefined;
  if ("disabled" in binding && binding.disabled === true) return undefined;
  return "commandId" in binding && typeof binding.commandId === "string"
    ? binding.commandId
    : undefined;
}

function record(recorder: OriginRecorder, props: Readonly<Record<string, unknown>>): void {
  const id = props["id"];
  if (typeof id === "string") {
    if (typeof props["commandId"] === "string" && props["disabled"] !== true)
      recorder.offer(props["commandId"], id);
    if (typeof props["scrollCommandId"] === "string")
      recorder.offer(props["scrollCommandId"], id);
    const bindings: unknown = props["bindings"];
    if (Array.isArray(bindings)) {
      for (const binding of bindings as readonly unknown[]) {
        const commandId = commandOf(binding);
        if (commandId !== undefined) recorder.offer(commandId, id);
      }
    }
  }
  const closeId = props["closeId"];
  if (typeof closeId === "string" && typeof props["closeCommandId"] === "string")
    recorder.offer(props["closeCommandId"], closeId);
}

/** The catalogue component, recording the authored controls it renders into the view's recorder. */
function recording<Component extends (props: never) => ReactElement>(
  component: Component,
): Component {
  const inner = component as unknown as ComponentType<Record<string, unknown>>;
  function Recorded(props: Record<string, unknown>): ReactElement {
    const recorder = useContext(RecorderContext);
    if (recorder) record(recorder, props);
    return createElement(inner, props);
  }
  Recorded.displayName = `Recorded(${inner.displayName ?? inner.name})`;
  return Recorded as unknown as Component;
}

export const Button = recording(Catalogue.Button);
export const Dialog = recording(Catalogue.Dialog);
export const Input = recording(Catalogue.Input);
export const List = recording(Catalogue.List);
export const Menu = recording(Catalogue.Menu);
export const ScrollArea = recording(Catalogue.ScrollArea);
export const Stack = recording(Catalogue.Stack);
