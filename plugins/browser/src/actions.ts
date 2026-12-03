import type { Tab } from "./tab.ts";
import {
  call,
  find,
  focusField,
  locateClick,
  pickOption,
  scrollPage,
  waitFor,
} from "./page-scripts.ts";

export interface Target {
  selector?: string;
  text?: string;
  /** An element ref from `browser.snapshot`. */
  ref?: string;
  /** A frame handle from `browser.frames`. */
  frame?: string;
}
/** A page-side script's answer: an error, or what it did. */
interface Found {
  error?: string | undefined;
  x?: number | undefined;
  y?: number | undefined;
  count?: number | undefined;
  what?: string | undefined;
  chosen?: string | undefined;
  /** The page object the answer is about, when it was found through a ref or a frame. */
  objectId?: string | undefined;
}
const GRACE_MS = 300;
const EVAL_CAP = 6000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const num = (value: unknown) => (typeof value === "number" ? value : undefined);
/** The page script's JSON answer, checked field by field; anything else is a refusal. */
const parseFound = (raw: string): Found => {
  const parsed: unknown = JSON.parse(raw);
  if (!isObject(parsed)) throw new Error("The page script returned something unexpected");
  return {
    error: str(parsed["error"]),
    x: num(parsed["x"]),
    y: num(parsed["y"]),
    count: num(parsed["count"]),
    what: str(parsed["what"]),
    chosen: str(parsed["chosen"]),
  };
};
/**
 * Runs a page script on the target. A ref or a frame names a page object, so the script runs on it
 * with `this` as the element; a plain selector or text is looked up by the script itself.
 */
const run = async (
  tab: Tab,
  fn: (...args: never[]) => unknown,
  target: Target,
  extra = {},
): Promise<Found> => {
  const spec = { selector: target.selector, text: target.text, ...extra };
  const objectId = await objectOf(tab, target);
  const raw =
    objectId === undefined
      ? await tab.evaluate(call(fn, spec))
      : await tab.callOn(
          objectId,
          `function(spec){return (${fn.toString()})(()=>({el:this,count:1}),spec)}`,
          spec,
        );
  const found = parseFound(String(raw));
  if (found.error) throw new Error(found.error);
  return { ...found, objectId };
};
/** The page object a ref names, or the one a selector or text names inside a frame; none for a plain lookup. */
async function objectOf(tab: Tab, target: Target, always = false): Promise<string | undefined> {
  if (target.ref !== undefined) return tab.objectOfRef(target.ref);
  if (target.frame === undefined && !always) return undefined;
  tab.ready();
  const spec = JSON.stringify({ selector: target.selector, text: target.text });
  const result = await tab.send("Runtime.evaluate", {
    expression: `(()=>{const r=(${find.toString()})(${spec});return r.el??r.error})()`,
    returnByValue: false,
    ...(target.frame === undefined
      ? {}
      : {
          contextId: (
            await tab.send("Page.createIsolatedWorld", {
              frameId: tab.frameId(target.frame),
              worldName: "sypi",
            })
          )["executionContextId"],
        }),
  });
  const value = result["result"] as { objectId?: string; value?: unknown } | undefined;
  if (value?.objectId === undefined)
    throw new Error(typeof value?.value === "string" ? value.value : "No element matches");
  return value.objectId;
}
/** Where to click: the page script's answer, or the middle of the element's box for a ref or frame. */
async function point(tab: Tab, target: Target): Promise<Found> {
  const spot = await run(tab, locateClick, target);
  if (spot.objectId === undefined) return spot;
  // Quads are in the top page's coordinates, so a frame's offset needs no extra work.
  const result = await tab.send("DOM.getContentQuads", { objectId: spot.objectId });
  const quad = (result["quads"] as number[][] | undefined)?.[0];
  if (quad?.length !== 8) throw new Error("The element has no visible box");
  const at = (offset: number) =>
    [0, 2, 4, 6].reduce((sum, i) => sum + (quad[i + offset] ?? 0), 0) / 4;
  return { ...spot, x: at(0), y: at(1) };
}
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
  const dialog = new Promise<void>((resolve) => {
    offs.push(
      tab.cdp.on("Page.javascriptDialogOpening", (_params, session) => {
        if (session === tab.sessionId) resolve();
      }),
    );
  });
  try {
    // A click that raises a dialog is not answered until the dialog is, so the dialog ends the wait.
    const done = action();
    done.catch(() => undefined);
    await Promise.race([done, dialog]);
    await new Promise((resolve) => setTimeout(resolve, GRACE_MS));
    if (tab.dialog) return;
    if (started && !finished) {
      let timer: NodeJS.Timeout | undefined;
      await new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, timeoutMs);
      });
      clearTimeout(timer);
    }
  } finally {
    for (const off of offs) off();
  }
  await tab.refresh();
}

export async function click(tab: Tab, target: Target, timeoutMs: number): Promise<string> {
  const spot = await point(tab, target);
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
  const field = await run(tab, focusField, target);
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
    chosen = await run(tab, pickOption, target, choice);
  });
  return `Selected "${chosen.chosen ?? ""}" in ${chosen.what ?? "the list"}`;
}

export async function scroll(
  tab: Tab,
  how: Target & { to?: string; pixels?: number },
): Promise<string> {
  const { selector, text, ref, ...rest } = how;
  const named = selector !== undefined || text !== undefined || ref !== undefined;
  const moved = named
    ? await run(tab, scrollPage, how)
    : parseFound(String(await tab.evaluate(call(scrollPage, rest))));
  if (moved.error) throw new Error(moved.error);
  return `Scrolled; the page is now ${moved.y ?? 0}px from the top`;
}

/** Presses on one element and releases over another, with moves in between, as a person drags. */
export async function drag(tab: Tab, from: Target, to: Target, timeoutMs: number): Promise<string> {
  const start = await point(tab, from);
  const end = await point(tab, to);
  await acting(tab, timeoutMs, async () => {
    const press = { x: start.x, y: start.y };
    const release = { x: end.x, y: end.y };
    const middle = {
      x: ((press.x ?? 0) + (release.x ?? 0)) / 2,
      y: ((press.y ?? 0) + (release.y ?? 0)) / 2,
    };
    for (const [type, where, extra] of [
      ["mouseMoved", press, {}],
      ["mousePressed", press, { button: "left", buttons: 1, clickCount: 1 }],
      ["mouseMoved", middle, { button: "left", buttons: 1 }],
      ["mouseMoved", release, { button: "left", buttons: 1 }],
      ["mouseReleased", release, { button: "left", clickCount: 1 }],
    ] as const)
      await tab.send("Input.dispatchMouseEvent", { type, ...where, ...extra });
  });
  return `Dragged ${start.what ?? "the element"} onto ${end.what ?? "the target"}`;
}

/** Puts files into a file input; the caller has already limited them to granted paths. */
export async function upload(tab: Tab, target: Target, files: readonly string[]): Promise<string> {
  const objectId = (await objectOf(tab, target, true)) as string;
  const isFile = await tab.callOn(
    objectId,
    "function(){return this.tagName==='INPUT'&&this.type==='file'}",
  );
  if (isFile !== true) throw new Error("The element is not a file input");
  await tab.send("DOM.setFileInputFiles", { objectId, files });
  return `Attached ${files.length} file(s) to the file input`;
}

/** Answers the JavaScript dialog holding the page. */
export async function answerDialog(
  tab: Tab,
  accept: boolean,
  promptText?: string,
): Promise<string> {
  const open = tab.dialog;
  if (!open) throw new Error("No JavaScript dialog is open");
  await tab.send("Page.handleJavaScriptDialog", {
    accept,
    ...(promptText === undefined ? {} : { promptText }),
  });
  tab.dialog = undefined;
  return `${accept ? "Accepted" : "Dismissed"} the ${open.type} dialog`;
}

/** The page's frames, top page first, with the handles other tools take. */
export async function frames(
  tab: Tab,
): Promise<{ frame: string; parent?: string; name: string; url: string }[]> {
  tab.ready();
  interface Node {
    frame: { id: string; name?: string; url: string };
    childFrames?: Node[];
  }
  const { frameTree } = (await tab.send("Page.getFrameTree")) as { frameTree: Node };
  const out: { frame: string; parent?: string; name: string; url: string }[] = [];
  const walk = (node: Node, parent: string | undefined) => {
    const frame = tab.handle(node.frame.id, parent === undefined);
    out.push({
      frame,
      ...(parent === undefined ? {} : { parent }),
      name: (node.frame.name ?? "").slice(0, 100),
      url: node.frame.url.slice(0, 512),
    });
    for (const child of node.childFrames ?? []) walk(child, frame);
  };
  walk(frameTree, undefined);
  return out.slice(0, 50);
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
  tab.ready();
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
