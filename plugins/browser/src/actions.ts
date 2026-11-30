import type { Tab } from "./tab.ts";
import { call, focusField, locateClick, pickOption, scrollPage, waitFor } from "./page-scripts.ts";

export interface Target {
  selector?: string;
  text?: string;
}
/** A page-side script's answer: an error, or what it did. */
interface Found {
  error?: string;
  x?: number;
  y?: number;
  count?: number;
  what?: string;
  chosen?: string;
}
const GRACE_MS = 300;
const EVAL_CAP = 6000;

const run = async (tab: Tab, expression: string): Promise<Found> => {
  const found = JSON.parse(String(await tab.evaluate(expression))) as Found;
  if (found.error) throw new Error(found.error);
  return found;
};
const more = (count: number | undefined) =>
  count !== undefined && count > 1 ? ` (first of ${count} matches)` : "";

/**
 * Runs `action`, then waits for a navigation it started: a page that begins loading within a
 * moment is waited for until its load event. Page-initiated loads of hosts nobody approved are
 * already refused by the session.
 */
async function acting(tab: Tab, timeoutMs: number, action: () => Promise<void>): Promise<void> {
  let started = false;
  let finished = false;
  let wake: (() => void) | undefined;
  const offs = [
    tab.cdp.on("Page.frameStartedLoading", (_params, session) => {
      if (session === tab.sessionId) started = true;
    }),
    tab.cdp.on("Page.loadEventFired", (_params, session) => {
      if (session !== tab.sessionId) return;
      finished = true;
      wake?.();
    }),
  ];
  try {
    await action();
    await new Promise((done) => setTimeout(done, GRACE_MS));
    if (started && !finished) {
      let timer: NodeJS.Timeout | undefined;
      await new Promise<void>((done) => {
        wake = done;
        timer = setTimeout(done, timeoutMs);
      });
      clearTimeout(timer);
    }
  } finally {
    for (const off of offs) off();
  }
  await tab.refresh();
}

export async function click(tab: Tab, target: Target, timeoutMs: number): Promise<string> {
  const spot = await run(tab, call(locateClick, target));
  await acting(tab, timeoutMs, async () => {
    for (const [type, extra] of [
      ["mouseMoved", {}],
      ["mousePressed", { button: "left", clickCount: 1 }],
      ["mouseReleased", { button: "left", clickCount: 1 }],
    ] as const)
      await tab.send("Input.dispatchMouseEvent", { type, x: spot.x, y: spot.y, ...extra });
  });
  return `Clicked ${spot.what ?? "the element"}${more(spot.count)}`;
}

/** Types `text` over the field's content; the text itself is never echoed back. */
export async function typeText(
  tab: Tab,
  target: Target,
  text: string,
  submit: boolean,
  timeoutMs: number,
): Promise<string> {
  const field = await run(tab, call(focusField, target));
  await acting(tab, timeoutMs, async () => {
    if (text.length > 0) await tab.send("Input.insertText", { text });
    else
      await tab.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: "Delete",
        code: "Delete",
        windowsVirtualKeyCode: 46,
      });
    if (!submit) return;
    for (const phase of ["keyDown", "keyUp"])
      await tab.send("Input.dispatchKeyEvent", {
        type: phase,
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
        ...(phase === "keyDown" ? { text: "\r" } : {}),
      });
  });
  return `Typed ${text.length} characters into ${field.what ?? "the field"}${more(field.count)}${submit ? " and pressed Enter" : ""}`;
}

export async function select(
  tab: Tab,
  target: Target,
  choice: { value?: string; label?: string },
  timeoutMs: number,
): Promise<string> {
  let chosen: Found = {};
  await acting(tab, timeoutMs, async () => {
    chosen = await run(tab, call(pickOption, { ...target, ...choice }));
  });
  return `Selected "${chosen.chosen ?? ""}" in ${chosen.what ?? "the list"}`;
}

export async function scroll(
  tab: Tab,
  how: Target & { to?: string; pixels?: number },
): Promise<string> {
  const moved = JSON.parse(String(await tab.evaluate(call(scrollPage, how)))) as Found & {
    y: number;
  };
  if (moved.error) throw new Error(moved.error);
  return `Scrolled; the page is now ${moved.y}px from the top`;
}

/** Waits for an element, text or an idle network; says which condition was met or that it timed out. */
export async function wait(
  tab: Tab,
  condition: Target & { networkIdle?: boolean },
  timeoutMs: number,
): Promise<string> {
  if (condition.networkIdle)
    return (await tab.networkIdle(timeoutMs)) ? "The network is idle" : timedOut("network idle");
  const ready = await tab.evaluate(
    call(waitFor, condition, timeoutMs),
    { awaitPromise: true },
    timeoutMs + 2000,
  );
  await tab.refresh();
  return ready === true ? "The condition is met" : timedOut("condition");
}
const timedOut = (what: string) => {
  throw new Error(`Timed out waiting for ${what}`);
};

/** A read-only expression: the engine rejects anything that would change the page. */
export async function evaluate(
  tab: Tab,
  expression: string,
): Promise<{ valueType: string; json: string; truncated: boolean }> {
  const result = await tab.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    throwOnSideEffect: true,
    timeout: 3000,
  });
  const failure = result["exceptionDetails"] as
    | { text?: string; exception?: { description?: string } }
    | undefined;
  if (failure)
    throw new Error(
      `Expression failed: ${(failure.exception?.description ?? failure.text ?? "error").split("\n")[0]?.slice(0, 300)}`,
    );
  const value = result["result"] as { type?: string; value?: unknown } | undefined;
  if (value?.type !== "undefined" && !("value" in (value ?? {})))
    throw new Error("The value cannot be returned as JSON; return plain data");
  const json = JSON.stringify(value?.value ?? null);
  return {
    valueType: value?.type ?? "undefined",
    json: json.slice(0, EVAL_CAP),
    truncated: json.length > EVAL_CAP,
  };
}
