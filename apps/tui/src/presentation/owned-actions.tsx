/** @jsxImportSource @sytui/react */
import { createHash } from "node:crypto";
import { useAction } from "@sytui/react";
import type { UIActionContext } from "sytui";
import { isValidElement, type ReactNode } from "react";
import { useActionFreshness } from "./action-freshness.ts";

export type ViewAction = (context: UIActionContext) => void | Promise<void>;

/** The handler a view has for a command right now, if any. */
export type ActionResolver = (commandId: string) => ViewAction | undefined;

/** Whether a person, not a program, activated the control. */
export function isDirectInput(context: UIActionContext): boolean {
  return context.inputRoute === "keyboard" || context.inputRoute === "pointer";
}

/**
 * `value` as a command-id segment (letters, digits and `@._:+/-` only). Text that needed
 * changing keeps a digest so two different values never share an id.
 */
export function commandSegment(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9@._:+/-]+/gu, "-").slice(0, 48);
  return safe === value
    ? value
    : `${safe}.${createHash("sha256").update(value).digest("hex").slice(0, 12)}`;
}

/**
 * Owns `commandId` for exactly the lifetime of this mounted instance: a dispatch that arrives
 * after the control left the tree finds no handler and is refused. Each instance needs its own
 * command id, so a row of a list passes one derived from its identity.
 */
export function OwnedAction({
  commandId,
  onAction,
}: {
  readonly commandId: string;
  readonly onAction: ViewAction;
}): null {
  const { isFresh } = useActionFreshness();
  useAction(commandId, (context) => {
    if (context.commandId !== commandId || !isDirectInput(context) || !isFresh()) return;
    return onAction(context);
  });
  return null;
}

const MAX_DEPTH = 64;

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Commands a data object authors; a disabled object offers no `commandId` of its own. */
function scanRecord(record: object, found: Set<string>, depth: number): void {
  const disabled = Reflect.get(record, "disabled") === true;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "string") {
      if (key === "commandId" ? !disabled : key.endsWith("CommandId")) found.add(value);
    } else scan(value, found, depth + 1);
  }
}

function scan(node: unknown, found: Set<string>, depth: number): void {
  if (depth > MAX_DEPTH || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node as readonly unknown[]) scan(item, found, depth);
    return;
  }
  if (isValidElement(node)) {
    const props: unknown = node.props;
    if (props !== null && typeof props === "object") scanRecord(props, found, depth);
    return;
  }
  if (isPlainObject(node)) scanRecord(node, found, depth);
}

/**
 * Gives every control `children` offers the action it names, owned by that control for as long
 * as it stays in the rendered output. Controls whose command the view has no handler for are
 * left to whoever else owns it. A control offers a command through `commandId`, any `*CommandId`
 * prop, its `bindings`, or its list and menu `items`; the host's own navigation commands are
 * not authored in props and need an explicit `OwnedAction`.
 */
export function OwnActions({
  resolve,
  children,
}: {
  readonly resolve: ActionResolver;
  readonly children?: ReactNode;
}): ReactNode {
  const found = new Set<string>();
  scan(children, found, 0);
  return (
    <>
      {[...found].map((commandId) =>
        resolve(commandId) ? (
          <OwnedAction
            key={commandId}
            commandId={commandId}
            onAction={(context) => resolve(commandId)?.(context)}
          />
        ) : null,
      )}
      {children}
    </>
  );
}

/** The resolver that serves the handlers a view keeps in `actions`, keyed by command id. */
export function resolveFrom(actions: Readonly<Record<string, ViewAction>>): ActionResolver {
  return (commandId) => (Object.hasOwn(actions, commandId) ? actions[commandId] : undefined);
}

/**
 * `commandId` for one generation of the target it acts on (an approval, page or context). A
 * replacement changes the id, so the old registration is released and the registry refuses a
 * late dispatch of the old id, instead of the still-mounted control running it on the new target.
 */
export function boundCommand(commandId: string, generation: string | number): string {
  return `${commandId}:g${generation}`;
}

/**
 * A generation that advances whenever any value `read` returns changes. Read it at render and at
 * dispatch: it is computed from live state, so a dispatch between a state change and the next
 * render is already refused.
 */
export function trackGeneration(read: () => readonly unknown[]): () => number {
  let seen: readonly unknown[] = [];
  let generation = 0;
  return () => {
    const next = read();
    if (next.length !== seen.length || next.some((value, index) => value !== seen[index])) {
      seen = next;
      generation++;
    }
    return generation;
  };
}

/**
 * `resolveFrom` for ids made by `boundCommand(id, generation)`; other ids resolve as they are.
 * A function generation is read on every resolution.
 */
export function resolveBound(
  actions: Readonly<Record<string, ViewAction>>,
  generation: string | number | (() => string | number),
): ActionResolver {
  const resolve = resolveFrom(actions);
  return (commandId) => {
    const suffix = boundCommand("", typeof generation === "function" ? generation() : generation);
    return resolve(commandId.endsWith(suffix) ? commandId.slice(0, -suffix.length) : commandId);
  };
}
